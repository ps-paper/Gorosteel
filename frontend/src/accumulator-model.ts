import * as T from "three";
import type { Severity } from "./monitoring";

/*
 * 블래더식 축압기 실사형 내부 모델(사용자 요청, 참고 이미지 기준).
 * - 구성: 절개된 강철 용기(파란 도장 외면·회색 내면) · 고무 가스 블래더(질소) · 작동유 챔버 · 하단 포핏 밸브와 스프링 ·
 *   상단 가스 충전 밸브와 캡 · 압력 게이지(눈금·빨간 저압 구간·바늘).
 * - 좌표: 대시보드 3D(hydraulic-monitor-motion.ts)의 축압기 용기와 같다(축 x=z=0, 블래더 위 끝 y=1.89, 작동유 바닥 y=0.96,
 *   내경 0.118). 그래서 대시보드에서는 용기·게이지 없이(housing:false) 기존 용기 안에 그대로 넣는다.
 * - 단계별 표현(정상·관찰·주의·위험):
 *   블래더 체적(예충전 1/.86/.70/.46), 표면(매끈 → 미세 균열 → 깊은 균열·오일 침투·형상 변형),
 *   작동유(맑은 황색 → 탁한 갈색·슬러지 부유물), 맥동(유입 화살표·게이지 바늘 떨림 폭).
 */
const tau = Math.PI * 2;
const stage: Record<Severity, number> = { normal: 0, observe: 1, caution: 2, risk: 3 };
const preloads = [1, .86, .70, .46];
const squeeze = [.072, .064, .045, .033];
const flutterBar = [2, 6, 16, 34];
const top = 1.89;
const floor = .96;
const bore = .118;

function canvasTexture(draw: (g: CanvasRenderingContext2D, size: number) => void, size = 256) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const g = canvas.getContext("2d");
  if (g) draw(g, size);
  const texture = new T.CanvasTexture(canvas);
  texture.colorSpace = T.SRGBColorSpace;
  texture.wrapS = texture.wrapT = T.RepeatWrapping;
  return texture;
}

/** 결정적 난수(같은 모양이 매번 나오도록). */
function random(seed: number) {
  let value = seed;
  return () => { value = (value * 16807) % 2147483647; return (value - 1) / 2147483646; };
}

/** 블래더 고무 표면: 0 매끈, 1 미세 균열, 2 깊은 균열과 오일 침투 흔적. */
function rubberTexture(level: 0 | 1 | 2) {
  return canvasTexture((g, n) => {
    const r = random(17 + level * 31);
    g.fillStyle = "#1d2024";
    g.fillRect(0, 0, n, n);
    for (let i = 0; i < 900; i++) {
      const shade = 26 + Math.floor(r() * 14);
      g.fillStyle = `rgb(${shade},${shade + 2},${shade + 5})`;
      g.fillRect(r() * n, r() * n, 2, 2);
    }
    if (!level) return;
    const cracks = level === 1 ? 70 : 34;
    for (let i = 0; i < cracks; i++) {
      let x = r() * n, y = r() * n;
      g.beginPath();
      g.moveTo(x, y);
      const steps = level === 1 ? 4 : 9;
      for (let s = 0; s < steps; s++) {
        x += (r() - .5) * (level === 1 ? 14 : 26);
        y += (r() - .5) * (level === 1 ? 14 : 26);
        g.lineTo(x, y);
      }
      g.strokeStyle = level === 1 ? "rgba(150,158,166,.45)" : "rgba(5,5,6,.95)";
      g.lineWidth = level === 1 ? .8 : 2.6;
      g.stroke();
      if (level === 2) { g.strokeStyle = "rgba(140,140,150,.35)"; g.lineWidth = .8; g.stroke(); }
    }
    if (level === 2) for (let i = 0; i < 140; i++) {
      g.fillStyle = `rgba(${190 + r() * 50},${110 + r() * 50},20,${.5 + r() * .45})`;
      g.beginPath();
      g.arc(r() * n, r() * n, 1 + r() * 3, 0, tau);
      g.fill();
    }
  });
}

/** 게이지 눈금판: 0~250 bar, 270° 눈금, 저압(0~40 bar) 빨간 구간. */
function gaugeFace() {
  return canvasTexture((g, n) => {
    const c = n / 2;
    g.fillStyle = "#f3f4f0";
    g.beginPath(); g.arc(c, c, c, 0, tau); g.fill();
    const angle = (bar: number) => T.MathUtils.degToRad(135 + bar / 250 * 270);
    g.strokeStyle = "#d23a2f"; g.lineWidth = n * .05;
    g.beginPath(); g.arc(c, c, c * .78, angle(0), angle(40)); g.stroke();
    g.strokeStyle = "#20252b"; g.fillStyle = "#20252b";
    for (let bar = 0; bar <= 250; bar += 10) {
      const a = angle(bar), major = bar % 50 === 0;
      g.lineWidth = major ? n * .014 : n * .007;
      g.beginPath();
      g.moveTo(c + Math.cos(a) * c * (major ? .66 : .72), c + Math.sin(a) * c * (major ? .66 : .72));
      g.lineTo(c + Math.cos(a) * c * .84, c + Math.sin(a) * c * .84);
      g.stroke();
      if (major) {
        g.font = `bold ${Math.round(n * .085)}px sans-serif`;
        g.textAlign = "center"; g.textBaseline = "middle";
        g.fillText(String(bar), c + Math.cos(a) * c * .5, c + Math.sin(a) * c * .5);
      }
    }
    g.font = `${Math.round(n * .08)}px sans-serif`;
    g.fillText("bar", c, c * 1.42);
  });
}

export function createAccumulatorInternals({ housing = true, gauge: withGauge = true, gaugeYaw = Math.atan2(-.85, 1) } = {}) {
  const root = new T.Group();
  root.name = "accumulator-internals";
  const resources = new Set<{ dispose: () => void }>();
  const keep = <V extends { dispose: () => void }>(value: V) => { resources.add(value); return value; };
  const metal = (color: number, metalness = .85, roughness = .32) => keep(new T.MeshStandardMaterial({ color, metalness, roughness }));
  const steel = metal(0xb9c3cb);
  const brass = metal(0xc79a3a, .9, .28);
  const black = keep(new T.MeshStandardMaterial({ color: 0x15171a, roughness: .55 }));
  const add = (geometry: T.BufferGeometry, material: T.Material, position: T.Vector3Tuple, parent: T.Object3D = root) => {
    const object = new T.Mesh(keep(geometry), material);
    object.position.set(...position);
    parent.add(object);
    return object;
  };

  // ── 용기(절개 단면): 카메라 쪽 약 108°를 잘라 내부가 보이게 한다. ──
  if (housing) {
    const phiStart = gaugeYaw + Math.PI * .3;
    const phiLength = Math.PI * 1.4;
    const outer = [[0, .84], [.07, .845], [.12, .87], [.145, .92], [.148, 1.0], [.148, 1.86], [.142, 1.94], [.11, 2.0], [.05, 2.03], [0, 2.035]];
    const inner = outer.map(([r, y]) => [Math.max(0, r - .018), y + (y > 1.5 ? -.012 : .012)]);
    const lathe = (points: number[][]) => new T.LatheGeometry(points.map(([r, y]) => new T.Vector2(r, y)), 48, phiStart, phiLength);
    add(lathe(outer), keep(new T.MeshStandardMaterial({ color: 0x1f56b8, metalness: .35, roughness: .38 })), [0, 0, 0]);
    add(lathe(inner), keep(new T.MeshStandardMaterial({ color: 0x8e979e, metalness: .7, roughness: .45, side: T.BackSide })), [0, 0, 0]);
    // 절개면(회색 단면 두께).
    const cutMaterial = keep(new T.MeshStandardMaterial({ color: 0x9aa4ab, metalness: .6, roughness: .4, side: T.DoubleSide }));
    for (const phi of [phiStart, phiStart + phiLength]) {
      const shape = new T.Shape();
      outer.forEach(([r, y], i) => i ? shape.lineTo(r, y) : shape.moveTo(r, y));
      [...inner].reverse().forEach(([r, y]) => shape.lineTo(r, y));
      const face = add(new T.ShapeGeometry(shape), cutMaterial, [0, 0, 0]);
      face.rotation.y = phi - Math.PI / 2;
    }
    add(new T.CylinderGeometry(.09, .1, .05, 6), steel, [0, .815, 0]);
    add(new T.CylinderGeometry(.045, .05, .04, 24), steel, [0, 2.045, 0]);
    // 상단 가스 충전 밸브(황동 육각 몸체 + 홈 있는 검은 캡).
    add(new T.CylinderGeometry(.034, .034, .07, 6), brass, [0, 2.1, 0]);
    const cap = add(new T.CylinderGeometry(.03, .03, .05, 20), black, [0, 2.16, 0]);
    for (let i = 0; i < 12; i++) {
      const rib = add(new T.BoxGeometry(.006, .046, .006), black, [Math.cos(i / 12 * tau) * .031, 0, Math.sin(i / 12 * tau) * .031], cap);
      rib.rotation.y = -i / 12 * tau;
    }
  }

  // ── 압력 게이지(황동 엘보 배관 끝) ──
  let needle: T.Object3D | undefined;
  if (withGauge && housing) {
    const side = new T.Vector3(Math.cos(gaugeYaw), 0, -Math.sin(gaugeYaw)); // 화면 기준 오른쪽
    const pipe = new T.CatmullRomCurve3([new T.Vector3(0, 2.09, 0), side.clone().multiplyScalar(.1).setY(2.09),
      side.clone().multiplyScalar(.15).setY(2.12), side.clone().multiplyScalar(.16).setY(2.19)]);
    add(new T.TubeGeometry(pipe, 20, .011, 10), brass, [0, 0, 0]);
    const head = new T.Group();
    head.position.copy(side.clone().multiplyScalar(.16)).setY(2.27);
    head.rotation.y = gaugeYaw;
    root.add(head);
    const caseMesh = add(new T.CylinderGeometry(.085, .085, .03, 40), steel, [0, 0, 0], head);
    caseMesh.rotation.x = Math.PI / 2;
    add(new T.TorusGeometry(.085, .008, 10, 40), metal(0xdfe4e8, .95, .2), [0, 0, .016], head);
    add(new T.CircleGeometry(.078, 40), keep(new T.MeshBasicMaterial({ map: keep(gaugeFace()) })), [0, 0, .0165], head);
    add(new T.CircleGeometry(.078, 40), keep(new T.MeshPhysicalMaterial({ color: 0xffffff, transparent: true, opacity: .12, roughness: .05 })), [0, 0, .021], head);
    needle = new T.Group();
    needle.position.z = .018;
    head.add(needle);
    add(new T.BoxGeometry(.004, .066, .002), keep(new T.MeshBasicMaterial({ color: 0xc62f25 })), [0, .026, 0], needle);
    add(new T.CircleGeometry(.008, 16), black, [0, 0, .002], needle);
  }

  // ── 하단 포핏 밸브와 스프링, 유체 포트 ──
  add(new T.CylinderGeometry(.06, .07, .08, 6), brass, [0, .79, 0]);
  add(new T.CylinderGeometry(.035, .035, .06, 20), steel, [0, .73, 0]);
  const helix = new T.CatmullRomCurve3(Array.from({ length: 121 }, (_, i) => {
    const t = i / 120;
    return new T.Vector3(Math.cos(t * tau * 6) * .033, .835 + t * .1, Math.sin(t * tau * 6) * .033);
  }));
  const spring = add(new T.TubeGeometry(helix, 240, .0045, 6), steel, [0, 0, 0]);
  const poppet = add(new T.CylinderGeometry(.052, .044, .016, 28), steel, [0, .945, 0]);
  add(new T.CylinderGeometry(.008, .008, .12, 10), steel, [0, .89, 0]);

  // ── 작동유 ──
  // 액체 표현: 옆면은 위가 밝고 아래가 진한 그라데이션에 흐르는 소용돌이 결(텍스처 오프셋 애니메이션),
  // 수면은 방사형 격자를 물결·출렁임으로 매 프레임 변형, 기포가 위로 떠오른다.
  const flow = keep(canvasTexture((g, n) => {
    const gradient = g.createLinearGradient(0, 0, 0, n);
    gradient.addColorStop(0, "#ffffff"); gradient.addColorStop(1, "#d8c4a0");
    g.fillStyle = gradient; g.fillRect(0, 0, n, n);
    const r = random(7);
    for (let i = 0; i < 26; i++) {
      const x = r() * n, y = r() * n, w = 30 + r() * 70;
      g.strokeStyle = `rgba(255,255,255,${.12 + r() * .2})`;
      g.lineWidth = 1 + r() * 3;
      g.beginPath(); g.moveTo(x, y);
      g.bezierCurveTo(x + w * .3, y - 18, x + w * .6, y + 18, x + w, y + (r() - .5) * 12);
      g.stroke();
    }
  }));
  flow.wrapT = T.ClampToEdgeWrapping;
  const swirl = keep(canvasTexture((g, n) => {
    g.clearRect(0, 0, n, n);
    const r = random(23);
    for (let i = 0; i < 40; i++) {
      const x = r() * n, y = r() * n;
      g.strokeStyle = `rgba(255,190,80,${.15 + r() * .25})`;
      g.lineWidth = 1 + r() * 2;
      g.beginPath(); g.ellipse(x, y, 8 + r() * 26, 3 + r() * 8, r() * Math.PI, 0, Math.PI * (1 + r()));
      g.stroke();
    }
  }));
  swirl.repeat.set(2, 2);
  const oilMaterial = keep(new T.MeshPhysicalMaterial({ color: 0xf0a51e, map: flow, transparent: true, opacity: .62, roughness: .08, metalness: 0,
    clearcoat: 1, clearcoatRoughness: .05, sheen: .4, sheenColor: new T.Color(0xffd27a),
    emissive: 0x6a3d00, emissiveIntensity: .25, depthWrite: false }));
  const oil = add(new T.CylinderGeometry(bore - .002, bore - .002, 1, 40, 1, true), oilMaterial, [0, 1.2, 0]);
  const swirlMaterial = keep(new T.MeshBasicMaterial({ map: swirl, transparent: true, opacity: .55, depthWrite: false, blending: T.AdditiveBlending }));
  const swirlLayer = add(new T.CylinderGeometry(bore - .006, bore - .006, 1, 40, 1, true), swirlMaterial, [0, 1.2, 0]);
  const surfaceMaterial = keep(new T.MeshPhysicalMaterial({ color: 0xffc44d, transparent: true, opacity: .78, roughness: .04,
    clearcoat: 1, clearcoatRoughness: .02, specularIntensity: 1, depthWrite: false, side: T.DoubleSide }));
  const surfaceGeometry = keep(new T.RingGeometry(0, bore - .002, 48, 10));
  const surfaceBase = Float32Array.from(surfaceGeometry.attributes.position.array);
  const surface = add(surfaceGeometry, surfaceMaterial, [0, 1.2, 0]);
  const bubbles = new T.InstancedMesh(keep(new T.SphereGeometry(.0045, 8, 6)),
    keep(new T.MeshPhysicalMaterial({ color: 0xfff6dc, transparent: true, opacity: .55, roughness: 0, clearcoat: 1 })), 18);
  resources.add(bubbles);
  root.add(bubbles);
  const bubbleSeeds = Array.from({ length: 18 }, (_, i) => { const r = random(301 + i); return [r(), r(), r(), r()]; });
  surface.rotation.x = -Math.PI / 2;
  // 슬러지·이물질(주의 소량, 위험 다량).
  const specks = new T.InstancedMesh(keep(new T.DodecahedronGeometry(.0065, 0)), keep(new T.MeshStandardMaterial({ color: 0x3b2410, roughness: .9 })), 70);
  resources.add(specks);
  root.add(specks);
  const speckSeeds = Array.from({ length: 70 }, (_, i) => { const r = random(101 + i); return [r(), r(), r(), r()]; });
  // 유입·방출 화살표(맥동 방향).
  const arrowMaterial = keep(new T.MeshBasicMaterial({ color: 0xffb21f, transparent: true, opacity: .95 }));
  const arrows = [-.055, .055].map(x => {
    const group = new T.Group();
    group.position.x = x;
    root.add(group);
    add(new T.ConeGeometry(.016, .035, 14), arrowMaterial, [0, .03, 0], group);
    add(new T.CylinderGeometry(.006, .006, .04, 10), arrowMaterial, [0, 0, 0], group);
    return group;
  });

  // ── 가스 블래더(질소): 위가 좁은 배 모양 고무 주머니, 위 끝 고정 ──
  const profile: T.Vector2[] = [];
  // 아래 끝은 뾰족하지 않게 둥근 반구형 마감(축까지 닫아 안쪽이 비치지 않게 한다).
  const shoulder = (t: number) => {
    const body = Math.sin(Math.PI * t) ** .7;
    // 위 끝은 고정 피팅(반경 .03 ≒ 블래더 반경의 .28)과 같은 굵기에서 시작해 어깨로 부드럽게 넓어진다.
    const neck = t < .1 ? .28 + (t / .1) ** 2 * .3 : 1;
    return Math.max(t < .1 ? .28 : .02, Math.min(neck, body * (t < .5 ? .92 + t * .16 : 1)));
  };
  const capStart = .8, capRadius = shoulder(capStart);
  profile.push(new T.Vector2(0, 0)); // 윗면을 축까지 막는다(피팅 아래에 가려짐)
  for (let i = 0; i <= 48; i++) {
    const t = i / 48 * capStart;
    profile.push(new T.Vector2(shoulder(t), -t));
  }
  for (let i = 1; i <= 16; i++) {
    const a = i / 16 * Math.PI / 2;
    profile.push(new T.Vector2(capRadius * Math.cos(a), -(capStart + (1 - capStart) * Math.sin(a))));
  }

  const bladderGeometry = keep(new T.LatheGeometry(profile, 48));
  const base = Float32Array.from(bladderGeometry.attributes.position.array);
  const textures = [keep(rubberTexture(0)), keep(rubberTexture(1)), keep(rubberTexture(2))];
  textures.forEach(texture => texture.repeat.set(3, 2));
  const rubber = keep(new T.MeshPhysicalMaterial({ side: T.DoubleSide, color: 0xffffff, map: textures[0], roughness: .42, metalness: 0, clearcoat: .55, clearcoatRoughness: .35 }));
  const bladder = new T.Mesh(bladderGeometry, rubber);
  bladder.position.y = top;
  root.add(bladder);
  add(new T.CylinderGeometry(.024, .03, .06, 20), black, [0, top + .03, 0]);
  let shaped = -1;
  function shapeBladder(level: number) {
    if (shaped === level) return;
    shaped = level;
    const position = bladderGeometry.attributes.position;
    const wrinkle = [0, .012, .03, .16][level];
    const sag = [0, 0, .02, .14][level];
    for (let i = 0; i < position.count; i++) {
      const x = base[i * 3], y = base[i * 3 + 1], z = base[i * 3 + 2];
      const phi = Math.atan2(x, z);
      const band = Math.sin(Math.PI * Math.min(1, -y));
      let scale = 1 - wrinkle * band * (.5 + .5 * Math.sin(phi * 7 + y * 18));
      scale *= 1 + sag * band * Math.sin(phi + 1.3) - sag * .5 * band * Math.cos(y * 9);
      position.setXYZ(i, x * scale, y, z * scale);
    }
    position.needsUpdate = true;
    bladderGeometry.computeVertexNormals();
    rubber.map = textures[level >= 3 ? 2 : level >= 2 ? 1 : 0];
    rubber.needsUpdate = true;
    const dirty = level >= 3;
    oilMaterial.color.setHex(dirty ? 0x7a4a12 : level === 2 ? 0xd28d1d : 0xf0a51e);
    oilMaterial.opacity = dirty ? .82 : .62;
    surfaceMaterial.color.setHex(dirty ? 0x8a5a1a : 0xffc44d);
  }

  const matrix = new T.Matrix4();
  function animate(time: number, severity: Severity) {
    const level = stage[severity];
    shapeBladder(level);
    const preload = preloads[level];
    const wave = (time * .79) % 1;
    const compression = (1 - Math.cos(tau * wave)) * .5;
    const halfHeight = .39 * preload - compression * squeeze[level];
    const height = halfHeight * 2;
    const radius = .108 * (.73 + .27 * preload);
    bladder.scale.set(radius, height, radius);
    const bottom = top - height;
    oil.scale.y = Math.max(.01, bottom + .03 - floor);
    oil.position.y = (floor + bottom + .03) / 2;
    surface.position.y = bottom + .03;
    surface.visible = bottom > floor + .02;
    swirlLayer.scale.y = oil.scale.y;
    swirlLayer.position.y = oil.position.y;
    // 유입·방출 속도에 비례한 출렁임: 중심에서 퍼지는 동심 물결 + 한쪽으로 기우는 슬로싱.
    const speed = Math.sin(tau * wave);
    const amp = .004 + Math.abs(speed) * (.004 + level * .003);
    const tilt = speed * (.03 + level * .02);
    const sp = surfaceGeometry.attributes.position;
    for (let i = 0; i < sp.count; i++) {
      const x = surfaceBase[i * 3], y = surfaceBase[i * 3 + 1];
      const d = Math.hypot(x, y) / bore;
      sp.setZ(i, amp * Math.sin(d * 14 - time * 7) * (1 - d * .4) + tilt * x * Math.cos(time * 2.3) + amp * .6 * Math.sin(x * 60 + time * 4) * Math.cos(y * 55 - time * 3));
    }
    sp.needsUpdate = true;
    surfaceGeometry.computeVertexNormals();
    flow.offset.x = time * .03;
    swirl.offset.set(time * .05, (speed > 0 ? -1 : 1) * time * .04);
    swirlMaterial.opacity = level >= 3 ? .15 : .3;
    const depth = Math.max(.02, bottom + .02 - floor);
    for (let i = 0; i < bubbleSeeds.length; i++) {
      const [a, b, c, d] = bubbleSeeds[i];
      const rise = (c + time * (.18 + d * .25)) % 1;
      const angle = a * tau + rise * 3;
      const r = Math.sqrt(b) * (bore - .02);
      matrix.makeScale(.6 + d, .6 + d, .6 + d).setPosition(Math.cos(angle) * r + Math.sin(time * 5 + i) * .003, floor + .01 + rise * depth, Math.sin(angle) * r);
      bubbles.setMatrixAt(i, matrix);
    }
    bubbles.instanceMatrix.needsUpdate = true;
    // 맥동: 유입(블래더 압축) 때 화살표가 위로, 방출 때 아래로. 열화될수록 빠르고 크게.
    const inflow = Math.sin(tau * wave) > 0;
    arrows.forEach((arrow, i) => {
      const travel = (time * (1.2 + level * .35) + i * .5) % 1;
      arrow.rotation.z = inflow ? 0 : Math.PI;
      arrow.position.y = floor + .03 + (inflow ? travel : 1 - travel) * Math.max(.05, bottom - floor - .05);
      arrow.scale.setScalar(.8 + level * .15);
    });
    poppet.position.y = .945 + compression * .006;
    spring.scale.y = 1 - compression * .05;
    const count = [0, 0, 12, 70][level];
    specks.count = count;
    for (let i = 0; i < count; i++) {
      const [a, b, c, d] = speckSeeds[i];
      const angle = a * tau + time * (.1 + d * .2);
      const r = Math.sqrt(b) * (bore - .015);
      const y = floor + .015 + (((c + time * .03 * (d - .5)) % 1) + 1) % 1 * Math.max(.02, bottom - floor - .02);
      matrix.makeRotationY(angle * 3).setPosition(Math.cos(angle) * r, y, Math.sin(angle) * r);
      specks.setMatrixAt(i, matrix);
    }
    specks.instanceMatrix.needsUpdate = true;
    if (needle) {
      const bar = 130 * preload + Math.sin(tau * wave * 2) * flutterBar[level] * .5;
      needle.rotation.z = -T.MathUtils.degToRad(135 + Math.max(0, bar) / 250 * 270) - Math.PI / 2;
    }
  }

  return { root, animate, dispose: () => resources.forEach(resource => resource.dispose()) };
}
