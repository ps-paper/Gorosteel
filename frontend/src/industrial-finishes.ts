import * as T from "three";
import { maintenanceClearances, plant, stationFoundation, walkways } from "./casting-layout";
import type { FloorArea } from "./casting-layout";

const noise = `
float finishHash(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * .1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
float finishNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(finishHash(i), finishHash(i + vec2(1,0)), f.x),
    mix(finishHash(i + vec2(0,1)), finishHash(i + vec2(1,1)), f.x), f.y);
}
`;

const worldPosition = `
vec4 finishPosition = vec4(transformed, 1.0);
#ifdef USE_INSTANCING
  finishPosition = instanceMatrix * finishPosition;
#endif
vFinishWorld = (modelMatrix * finishPosition).xyz;
`;

type Finish = "paint" | "sootedPaint" | "castPaint" | "cast" | "brushed" | "joint" | "grille" | "rubber";
const profiles: Record<Finish, [roughness: number, metalness: number, relief: number]> = {
  paint: [.51, .045, .00013],
  sootedPaint: [.57, .045, .00013],
  castPaint: [.61, .03, .00031],
  cast: [.66, .94, .00034],
  brushed: [.34, .98, .00006],
  joint: [.39, .94, .00009],
  grille: [.52, .88, .00012],
  rubber: [.85, 0, .00008],
};

export function industrialFinish(color: number, finish: Finish) {
  return applyIndustrialFinish(new T.MeshStandardMaterial({ color }), finish);
}

export function applyIndustrialFinish(material: T.MeshStandardMaterial, finish: Finish) {
  const [roughness, metalness, relief] = profiles[finish];
  const painted = finish === "paint" || finish === "sootedPaint" || finish === "castPaint";
  const brushed = finish === "brushed" || finish === "joint" || finish === "grille";
  const joint = finish === "joint";
  material.roughness = roughness;
  material.metalness = metalness;
  material.customProgramCacheKey = () => "industrial-finish-" + finish;
  material.onBeforeCompile = shader => {
    shader.vertexShader = "varying vec3 vFinishWorld; varying vec2 vFinishUv;\n" + shader.vertexShader.replace(
      "#include <project_vertex>", "#include <project_vertex>\n" + worldPosition + "\nvFinishUv = uv;");
    shader.fragmentShader = "varying vec3 vFinishWorld; varying vec2 vFinishUv;\n" + noise + shader.fragmentShader.replace(
      "#include <normal_fragment_maps>", `#include <normal_fragment_maps>
      vec3 dx = dFdx(vFinishWorld), dy = dFdy(vFinishWorld);
      float footprint = max(length(dx), length(dy));
      vec3 surfaceNormal = normalize(cross(dx, dy));
      vec3 weights = abs(surfaceNormal);
      weights /= max(dot(weights, vec3(1.0)), .001);
      vec3 p = vFinishWorld;
      vec2 uvFinish = vFinishUv;
      float breakup = finishNoise(p.xz * 9.0 + p.y * vec2(2.3, 1.7));
      float deposits = finishNoise(vec2(p.x + p.z * .73, p.y * .32) * 24.0);
      float micro = ${brushed
        ? "finishNoise(uvFinish * vec2(15.0, 380.0)) * .76 + finishNoise(uvFinish * vec2(29.0, 690.0)) * .24"
        : `dot(weights, vec3(finishNoise(p.yz * 188.0), finishNoise(p.xz * 188.0), finishNoise(p.xy * 188.0)))
           ${finish === "cast" || finish === "castPaint" ? "- .43 * smoothstep(.67, .93, finishNoise(p.xz * 275.0 + p.y * 170.0))" : ""}`};
      float detail = 1.0 - smoothstep(.001, .008, footprint);
      float curvature = length(dFdx(nonPerturbedNormal)) + length(dFdy(nonPerturbedNormal));
      float edge = smoothstep(24.0, 90.0, curvature / max(length(dx) + length(dy), .0001));
      vec2 border = min(uvFinish, 1.0 - uvFinish);
      float lip = (1.0 - smoothstep(.025, .16, border.y));
      float cavity = max(${joint ? "lip * .89" : "0.0"}, (1.0 - smoothstep(.03, .62, p.y)) * .72);
      float dust = cavity * smoothstep(.23, .84, deposits) * .47
        + ${finish === "grille" ? ".25 * smoothstep(.25, .85, deposits)" : "0.0"};
      float soot = ${finish === "sootedPaint"
        ? ".29 * smoothstep(.42, .82, finishNoise(vec2(p.x + p.z * .6, p.y * .06) * 18.0)) * (.44 + deposits * .56)"
        : "0.0"};
      dust = max(dust, soot);
      float rust = cavity * smoothstep(.58, .84, breakup + .24 * deposits) * ${joint ? ".77" : ".29"};
      float oil = ${joint ? ".58 * lip * smoothstep(.47, .87, deposits)" : "0.0"};
      float wear = ${painted ? ".68 * edge * smoothstep(.50, .81, deposits)" : "0.0"};
      diffuseColor.rgb *= (.91 + .17 * breakup) * (1.0 + (micro - .5) * .19 * detail);
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.23, .26, .27), wear);
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.067, .062, .051), dust);
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.118, .047, .024), rust);
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.026, .019, .011), oil);
      roughnessFactor += (micro - .5) * detail * .18 + (breakup - .5) * .12;
      roughnessFactor = mix(mix(roughnessFactor, .92, max(dust, rust)), .17, oil);
      metalnessFactor = mix(mix(metalnessFactor, .96, wear), 0.0, max(max(dust, rust), oil));
      vec3 viewDx = dFdx(-vViewPosition), viewDy = dFdy(-vViewPosition);
      vec3 tangentX = cross(viewDy, normal), tangentY = cross(normal, viewDx);
      float determinant = dot(viewDx, tangentX);
      float height = (micro + rust * .65) * ${relief};
      vec3 gradient = dFdx(height) * tangentX + dFdy(height) * tangentY;
      normal = normalize(max(abs(determinant), 1e-10) * normal - sign(determinant) * detail * gradient);
      `).replace("#include <aomap_fragment>", `#include <aomap_fragment>
      reflectedLight.indirectDiffuse *= 1.0 - cavity * .20 - dust * .14;
      reflectedLight.indirectSpecular *= 1.0 - dust * .28;`);
  };
  material.needsUpdate = true;
  return material;
}

function floorRegion({ x1, x2, z1, z2 }: FloorArea) {
  const vector = (x: number, z: number) => `vec2(${x.toFixed(4)}, ${z.toFixed(4)})`;
  return `finishRect(p, ${vector((x1 + x2) / 2, (z1 + z2) / 2)}, ${vector((x2 - x1) / 2, (z2 - z1) / 2)})`;
}

export function applyFoundryFloorFinish(material: T.MeshStandardMaterial) {
  const foundation = floorRegion(stationFoundation);
  const rim = .075;
  const boundary = floorRegion({
    x1: stationFoundation.x1 - rim, x2: stationFoundation.x2 + rim,
    z1: stationFoundation.z1 - rim, z2: stationFoundation.z2 + rim,
  });
  material.customProgramCacheKey = () => "foundry-floor-finish";
  material.onBeforeCompile = shader => {
    shader.vertexShader = "varying vec3 vFinishWorld;\n" + shader.vertexShader.replace(
      "#include <project_vertex>", "#include <project_vertex>\n" + worldPosition);
    shader.fragmentShader = "varying vec3 vFinishWorld;\n" + noise + `
      float finishRect(vec2 p, vec2 center, vec2 halfSize) {
        vec2 q = abs(p - center) - halfSize;
        float d = max(q.x, q.y);
        return 1.0 - smoothstep(-.008, max(.009, fwidth(d)), d);
      }
      float finishStain(vec2 p, vec2 center, vec2 size, float breakup) {
        return 1.0 - smoothstep(.27, .98, length((p - center) / size) + (breakup - .5) * .45);
      }
      ` + shader.fragmentShader.replace("#include <map_fragment>", `#include <map_fragment>
      vec2 p = vFinishWorld.xz;
      float grain = finishNoise(p * 76.0);
      float macro = finishNoise(p * .47) * .64 + finishNoise(p * 2.3) * .36;
      float abrasion = finishNoise(p * vec2(6.0, 61.0));
      float footprint = max(length(dFdx(p)), length(dFdy(p)));
      float fineWear = (abrasion - .5) * (1.0 - smoothstep(.012, .043, footprint));
      float paintWear = smoothstep(.52, .78, finishNoise(p * vec2(3.1, 17.0)) * .77 + .11 + fineWear * .33);
      float walkway = ${floorRegion(walkways.main)};
      float cabinet = ${floorRegion(maintenanceClearances.cabinetWork)};
      float boundary = max(0.0, ${boundary} - ${foundation});
      float walkwayLines = walkway * smoothstep(.91, .946, abs(p.y - ${((walkways.main.z1 + walkways.main.z2) / 2).toFixed(3)}));
      float paint = max(boundary, walkwayLines) * (1.0 - .85 * paintWear);
      float stripes = smoothstep(.45, .55, fract((p.x + p.y) * 3.0));
      float hazard = boundary * smoothstep(2.58, 2.68, p.x) * stripes;
      float epoxy = max(walkway, cabinet) * (1.0 - .68 * paintWear);
      float drainGrime = finishStain(p, vec2(-.62, 2.72), vec2(1.24, .27), macro);
      float oil = max(.96 * finishStain(p, vec2(-.76, 1.83), vec2(.49, .31), grain),
        .58 * finishStain(p, vec2(${plant.cooler[0].toFixed(3)}, 1.79), vec2(.32, .22), grain));
      oil = max(oil, .58 * finishStain(p, vec2(-.27, 1.99), vec2(.12, .095), grain));
      oil = max(oil, .52 * finishStain(p, vec2(-.04, 2.08), vec2(.042, .032), grain));
      float tireOffset = .15 * sin(p.x * .57);
      float track = 1.0 - smoothstep(.011, .09, abs(abs(p.y - 5.65 - tireOffset) - .49));
      track *= .44 * smoothstep(.27, .72, finishNoise(p * vec2(2.6, 16.0)));
      float scuff = finishStain(p, vec2(${plant.cabinet[0].toFixed(3)}, -.56), vec2(.63, .34), macro) * abrasion;
      float concreteTone = dot(diffuseColor.rgb, vec3(.2126, .7152, .0722));
      vec3 concrete = mix(vec3(.17, .178, .18), vec3(concreteTone), .48);
      concrete *= .83 + macro * .31 + grain * .09;
      diffuseColor.rgb = mix(concrete, vec3(.070, .128, .096) * (.83 + macro * .26), epoxy);
      diffuseColor.rgb = mix(diffuseColor.rgb, mix(vec3(.42, .30, .061), vec3(.043, .043, .038), hazard), paint * .89);
      diffuseColor.rgb *= 1.0 - .52 * track - .25 * drainGrime - .13 * scuff;
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.031, .026, .020), oil);
      `).replace("#include <roughnessmap_fragment>", `#include <roughnessmap_fragment>
      roughnessFactor = mix(clamp(roughnessFactor, .73, .91), .64, max(epoxy, paint));
      roughnessFactor = mix(roughnessFactor, .15, oil);`);
  };
}
