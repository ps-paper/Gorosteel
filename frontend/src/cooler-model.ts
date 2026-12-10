import * as T from "three";
import type { Severity } from "./monitoring";

/**
 * 현장 냉각기(공랭식 오일 쿨러)를 기준으로 재구성한 내부 모델.
 * 앞면(+z) 팬이 공기를 빨아들여 코어(핀 + 오일 튜브)를 통과시키고, 뒤로 더워진 공기가 빠져나간다.
 * 열화는 색만 바꾸지 않고 동작으로 보여 준다(현장 점검에서 확인하는 근거 기준).
 * - 핀 막힘: 공기에 섞인 먼지가 코어 앞면에 쌓이고, 막힌 칸의 공기는 코어 앞에서 멈칫하다 흩어진다.
 * - 풍량 저하: 팬 회전과 공기 흐름이 느려지고, 심하면 팬이 흔들린다.
 * - 냉각 부족: 오일이 튜브를 지나도 출구까지 충분히 식지 않고(주황 유지), 코어가 열을 띤다.
 * 크기 기준(월드 단위 근사): 폭 1.1 · 높이 .84 · 깊이 .6, 앞면 +z.
 */
/** 비교 화면에 붙이는 현장 근거 설명(등급별 애니메이션이 보여 주는 내용). */
export const coolerAlertNotes: Record<"caution" | "risk", string> = {
  caution: "핀 일부에 먼지가 쌓여 막힌 칸의 공기가 코어 앞에서 흩어지고, 팬이 느려져 오일이 출구에서도 덜 식습니다.",
  risk: "코어 대부분이 막혀 소수의 칸으로만 공기가 지나가고, 팬이 느리게 흔들리며 오일이 거의 식지 않은 채 나갑니다.",
};

export const coolerSize = new T.Vector3(1.1, .84, .6);

const efficiency: Record<Severity, number> = { normal: 1, observe: .78, caution: .48, risk: .18 };
const blockedCells: Record<Severity, number> = { normal: 0, observe: 3, caution: 8, risk: 15 };
const columns = 5;
const rows = 4;
const airPerCell = 3;
const oilCount = 42;
const dustCount = 18;
const hot = new T.Color("#ff7a2f");
const cool = new T.Color("#3aa6f0");
const freshAir = new T.Color("#d9f1ff");
const warmAir = new T.Color("#ffb27a");
// 막히는 순서(칸 번호)를 고정해 같은 등급이면 늘 같은 위치가 막히게 한다.
const blockOrder = [7, 12, 1, 18, 10, 3, 16, 5, 14, 8, 19, 0, 11, 6, 15, 2, 13, 9, 17, 4];

export function createCoolerInternals({ housing = false } = {}) {
  const root = new T.Group();
  root.name = "cooler-internals";
  const resources = new Set<{ dispose(): void }>();
  const material = (color: string, metalness = .5, roughness = .45) => {
    const result = new T.MeshStandardMaterial({ color, metalness, roughness });
    resources.add(result);
    return result;
  };
  const geometry = <G extends T.BufferGeometry>(value: G) => { resources.add(value); return value; };
  const add = (parent: T.Object3D, shape: T.BufferGeometry, surface: T.Material, x: number, y: number, z: number) => {
    const mesh = new T.Mesh(shape, surface);
    mesh.position.set(x, y, z);
    mesh.castShadow = mesh.receiveShadow = true;
    parent.add(mesh);
    return mesh;
  };

  const halfW = coolerSize.x / 2;
  const halfH = coolerSize.y / 2;
  const coreFront = -.02;
  const coreBack = -.22;
  const coreX = halfW - .07;
  const coreY = halfH - .08;

  // 하우징(비교 화면용): 뒤판·옆 프레임·앞 팬 가드. 앞판이 없는 단면 형태로 내부가 보이게 한다.
  if (housing) {
    const dark = material("#23272b", .35, .6);
    const frame = material("#3a4047", .55, .45);
    add(root, geometry(new T.BoxGeometry(coolerSize.x, coolerSize.y, .03)), dark, 0, 0, -coolerSize.z / 2 + .015);
    for (const x of [-halfW + .02, halfW - .02])
      add(root, geometry(new T.BoxGeometry(.04, coolerSize.y, coolerSize.z)), frame, x, 0, 0);
    for (const y of [-halfH + .02, halfH - .02])
      add(root, geometry(new T.BoxGeometry(coolerSize.x, .04, coolerSize.z)), frame, 0, y, 0);
    const guard = material("#2b3036", .6, .4);
    const ring = add(root, geometry(new T.TorusGeometry(.35, .014, 8, 48)), guard, 0, 0, coolerSize.z / 2 - .02);
    ring.castShadow = false;
    for (let i = 0; i < 3; i++) {
      const spoke = add(root, geometry(new T.CylinderGeometry(.006, .006, .7, 6)), guard, 0, 0, coolerSize.z / 2 - .02);
      spoke.rotation.z = i * Math.PI / 3;
    }
  }

  // 코어: 세로 핀 묶음(알루미늄) + 그 사이를 지나는 오일 튜브.
  const finMaterial = material("#b9c4cc", .72, .32);
  finMaterial.emissive.set("#ff5a1f");
  finMaterial.emissiveIntensity = 0;
  // 핀 사이로 오일 튜브 흐름이 보이도록 반투명하게 둔다.
  finMaterial.transparent = true;
  finMaterial.opacity = .5;
  finMaterial.depthWrite = false;
  const finCount = 44;
  const fins = new T.InstancedMesh(geometry(new T.BoxGeometry(.006, coreY * 2, coreFront - coreBack)), finMaterial, finCount);
  const matrix = new T.Matrix4();
  for (let i = 0; i < finCount; i++) {
    matrix.makeTranslation(-coreX + (2 * coreX) * i / (finCount - 1), 0, (coreFront + coreBack) / 2);
    fins.setMatrixAt(i, matrix);
  }
  fins.castShadow = fins.receiveShadow = true;
  root.add(fins);
  resources.add(fins);

  // 오일 튜브: 6단 왕복(서펜타인). 반투명 관 안으로 오일 입자가 흐른다.
  const passes = 6;
  const tubeZ = (coreFront + coreBack) / 2;
  const points: T.Vector3[] = [new T.Vector3(-halfW - .08, coreY - .04, tubeZ)];
  for (let pass = 0; pass < passes; pass++) {
    const y = coreY - .04 - pass * ((coreY * 2 - .08) / (passes - 1));
    const fromLeft = pass % 2 === 0;
    points.push(new T.Vector3(fromLeft ? -coreX : coreX, y, tubeZ), new T.Vector3(fromLeft ? coreX : -coreX, y, tubeZ));
  }
  points.push(new T.Vector3(-halfW - .08, points[points.length - 1].y, tubeZ));
  const path = new T.CatmullRomCurve3(points, false, "catmullrom", .08);
  const tubeMaterial = material("#c98a52", .55, .35);
  tubeMaterial.transparent = true;
  tubeMaterial.opacity = .42;
  tubeMaterial.depthWrite = false;
  add(root, geometry(new T.TubeGeometry(path, 220, .021, 10, false)), tubeMaterial, 0, 0, 0).castShadow = false;
  // 입구(위, 뜨거운 오일)·출구(아래) 포트
  const port = material("#8d969e", .75, .3);
  for (const point of [points[0], points[points.length - 1]]) {
    const fitting = add(root, geometry(new T.CylinderGeometry(.034, .034, .1, 14)), port, point.x + .03, point.y, point.z);
    fitting.rotation.z = Math.PI / 2;
  }

  const sphere = geometry(new T.SphereGeometry(1, 10, 8));
  const particleMaterial = new T.MeshBasicMaterial({ color: "#ffffff" });
  resources.add(particleMaterial);
  const oil = new T.InstancedMesh(sphere, particleMaterial, oilCount);
  oil.instanceColor = new T.InstancedBufferAttribute(new Float32Array(oilCount * 3), 3);
  root.add(oil);
  resources.add(oil);

  // 팬: 앞면 슈라우드 안에서 회전. 열화 시 느려지고(풍량 저하) 위험 단계에서는 흔들린다.
  const fan = new T.Group();
  fan.position.set(0, 0, .15);
  root.add(fan);
  const fanMaterial = material("#4b5259", .6, .4);
  add(fan, geometry(new T.CylinderGeometry(.07, .07, .07, 20)), fanMaterial, 0, 0, 0).rotation.x = Math.PI / 2;
  for (let i = 0; i < 7; i++) {
    const blade = new T.Group();
    blade.rotation.z = i * Math.PI * 2 / 7;
    const vane = add(blade, geometry(new T.BoxGeometry(.25, .085, .012)), fanMaterial, .18, 0, 0);
    vane.rotation.x = .42;
    fan.add(blade);
  }
  const shroud = add(root, geometry(new T.TorusGeometry(.33, .022, 10, 56)), material("#30363c", .5, .5), 0, 0, .15);
  shroud.castShadow = false;

  // 공기 흐름: 코어 앞면을 5×4 칸으로 나누고 칸마다 입자가 앞→뒤로 통과한다.
  const airCount = columns * rows * airPerCell;
  const air = new T.InstancedMesh(sphere, particleMaterial, airCount);
  air.instanceColor = new T.InstancedBufferAttribute(new Float32Array(airCount * 3), 3);
  root.add(air);
  resources.add(air);
  const cells = Array.from({ length: columns * rows }, (_, index) => ({
    x: -coreX + .1 + (2 * coreX - .2) * (index % columns) / (columns - 1),
    y: -coreY + .08 + (2 * coreY - .16) * Math.floor(index / columns) / (rows - 1),
    order: blockOrder.indexOf(index),
  }));

  // 막힘(오염물): 막힌 칸 앞면에 먼지 덩어리가 붙어 있고, 공기에 섞인 먼지가 날아와 들러붙는다.
  const debrisMaterial = material("#6b5844", .05, .92);
  const debris = new T.InstancedMesh(geometry(new T.DodecahedronGeometry(1, 0)), debrisMaterial, columns * rows * 3);
  root.add(debris);
  resources.add(debris);
  const dust = new T.InstancedMesh(sphere, debrisMaterial, dustCount);
  root.add(dust);
  resources.add(dust);

  const position = new T.Vector3();
  const scale = new T.Vector3();
  const quaternion = new T.Quaternion();
  const color = new T.Color();
  const hidden = new T.Matrix4().makeScale(0, 0, 0);
  let lastSeverity: Severity | undefined;

  /** 분해 보기: 팬은 앞으로, 코어는 뒤로 벌린다(0~1). */
  function setSpread(value: number) {
    // 팬(슈라우드 포함)은 앞으로 빼서 따로 보이게 한다.
    fan.position.z = .15 + .45 * value;
    shroud.position.z = .15 + .45 * value;
    // 열교환 핀 묶음은 오일 튜브에서 뒤로 빼 따로 보이게 한다.
    fins.position.z = -.3 * value;
  }

  function animate(time: number, severity: Severity = "normal") {
    const e = efficiency[severity];
    const blocked = blockedCells[severity];
    const isBlocked = (order: number) => order >= 0 && order < blocked;

    // 팬 회전(풍량). 위험 단계에서는 축 흔들림을 더한다.
    // 화면 갱신(약 30fps·비교 화면 2배속)에서 날개가 거꾸로 도는 것처럼 보이지 않도록(스트로보 효과) 회전 속도를 낮게 둔다.
    const fanSpeed = 1 + 3 * e;
    fan.rotation.z = -time * fanSpeed;
    const wobble = severity === "risk" ? .035 : severity === "caution" ? .012 : 0;
    fan.rotation.x = wobble * Math.sin(time * 23);
    fan.rotation.y = wobble * Math.cos(time * 19);

    // 코어 열: 냉각이 부족할수록 핀이 열을 띠며 천천히 맥동한다.
    finMaterial.emissiveIntensity = (1 - e) * (.22 + .08 * Math.sin(time * 2.4));

    // 오일: 입구는 뜨겁고, 코어를 지나며 식는다. 효율이 낮으면 출구까지 뜨거운 색이 남는다.
    const outlet = color.copy(hot).lerp(cool, e).clone();
    for (let i = 0; i < oilCount; i++) {
      const u = (i / oilCount + time * .06) % 1;
      path.getPointAt(u, position);
      scale.setScalar(.017);
      matrix.compose(position, quaternion, scale);
      oil.setMatrixAt(i, matrix);
      color.copy(hot).lerp(outlet, T.MathUtils.smoothstep(u, .05, .95));
      oil.setColorAt(i, color);
    }
    oil.instanceMatrix.needsUpdate = true;
    if (oil.instanceColor) oil.instanceColor.needsUpdate = true;

    // 공기: 앞(+z)에서 들어와 코어를 지나 뒤로 빠진다. 막힌 칸은 코어 앞에서 멈칫하다 옆으로 흩어지며 사라진다.
    const front = coolerSize.z / 2 + .08;
    const back = -coolerSize.z / 2 - .12;
    const airSpeed = .12 + .5 * e;
    let index = 0;
    for (const [cellIndex, cell] of cells.entries()) {
      const stuck = isBlocked(cell.order);
      for (let k = 0; k < airPerCell; k++, index++) {
        const phase = (time * airSpeed + k / airPerCell + cellIndex * .137) % 1;
        if (!stuck) {
          position.set(cell.x, cell.y, T.MathUtils.lerp(front, back, phase));
          const heated = T.MathUtils.smoothstep(position.z, coreFront + .02, coreBack - .02);
          color.copy(freshAir).lerp(warmAir, heated * (.35 + .65 * e));
          scale.setScalar(.012);
        } else {
          // 코어 앞면까지 와서 멈추고, 옆으로 흩어지며 사라진다.
          const reach = Math.min(1, phase / .55);
          const spill = Math.max(0, (phase - .55) / .45);
          const side = Math.sin(cellIndex * 3.1 + k) > 0 ? 1 : -1;
          position.set(
            cell.x + side * .09 * spill + .008 * Math.sin(time * 30 + k),
            cell.y + .05 * spill * Math.cos(cellIndex + k),
            T.MathUtils.lerp(front, coreFront + .03, reach) + .05 * spill,
          );
          color.copy(freshAir).multiplyScalar(.85);
          scale.setScalar(.012 * (1 - spill));
        }
        matrix.compose(position, quaternion, scale);
        air.setMatrixAt(index, matrix);
        air.setColorAt(index, color);
      }
    }
    air.instanceMatrix.needsUpdate = true;
    if (air.instanceColor) air.instanceColor.needsUpdate = true;

    // 먼지 덩어리(막힌 칸)는 등급이 바뀔 때만 다시 배치한다.
    if (severity !== lastSeverity) {
      let slot = 0;
      for (const [cellIndex, cell] of cells.entries()) {
        for (let k = 0; k < 3; k++, slot++) {
          if (!isBlocked(cell.order)) { debris.setMatrixAt(slot, hidden); continue; }
          const angle = cellIndex * 2.3 + k * 2.1;
          position.set(cell.x + .045 * Math.cos(angle), cell.y + .04 * Math.sin(angle), coreFront + .018);
          quaternion.setFromEuler(new T.Euler(angle, angle * .7, 0));
          scale.set(.034, .026, .016).multiplyScalar(.8 + .3 * ((k + cellIndex) % 3) / 2);
          matrix.compose(position, quaternion, scale);
          debris.setMatrixAt(slot, matrix);
        }
      }
      quaternion.identity();
      debris.instanceMatrix.needsUpdate = true;
      lastSeverity = severity;
    }

    // 공기에 섞여 날아와 막힌 칸에 들러붙는 먼지(열화 단계에서만).
    const targets = cells.filter(cell => isBlocked(cell.order));
    for (let i = 0; i < dustCount; i++) {
      if (!targets.length) { dust.setMatrixAt(i, hidden); continue; }
      const cell = targets[i % targets.length];
      const phase = (time * (.18 + .1 * e) + i / dustCount) % 1;
      position.set(
        cell.x + .06 * Math.sin(i * 1.7) * (1 - phase),
        cell.y + .05 * Math.cos(i * 2.3) * (1 - phase),
        T.MathUtils.lerp(front + .05, coreFront + .025, phase),
      );
      scale.setScalar(.008 * (phase < .92 ? 1 : (1 - phase) / .08));
      matrix.compose(position, quaternion, scale);
      dust.setMatrixAt(i, matrix);
    }
    dust.instanceMatrix.needsUpdate = true;
  }

  function dispose() {
    resources.forEach(resource => resource.dispose());
  }

  animate(0);
  return { root, animate, setSpread, dispose };
}

export type CoolerInternals = ReturnType<typeof createCoolerInternals>;
