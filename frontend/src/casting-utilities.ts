import * as T from "three";
import { coolerInlet, coolerMount, coolerOutlet, equipmentPort, hpuWorld, plant } from "./casting-layout";
import { addIndustrialMesh, batchIndustrialDetails, industrialBox, industrialBoxes, industrialPlate, industrialRods, industrialSurface, industrialTube } from "./industrial-geometry";
import { industrialFinish } from "./industrial-finishes";
import type { IndustrialPoint } from "./industrial-geometry";

export function createCastingUtilities(root: T.Group) {
  const utilityRuns: { name: string; curve: T.Curve<T.Vector3>; radius: number }[] = [];
  const steel = industrialFinish(0x8c989d, "brushed");
  const joint = industrialFinish(0x7b817f, "joint");
  const cast = industrialFinish(0x303b41, "castPaint");
  const paint = industrialFinish(0x24475b, "paint");
  const rubber = industrialFinish(0x26282a, "rubber");
  const safety = industrialSurface(0xb4882f, .54, .15);
  const panel = industrialFinish(0x8d978f, "paint");
  const foundation = industrialSurface(0x6b6a63, .91);
  const utilities = new T.Group();
  utilities.name = "유압 보조설비 및 연결";
  root.add(utilities);
  const overlay = new T.Group();
  overlay.name = "개념 회로 흐름";
  overlay.visible = false;
  utilities.add(overlay);

  const cylinder = (group: T.Object3D, mat: T.Material, at: IndustrialPoint, r: number, h: number, name: string, sides = 22) =>
    addIndustrialMesh(group, new T.CylinderGeometry(r, r, h, sides), mat, at, name);
  function skid(x: number, z: number, width: number, depth: number, name: string) {
    const group = new T.Group();
    group.name = name;
    group.position.set(x, 0, z);
    utilities.add(group);
    industrialBox(group, foundation, [0, -.014, 0], [width + .24, .14, depth + .24], .027, "콘크리트 기초");
    industrialBox(group, cast, [0, .18, 0], [width, .15, depth], .022, "용접 강재 스키드");
    industrialBoxes(group, paint, [-1, 1].map(side => ({
      at: [0, .102, side * (depth / 2 - .075)], size: [width, .10, .13],
    })), "강재 받침 레일");
    industrialRods(group, joint, [-1, 1].flatMap(sx => [-1, 1].map(sz => ({
      from: [sx * (width / 2 - .09), .21, sz * (depth / 2 - .10)] as IndustrialPoint,
      to: [sx * (width / 2 - .09), .28, sz * (depth / 2 - .10)] as IndustrialPoint, radius: .038,
    }))), "앵커 볼트", 6);
    return group;
  }

  const cooler = new T.Group();
  cooler.name = "HX-01 공통 스키드 장착대";
  cooler.position.set(...plant.cooler);
  cooler.rotation.y = plant.coolerYaw;
  utilities.add(cooler);
  industrialBoxes(cooler, steel, [-.49, .49].flatMap(x => [-.30, .30].map(z => ({
    at: [x, coolerMount.top + .012, z], size: [.195, .024, .145],
  }))), "냉각기 체결 플레이트");
  industrialRods(cooler, joint, [-.49, .49].flatMap(x => [-.30, .30].flatMap(z => [-.065,.065].map(dx => ({
    from: [x+dx,coolerMount.top+.022,z], to: [x+dx,coolerMount.top+.047,z], radius: .022,
  })))), "냉각기 체결 볼트", 6);
  industrialBoxes(cooler, cast, [-.49, .49].flatMap(x => [-.30, .30].map(z => ({
    at: [x, .581, z], size: [.081, .604, .081],
  }))), "냉각기 수직 지지대", true);
  industrialBoxes(cooler, paint, [-.30, .30].map(z => ({
    at: [0, .89, z], size: [1.13, .087, .092],
  })), "열교환기 받침 강재", true);
  industrialPlate(cooler, [0, .232, .379], .53, .10, ["HX-01", "AIR / OIL COOLER"]);
  cylinder(cooler, steel, [.48, 1.12, .28], .030, .13, "냉각유 복귀 온도 센서");
  industrialTube(cooler, rubber, [[.48, 1.18, .28], [.55, 1.25, .14], [.65, .94, .05], [.65, .59, -.22]], .015, "온도 센서 리드");

  const cabinet = skid(plant.cabinet[0], plant.cabinet[2], 1.52, .73, "PLC-01 전기 제어반");
  cabinet.userData.equipmentLabel = "PLC 전기 제어반";
  industrialBox(cabinet, panel, [0, 1.19, 0], [1.48, 1.92, .65], .035, "제어반 외함");
  for (const x of [-.37, .37]) {
    const side=Math.sign(x);
    industrialBox(cabinet, panel, [x, 1.22, .342], [.70, 1.81, .08], .016, "밀폐 도어");
    industrialBox(cabinet, cast, [x - side*.25, 1.12, .399], [.044, .22, .045], .01, "도어 잠금 손잡이");
    for (const y of [.60, 1.88]) industrialBox(cabinet, steel, [x + side*.343, y, .381], [.056, .105, .067], .008, "도어 힌지");
  }
  industrialBox(cabinet, cast, [-.37, 1.59, .394], [.39, .23, .04], .017, "HMI 패널");
  industrialBox(cabinet, industrialSurface(0x233744, .38), [-.37, 1.59, .418], [.31, .158, .013], .008, "HMI 유리");
  industrialBoxes(cabinet, cast, Array.from({ length: 10 }, (_, i) => ({
    at: [.38, .62 + i * .033, .386], size: [.47, .013, .021],
  })), "환기 루버");
  cylinder(cabinet, safety, [.37, 1.58, .398], .082, .03, "비상정지 보호판").rotation.x = Math.PI / 2;
  cylinder(cabinet, industrialSurface(0x8b3027, .51), [.37, 1.58, .427], .049, .04, "비상정지 버튼").rotation.x = Math.PI / 2;
  industrialPlate(cabinet, [0, 2.01, .391], .48, .088, ["PLC-01", "LOCAL CONTROL"]);

  function route(name: string, points: IndustrialPoint[], color: number, radius = .043, kind: "pipe" | "signal" | "existing" = "pipe", startFitting = true) {
    const curve = kind === "existing"
      ? new T.CatmullRomCurve3(points.map(point => new T.Vector3(...point)))
      : (industrialTube(utilities, kind === "signal" ? rubber : steel, points, radius, name, kind === "pipe").geometry as T.TubeGeometry).parameters.path;
    if (kind !== "existing") utilityRuns.push({name, curve, radius});
    // HPU 쪽 기존 피팅에서 시작하는 배관은 시작점 피팅을 겹쳐 만들지 않는다.
    if (kind === "pipe") for (const t of startFitting ? [0, .19, .76, 1] : [.19, .76, 1]) {
      const at = curve.getPointAt(t);
      const fitting = cylinder(utilities, joint, at.toArray(), radius * 1.62, .086, "배관 연결 피팅", 6);
      fitting.quaternion.setFromUnitVectors(new T.Vector3(0, 1, 0), curve.getTangentAt(t));
    }
    const marking = new T.Line(new T.BufferGeometry().setFromPoints(curve.getSpacedPoints(72).map(p => p.add(new T.Vector3(0, .085, 0)))),
      new T.LineDashedMaterial({ color, dashSize: .12, gapSize: .07, depthTest: false }));
    marking.computeLineDistances();
    marking.renderOrder = 6;
    overlay.add(marking);
    if (kind !== "signal") for (const t of (kind === "existing" ? [.55] : [.29, .60, .85])) {
      const arrow = new T.ArrowHelper(curve.getTangentAt(t), curve.getPointAt(t).add(new T.Vector3(0, .09, 0)), .25, color, .18, .10);
      (arrow.line.material as T.Material).depthTest = false;
      (arrow.cone.material as T.Material).depthTest = false;
      arrow.line.renderOrder = arrow.cone.renderOrder = 7;
      overlay.add(arrow);
    }
  }

  const feed = 0xf2a24a;
  const returnOil = 0x56a9fa;
  const signal = 0xd2d9e1;
  const toWorld = hpuWorld;
  route("매니폴드에서 축압기 헤더", ([[.63, .977, .417], [.775, .926, .042], [.856, .806, -.164], [.84, .723, -.315],
    [-.30, .723, -.315], [-1.43, .723, -.315]] satisfies IndustrialPoint[]).map(toWorld), feed, .032, "existing");
  for (const x of [-1.32, -.63, .059, .75]) route("축압기 분기",
    ([[x, .723, -.315], [x, .787, -.322], [x, .825, -.384], [x, .824, -.478]] satisfies IndustrialPoint[]).map(toWorld),
    feed, .024, "existing");
  // Cooling lines rise inside the common skid. The cabinet and casting line use the recessed duct.
  const supplyY = -.44, returnY = -.64, cableY = -.25;
  const hpuHotOil = toWorld([.704,1.025,.376]);
  const hpuReturn = toWorld([1.53,.912,.279]);
  const cabinetGland = equipmentPort(plant.cabinet, [.16,.30,-.16]);
  route("냉각기 고온 작동유 공급", [
    hpuHotOil, [.98,.91,.24], [.98,supplyY,.16], [2.83,supplyY,.16],
    [2.83,.40,.15], [2.83,.54,.48], [3.47,.54,.48], [3.47,1.24,.48], coolerInlet,
  ], feed, .043, "pipe", false);
  route("냉각기 냉각유 탱크 복귀", [
    coolerOutlet, [4.04,.88,.54], [4.04,.30,.56], [4.40,.30,.55],
    [4.40,.29,-.06], [4.40,returnY,-.06],
    [1.91,returnY,-.06], [1.91,.76,.23], hpuReturn,
  ], returnOil);
  for (const [index, x] of [-.94,-.57].entries()) {
    const y=index ? returnY : supplyY;
    const endpoint:IndustrialPoint=index ? [-5.88,1.88,-6.68] : [-6.14,2.20,-6.68];
    const endX=index ? -5.91 : -6.24;
    const points:IndustrialPoint[] = [
      // 공급관은 허공에서 시작하지 않고 매니폴드 뒷면 포트에서 나와 바로 탱크 덮개 아래로 내려간다.
      ...(index ? [[-.40,.80,-.81]] : ([[.46,1.0,.30],[.46,.99,.17],[.46,.62,.12]] as IndustrialPoint[]).map(toWorld)) as IndustrialPoint[], [x,.52,0], [x,y,0],
      [x,y,-5.56], [endX,y,-5.56], [endX,y,-6.52], [endX,1.66,-6.62],endpoint,
    ];
    route(index?"세그먼트 작동유 복귀":"세그먼트 실린더 유압 공급",index?points.reverse():points,index?returnOil:feed,.052);
  }
  route("PLC 전원 및 센서 전선관", [
    cabinetGland, [5.88,cableY,-1.93], [5.88,cableY,-.21], [-1.36,cableY,-.21],
    [-1.36,.77,-.20], [-1.54,1.54,.38],
  ], signal,.029,"signal");
  route("냉각팬과 온도센서 전선관", [
    equipmentPort(plant.cabinet,[.17,.32,.12]), [5.92,cableY,-1.81], [5.90,cableY,-.17],
    [4.32,cableY,-.17], [4.32,.67,-.17], [4.21,1.13,.15],
  ], signal,.029,"signal");
  for (const group of [cooler, cabinet, utilities]) batchIndustrialDetails(group);
  return { overlay, selectable: [cabinet], obstacles: { cabinet, cooler }, utilityRuns };
}
