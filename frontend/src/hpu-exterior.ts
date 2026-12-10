import * as T from "three";
import { addIndustrialMesh, industrialBox, industrialBoxes, industrialPlate, industrialRods, industrialSurface, industrialTube } from "./industrial-geometry";
import { industrialFinish } from "./industrial-finishes";
import type { IndustrialBox, IndustrialPoint, IndustrialRod } from "./industrial-geometry";

type HpuGroups = Partial<Record<"unitPump" | "unitValve" | "unitAccumulator" | "unitCooler", T.Object3D>>;

export function createHpuExterior(unit: T.Group, existing: HpuGroups) {
  const cleanSteel = industrialFinish(0x9da5a3, "brushed");
  const fasteners = industrialFinish(0x858d8b, "joint");
  const grilleSteel = industrialFinish(0x777f80, "grille");
  const iron = industrialFinish(0x353e43, "castPaint");
  const dark = industrialFinish(0x252f36, "paint");
  const cobalt = industrialFinish(0x244966, "paint");
  const gasket = industrialFinish(0x1e262a, "rubber");
  const brass = industrialFinish(0x958062, "joint");
  const yellow = industrialFinish(0xb18d26, "paint");
  const tubes = industrialFinish(0x6d7c80, "brushed");
  const cable = industrialFinish(0x343839, "rubber");
  const group = (parent: T.Object3D, name: string) => {
    const result = new T.Group();
    result.name = name;
    parent.add(result);
    return result;
  };
  const reservoir = group(unit, "작동유 저장 탱크");
  reservoir.userData.equipmentLabel = "작동유 저장 탱크";
  const drive = group(unit, "전동기 및 커플링");
  drive.userData.componentId = "pump";
  drive.userData.equipmentLabel = "전동기 및 커플링";
  const rack = group(existing.unitAccumulator ?? unit, "ACC-01–04 고정 및 안전 블록");
  const manifold = group(existing.unitValve ?? unit, "매니폴드 장착 및 피팅");
  manifold.userData.equipmentLabel = "제어밸브 매니폴드";
  const cooler = group(existing.unitCooler ?? unit, "냉각기 장착 및 서비스 배관");
  const pump = group(existing.unitPump ?? unit, "유압펌프 플랜지 피팅");
  const routing = group(unit, "상부 배관 및 전선관");

  const cylinder = (parent: T.Object3D, material: T.Material, point: IndustrialPoint, radius: number, length: number,
    name: string, axis: "x" | "y" | "z" = "y", sides = 24) => {
    const mesh = addIndustrialMesh(parent, new T.CylinderGeometry(radius, radius, length, sides), material, point, name);
    if (axis === "x") mesh.rotation.z = Math.PI / 2;
    if (axis === "z") mesh.rotation.x = Math.PI / 2;
    return mesh;
  };
  const bolts: IndustrialRod[] = [];
  const bolt = (x: number, y: number, z: number, height = .033, radius = .032) =>
    bolts.push({ from: [x, y, z], to: [x, y + height, z], radius });
  function fitting(parent: T.Object3D, point: IndustrialPoint, axis: "x" | "y" | "z", radius = .04) {
    cylinder(parent, fasteners, point, radius, radius * 1.65, "압착 피팅", axis);
    cylinder(parent, brass, point, radius * 1.16, radius * .76, "육각 연결 너트", axis, 6);
  }

  // The dimensions and tapping locations are local to the original HYD-01 asset.
  industrialBox(reservoir, cobalt, [0, .873, .19], [3.69, .071, 1.52], .034, "볼트 체결 탱크 덮개");
  industrialBox(reservoir, gasket, [0, .831, .193], [3.66, .014, 1.48], .004, "탱크 덮개 개스킷");
  for (let i = 0; i <= 15; i++) for (const z of [-.495, .888]) bolt(-1.73 + i * .231, .914, z, .026, .022);
  for (const x of [-1.73, 1.73]) for (let i = 0; i < 6; i++) bolt(x, .914, -.36 + i * .199, .026, .022);
  const ribs: IndustrialBox[] = [];
  for (const x of [-1.51, -.98, -.48, .48, 1.00, 1.52]) {
    ribs.push({ at: [x, .416, .887], size: [.047, .46, .053] });
  }
  for (const z of [-.86, .86]) {
    ribs.push({ at: [0, .098, z], size: [3.98, .11, .139] }, { at: [0, .064, z], size: [4.02, .037, .229] });
    for (const x of [-1.83, 1.83]) bolt(x, .094, z + .076, .042, .037);
  }
  for (const x of [-1.52, 0, 1.52]) ribs.push({ at: [x, .1, 0], size: [.18, .095, 1.75] });
  industrialBoxes(reservoir, cobalt, ribs, "탱크 보강 리브와 스키드 강재", true);
  industrialRods(reservoir, iron, [
    { from: [-1.77, .205, .896], to: [1.77, .205, .896], radius: .009 },
    { from: [-1.77, .788, .896], to: [1.77, .788, .896], radius: .008 },
  ], "탱크 철판 용접 이음");
  industrialPlate(reservoir, [0, .51, .916], .78, .225, ["CCM-HPU-01", "CONTINUOUS CASTING"], "#24353d", "#d6dde1");
  industrialBox(reservoir, iron, [-.38, .92, .64], [.41, .045, .29], .035, "청소구 점검 커버");
  for (const x of [-.54, -.22]) for (const z of [.54, .74]) bolt(x, .947, z, .025, .023);
  cylinder(reservoir, fasteners, [1.25, .954, .63], .064, .082, "오일 주입구");
  cylinder(reservoir, dark, [1.25, 1.024, .63], .091, .063, "에어 브리더 캡", "y", 12);
  cylinder(reservoir, cleanSteel, [-1.60, .284, .907], .051, .062, "오일 배출 플러그", "z", 6);
  industrialBox(reservoir, iron, [1.41, .459, .907], [.116, .301, .043], .021, "사이트 게이지 보호 프레임");
  industrialBox(reservoir, industrialSurface(0xc68540, .47, .1), [1.41, .446, .933], [.041, .174, .011], .007, "사이트 게이지 유리창");
  for (const x of [-1.64, 1.64]) {
    const lug = addIndustrialMesh(reservoir, new T.TorusGeometry(.062, .019, 7, 21), cleanSteel,
      [x, .976, .799], "탱크 인양 러그");
    lug.rotation.y = Math.PI / 2;
  }

  const motorX = -1.26;
  const motorY = 1.174;
  const motorZ = .26;
  // The existing motor housing and axial fins remain visible below these service details.
  const fanCover = addIndustrialMesh(drive, new T.CylinderGeometry(.27, .27, .09, 32, 1, true),
    cobalt, [-1.547, motorY, motorZ], "전동기 후면 팬 커버");
  fanCover.rotation.z = Math.PI / 2;
  cylinder(drive, dark, [-1.502, motorY, motorZ], .263, .014, "팬 커버 후면", "x");
  const grille: IndustrialRod[] = [];
  for (let i = -7; i <= 7; i++) {
    const height = i * .029;
    const half = Math.sqrt(.215 ** 2 - height ** 2);
    grille.push({ from: [-1.600, motorY + height, motorZ - half], to: [-1.600, motorY + height, motorZ + half], radius: .0057 });
  }
  industrialRods(drive, grilleSteel, grille, "전동기 팬 보호망");
  const fan = group(drive, "전동기 후면 냉각팬");
  fan.position.set(-1.594, motorY, motorZ);
  cylinder(fan, dark, [0, 0, 0], .048, .025, "팬 허브", "x");
  const blades: IndustrialBox[] = Array.from({ length: 6 }, (_, i) => {
    const angle = i * Math.PI / 3;
    return { at: [.006, .126 * Math.sin(angle), .126 * Math.cos(angle)], size: [.016, .074, .173] };
  });
  const bladeFrame = new T.Object3D();
  const motorFan = industrialBoxes(fan, iron, blades, "전동기 냉각팬 블레이드");
  blades.forEach(({ at, size }, index) => {
    bladeFrame.position.set(...at);
    bladeFrame.rotation.x = -index * Math.PI / 3 + .30;
    bladeFrame.scale.set(...size);
    bladeFrame.updateMatrix();
    motorFan.setMatrixAt(index, bladeFrame.matrix);
  });
  motorFan.instanceMatrix.needsUpdate = true;
  industrialBox(drive, cobalt, [motorX, 1.458, .34], [.33, .15, .24], .023, "전동기 전원 단자함");
  industrialBox(drive, iron, [motorX, 1.538, .34], [.345, .037, .252], .011, "단자함 볼트 체결 커버");
  fitting(drive, [motorX - .172, 1.449, .35], "x", .025);
  industrialTube(routing, cable, [[motorX - .18, 1.449, .35], [-1.60, 1.445, .35], [-1.69, 1.33, .19], [-1.71, 1.08, -.03]], .016, "전동기 전원 보호전선관");
  industrialPlate(drive, [-1.31, 1.22, .545], .28, .105, ["M-01", "MOTOR"]);
  for (const x of [-1.48, -1.08]) for (const z of [.06, .47]) {
    industrialBox(drive, iron, [x, .928, z], [.16, .073, .13], .009, "모터 받침");
    bolt(x, .971, z, .035, .026);
  }
  // 전동기 하우징은 GLB의 공용 베이스 메시에 합쳐져 있어 따로 지정할 수 없다. 보이지 않는 전동기 모양 프록시를 두어
  // 호버 인식과 외곽선 하이라이트가 전동기 전체를 유압펌프로 다루게 한다(화면에는 그려지지 않음).
  const motorProxy = new T.Mesh(
    new T.CylinderGeometry(.272, .272, .66, 32).rotateZ(Math.PI / 2),
    new T.MeshBasicMaterial({ colorWrite: false, depthWrite: false }),
  );
  motorProxy.name = "전동기 하이라이트 영역";
  motorProxy.position.set(-1.27, motorY, motorZ);
  motorProxy.castShadow = motorProxy.receiveShadow = false;
  drive.add(motorProxy);
  const loop = addIndustrialMesh(drive, new T.TorusGeometry(.05, .014, 7, 20), cleanSteel, [-1.04, 1.495, .25], "모터 인양 아이볼트");
  loop.rotation.y = Math.PI / 2;

  // A slotted semicircular guard surrounds the existing coaxial coupling.
  const guardBars: IndustrialRod[] = [];
  for (let i = 0; i < 15; i++) {
    const arc = i * Math.PI / 14;
    const y = 1.169 + Math.sin(arc) * .176;
    const z = .26 + Math.cos(arc) * .176;
    guardBars.push({ from: [-.834, y, z], to: [-.47, y, z], radius: .0084 });
  }
  industrialRods(drive, yellow, guardBars, "타공 커플링 보호 커버");
  for (const x of [-.83, -.65, -.47]) {
    const band = addIndustrialMesh(drive, new T.TorusGeometry(.177, .012, 7, 29, Math.PI), yellow,
      [x, 1.169, .26], "커플링 커버 보강 링");
    band.rotation.y = Math.PI / 2;
  }
  industrialPlate(drive, [-.65, 1.165, .447], .235, .066, ["ROTATING PARTS"], "#b89b35", "#252725");
  fitting(pump, [-.27, 1.173, .536], "z", .056);
  fitting(pump, [-.250, 1.366, .356], "y", .048);
  industrialTube(routing, tubes, [
    [-.27, 1.173, .551], [-.27, 1.157, .649], [-.38, 1.075, .727], [-.60, .977, .726], [-.65, .922, .702],
  ], .035, "펌프 흡입 배관");
  fitting(reservoir, [-.65, .931, .702], "y", .053);
  industrialTube(routing, gasket, [
    [-.250, 1.38, .356], [-.234, 1.53, .356], [-.07, 1.537, .339], [.12, 1.37, .322], [.217, 1.198, .314],
  ], .033, "펌프 토출 고압 호스");
  fitting(manifold, [.217, 1.193, .314], "x", .043);
  industrialBox(manifold, cleanSteel, [.46, .949, .431], [.522, .108, .233], .017, "매니폴드 절삭 장착면");
  industrialPlate(manifold, [.46, .942, .55], .245, .076, ["CV-02", "DIRECTIONAL VALVE"]);
  for (const x of [.29, .58]) {
    const service = cylinder(manifold, brass, [x, .953, .557], .031, .031, "서비스 포트 플러그", "z", 6);
    service.name = "매니폴드 서비스 플러그";
  }
  fitting(manifold, [.704, 1.025, .376], "x", .036);
  // 솔레노이드 전선관은 코일 뒷면 커넥터에서 나와 탱크 덮개의 케이블 글랜드로 내려가 고정된다.
  industrialTube(routing, cable, [[.62, 1.13, .28], [.62, 1.13, .19], [.66, 1.08, .05], [.68, 1.0, -.05], [.68, .93, -.08]], .012, "솔레노이드 전선관");
  // 전선관 시작점: 솔레노이드 코일 뒷면(z .274)의 전선 커넥터에 물린다.
  cylinder(routing, fasteners, [.62, 1.13, .282], .02, .026, "솔레노이드 전선 커넥터", "z", 6);
  cylinder(routing, fasteners, [.68, .925, -.08], .024, .03, "전선관 케이블 글랜드", "y", 6);

  for (const [i, x] of [-1.32, -.63, .059, .75].entries()) {
    const pressureZ = -.58;
    cylinder(rack, cleanSteel, [x, 1.438, pressureZ], .169, .057, "축압기 고정 밴드");
    cylinder(rack, cleanSteel, [x, 1.75, pressureZ], .167, .042, "축압기 상부 보조 밴드");
    cylinder(rack, brass, [x, 2.232, pressureZ], .037, .063, "질소 충전 밸브", "y", 8);
    cylinder(rack, dark, [x, 2.272, pressureZ], .044, .037, "충전부 보호 캡", "y", 12);
    industrialBox(rack, iron, [x, .824, pressureZ], [.239, .126, .183], .014, "축압기 안전 블록");
    cylinder(rack, cleanSteel, [x, .936, pressureZ], .08, .16, "하단 작동유 연결 포트");
    fitting(rack, [x, .824, -.484], "z", .042);
    industrialTube(routing, tubes, [[x, .824, -.478], [x, .825, -.384], [x, .787, -.322], [x, .723, -.315]],
      .024, "축압기 공용 공급관 분기");
    industrialBox(rack, iron, [x, 1.503, -.793], [.16, .147, .20], .008, "축압기 고정 브래킷");
    industrialPlate(rack, [x, 1.828, -.413], .194, .096, [`ACC-0${i + 1}`, "HIGH PRESSURE"]);
  }
  industrialRods(routing, tubes, [{ from: [-1.43, .723, -.315], to: [.84, .723, -.315], radius: .032 }], "축압기 공용 공급 강관");
  industrialTube(routing, tubes, [[.84, .723, -.315], [.854, .723, -.26], [.856, .806, -.164], [.775, .926, .042], [.63, .977, .417]],
    .027, "매니폴드와 축압기 스테이션 연결");

  industrialBox(cooler, iron, [1.16, .837, -.267], [.95, .092, .54], .02, "냉각기 브래킷");
  for (const x of [.755, 1.57]) for (const z of [-.435, -.089]) bolt(x, .889, z, .043, .026);
  industrialBoxes(cooler, grilleSteel, Array.from({ length: 26 }, (_, index) => ({
    at: [1.16, .896 + .019 * index, -.181], size: [.676, .009, .079],
  })), "공랭식 열교환 코어 핀");
  for (const radius of [.12, .17, .22, .27, .315]) {
    addIndustrialMesh(cooler, new T.TorusGeometry(radius, .0047, 6, 39), grilleSteel,
      [1.157, 1.121, -.082], "냉각팬 원형 보호망").castShadow = false;
  }
  industrialRods(cooler, grilleSteel, Array.from({ length: 16 }, (_, index) => {
    const angle = index * Math.PI / 8;
    return {
      from: [1.157 + Math.cos(angle) * .108, 1.121 + Math.sin(angle) * .108, -.080],
      to: [1.157 + Math.cos(angle) * .321, 1.121 + Math.sin(angle) * .321, -.080],
      radius: .0047,
    };
  }), "냉각팬 보호망 지지 철선", 8);
  fitting(cooler, [1.012, 1.206, -.077], "z", .042);
  fitting(cooler, [1.475, .945, -.091], "z", .038);
  industrialPlate(cooler, [1.161, .880, -.072], .283, .077, ["HX-01", "ROTATING FAN"]);
  cylinder(reservoir, iron, [1.502, 1.02, .279], .077, .211, "탱크 복귀 필터 하우징");
  cylinder(reservoir, cleanSteel, [1.502, 1.133, .279], .081, .048, "복귀 필터 헤드");
  fitting(reservoir, [1.53, .912, .279], "y", .046);
  cylinder(reservoir, cleanSteel, [1.672, .924, .58], .032, .074, "탱크 온도 센서 연결부", "y", 8);
  industrialTube(routing, cable, [[1.672, .966, .58], [1.715, 1.02, .560], [1.746, 1.002, .44], [1.72, .986, .288]], .011,
    "온도 센서 케이블");
  for (const [x, y, z] of [[-.55, .998, .73], [.845, .741, -.267]] satisfies IndustrialPoint[]) {
    industrialBox(routing, dark, [x, y - .03, z], [.10, .047, .09], .008, "강관 지지 브래킷");
    const clamp = addIndustrialMesh(routing, new T.TorusGeometry(.040, .008, 6, 20), cleanSteel, [x, y, z], "배관 고정 클램프");
    clamp.rotation.y = Math.PI / 2;
  }
  industrialRods(routing, fasteners, bolts, "육각 볼트", 6);
  return { fan };
}

