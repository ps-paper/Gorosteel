import * as T from "three";
import { addIndustrialMesh, batchIndustrialDetails, industrialBox, industrialBoxes, industrialNoise, industrialPlate, industrialRods, industrialSurface, industrialTube } from "./industrial-geometry";
import { industrialFinish } from "./industrial-finishes";
import type { IndustrialBox, IndustrialRod } from "./industrial-geometry";
import { casterBed, createCasterProcess } from "./caster-process";

import { productionConfig as config, productionFrame, productionTelemetry, slabTravel } from "./production-cycle";

/**
 * 슬래브 형상: 분할된 박스의 정점을 결정적 노이즈로 미세 변형한다.
 * - 하면(롤 접촉면)은 평평하게 유지해 롤 위에 정확히 얹힌다.
 * - 길이 방향 모서리는 약 12mm 라운드(마모·벌징)로 깎고, 상면은 ±3mm 요철을 준다.
 * - 재질 그룹(0,1 = 절단면, 2~5 = 주편 표면)은 BoxGeometry 순서를 그대로 유지한다.
 */
export function createSlabGeometry(length: number, thickness: number, width: number) {
  const geometry = new T.BoxGeometry(length, thickness, width, 36, 3, 12);
  const position = geometry.getAttribute("position");
  const halfT = thickness / 2;
  const halfW = width / 2;
  const chamfer = .012;
  for (let i = 0; i < position.count; i++) {
    const x = position.getX(i);
    let y = position.getY(i);
    let zz = position.getZ(i);
    const bottom = y <= -halfT + 1e-6;
    const sideDepth = halfW - Math.abs(zz);
    const topDepth = halfT - y;
    if (!bottom && sideDepth < chamfer && topDepth < chamfer) {
      const pull = (chamfer - Math.max(sideDepth, topDepth)) * .7;
      y -= pull;
      zz -= Math.sign(zz) * pull;
    }
    if (y >= halfT - 1e-6 && Math.abs(zz) < halfW - chamfer) {
      y += (industrialNoise(x / length + .5, zz / width + .5, 23, 5) - .5) * .006;
    }
    if (!bottom && Math.abs(Math.abs(zz) - halfW) < 1e-6) {
      zz += Math.sign(zz) * (industrialNoise(x / length + .5, y / thickness + .5, 31, 9) - .5) * .004;
    }
    position.setXYZ(i, x, y, zz);
  }
  geometry.computeVertexNormals();
  return geometry;
}

export function createCastingLine(line: T.Group) {
  const frame = industrialFinish(0x314655, "sootedPaint");
  const cast = industrialFinish(0x393d3d, "cast");
  const steel = industrialFinish(0x808889, "brushed");
  const shaft = industrialSurface(0x555c60, .40, .71);
  const oxide = industrialSurface(0x664c3e, .76, .33);
  const safety = industrialSurface(0xb18f38, .53, .13);
  const {z, rollY: y, radius, cutterX, exitX} = casterBed;
  const beams: IndustrialBox[] = [];
  const bearings: IndustrialBox[] = [];
  const bolts: IndustrialRod[] = [];
  const rolls: IndustrialRod[] = [];
  const axles: IndustrialRod[] = [];


  for (let i = 0; i < 36; i++) {
    const inSegment = i < 6;
    const x = inSegment ? -8.80 + i * .69 : -4.66 + (i - 6) * .87;
    const levels = inSegment ? [y, y + .68] : [y];

    for (const level of levels) {
      rolls.push({ from: [x, level, z - 1.04], to: [x, level, z + 1.04], radius });
      axles.push({ from: [x, level, z - 1.51], to: [x, level, z + 1.51], radius: .097 });
      for (const side of [-1, 1]) {
        const end = z + side * 1.25;
        bearings.push({ at: [x, level - .072, end], size: [.40, .31, .34] });
        for (const offset of [-.14, .14]) bolts.push({
          from: [x + offset, level + .075, end], to: [x + offset, level + .123, end], radius: .025,
        });
      }
    }
    if (i % 2 === 0) {
      for (const side of [-1, 1]) {
        beams.push({ at: [x, .67, z + side * 1.35], size: [.19, 1.49, .39] });
        beams.push({ at: [x, .02, z + side * 1.35], size: [.47, .19, .57] });
      }
      beams.push({ at: [x, .44, z], size: [.17, .23, 2.90] });
    }
    if (!inSegment && i % 3 === 0) {
      industrialBox(line, cast, [x, y - .11, z - 1.58], [.42, .43, .38], .047, "롤러 감속기");
      const motor = addIndustrialMesh(line, new T.CylinderGeometry(.151, .151, .32, 20), frame, [x, y - .11, z - 1.9], "개별 롤러 구동 모터");
      motor.rotation.x = Math.PI / 2;
      industrialBoxes(line, frame, Array.from({ length: 10 }, (_, rib) => {
        const angle = rib * Math.PI / 5;
        return { at: [x + Math.cos(angle) * .154, y - .11 + Math.sin(angle) * .154, z - 1.9], size: [.019, .019, .28] };
      }), "모터 방열핀");
    }
  }
  for (const side of [-1, 1]) {
    beams.push({ at: [5.9, 1.35, z + side * 1.25], size: [30.4, .42, .34] });
    beams.push({ at: [-7.06, 2.62, z + side * 1.28], size: [4.52, .32, .41] });
    const rail = side * 1.42 + z;
    for (const x of [-8.48, -5.74]) {
      industrialBox(line, frame, [x, 2.43, rail], [.33, 2.30, .38], .035, "세그먼트 측면 타이 프레임");
      addIndustrialMesh(line, new T.CylinderGeometry(.18, .18, .71, 24), cast, [x + .34, 2.31, rail + side * .24], "롤 간격 조정 실린더");
      addIndustrialMesh(line, new T.CylinderGeometry(.085, .085, .43, 22), steel, [x + .34, 2.84, rail + side * .24], "절삭 실린더 로드");
      for (const level of [1.91, 3.05]) industrialBox(line, steel, [x + .34, level, rail + side * .24], [.24, .13, .30], .018, "실린더 클레비스");
      for (const [portY, headerY] of [[2.43, 2.15], [2.12, 1.82]]) {
        industrialTube(line, cast, [[x + .34, portY, rail + side * .41], [x + .25, portY, rail + side * .57],
          [x + .08, headerY + .08, rail + side * .59], [x, headerY, rail + side * .50]], .024, "실린더 가요 호스");
      }
    }
    industrialRods(line, steel, [2.15, 1.82].map(level => ({
      from: [-8.86, level, rail + side * .50], to: [-5.50, level, rail + side * .50], radius: .034,
    })), "실린더 공급·복귀 헤더");
  }
  industrialBox(line, cast, [-6.02, 2.026, -6.58], [.39, .51, .27], .024, "세그먼트 공급·복귀 연결 블록");
  for (const [level, x, portY] of [[2.15, -6.14, 2.20], [1.82, -5.88, 1.88]]) {
    industrialTube(line, steel, [[x, portY, -6.68], [x, level, -6.49], [x - .37, level, -6.48]], .037, "헤더 분기 연결");
    industrialTube(line, steel, [[-8.87, level, -6.48], [-9.18, level, -6.62], [-9.29, level - .89, -6.75],
      [-9.29, level - .89, -10.07], [-9.16, level, -10.31], [-8.86, level, -10.32]], .035, "반대편 실린더 헤더 연결");
  }
  industrialBoxes(line, frame, [-1.52, 1.52].map(offset => ({
    at: [-7.06, 3.49, z + offset], size: [4.46, .33, .36],
  })), "세그먼트 상부 세로 거더");
  for (const x of [-8.86, -7.62, -6.40, -5.10]) {
    industrialBox(line, frame, [x, 3.47, z], [.27, .28, 3.12], .024, "상부 점검 프레임 가로보");
    industrialBox(line, cast, [x, 3.66, z + 1.52], [.35, .082, .42], .013, "가로보 체결판");
    for (const offset of [-.115, .115]) bolts.push({
      from: [x + offset, 3.694, z + 1.52], to: [x + offset, 3.748, z + 1.52], radius: .039,
    });
  }
  for (const x of [-8.48, -5.74]) beams.push({ at: [x, 3.27, z], size: [.31, .28, 3.45] });
  industrialBoxes(line, frame, beams, "세그먼트 상하 프레임 및 이송 거더");
  industrialBoxes(line, cast, bearings, "베어링 하우징");
  industrialRods(line, steel, bolts, "육각 베어링 체결 볼트", 6);
  const rollerBodies = industrialRods(line, steel, rolls, "상·하 가이드 롤 및 이송 롤", 22);
  rollerBodies.instanceMatrix.setUsage(T.DynamicDrawUsage);
  industrialRods(line, shaft, axles, "롤러 축", 12);
  industrialTube(line, steel, [[-9.3, 3.09, -9.88], [-8.9, 3.08, -9.92], [-4.86, 3.08, -9.92], [-4.63, 2.74, -9.91]], .067, "세그먼트 냉각수 헤더");
  industrialRods(line, steel, [-8.63, -7.64, -6.65, -5.66].map(x => ({
    from: [x, 3.08, -9.92], to: [x, 2.53, -9.53], radius: .026,
  })), "세그먼트 냉각수 분기");
  industrialPlate(line, [-7.03, 3.52, -6.696], .92, .21, ["CCM-SEG-01", "ROLL GAP / WATER COOLING"]);
  industrialBoxes(line, safety, [-4, 1.4, 7].map(x => ({
    at: [x, 1.35, -6.63], size: [2.25, .13, .063],
  })), "이송 롤 측면 보호대");

  const width = 256;
  const height = 96;
  const emission = new Uint8Array(width * height * 4);
  const scale = new Uint8Array(width * height * 4);
  const albedo = new Uint8Array(width * height * 4);
  let seed = 173303;
  for (let v = 0; v < height; v++) for (let u = 0; u < width; u++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const noise = (seed >>> 24) / 255;
    // 모서리는 복사·접촉 냉각으로 더 빨리 식는다(가장자리 30px에서 온도 저하).
    const edge = Math.min(u / 30, (width - 1 - u) / 30, v / 22, (height - 1 - v) / 22, 1);
    const flake = industrialNoise(u / width, v / height, 29, 12) * 1.5
      + industrialNoise(u / width, v / height, 62, 47) * .5 - 1;
    // 산화 스케일의 균열망: 저주파 노이즈의 0 근처 능선을 따라 고온 금속이 드러난다.
    const ridge = 1 - Math.abs(industrialNoise(u / width, v / height, 17, 83) * 2 - 1);
    const crack = T.MathUtils.smoothstep(ridge, .86, .97) * (.55 + .45 * industrialNoise(u / width, v / height, 90, 7));
    const crust = T.MathUtils.smoothstep(flake, -.25, .3);
    // 바탕은 어두운 산화 스케일(낮은 발광), 균열 사이로만 고온 금속이 드러난다.
    const core = .05 + edge * .13 - crust * .07 - noise * .03;
    const heat = T.MathUtils.clamp(core + crack * (.55 + edge * .3), .02, .92);
    const offset = (v * width + u) * 4;
    emission.set([heat * 255, heat * heat * 140, heat ** 3 * 38, 255], offset);
    const soot = 1 - crust * .45;
    albedo.set([(38 + heat * 70) * soot + 14, (32 + heat * 34) * soot + 10, (30 + heat * 22) * soot + 9, 255], offset);
    const rough = 150 + noise * 60 + crust * 40 - crack * 70;
    scale.set([rough, rough, rough, 255], offset);
  }
  function surfaceMap(data: Uint8Array) {
    const texture = new T.DataTexture(data, width, height);
    texture.magFilter = T.LinearFilter;
    texture.minFilter = T.LinearMipmapLinearFilter;
    texture.generateMipmaps = true;
    texture.needsUpdate = true;
    return texture;
  }
  const hotMaterial = oxide.clone();
  hotMaterial.color.set(0xc4a794);
  hotMaterial.map = surfaceMap(albedo);
  hotMaterial.map.colorSpace = T.SRGBColorSpace;
  hotMaterial.emissive.set(0xffb572);
  hotMaterial.emissiveMap = surfaceMap(emission);
  hotMaterial.emissiveMap.colorSpace = T.SRGBColorSpace;
  hotMaterial.emissiveIntensity = .92;
  hotMaterial.bumpMap = surfaceMap(scale);
  hotMaterial.bumpScale = .018;
  hotMaterial.roughnessMap = hotMaterial.bumpMap;
  batchIndustrialDetails(line);
  const { targetSlabLength, slabWidth, slabThickness } = config;
  const passY = y + radius + slabThickness / 2;
  const slabGeometry = createSlabGeometry(targetSlabLength, slabThickness, slabWidth);
  const cutData = new Uint8Array(width * height * 4);
  for (let row = 0; row < height; row++) for (let column = 0; column < width; column++) {
    const striation = industrialNoise(column / width, row / height * .08, 74, 51);
    const heat = (.52 + .45 * striation) * T.MathUtils.lerp(.57, 1, row / height);
    cutData.set([255 * heat, 155 * heat, 69 * heat, 255], (row * width + column) * 4);
  }
  const cutMap = surfaceMap(cutData);
  cutMap.colorSpace = T.SRGBColorSpace;
  const cutMaterial = new T.MeshStandardMaterial({
    color: 0x742d19, metalness: .32, roughness: .86, bumpMap: cutMap, bumpScale: .008,
    emissive: 0xffb46c, emissiveMap: cutMap, emissiveIntensity: 2,
  });
  const cycleTime = (targetSlabLength + config.kerfWidth) / config.castingSpeed;
  const slabCount = Math.ceil((exitX - cutterX) / (config.castingSpeed * cycleTime)) + 1;
  const slabs = Array.from({ length: slabCount }, () => {
    const exterior = hotMaterial.clone();
    const end = cutMaterial.clone();
    const mesh = new T.Mesh(slabGeometry, [end, end, exterior, exterior, exterior, exterior]);
    mesh.name = "분리 슬래브";
    mesh.position.set(0, passY, z);
    mesh.receiveShadow = true;
    mesh.visible = false;
    line.add(mesh);
    return { mesh, exterior, end };
  });
  const process = createCasterProcess(line, hotMaterial);

  const marks = industrialBoxes(line, shaft, rolls.map(({ from: [x, level] }) => ({
    at: [x, level + radius, z], size: [.06, .006, 1.96],
  })), "롤러 회전 마모 띠");
  const rollerPose = new T.Object3D();
  const rollerAxis = new T.Quaternion().setFromAxisAngle(new T.Vector3(1, 0, 0), Math.PI / 2);
  const spinAxis = new T.Vector3(0, 0, 1);
  const spin = new T.Quaternion();
  const clip = new T.Sphere(new T.Vector3(3.6, 3.3, z), 19);
  const dynamicMarks = marks.instanceMatrix.setUsage(T.DynamicDrawUsage);
  let seconds = 0;
  let renderedSeconds = 0;
  // 롤러별 누적 회전각. 각 롤러는 그 위에 얹힌 물체(연속주편 또는 분리 슬래브)의 선속도로 구동된다.
  const rollAngles = new Float64Array(rolls.length);
  const contacts: { from: number; to: number; speed: number }[] = slabs.map(() => ({ from: 0, to: 0, speed: 0 }));
  let last: number | undefined;
  let runId: string | undefined;
  let atStart = false;

  function render(detail: "low" | "standard" | "high") {
    const frame = productionFrame(seconds);
    process.update(seconds, frame, detail);
    for (const [index, { mesh, exterior, end }] of slabs.entries()) {
      const age = Math.max(0, seconds - frame.releaseAt + index * cycleTime);
      const rear = cutterX + frame.releaseTravel + config.kerfWidth + slabTravel(age);
      mesh.visible = index < frame.cutSlabCount && rear < exitX;
      contacts[index].speed = 0;
      if (!mesh.visible) continue;
      contacts[index].from = rear;
      contacts[index].to = rear + targetSlabLength;
      contacts[index].speed = (slabTravel(age + .001) - slabTravel(age)) / .001;
      mesh.position.x = rear + targetSlabLength / 2;
      const cooling = Math.exp(-age * config.coolingRate);
      exterior.emissiveIntensity = .36 + .58 * cooling;
      exterior.emissive.setRGB(1, .21 + .31 * cooling, .07 + .24 * cooling, T.SRGBColorSpace);
      end.emissiveIntensity = .52 + 1.68 * cooling;
    }
    const dt = Math.max(0, seconds - renderedSeconds);
    renderedSeconds = seconds;
    const strandEnd = cutterX + frame.front;
    for (const [index, { from: [x, level] }] of rolls.entries()) {
      const topRoll = level > y;
      // 접촉 물체의 속도: 연속주편 아래 → 주조 속도, 분리 슬래브 아래 → 그 슬래브 속도,
      // 빈 롤 → 후단 테이블 기준 속도(주조 구간은 주조 속도).
      let speed: number = x <= strandEnd + radius ? config.castingSpeed : config.dischargeSpeed;
      for (const contact of contacts) if (contact.speed && x >= contact.from - radius && x <= contact.to + radius) speed = contact.speed;
      rollAngles[index] += speed * dt / radius;
      const angle = rollAngles[index] * (topRoll ? -1 : 1);
      rollerPose.position.set(x, level, z);
      rollerPose.quaternion.copy(spin.setFromAxisAngle(spinAxis, -angle)).multiply(rollerAxis);
      rollerPose.scale.set(radius, 2.08, radius);
      rollerPose.updateMatrix();
      rollerBodies.setMatrixAt(index, rollerPose.matrix);
      rollerPose.position.set(x + Math.sin(angle) * radius, level + Math.cos(angle) * radius, z);
      rollerPose.rotation.set(0, 0, -angle);
      rollerPose.scale.set(.06, .006, 1.96);
      rollerPose.updateMatrix();
      marks.setMatrixAt(index, rollerPose.matrix);
    }
    rollerBodies.instanceMatrix.needsUpdate = true;
    dynamicMarks.needsUpdate = true;
  }
  render("low");

  return {
    clip,
    /** 슬래브 하면이 롤 상단에 접하는 높이 (검증용) */
    passY,
    telemetry: () => productionTelemetry(seconds),
    setMistVisible: process.setMistVisible,
    pause() { last = undefined; },
    syncRun(nextRunId: string | undefined, rewound: boolean) {
      if (nextRunId !== runId || (rewound && !atStart)) {
        seconds = 0;
        renderedSeconds = 0;
        rollAngles.fill(0);
        last = undefined;
        process.reset();
        render("low");
      }
      runId = nextRunId;
      atStart = rewound;
    },
    animate(now: number, detail: "low" | "standard" | "high") {
      if (last === undefined) {
        last = now;
        render(detail);
        return;
      }
      const elapsed = now - last;
      if (elapsed < (detail === "low" ? 80 : 32)) return;
      last = now;
      seconds += Math.min(elapsed, 120) / 1000 * config.timeScale;
      render(detail);
    },
  };
}
