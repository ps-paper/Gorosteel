import * as T from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { valveFrame, valveParameters } from "./valve-degradation";
import type { ValveScenario, ValveView } from "./valve-degradation";

type Point = [number, number, number];
const stations = [-.74, -.38, 0, .38, .74];
// The cutaway clearance is enlarged so a flow cue can be drawn outside the land surface.
const boreRadius = .193;
const landRadius = .164;
const outerSeat = 1.27;
const innerSeat = .89;
const tau = 2 * Math.PI;

function group(parent: T.Object3D, name: string) {
  const child = new T.Group();
  child.name = name;
  parent.add(child);
  return child;
}

export function createValveAssembly() {
  const root = new T.Group();
  const casing = group(root, "밸브 바디");
  const cut = group(root, "밸브 바디 단면");
  const fixed = group(root, "솔레노이드와 플런저");
  const spool = group(root, "밸브 스풀");
  const springs = group(root, "복귀 스프링과 시트");
  const passages = group(root, "매니폴드 유로");
  const parts = [spool, springs, passages];
  const cast = new T.MeshStandardMaterial({ color: 0x343e46, metalness: .48, roughness: .74 });
  const milled = new T.MeshStandardMaterial({ color: 0x859098, metalness: .76, roughness: .43 });
  const polished = new T.MeshStandardMaterial({ color: 0xc5cdd1, metalness: .89, roughness: .23 });
  const ground = polished.clone();
  const coil = new T.MeshStandardMaterial({ color: 0x30373b, metalness: .18, roughness: .57 });
  const rubber = new T.MeshStandardMaterial({ color: 0x151818, roughness: .93 });
  const copper = new T.MeshStandardMaterial({ color: 0x975736, metalness: .72, roughness: .48 });
  const score = new T.MeshStandardMaterial({ color: 0x3d4140, metalness: .62, roughness: .75 });
  const varnish = new T.MeshStandardMaterial({ color: 0x714821, metalness: .25, roughness: .61 });
  const sludge = new T.MeshStandardMaterial({ color: 0x4c3023, roughness: .93 });
  const pressure = new T.MeshBasicMaterial({ color: 0xff9b46 });
  const returning = new T.MeshBasicMaterial({ color: 0x54c5ff });
  const leakage = new T.MeshBasicMaterial({ color: 0xffdf9c });

  function mesh(parent: T.Object3D, name: string, geometry: T.BufferGeometry, material: T.Material | T.Material[], point: Point = [0, 0, 0]) {
    const object = new T.Mesh(geometry, material);
    object.name = name;
    object.position.set(...point);
    parent.add(object);
    return object;
  }
  function box(parent: T.Object3D, name: string, point: Point, size: Point, material: T.Material) {
    return mesh(parent, name, new T.BoxGeometry(...size), material, point);
  }
  function roundedBox(parent: T.Object3D, name: string, point: Point, size: Point, bevel: number, material: T.Material) {
    return mesh(parent, name, new RoundedBoxGeometry(...size, 2, bevel), material, point);
  }
  function cylinder(parent: T.Object3D, name: string, point: Point, radius: number, length: number, material: T.Material, axial = true, sides = 32) {
    const object = mesh(parent, name, new T.CylinderGeometry(radius, radius, length, sides), material, point);
    if (axial) object.rotation.z = Math.PI / 2;
    return object;
  }
  function ring(parent: T.Object3D, name: string, point: Point, radius: number, wire: number, material: T.Material, axial = true) {
    const object = mesh(parent, name, new T.TorusGeometry(radius, wire, 7, 32), material, point);
    object.rotation.y = axial ? Math.PI / 2 : 0;
    if (!axial) object.rotation.x = Math.PI / 2;
    return object;
  }
  const lining = milled.clone();
  lining.side = T.DoubleSide;
  function halfBore(parent: T.Object3D, name: string, point: Point, length: number, radius: number, axial: boolean) {
    const geometry = new T.CylinderGeometry(radius, radius, length, 28, 1, true, Math.PI / 2, Math.PI);
    const object = mesh(parent, name, geometry, lining, point);
    if (axial) object.rotation.z = Math.PI / 2;
    return object;
  }

  const body = roundedBox(casing, "주조 밸브 바디", [0, 0, 0], [1.94, .69, .68], .075, cast);
  const bodyHardware = group(casing, "주조 바디 체결 부품");
  const block = group(casing, "매니폴드 블록");
  roundedBox(block, "매니폴드 몸체", [0, -.55, 0], [2.00, .40, .72], .044, cast);
  roundedBox(block, "매니폴드 장착 플랜지", [0, -.372, 0], [2.04, .104, .75], .026, milled);
  box(cut, "바디 후면", [0, .03, -.23], [1.94, .63, .27], cast);
  box(cut, "상부 절단면", [0, .26, .035], [1.94, .14, .58], milled);
  halfBore(cut, "스풀 보어", [0, 0, 0], 1.94, boreRadius, true);
  for (const x of [-.84, .84]) {
    for (const z of [-.24, .24]) {
      cylinder(bodyHardware, "볼트 와셔", [x, .345, z], .070, .026, milled, false);
      cylinder(bodyHardware, "육각 체결 볼트", [x, .377, z], .057, .055, milled, false, 6);
    }
  }
  for (const x of [-.61, .61]) {
    const plug = cylinder(block, "갤러리 가공 마감 플러그", [x, -.563, .36], .077, .035, milled, false, 12);
    plug.rotation.x = Math.PI / 2;
    const socket = cylinder(block, "플러그 육각 홈", [x, -.563, .379], .034, .008, coil, false, 6);
    socket.rotation.x = Math.PI / 2;
  }
  roundedBox(bodyHardware, "바디 명판", [0, .095, .342], [.63, .196, .025], .012, milled);
  for (const x of [-.25, .25]) {
    const rivet = cylinder(bodyHardware, "명판 리벳", [x, .095, .36], .017, .012, polished, false);
    rivet.rotation.x = Math.PI / 2;
  }

  cylinder(spool, "연삭 스풀 축", [0, 0, 0], .066, 1.82, polished);
  const lands = [-.48, 0, .48].map((x) => {
    const profile = [[.137, -.104], [landRadius, -.085], [landRadius, .085], [.137, .104]];
    const geometry = new T.LatheGeometry(profile.map(([radius, y]) => new T.Vector2(radius, y)), 64);
    geometry.rotateZ(Math.PI / 2);
    const original = geometry.getAttribute("position");
    const worn = original.clone();
    for (let i = 0; i < worn.count; i++) {
      const angle = Math.atan2(original.getZ(i), original.getY(i));
      const track = Math.exp(-((angle - 1.05) ** 2) / .032);
      const loss = track * (.009 + .011 * Math.abs(original.getX(i)) / .104);
      worn.setXYZ(i, original.getX(i), original.getY(i) * (1 - loss / landRadius), original.getZ(i) * (1 - loss / landRadius));
    }
    geometry.morphAttributes.position = [worn];
    return mesh(spool, "스풀 랜드와 계량 모서리", geometry, ground, [x, 0, 0]);
  });
  const scratches: T.Mesh[] = [];
  const deposits: T.Mesh[] = [];
  const grain = new T.IcosahedronGeometry(1, 1);
  const filmMaterial = new T.MeshStandardMaterial({
    vertexColors: true, side: T.DoubleSide, metalness: .29, roughness: .67,
    transparent: true, depthWrite: false,
  });
  const filmEdge = new T.Color(0xa2753f);
  const filmCore = new T.Color(0x754325);
  const filmDark = new T.Color(0x513027);
  const spoolFilms = group(spool, "스풀 랜드 밀착 침전물");
  const films: { object: T.Mesh; threshold: number }[] = [];
  function attachedFilm(center: number, side: number, angle: number, sweep: number, width: number, seed: number) {
    const points: number[] = [];
    const colors: number[] = [];
    const indices: number[] = [];
    const segments = 18;
    const color = new T.Color();
    for (let i = 0; i <= segments; i++) {
      const t = i / segments;
      const theta = angle + sweep * (t - .5);
      const edge = .068 + .007 * Math.sin(t * 12 + seed) + .004 * Math.sin(t * 31 + seed * .73);
      const spread = width * Math.sin(Math.PI * t) ** .55 *
        (.74 + .18 * Math.cos(t * 11 + seed) + .08 * Math.sin(t * 37 + seed));
      for (let column = 0; column <= 3; column++) {
        const depth = column / 3;
        const x = center + side * (edge - spread * depth);
        const radius = landRadius + .002 + .003 * Math.sin(depth * Math.PI) * Math.sin(t * Math.PI);
        points.push(x, radius * Math.sin(theta), radius * Math.cos(theta));
        color.copy(filmEdge).lerp(filmCore, Math.sin(depth * Math.PI))
          .lerp(filmDark, Math.max(0, Math.sin(t * 29 + seed + depth * 4)) * .41 * (column === 0 ? .35 : 1));
        const alpha = (.27 + .64 * Math.sin(depth * Math.PI)) * Math.sin(t * Math.PI) ** .28;
        colors.push(color.r, color.g, color.b, alpha);
        if (i < segments && column < 3) {
          const a = i * 4 + column;
          indices.push(a, a + 4, a + 1, a + 4, a + 5, a + 1);
        }
      }
    }
    const geometry = new T.BufferGeometry();
    geometry.setAttribute("position", new T.Float32BufferAttribute(points, 3));
    geometry.setAttribute("color", new T.Float32BufferAttribute(colors, 4));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    return mesh(spoolFilms, "랜드 가장자리 바니시·침전막", geometry, filmMaterial);
  }
  for (const [landIndex, land] of lands.entries()) {
    for (let i = 0; i < 6; i++) {
      const angle = .48 + i * .16;
      const radius = landRadius - (i > 2 ? .004 : 0);
      const track = box(spool, "축 방향 마모 흔적", [land.position.x + .011 * Math.sin(i), radius * Math.cos(angle), radius * Math.sin(angle)], [.16 - .008 * i, .004, .007], score);
      track.rotation.x = angle;
      scratches.push(track);
    }
    for (let i = 0; i < 12; i++) {
      const angle = .41 + i * .091;
      const radius = landRadius + .001;
      const patch = mesh(spool, "국부 바니시", grain, varnish, [land.position.x + .081 * Math.sin(i * 13 + landIndex), radius * Math.cos(angle), radius * Math.sin(angle)]);
      patch.rotation.x = angle;
      deposits.push(patch);
    }
    for (const side of [-1, 1]) {
      const seed = landIndex * 3.6 + side;
      films.push({
        object: attachedFilm(land.position.x, side, .48 * Math.sin(seed), 1.10 + .20 * Math.cos(seed), .064 + .018 * Math.sin(seed), seed),
        threshold: side === 1 ? .075 + landIndex * .045 : .31 + landIndex * .12,
      }, {
        object: attachedFilm(land.position.x, side, -.83 + .19 * Math.sin(seed), .53, .048, seed + 21),
        threshold: .45 + landIndex * .095 + (side === 1 ? 0 : .15),
      });
    }
  }
  const guideDebris = group(cut, "보어 가장자리 오염");
  const debrisMaterial = new T.MeshStandardMaterial({ color: 0xbca395, metalness: .45, roughness: .77 });
  const debris = new T.InstancedMesh(grain, debrisMaterial, 22);
  debris.frustumCulled = false;
  guideDebris.add(debris);
  const dirtMatrix = new T.Matrix4();
  const sediment = [new T.Color(0x95704c), new T.Color(0x695044), new T.Color(0xc1b19a)];
  for (let i = 0; i < 22; i++) {
    const scale = .004 + (i % 5) * .0012;
    const x = (i % 2 ? -.45 : .45) + Math.sin(i * 30) * .095;
    const angle = (i % 3 ? .88 : -.92) + .13 * Math.sin(i * 7);
    const radius = boreRadius - .007;
    dirtMatrix.makeScale(scale * 1.65, scale * .9, scale * .59);
    dirtMatrix.setPosition(x, radius * Math.sin(angle), -radius * Math.cos(angle));
    debris.setMatrixAt(i, dirtMatrix);
    debris.setColorAt(i, sediment[i % sediment.length]);
  }
  debris.count = 0;

  // Rewrite the tube vertices in place so compression changes pitch without scaling wire diameter.
  function spring(side: number) {
    const carrier = group(springs, side < 0 ? "좌측 복귀 스프링" : "우측 복귀 스프링");
    const segments = 104;
    const sides = 7;
    const fractureSegment = 49;
    const wire = .010;
    const radius = .108;
    const position = new T.BufferAttribute(new Float32Array((segments + 1) * sides * 3), 3).setUsage(T.DynamicDrawUsage);
    const normal = new T.BufferAttribute(new Float32Array(position.array.length), 3).setUsage(T.DynamicDrawUsage);
    const indices = [];
    for (let i = 0; i < segments; i++) for (let j = 0; j < sides; j++) {
      const a = i * sides + j, b = i * sides + (j + 1) % sides;
      indices.push(a, b, a + sides, b, b + sides, a + sides);
    }
    const geometry = new T.BufferGeometry();
    geometry.setAttribute("position", position).setAttribute("normal", normal).setIndex(indices);
    geometry.boundingSphere = new T.Sphere(new T.Vector3(-side * .28, 0, 0), .55);
    const material = polished.clone();
    material.side = T.DoubleSide;
    mesh(carrier, "코일 와이어", geometry, [material]);
    let broken = false;
    geometry.addGroup(0, indices.length, 0);
    const crack = mesh(carrier, "확대 피로 균열", grain, score);
    const pits = Array.from({ length: 7 }, (_, i) => mesh(carrier, `국부 점식 ${i + 1}`, grain, varnish));
    const seat = cylinder(carrier, "이동 스프링 시트", [0, 0, 0], .143, .033, milled);
    cylinder(fixed, "고정 스프링 시트", [side * outerSeat, 0, 0], .148, .035, milled);
    const plunger = cylinder(fixed, "습식 솔레노이드 플런저", [side * 1.49, 0, 0], .080, .49, polished);
    const cover = group(casing, "솔레노이드 코일 하우징");
    cylinder(cover, "바디 밀착 씰", [side * .97, 0, 0], .234, .025, rubber);
    cylinder(cover, "솔레노이드 나사 체결 플랜지", [side * 1.01, 0, 0], .257, .115, milled, true, 12);
    cylinder(cover, "습식 튜브 체결 목", [side * 1.117, 0, 0], .166, .145, polished);
    cylinder(cover, "코일 안쪽 고정 링", [side * 1.185, 0, 0], .231, .061, cast);
    cylinder(cover, "코일 외장", [side * 1.47, 0, 0], .226, .59, coil, true, 40);
    cylinder(cover, "코일 바깥쪽 고정 링", [side * 1.766, 0, 0], .232, .051, cast);
    cylinder(cover, "엔드 캡", [side * 1.82, 0, 0], .146, .086, milled, true, 12);
    cylinder(cover, "수동 조작 핀", [side * 1.872, 0, 0], .048, .035, polished, true, 24);
    roundedBox(cover, "커넥터 받침", [side * 1.47, .222, 0], [.26, .115, .259], .025, coil);
    roundedBox(cover, "전기 커넥터", [side * 1.48, .316, 0], [.23, .109, .224], .023, cast);
    const gland = cylinder(cover, "커넥터 케이블 글랜드", [side * 1.48, .307, -.152], .053, .115, coil, false, 12);
    gland.rotation.x = Math.PI / 2;
    const section = group(fixed, "코일 단면");
    halfBore(section, "코일 후면", [side * 1.51, 0, 0], .48, .224, true);
    for (let i = 0; i < 9; i++)
      ring(section, "권선 단면", [side * (1.33 + .035 * i), 0, -.025], .148, .011, copper);
    ring(fixed, "솔레노이드 O링", [side * 1.02, 0, 0], .162, .016, rubber);
    let previousLength = -1;
    let previousSet = -1;
    let previousFracture = -1;
    function pose(offset: number, p: ReturnType<typeof valveParameters>, spread: number, exposed: boolean, magnified: boolean) {
      const set = side === 1 ? p.set : p.set * .24;
      const fracture = side === 1 ? p.fracture : 0;
      const freeLength = .49 - .205 * set;
      const mobileSeat = side * innerSeat + offset;
      const span = Math.min(freeLength, Math.max(.20, outerSeat - side * mobileSeat));
      carrier.position.x = side * (outerSeat + .54 * spread);
      cover.position.x = side * .98 * spread;
      section.position.x = side * .86 * spread;
      section.visible = exposed;
      plunger.position.x = side * (1.49 + .73 * spread) + offset;
      seat.position.x = mobileSeat + side * .40 * spread - carrier.position.x;
      if (span !== previousLength || set !== previousSet || fracture !== previousFracture) {
        for (let i = 0; i <= segments; i++) {
          const t = i / segments;
          const theta = side * tau * 4.75 * t;
          const pitch = t + set * .015 * Math.sin(tau * t * 2);
          const gap = i > fractureSegment ? fracture * .052 : 0;
          const y = Math.cos(theta), z = Math.sin(theta);
          for (let j = 0; j < sides; j++) {
            const angle = tau * j / sides;
            const radial = Math.cos(angle);
            position.setXYZ(i * sides + j, -side * (pitch * span + gap) + wire * Math.sin(angle),
              (radius + wire * radial) * y, (radius + wire * radial) * z);
            if (previousLength < 0) normal.setXYZ(i * sides + j, Math.sin(angle), radial * y, radial * z);
          }
        }
        if (previousLength < 0) normal.needsUpdate = true;
        position.needsUpdate = true;
        previousLength = span;
        previousSet = set;
        previousFracture = fracture;
      }
      // Omit the bridging faces only in the explicitly selected fracture example.
      if (broken !== (fracture > .25)) {
        broken = fracture > .25;
        geometry.clearGroups();
        geometry.addGroup(0, broken ? fractureSegment * sides * 6 : indices.length, 0);
        if (broken) geometry.addGroup((fractureSegment + 1) * sides * 6,
          (segments - fractureSegment - 1) * sides * 6, 0);
      }
      function mark(object: T.Mesh, t: number, amount: number) {
        const theta = side * tau * 4.75 * t;
        object.visible = amount > .004;
        object.position.set(-side * t * span, .116 * Math.cos(theta), .116 * Math.sin(theta));
        object.scale.set(.013, .008, .009).multiplyScalar(amount);
      }
      mark(crack, fractureSegment / segments, magnified && side === 1 ? p.crack : 0);
      crack.scale.set(.019 * p.crack, .004, .009);
      for (const [i, pit] of pits.entries()) mark(pit, .21 + i * .022, p.corrosion);
    }
    return pose;
  }
  const springPoses = [-1, 1].map(spring);

  const manifold = group(passages, "드릴 가공 매니폴드");
  box(manifold, "매니폴드 절단 후면", [0, -.59, -.24], [1.99, .47, .23], cast);
  const deck = new T.Shape();
  deck.moveTo(-1, -.37); deck.lineTo(1, -.37); deck.lineTo(1, .37); deck.lineTo(-1, .37); deck.closePath();
  for (const x of stations) {
    const hole = new T.Path();
    hole.absarc(x, 0, .089, 0, tau, true);
    deck.holes.push(hole);
  }
  const deckGeometry = new T.ExtrudeGeometry(deck, { depth: .07, bevelEnabled: false, curveSegments: 14 });
  deckGeometry.rotateX(-Math.PI / 2);
  mesh(manifold, "포트가 관통하는 장착면", deckGeometry, milled, [0, -.82, 0]);
  mesh(block, "포트가 관통하는 장착면", deckGeometry, milled, [0, -.82, 0]);
  const portLabels = ["T", "A", "P", "B", "T"];
  for (const [i, x] of stations.entries()) {
    halfBore(manifold, `${portLabels[i]} 포트 드릴 유로`, [x, -.43, 0], .66, .089, false);
    ring(manifold, `${portLabels[i]} 포트 씰`, [x, -.821, 0], .103, .011, rubber, false);
    ring(block, `${portLabels[i]} 포트 씰`, [x, -.821, 0], .103, .011, rubber, false);
  }
  const fouling = Array.from({ length: 13 }, (_, i) => {
    const theta = (i * 2.4) % Math.PI;
    return mesh(manifold, "B 유로 교차부 슬러지", grain, sludge,
      [.38 + .079 * Math.cos(theta), -.27 + .12 * Math.sin(i * 12), -.072 * Math.sin(theta)]);
  });
  const erosion = Array.from({ length: 6 }, (_, i) =>
    mesh(manifold, "유로 가장자리 침식", grain, score, [.38 + .072 * Math.cos(i), -.145 - i * .017, -.05]));
  const plug = mesh(manifold, "B 포트 막힘", grain, sludge, [.38, -.28, 0]);
  function path(start: number, end: number) {
    const route = new T.CurvePath<T.Vector3>();
    const points = [
      new T.Vector3(start, -.73, 0), new T.Vector3(start, -.185, 0),
      new T.Vector3(start, -.116, .133), new T.Vector3(end, -.116, .133),
      new T.Vector3(end, -.185, 0), new T.Vector3(end, -.73, 0),
    ];
    for (let i = 1; i < points.length; i++) route.add(new T.LineCurve3(points[i - 1], points[i]));
    return route;
  }
  const dot = new T.SphereGeometry(.010, 8, 6);
  const marker = new T.Matrix4();
  const markerPosition = new T.Vector3();
  function flow(name: string, route: T.Curve<T.Vector3>, material: T.Material) {
    const subdivisions = 120;
    const samples = route.getSpacedPoints(subdivisions);
    const particles = new T.InstancedMesh(dot, material, 16);
    particles.name = name;
    particles.frustumCulled = false;
    manifold.add(particles);
    return (time: number, amount: number, throat = 1) => {
      particles.count = Math.min(16, Math.ceil(amount * 16));
      for (let i = 0; i < particles.count; i++) {
        const t = (time * (.28 + .09 * amount) + i / particles.count) % 1;
        // Use time spent in each segment to indicate locally faster flow at a partial restriction.
        const start = .72, length = .14 * (.55 + .45 * throat);
        const distance = t < start ? t : t < start + length ? start + .14 * (t - start) / length
          : .86 + .14 * (t - start - length) / (1 - start - length);
        const segment = distance * subdivisions;
        const index = Math.min(subdivisions - 1, Math.floor(segment));
        markerPosition.lerpVectors(samples[index], samples[index + 1], segment - index);
        const scale = .52 + .48 * amount;
        marker.makeScale(scale, scale, scale);
        marker.setPosition(markerPosition);
        particles.setMatrixAt(i, marker);
      }
      if (particles.count) particles.instanceMatrix.needsUpdate = true;
    };
  }
  const pA = flow("P → A", path(0, -.38), pressure);
  const pB = flow("P → B", path(0, .38), pressure);
  const aT = flow("A → T", path(-.38, -.74), returning);
  const bT = flow("B → T", path(.38, .74), returning);
  const bypass = flow("마모 간극 내부 누설", new T.LineCurve3(new T.Vector3(-.15, .025, .166), new T.Vector3(.18, .025, .166)), leakage);

  let level: number | undefined;
  let mechanism: ValveScenario | undefined;
  let comparisonVisibility = 1;
  let parameters = valveParameters(0, "combined");
  let view: ValveView | "exterior" = "exterior";
  let separation = 0;
  let opacity = 1;
  // Keep materials independent because exterior bodies can be translucent at the same time as sections.
  const housingMaterials = new Set<T.MeshStandardMaterial>();
  const housingCopies = new Map<T.Material, T.MeshStandardMaterial>();
  casing.traverse((object) => {
    if (!(object instanceof T.Mesh)) return;
    if (!housingCopies.has(object.material)) housingCopies.set(object.material, object.material.clone());
    object.material = housingCopies.get(object.material)!;
    housingMaterials.add(object.material);
  });
  function setView(next: typeof view, transparency = .78, spread = next === "exploded" ? 1 : 0) {
    view = next;
    separation = spread;
    const nextOpacity = next === "transparent" ? Math.max(.10, 1 - transparency) : 1;
    casing.visible = next === "exterior" || next === "transparent" || next === "exploded";
    cut.visible = next === "section" || next === "exploded";
    fixed.visible = next !== "exterior";
    parts.forEach(part => { part.visible = next !== "exterior"; });
    for (const material of housingMaterials) {
      if (opacity !== nextOpacity) {
        material.transparent = nextOpacity < 1;
        material.depthWrite = nextOpacity === 1;
        material.opacity = nextOpacity;
        material.needsUpdate = true;
      }
    }
    opacity = nextOpacity;
    body.position.y = .97 * spread;
    body.position.z = .09 * spread;
    bodyHardware.position.copy(body.position);
    block.visible = next !== "exploded";
  }

  function animate(time: number, strength: number, scenario: ValveScenario, magnified = false, visibility = 1) {
    if (level !== strength || mechanism !== scenario || comparisonVisibility !== visibility) {
      level = strength;
      mechanism = scenario;
      comparisonVisibility = visibility;
      parameters = valveParameters(strength, scenario);
      ground.roughness = .23 + .36 * parameters.roughness;
      for (const land of lands) land.morphTargetInfluences![0] = parameters.groove;
      for (const [i, scratch] of scratches.entries()) {
        scratch.visible = parameters.scratch > (i % 6) * .075;
        scratch.scale.set(.55 + .45 * parameters.scratch, .6 + 1.1 * parameters.groove, .45 + 1.6 * parameters.groove);
      }
      for (const [i, deposit] of deposits.entries()) {
        deposit.visible = parameters.varnish > (i % 12) * .047;
        deposit.scale.set(.032, .003 + .008 * parameters.varnish, .009).multiplyScalar(.53 + parameters.varnish);
      }
      const surfaceCoverage = Math.min(1, Math.max(parameters.varnish, parameters.particles) * visibility);
      for (const film of films) film.object.visible = surfaceCoverage >= film.threshold;
      for (const [i, item] of fouling.entries()) {
        item.visible = parameters.sludge > i * .061;
        const variation = .72 + .29 * Math.abs(Math.sin(i * 23));
        item.scale.set(.014 + .040 * parameters.sludge, .016 + .029 * parameters.sludge, .013 + .043 * parameters.sludge)
          .multiplyScalar(variation);
      }
      for (const [i, item] of erosion.entries()) {
        item.visible = parameters.erosion > i * .1;
        item.scale.set(.007, .012, .008).multiplyScalar(.6 + parameters.erosion);
      }
      plug.visible = parameters.occluded > .02;
      plug.scale.set(.098, .064, .097).multiplyScalar(parameters.occluded);
    }
    debris.count = Math.min(22, Math.floor(Math.floor(parameters.particles * 22) * visibility));
    const frame = valveFrame(time, parameters, visibility);
    spool.position.set(frame.position, .42 * separation, .36 * separation);
    manifold.position.y = -.52 * separation;
    springPoses.forEach(pose => pose(frame.position, parameters, separation,
      view === "section" || view === "exploded", magnified));
    const showFlow = separation < .01 && view !== "exterior";
    const open = showFlow ? frame.opening : 0;
    const delivery = showFlow ? frame.supply : 0;
    pA(time, frame.branch < 0 ? delivery : 0);
    pB(time, frame.branch > 0 ? delivery : 0, frame.passageArea);
    aT(time, frame.branch > 0 ? open * (delivery / Math.max(open, .001)) : 0);
    bT(time, frame.branch < 0 ? delivery * frame.passageArea : 0, frame.passageArea);
    bypass(time, showFlow ? frame.leak : 0);
  }
  setView("exterior");
  animate(0, 0, "combined");
  return { root, casing, cut, fixed, parts, setView, animate };
}
