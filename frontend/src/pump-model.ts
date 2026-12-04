import * as T from "three";

export const pumpParts = [
  { name: "펌프 하우징", desc: "주조 본체와 앞뒤 덮개가 기어 캐비티를 감싸고 체결 볼트로 결합됩니다." },
  { name: "구동 기어", desc: "구동축의 회전력을 받아 치형 사이에 작동유를 담아 하우징 안쪽 벽을 따라 운반합니다." },
  { name: "종동 기어", desc: "구동 기어와 맞물려 반대 방향으로 회전하며 반대편 캐비티에서 작동유를 운반합니다." },
  { name: "구동축", desc: "전동기에서 전달받은 회전력을 동축으로 연결된 구동 기어에 전달합니다." },
  { name: "측판 / 웨어 플레이트", desc: "기어 측면의 축방향 간극을 제한해 고압측 작동유의 역류를 줄이고 효율을 유지합니다." },
  { name: "부싱 및 베어링", desc: "기어 양쪽에서 회전축을 지지하고 중심 위치를 유지합니다. 이 모델은 저널 부싱 구조를 사용합니다." },
  { name: "씰 및 패킹", desc: "샤프트 씰과 접합부 O-ring은 외부 누유를 막습니다. 내부 누설은 펌프 안에서 고압측 작동유가 저압측으로 돌아가는 현상입니다." },
  { name: "흡입구 / 토출구", desc: "파란색 저압 흡입구로 유입된 작동유는 두 기어 바깥쪽을 따라 붉은색 고압 토출구로 이동합니다." },
] as const;

export type LeakMode = "tip" | "side";
export const pumpClearances = { teeth: 16, pitch: 0.64, tip: 0.72, wall: 0.737,
  gearFace: 0.35, plateFace: 0.374, portZ: -0.12 };
const { teeth, pitch, tip, wall, gearFace, plateFace, portZ } = pumpClearances;
const root = 0.54;
const base = pitch * Math.cos(T.MathUtils.degToRad(20));
const step = 2 * Math.PI / teeth;
const wallAngles = (side: number): [number, number] => side < 0 ? [1.44, 4.84] : [-1.70, 1.70];
const flank = (radius: number) => {
  const angle = Math.acos(base / Math.max(radius, base));
  return Math.tan(angle) - angle;
};
const xy = (radius: number, angle: number, x = 0) =>
  new T.Vector2(x + radius * Math.cos(angle), radius * Math.sin(angle));

function gearProfile() {
  const radii = [root, base, 0.62, 0.65, 0.68, 0.705, tip];
  const inward = [...radii].reverse();
  const points: T.Vector2[] = [];
  for (let i = 0; i < teeth; i++) {
    const center = i * step;
    const halfWidth = (r: number) => step / 4 - 0.004 + flank(pitch) - flank(r);
    for (const r of radii) points.push(xy(r, center - halfWidth(r)));
    points.push(xy(tip, center));
    for (const r of inward) points.push(xy(r, center + halfWidth(r)));
    points.push(xy(root, center + step / 2));
  }
  return new T.Shape(points);
}

function circle(x: number, y: number, radius: number) {
  const path = new T.Path();
  path.absarc(x, y, radius, 0, 2 * Math.PI, true);
  return path;
}

function flange(width: number, height: number, radius: number) {
  const shape = new T.Shape();
  shape.moveTo(-width + radius, -height);
  shape.lineTo(width - radius, -height);
  shape.quadraticCurveTo(width, -height, width, -height + radius);
  shape.lineTo(width, height - radius);
  shape.quadraticCurveTo(width, height, width - radius, height);
  shape.lineTo(-width + radius, height);
  shape.quadraticCurveTo(-width, height, -width, height - radius);
  shape.lineTo(-width, -height + radius);
  shape.quadraticCurveTo(-width, -height, -width + radius, -height);
  return shape;
}

function arcWall(x: number, from: number, to: number, inner: number, outer: number) {
  const points: T.Vector2[] = [];
  for (let i = 0; i <= 36; i++) points.push(xy(outer, T.MathUtils.lerp(from, to, i / 36), x));
  for (let i = 36; i >= 0; i--) points.push(xy(inner, T.MathUtils.lerp(from, to, i / 36), x));
  return new T.Shape(points);
}

export function buildGearPump(parts: readonly T.Group[], cover?: T.Group, coat?: T.MeshStandardMaterial) {
  const [housing, drive, driven, shaft, plates, bushes, seals, ports] = parts;
  const metal = (color: string, roughness: number, metalness = 0.72) => new T.MeshStandardMaterial({ color, roughness, metalness });
  const cast = coat ?? metal("#555d65", 0.56);
  const cut = metal("#a7b2ba", 0.34);
  const steel = metal("#c4ccd1", 0.25, 0.88);
  const machined = metal("#d6dde1", 0.23, 0.91);
  const bronze = metal("#a98555", 0.40);
  const rubber = metal("#252a2d", 0.79, 0.03);
  const suction = metal("#398abd", 0.46);
  const discharge = metal("#ae503e", 0.46);
  function mesh(parent: T.Object3D, geometry: T.BufferGeometry, material: T.MeshStandardMaterial, x: number, y: number, z: number) {
    const object = new T.Mesh(geometry, material);
    object.position.set(x, y, z);
    parent.add(object);
    return object;
  }
  const extrusion = (shape: T.Shape, depth: number, bevel = 0) =>
    new T.ExtrudeGeometry(shape, { depth, bevelEnabled: bevel > 0, bevelSize: bevel, bevelThickness: bevel * 0.75,
      bevelSegments: 2, curveSegments: 24 });
  const ring = (outer: number, inner: number, depth: number) => {
    const shape = new T.Shape();
    shape.absarc(0, 0, outer, 0, Math.PI * 2, false);
    shape.holes.push(circle(0, 0, inner));
    return extrusion(shape, depth);
  };
  function spindle(parent: T.Group, x: number, depth: number, center: number) {
    mesh(parent, new T.CylinderGeometry(0.135, 0.135, depth, 32), steel, x, 0, center).rotation.x = Math.PI / 2;
  }
  const boltHoles = [-1.27, 1.27].flatMap(x => [-0.79, 0.79].map(y => new T.Vector2(x, y)));
  let frontCover: T.Mesh | undefined;
  const endCap = flange(1.49, 1.01, 0.23);
  for (const { x, y } of boltHoles) endCap.holes.push(circle(x, y, 0.075));
  endCap.holes.push(circle(-pitch, 0, 0.23), circle(pitch, 0, 0.23));
  mesh(housing, extrusion(endCap, 0.19), cast, 0, 0, -0.8);
  if (cover) {
    const plate = (front: boolean) => {
      const outline = flange(1.49, 1.01, 0.23);
      for (const { x, y } of boltHoles) outline.holes.push(circle(x, y, 0.091));
      if (front) outline.holes.push(circle(-pitch, 0, 0.235));
      return outline;
    };
    mesh(cover, extrusion(plate(false), 0.19, 0.026), cut, 0, 0, -0.8);
    frontCover = mesh(cover, extrusion(plate(true), 0.16, 0.024), machined, 0, 0, 0.51);
    frontCover.name = "pump-front-cover";
    mesh(frontCover, ring(0.39, 0.247, 0.075), cut, -pitch, 0, 0.16);
    mesh(frontCover, ring(0.328, 0.24, 0.02), machined, -pitch, 0, 0.233);
    for (const sign of [-1, 1]) {
      mesh(cover, extrusion(arcWall(sign * pitch, ...wallAngles(sign), wall, 0.89), 1.09, 0.013), cast, 0, 0, -0.60);
      for (const z of [-0.49, 0.36]) {
        mesh(cover, extrusion(arcWall(sign * pitch, ...wallAngles(sign), 0.88, 0.925), 0.075, 0.008), cut, 0, 0, z);
      }
    }
  }
  for (const sign of [-1, 1]) {
    const [start, end] = wallAngles(sign);
    mesh(housing, extrusion(arcWall(sign * pitch, start, end, wall, 0.88), 0.48), cast, 0, 0, -0.61);
    const exposed = sign < 0 ? [2.55, 3.65] : [start, -0.52];
    mesh(housing, extrusion(arcWall(sign * pitch, exposed[0], exposed[1], wall, 0.88), 0.63), cut, 0, 0, -0.13);
  }
  // Retain part of the front flange around the drive seal.
  const front = flange(0.36, 0.47, 0.17);
  front.holes.push(circle(0, 0, 0.237));
  mesh(housing, extrusion(front, 0.14), cut, -pitch, 0, 0.54);
  const bolt = new T.CylinderGeometry(0.11, 0.11, 0.12, 6);
  const washer = cover ? ring(0.139, 0.084, 0.025) : undefined;
  for (const { x, y } of boltHoles) {
    mesh(housing, bolt, steel, x, y, -0.81).rotation.x = Math.PI / 2;
    if (cover) {
      mesh(cover, bolt, steel, x, y, -0.81).rotation.x = Math.PI / 2;
    }
    if (frontCover && washer) {
      mesh(frontCover, washer, cut, x, y, 0.155);
      mesh(frontCover, bolt, steel, x, y, 0.18).rotation.x = Math.PI / 2;
    }
  }
  const profile = gearProfile();
  profile.holes.push(circle(0, 0, 0.133));
  const gear = new T.ExtrudeGeometry(profile, {
    depth: gearFace * 2 - 0.010, bevelEnabled: true, bevelSize: 0.006,
    bevelOffset: -0.006, bevelThickness: 0.005, bevelSegments: 2, curveSegments: 24,
  });
  drive.position.x = -pitch;
  driven.position.x = pitch;
  mesh(drive, gear, steel, 0, 0, -gearFace + 0.005);
  mesh(driven, gear, steel, 0, 0, -gearFace + 0.005);
  spindle(shaft, -pitch, 2.13, 0.265);
  const journal = mesh(shaft, new T.CylinderGeometry(0.163, 0.163, 0.15, 48), machined, -pitch, 0, 0.78);
  journal.rotation.x = Math.PI / 2;
  spindle(driven, 0, 1.4, -0.11);
  const key = mesh(shaft, new T.BoxGeometry(0.08, 0.057, 0.34), steel, -pitch, 0.13, 1.08);
  const rearPlate = flange(1.35, 0.725, 0.36);
  const frontPlate = flange(1.34, 0.22, 0.15);
  for (const x of [-pitch, pitch]) {
    rearPlate.holes.push(circle(x, 0, 0.205));
    frontPlate.holes.push(circle(x, 0, 0.156));
    mesh(bushes, ring(0.216, 0.138, 0.23), bronze, x, 0, -0.61);
    mesh(bushes, ring(0.216, 0.138, 0.15), bronze, x, 0, 0.425);
  }
  mesh(plates, extrusion(rearPlate, 0.09), bronze, 0, 0, -0.46);
  mesh(plates, extrusion(frontPlate, 0.075), bronze, 0, 0, plateFace);
  if (cover) mesh(cover, extrusion(rearPlate, 0.07), bronze, 0, 0, 0.45);
  mesh(seals, ring(0.235, 0.135, 0.055), rubber, -pitch, 0, 0.639);
  for (const sign of [-1, 1]) {
    mesh(seals, extrusion(arcWall(sign * pitch, ...wallAngles(sign), 0.823, 0.847), 0.025), rubber, 0, 0, -0.612);
    const neck = mesh(ports, ring(0.30, 0.219, 0.10), cut, 0, sign * 0.76, portZ);
    neck.rotation.x = -sign * Math.PI / 2;
    const port = mesh(ports, ring(0.32, 0.219, 0.08), sign > 0 ? suction : discharge, 0, sign * 0.86, portZ);
    port.rotation.x = -sign * Math.PI / 2;
    const machinedLip = mesh(ports, ring(0.307, 0.224, 0.032), machined, 0, sign * 0.94, portZ);
    machinedLip.rotation.x = -sign * Math.PI / 2;
    const rail = new T.BoxGeometry(1.43, 0.10, 0.13);
    for (const z of [portZ - 0.29, portZ + 0.29]) {
      mesh(housing, rail, cast, 0, sign * 0.82, z);
      if (cover) mesh(cover, rail, cast, 0, sign * 0.82, z);
    }
  }
  if (cover) {
    for (const part of [shaft, ports, seals]) {
      const visible = part === seals ? part.children.slice(0, 1) : part.children;
      for (const child of visible) {
        const proxy = child.clone();
        proxy.userData.exteriorProxy = true;
        cover.add(proxy);
      }
    }
  }
  function rotate(angle: number) {
    drive.rotation.z = angle;
    driven.rotation.z = step / 2 - angle;
    key.position.set(-pitch - Math.sin(angle) * 0.13, Math.cos(angle) * 0.13, 1.08);
    key.rotation.z = angle;
  }
  rotate(0);
  return rotate;
}
