import * as T from "three";
import type { ComponentId, Severity } from "./monitoring";

type States = Record<ComponentId, Severity>;
const damage: Record<Severity, number> = { normal: 0, observe: 1, caution: 2, risk: 3 };
const tau = Math.PI * 2;

export const hydraulicMotionDescriptions: Record<ComponentId, Record<Severity, string>> = {
  cooler: {
    normal: "팬이 돌아가고 공기가 코어 전체를 통과합니다.",
    observe: "일부 핀 사이에서 공기 흐름이 줄어듭니다.",
    caution: "핀 일부가 막히면서 공기가 통과하는 면적이 줄어듭니다.",
    risk: "넓은 구간이 막혀 공기가 소수의 열린 통로로만 지나갑니다.",
  },
  valve: {
    normal: "스풀이 양쪽 작동 위치로 이동하고 전원 해제 후 중립에서 유로를 닫습니다.",
    observe: "전환 명령 후 스풀 이동이 조금 늦어집니다.",
    caution: "스풀 이동이 멈칫하고 전원 해제 후 복귀와 유로 전환이 늦어집니다.",
    risk: "스풀이 중간에 여러 번 멈추고 이동 폭이 줄어듭니다. B 유로에서는 침전물로 흐름이 제한됩니다.",
  },
  pump: {
    normal: "두 기어가 반대로 돌고 작동유는 기어 바깥쪽을 따라 이동합니다.",
    observe: "작동유 일부가 기어 끝과 하우징 사이로 되돌아갑니다.",
    caution: "내부 역류가 늘고 앞으로 이동하는 작동유가 줄어듭니다.",
    risk: "지속적인 내부 역류로 앞으로 이동하는 작동유가 크게 줄어듭니다.",
  },
  accumulator: {
    normal: "가스 블래더가 수축·팽창하며 유입 맥동을 완화합니다.",
    observe: "가스 공간이 줄고 압력 맥동이 조금 남습니다.",
    caution: "가스 공간이 더 작아지고 맥동이 오래 남습니다.",
    risk: "가스 충전 압력이 낮아진 상태에서 맥동이 크게 남습니다.",
  },
};

export function createHydraulicMotion(leftGear: T.Object3D, rightGear: T.Object3D, phase: number, coolerOffset = new T.Vector3(), coolerYaw = 0) {
  const root = new T.Group();
  root.name = "hydraulic-internal-motion";
  const groups = {
    cooler: new T.Group(), valve: new T.Group(), pump: new T.Group(), accumulator: new T.Group(),
  };
  for (const [id, group] of Object.entries(groups)) {
    group.userData.componentId = id;
    root.add(group);
  }
  const solid = (color: number, metalness = 0) =>
    new T.MeshStandardMaterial({ color, metalness, roughness: .38 });
  const steel = solid(0xa3b4bf, .74);
  const copper = solid(0xb77044, .58);
  const gas = solid(0x618185);
  const oil = solid(0xb98a4c, .27);
  const dirt = solid(0x605047);
  const brass = solid(0xb08d3c, .7);
  const rubberSurface = solid(0x23262a, .05);
  const fluid = new T.MeshBasicMaterial({ color: 0x91dbed });
  const air = new T.MeshBasicMaterial({ color: 0xd7eff1 });
  const returnOil = new T.MeshBasicMaterial({ color: 0xffd5a0 });
  const resources = new Set<T.BufferGeometry | T.Material>([steel, copper, gas, oil, dirt, brass, rubberSurface, fluid, air, returnOil]);
  function mesh(parent: T.Group, geometry: T.BufferGeometry, material: T.Material, point: T.Vector3Tuple) {
    const object = new T.Mesh(geometry, material);
    object.position.set(...point);
    resources.add(geometry);
    parent.add(object);
    return object;
  }
  function cylinder(parent: T.Group, point: T.Vector3Tuple, radius: number, length: number, material: T.Material) {
    const object = mesh(parent, new T.CylinderGeometry(radius, radius, length, 22), material, point);
    object.rotation.z = Math.PI / 2;
    return object;
  }
  const streams: T.InstancedMesh[] = [];
  function stream(parent: T.Group, points: T.Vector3Tuple[], count: number, radius: number, material: T.Material) {
    const curve = new T.CatmullRomCurve3(points.map(point => new T.Vector3(...point)));
    const particle = new T.SphereGeometry(radius, 8, 6);
    const markers = new T.InstancedMesh(particle, material, count);
    markers.instanceMatrix.setUsage(T.DynamicDrawUsage);
    markers.boundingSphere = new T.Box3().setFromPoints(curve.getPoints(24))
      .expandByScalar(radius).getBoundingSphere(new T.Sphere());
    resources.add(particle);
    streams.push(markers);
    parent.add(markers);
    const position = new T.Vector3(), matrix = new T.Matrix4();
    return (phase: number, visibleCount = count) => {
      markers.count = visibleCount;
      for (let index = 0; index < visibleCount; index++) {
        curve.getPointAt((phase + index / visibleCount) % 1, position);
        markers.setMatrixAt(index, matrix.makeTranslation(position.x, position.y, position.z));
      }
      markers.instanceMatrix.needsUpdate = true;
    };
  }

  const motor = new T.Group();
  motor.position.set(-1.07, 1.17, .26);
  root.add(motor);
  cylinder(motor, [0, 0, 0], .13, .92, steel);
  for (let i = 0; i < 10; i++) {
    const a = i * tau / 10;
    cylinder(motor, [-.03, .152 * Math.cos(a), .152 * Math.sin(a)], .018, .58, copper);
  }

  const pump = groups.pump;
  pump.position.set(-.29, 1.17, .26);
  pump.rotation.y = -Math.PI / 2;
  pump.scale.setScalar(.7);
  const gears = [leftGear.clone(), rightGear.clone()];
  for (const gear of gears) pump.add(gear);
  const forward = [
    stream(pump, [[-.29,.008,.097],[-.27,.113,.097],[-.16,.16,.097],[-.06,.141,.097],[0,.09,.097],[.07,.144,.097],[.20,.139,.097],[.29,.02,.097]], 8, .009, fluid),
    stream(pump, [[-.29,.008,.097],[-.24,-.118,.097],[-.12,-.157,.097],[.02,-.108,.097],[.12,-.146,.097],[.24,-.099,.097],[.29,.02,.097]], 10, .009, fluid),
  ];
  const bypass = [
    stream(pump, [[.29,.058,.105],[.19,.16,.105],[.03,.17,.105],[-.1,.179,.105],[-.25,.14,.105],[-.29,.05,.105]], 9, .013, returnOil),
    stream(pump, [[.28,.03,.112],[.19,-.051,.112],[.02,-.08,.112],[-.2,-.061,.112],[-.289,.01,.112]], 7, .010, returnOil),
  ];


  const cooler = groups.cooler;
  cooler.position.copy(coolerOffset);
  cooler.rotation.y = coolerYaw;
  const hotOil = new T.MeshBasicMaterial({ color: 0xff994d });
  const cooledOil = new T.MeshBasicMaterial({ color: 0x63baf5 });
  resources.add(hotOil);
  resources.add(cooledOil);
  const coreOil = [
    stream(cooler, [[1.012, 1.206, -.077], [.91, 1.28, -.14], [.92, 1.34, -.19], [1.39, 1.34, -.19]], 7, .013, hotOil),
    stream(cooler, [[1.39, 1.34, -.19], [1.40, 1.20, -.19], [.93, 1.20, -.19], [.92, 1.06, -.19], [1.42, 1.06, -.19]], 8, .012, oil),
    stream(cooler, [[1.42, 1.06, -.19], [1.42, .95, -.19], [1.475, .945, -.091]], 5, .012, cooledOil),
  ];
  const slots = [-.21,-.105,0,.105,.21].flatMap(y => [-.23,0,.23].map(x => [x,y]));
  const obstruction = [7, 1, 10, 5, 9, 13, 3, 8, 12, 4, 11, 2];
  const coolingPaths = slots.map(([x,y], i) => {
    const cx = 1.157 + x, cy = 1.12 + y;
    const debris = mesh(cooler, new T.DodecahedronGeometry(.06, 0), dirt, [cx,cy,-.108]);
    debris.scale.set(1.16,.73,.63);
    debris.rotation.z = i * 1.31;
    const airflow = stream(cooler, [[cx,cy,.19],[cx,cy,-.09],[cx,cy,-.44]], 5, .009, air);
    return { debris, airflow, obstructionOrder: obstruction.indexOf(i) };
  });
  const vessels = [-1.32,-.63,.06,.75].map((x, i) => {
    const bladder = mesh(groups.accumulator, new T.SphereGeometry(1, 24, 18), gas, [x,1.57,-.58]);
    const charge = mesh(groups.accumulator, new T.CylinderGeometry(.118,.118,1,28), oil, [x,1.1,-.58]);
    const ripple = mesh(groups.accumulator, new T.TorusGeometry(.102,.013,8,28), fluid, [x,1.1,-.58]);
    ripple.rotation.x = -Math.PI / 2;
    // 분해도 전용 부품(실제 블래더식 축압기 구성): 고무 블래더(가스 밸브 스템 포함)·고정 너트·가스 밸브·보호 캡,
    // 하단 오일 포트(포핏 밸브). 조립 상태에서는 용기 안에 있어 보이지 않고, 분해 보기에서만 꺼내 보여 준다.
    const upright = (parent: T.Object3D, point: T.Vector3Tuple, radius: number, length: number, surface: T.Material, sides = 18) =>
      mesh(parent as T.Group, new T.CylinderGeometry(radius, radius, length, sides), surface, point);
    const part = () => { const group = new T.Group(); group.visible = false; groups.accumulator.add(group); return group; };
    const rubberBladder = part();
    const profile = [[0,-.36],[.06,-.35],[.095,-.28],[.106,-.1],[.1,.12],[.084,.25],[.05,.32],[.022,.36],[.022,.43],[0,.43]]
      .map(([r, y]) => new T.Vector2(r, y));
    mesh(rubberBladder, new T.LatheGeometry(profile, 28), rubberSurface, [0, 0, 0]);
    const nut = part();
    const ring = mesh(nut, new T.TorusGeometry(.045, .013, 8, 20), steel, [0, 0, 0]);
    ring.rotation.x = Math.PI / 2;
    const valveBody = part();
    upright(valveBody, [0, 0, 0], .03, .075, brass, 6);
    upright(valveBody, [0, .055, 0], .012, .04, steel);
    const cap = part();
    upright(cap, [0, 0, 0], .024, .045, rubberSurface, 12);
    const port = part();
    upright(port, [0, 0, 0], .068, .07, steel);
    upright(port, [0, .06, 0], .058, .014, steel);
    upright(port, [0, .1, 0], .01, .07, steel);
    const exploded = [
      // 분해 위치: 용기 뒤쪽(-z)으로 일렬. y는 용기 중간 높이에 맞춘다.
      { object: rubberBladder, from: [1.5, -.58], to: [1.55, -1.12] },
      { object: nut, from: [1.95, -.58], to: [1.3, -1.42] },
      { object: valveBody, from: [1.96, -.58], to: [1.3, -1.62] },
      { object: cap, from: [1.99, -.58], to: [1.3, -1.8] },
    ];
    exploded.forEach(({ object, from }) => object.position.set(x, from[0], from[1]));
    port.position.set(x, .9, -.58);
    return { bladder, charge, ripple, exploded, port, delay: i * .08 };
  });
  function animate(time: number, states: States) {
    const severity = (id: ComponentId) => damage[states[id]];
    motor.rotation.x = time * 5.2;
    const angle = time * 2.1;
    gears[0].rotation.z = angle;
    gears[1].rotation.z = phase - angle;
    const leak = severity("pump");
    forward.forEach((update, i) => update(time * .58 + i * .14, [8, 7, 5, 3][leak]));
    bypass[0](time * .67, [0, 2, 5, 9][leak]);
    bypass[1](time * .72, [0, 0, 2, 7][leak]);


    const fouling = [0, 3, 7, 12][severity("cooler")];
    coreOil.forEach((update, index) => update(time * .74 - index * .21 + 1));
    coolingPaths.forEach(({ debris, airflow, obstructionOrder }, i) => {
      const blocked = obstructionOrder >= 0 && obstructionOrder < fouling;
      debris.visible = blocked;
      airflow(time * 1.05 + i * .072, blocked ? 0 : 5);
    });

    const loss = severity("accumulator");
    vessels.forEach(({ bladder, charge, ripple, exploded, port, delay }) => {
      const wave = (time * .79 + delay) % 1;
      const preload = [1, .86, .70, .46][loss];
      const compression = (1 - Math.cos(tau * wave)) * .5;
      const halfHeight = .39 * preload - compression * [.072, .064, .045, .033][loss];
      const bottom = 1.89 - halfHeight * 2;
      bladder.position.y = 1.89 - halfHeight;
      // 분해 보기: 용기는 제자리, 블래더·너트·가스 밸브·캡·오일 포트를 용기 뒤쪽으로 나란히 꺼낸다.
      const opened = spread > .01;
      for (const { object, from, to } of exploded) {
        object.visible = opened;
        object.position.y = from[0] + (to[0] - from[0]) * spread;
        object.position.z = from[1] + (to[1] - from[1]) * spread;
      }
      port.visible = opened;
      port.position.y = .9 + .4 * spread;
      port.position.z = -.58 - 1.45 * spread;
      bladder.visible = charge.visible = !opened;
      bladder.scale.set(.108 * (.73 + .27 * preload), halfHeight, .108 * (.73 + .27 * preload));
      charge.position.y = (.96 + bottom) / 2;
      charge.scale.y = bottom - .96;
      ripple.visible = loss > 0 && !opened;
      ripple.position.y = .92 - wave * [.14, .25, .37, .49][loss];
      ripple.scale.setScalar(.58 + (1 - wave) * [.10, .17, .28, .42][loss]);
    });
  }
  let spread = 0;
  return { root, animate, setAccumulatorSpread: (value: number) => { spread = value; }, dispose: () => {
    streams.forEach(stream => stream.dispose());
    resources.forEach(resource => resource.dispose());
  } };
}
