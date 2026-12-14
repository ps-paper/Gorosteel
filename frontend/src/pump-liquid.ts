import * as T from "three";
import { pumpClearances } from "./pump-model";
import type { LeakMode } from "./pump-model";

const { pitch, tip, wall, gearFace, plateFace, portZ } = pumpClearances;
const radius = (tip + wall) / 2;
const speed = 0.82;
export const pumpSpeed = speed;
const sceneSeconds = 12;
export const leakProfiles = [
  { width: 0, tail: 0, opacity: 0, continuity: 0, spacing: 0.105, deposit: 0, depositLimit: 0, color: "#57e8ff" },
  { width: 0.14, tail: 0.33, opacity: 1, continuity: 0.43, spacing: 0.061 / 3, deposit: 0.9, depositLimit: 0.44, color: "#ffcf48" },
  { width: 0.49, tail: 2.3, opacity: 1, continuity: 1, spacing: 0.042 / 3, deposit: 3.4, depositLimit: 1, color: "#ff525a" },
] as const;
export type LeakPlayback = LeakMode | "sequence";

export function leakScene(time: number, playback: LeakPlayback) {
  const scene = Math.floor(time / sceneSeconds);
  const local = time % sceneSeconds;
  const mode = playback === "sequence" ? (scene % 2 === 0 ? "tip" : "side") : playback;
  const front = (local - 0.9) / (mode === "tip" ? 6.5 : 7.0);
  const stage = front < 0 ? "pressure" : front < 1 ? "travel" : local < 10.8 ? "merge" : "rest";
  const passes = playback === "sequence" ? Math.floor(scene / 2) : scene;
  return { mode, front, stage, local, passes, closeup: local >= 0.35 } as const;
}

type Route = (phase: number, point: T.Vector3) => void;
const around = (side: number, angle: number, r: number, z: number, point: T.Vector3) =>
  point.set(side * (pitch - r * Math.cos(angle)), r * Math.sin(angle), z);

export function leakageRoute(mode: LeakMode, side: number): Route {
  return (phase, point) => {
    if (mode === "tip") {
      if (phase < 0.88) {
        around(side, Math.PI * (1.5 - phase / 0.88), radius, 0.045, point);
      } else {
        const merge = (phase - 0.88) / 0.12;
        point.set(side * T.MathUtils.lerp(pitch, 0.47, merge), radius, T.MathUtils.lerp(0.045, -0.07, merge));
      }
    } else {
      const gap = (gearFace + plateFace) / 2;
      if (phase < 0.83) {
        const travel = phase / 0.83;
        point.set(side * (pitch + 0.17 + 0.18 * Math.sin(Math.PI * travel)),
          T.MathUtils.lerp(-0.65, 0.65, travel), gap);
      } else if (phase < 0.91) {
        const exit = (phase - 0.83) / 0.08;
        point.set(side * T.MathUtils.lerp(pitch + 0.17, pitch + 0.02, exit),
          T.MathUtils.lerp(0.65, radius, exit), gap);
      } else {
        const merge = (phase - 0.91) / 0.09;
        point.set(side * T.MathUtils.lerp(pitch + 0.02, pitch, merge), radius, T.MathUtils.lerp(gap, -0.07, merge));
      }
    }
  };
}

export function normalPumpFlow(phase: number, side: number, point: T.Vector3) {
  const arcStart = 0.15;
  const arcEnd = 0.85;
  if (phase < arcStart || phase > arcEnd) {
    const inlet = phase < arcStart;
    const blend = inlet ? phase / arcStart : (1 - phase) / (1 - arcEnd);
    point.set(side * pitch * blend, (inlet ? 1 : -1) * T.MathUtils.lerp(0.88, radius, blend),
      T.MathUtils.lerp(portZ, 0.12, blend));
    return;
  }
  const angle = Math.PI * (0.5 + (phase - arcStart) / (arcEnd - arcStart));
  around(side, angle, radius, 0.12, point);
}

export function createNormalPumpFlow() {
  const geometry = new T.SphereGeometry(1, 8, 6);
  const material = new T.MeshBasicMaterial({ color: "#57e8ff", toneMapped: false });
  const dots = new T.InstancedMesh(geometry, material, 32);
  dots.frustumCulled = false;
  dots.instanceMatrix.setUsage(T.DynamicDrawUsage);
  const particle = new T.Object3D();
  return {
    dots,
    update(time: number) {
      for (let index = 0; index < dots.count; index++) {
        const phase = (time * 0.58 + (index % 16) / 16) % 1;
        normalPumpFlow(phase, index < 16 ? -1 : 1, particle.position);
        const fade = Math.min(1, phase * 16, (1 - phase) * 16);
        particle.scale.setScalar((index % 4 === 0 ? 0.032 : 0.020) * fade);
        particle.updateMatrix();
        dots.setMatrixAt(index, particle.matrix);
      }
      dots.instanceMatrix.needsUpdate = true;
    },
  };
}

function filmGeometry(route: Route, axis: T.Vector3 | Route, width: number, start = 0, end = 1) {
  const rows = 80;
  const columns = 6;
  const positions: number[] = [];
  const uvs: number[] = [];
  const faces: number[] = [];
  const center = new T.Vector3();
  const transverse = new T.Vector3();
  for (let row = 0; row <= rows; row++) {
    const phase = row / rows;
    route(phase, center);
    if (typeof axis === "function") axis(phase, transverse);
    else transverse.copy(axis);
    for (let col = 0; col <= columns; col++) {
      const u = col / columns;
      const offset = (u - 0.5) * width;
      positions.push(center.x + transverse.x * offset, center.y + transverse.y * offset, center.z + transverse.z * offset);
      uvs.push(u, T.MathUtils.lerp(start, end, phase));
      if (row === 0 || col === 0) continue;
      const index = row * (columns + 1) + col;
      faces.push(index - columns - 2, index - columns - 1, index, index - columns - 2, index, index - 1);
    }
  }
  const geometry = new T.BufferGeometry();
  geometry.setAttribute("position", new T.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("uv", new T.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(faces);
  geometry.computeVertexNormals();
  return geometry;
}

function filmMaterial() {
  return new T.ShaderMaterial({
    side: T.DoubleSide, transparent: true, depthWrite: false,
    uniforms: { clock: { value: 0 }, width: { value: 0 }, opacity: { value: 0 },
      spacing: { value: 0.105 }, oilColor: { value: new T.Color() },
      continuity: { value: 0 }, front: { value: 0 }, tail: { value: 0 }, sideFilm: { value: 0 },
      wet: { value: 0 }, passes: { value: 0 }, depositRate: { value: 0 }, depositLimit: { value: 0 } },
    vertexShader: `
      varying vec2 oilUV;
      varying vec3 surfaceNormal;
      varying vec3 toEye;
      void main() {
        oilUV = uv;
        vec4 view = modelViewMatrix * vec4(position, 1.0);
        toEye = -view.xyz;
        surfaceNormal = normalMatrix * normal;
        gl_Position = projectionMatrix * view;
      }
    `,
    fragmentShader: `
      varying vec2 oilUV;
      varying vec3 surfaceNormal;
      varying vec3 toEye;
      uniform float clock;
      uniform float width;
      uniform float opacity;
      uniform float continuity;
      uniform float spacing;
      uniform vec3 oilColor;
      uniform float front;
      uniform float tail;
      uniform float sideFilm;
      uniform float wet;
      uniform float passes;
      uniform float depositRate;
      uniform float depositLimit;
      void main() {
        float phase = oilUV.y * mix(29.0, 19.0, sideFilm) - clock * 8.4;
        float swell = 0.5 + 0.5 * sin(phase + 0.65 * sin(oilUV.x * 7.0 + oilUV.y * 12.0));
        float lag = front - oilUV.y;
        // 역류 파동 반복: 한 장면에 한 번이던 역류가 약 3배 자주 지나가도록 선두 뒤로 파동을 주기적으로 반복한다.
        float wavePeriod = max(0.45, tail + 0.12);
        float waveLag = lag < 0.0 ? lag : mod(lag, wavePeriod);
        float leadingEdge = smoothstep(0.005, 0.085, waveLag);
        float trailingEdge = 1.0 - smoothstep(tail * 0.70, tail, waveLag);
        float recedingFilm = 0.14 * (1.0 - smoothstep(tail, tail + 0.11, waveLag));
        float coverage = leadingEdge * max(trailingEdge, recedingFilm);
        float breaks = smoothstep(0.16, 0.57, swell);
        coverage *= mix(breaks, 0.82 + 0.18 * swell, continuity);
        float particlePhase = (oilUV.y - front) / spacing;
        float particleIndex = floor(particlePhase);
        float across = 0.5 + width * 0.46 * sin(particleIndex * 2.4);
        float acrossRadius = mix(0.035, 0.13, sideFilm) + width * 0.12;
        vec2 offset = vec2((oilUV.x - across) / acrossRadius, (fract(particlePhase) - 0.5) * spacing / min(0.015, spacing * 0.42));
        float particle = 1.0 - smoothstep(0.74, 1.0, length(offset));
        float ribbon = 1.0 - smoothstep(0.10 + width * 0.22, 0.15 + width * 0.40, abs(oilUV.x - 0.5));
        float ends = smoothstep(0.0, 0.028, oilUV.y) * (1.0 - smoothstep(0.985, 1.0, oilUV.y));
        vec3 n = normalize(surfaceNormal);
        vec3 view = normalize(toEye);
        n *= sign(dot(n, view));
        vec3 light = normalize(vec3(-0.45, 0.72, 0.58));
        vec3 halfVec = normalize(light + view);
        float grazing = pow(1.0 - abs(dot(n, view)), 3.0);
        float reflection = pow(max(0.0, dot(n, halfVec)), 24.0);
        vec3 baseOil = vec3(0.38, 0.16, 0.025);
        vec3 color = mix(baseOil, oilColor, 0.58 + 0.22 * particle) + reflection * vec3(0.14);
        float alpha = max(particle * 0.74, ribbon * mix(0.30, 0.74, continuity)) * ends * coverage * opacity;
        if (wet > 0.5) {
          float deposited = depositLimit * (1.0 - exp(-depositRate * (passes + smoothstep(0.02, 0.32, lag))));
          float grain = sin(oilUV.y * 121.0 + sin(oilUV.x * 17.0)) * sin(oilUV.x * 29.0 - oilUV.y * 38.0);
          float spreadWidth = 0.07 + 0.43 * deposited + 0.028 * grain;
          float boundary = abs(oilUV.x - 0.5 + 0.049 * sin(oilUV.y * 47.0));
          float edgeFilm = 1.0 - smoothstep(spreadWidth * 0.52, spreadWidth, boundary);
          float sheen = pow(max(0.0, dot(n, halfVec)), 16.0);
          color = oilColor * (0.55 + 0.32 * grazing) + sheen * vec3(0.16);
          alpha = deposited * edgeFilm * (0.91 + 0.08 * grain);
        }
        gl_FragColor = vec4(color, alpha);
        #include <colorspace_fragment>
      }
    `,
  });
}

export function createPumpLiquid() {
  const group = new T.Group();
  const leak = filmMaterial();
  const wetHousing = filmMaterial();
  const wetWearPlate = filmMaterial();
  wetHousing.uniforms.wet.value = wetWearPlate.uniforms.wet.value = 1;
  const axial = new T.Vector3(0, 0, 1);
  const lateral = new T.Vector3(1, 0, 0);
  const paths = { tip: new T.Group(), side: new T.Group() };
  group.add(paths.tip, paths.side);
  // Follow the exposed driven-gear path, one pass at a time, on either route.
  const streams = {
    tip: new T.Mesh(filmGeometry(leakageRoute("tip", 1), axial, 0.52), leak),
    side: new T.Mesh(filmGeometry(leakageRoute("side", 1), lateral, 0.105), leak),
  };
  const wetWall = new T.Mesh(filmGeometry((phase, point) => {
    around(1, Math.PI * (1.5 - phase), wall - 0.0016, -0.125, point);
  }, axial, 0.45, 0, 0.88), wetHousing);
  // Oil also wets the exposed lip of the lower housing cutaway.
  const lipAngle = (phase: number) => T.MathUtils.lerp(4.61, 3.68, phase);
  const wetLip = new T.Mesh(filmGeometry((phase, point) => {
    around(1, lipAngle(phase), 0.775, 0.5015, point);
  }, (phase, vector) => {
    const angle = lipAngle(phase);
    vector.set(-Math.cos(angle), Math.sin(angle), 0);
  }, 0.068, 0.033, 0.29), wetHousing);
  const wetPlate = new T.Mesh(filmGeometry((phase, point) => {
    point.set(T.MathUtils.lerp(0.78, 1.24, phase), 0.221, 0.411);
  }, axial, 0.064, 0.52, 0.63), wetWearPlate);
  paths.tip.add(wetWall, wetLip, streams.tip);
  paths.side.add(wetPlate, streams.side);
  wetWall.renderOrder = wetLip.renderOrder = wetPlate.renderOrder = 1;
  streams.tip.renderOrder = streams.side.renderOrder = 2;

  function update(time: number, playback: LeakPlayback, grade: number | undefined, housingOffset = 0, plateOffset = 0) {
    const shot = leakScene(time, playback);
    const profile = leakProfiles[grade ?? 0] ?? leakProfiles[0];
    const active = profile.opacity > 0 && shot.front > 0 && shot.local < 10.8;
    const uniforms = leak.uniforms;
    uniforms.clock.value = time;
    uniforms.front.value = shot.front;
    uniforms.width.value = profile.width;
    uniforms.tail.value = profile.tail;
    uniforms.continuity.value = profile.continuity;
    uniforms.spacing.value = profile.spacing;
    uniforms.oilColor.value.set(profile.color);
    uniforms.opacity.value = profile.opacity * (1 - T.MathUtils.smoothstep(shot.local, 9.9, 10.8));
    uniforms.sideFilm.value = shot.mode === "side" ? 1 : 0;
    streams.tip.visible = active && shot.mode === "tip";
    streams.side.visible = active && shot.mode === "side";
    function showDeposit(mode: LeakMode, material: T.ShaderMaterial) {
      const currentPath = shot.mode === mode;
      const passes = currentPath ? shot.passes
        : playback === "sequence" ? shot.passes + (mode === "tip" ? 1 : 0) : 0;
      const front = currentPath ? shot.front : -1;
      material.uniforms.front.value = front;
      material.uniforms.passes.value = passes;
      material.uniforms.depositRate.value = profile.deposit;
      material.uniforms.depositLimit.value = profile.depositLimit;
      material.uniforms.oilColor.value.copy(uniforms.oilColor.value);
      return profile.deposit > 0 && (front > 0.02 || passes > 0);
    }
    wetWall.visible = wetLip.visible = showDeposit("tip", wetHousing);
    wetPlate.visible = showDeposit("side", wetWearPlate);
    // 기어 이끝을 감싸는 유막은 분해 보기에서도 기어에 붙어 있게 하고, 하우징 절단면 유막만 하우징과 함께 이동한다.
    wetWall.position.z = 0;
    wetLip.position.z = housingOffset;
    wetPlate.position.z = plateOffset;
  }

  function dispose() {
    group.traverse(object => { if (object instanceof T.Mesh) object.geometry.dispose(); });
    leak.dispose();
    wetHousing.dispose();
    wetWearPlate.dispose();
  }
  return { group, update, dispose };
}
