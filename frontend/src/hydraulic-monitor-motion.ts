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
    normal: "스풀이 양쪽으로 이동하며 두 유로를 번갈아 엽니다.",
    observe: "전환 신호 뒤 스풀이 잠시 머문 후 움직입니다.",
    caution: "스풀이 늦게 움직이고 유로가 열리는 구간이 짧아집니다.",
    risk: "스풀이 한쪽에 오래 머물러 반대편 유로가 잠깐만 열립니다.",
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

export function createHydraulicMotion(leftGear: T.Object3D, rightGear: T.Object3D, phase: number) {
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
  const fluid = new T.MeshBasicMaterial({ color: 0x91dbed });
  const air = new T.MeshBasicMaterial({ color: 0xd7eff1 });
  const returnOil = new T.MeshBasicMaterial({ color: 0xffd5a0 });
  const resources = new Set<T.BufferGeometry | T.Material>([steel, copper, gas, oil, dirt, fluid, air, returnOil]);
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

  const valve = groups.valve;
  const spool = new T.Group();
  spool.position.set(.46, .95, .365);
  valve.add(spool);
  cylinder(spool, [0,0,0], .036, .45, steel);
  for (const offset of [-.126, 0, .126]) cylinder(spool, [offset,0,0], .063, .055, copper);
  const valvePaths = [-1, 1].map(direction => stream(valve, [
    [.46,.825,.56],[.46,.92,.57],[.46 + direction * .15,.95,.57],[.46 + direction * .20,1.09,.57],
  ], 9, .012, fluid));

  const cooler = groups.cooler;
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
    return { bladder, charge, ripple, delay: i * .08 };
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

    const lag = severity("valve");
    const cycle = (time / 2.45 + .36) % 1;
    const wait = [0, .065, .14, .24][lag];
    const travel = T.MathUtils.smoothstep(cycle, wait, wait + .17) - T.MathUtils.smoothstep(cycle, .57 + wait * .45, .74 + wait * .45);
    const stroke = [1, .93, .78, .63][lag];
    spool.position.x = .46 + (.057 * (2 * travel - 1) * stroke);
    valvePaths[0](time * 1.3, travel < .25 ? 9 : 0);
    valvePaths[1](time * 1.3, travel > .85 ? 9 : 0);

    const fouling = [0, 3, 7, 12][severity("cooler")];
    coolingPaths.forEach(({ debris, airflow, obstructionOrder }, i) => {
      const blocked = obstructionOrder >= 0 && obstructionOrder < fouling;
      debris.visible = blocked;
      airflow(time * 1.05 + i * .072, blocked ? 0 : 5);
    });

    const loss = severity("accumulator");
    vessels.forEach(({ bladder, charge, ripple, delay }) => {
      const wave = (time * .79 + delay) % 1;
      const preload = [1, .86, .70, .46][loss];
      const compression = (1 - Math.cos(tau * wave)) * .5;
      const halfHeight = .39 * preload - compression * [.072, .064, .045, .033][loss];
      const bottom = 1.89 - halfHeight * 2;
      bladder.position.y = 1.89 - halfHeight;
      bladder.scale.set(.108 * (.73 + .27 * preload), halfHeight, .108 * (.73 + .27 * preload));
      charge.position.y = (.96 + bottom) / 2;
      charge.scale.y = bottom - .96;
      ripple.visible = loss > 0;
      ripple.position.y = .92 - wave * [.14, .25, .37, .49][loss];
      ripple.scale.setScalar(.58 + (1 - wave) * [.10, .17, .28, .42][loss]);
    });
  }
  return { root, animate, dispose: () => {
    streams.forEach(stream => stream.dispose());
    resources.forEach(resource => resource.dispose());
  } };
}
