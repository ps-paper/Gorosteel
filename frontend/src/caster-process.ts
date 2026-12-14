import * as T from "three";
import { addIndustrialMesh, batchIndustrialDetails, industrialBox, industrialBoxes, industrialNoise, industrialPlate, industrialRods, industrialSurface, industrialTube } from "./industrial-geometry";
import type { IndustrialBox, IndustrialRod } from "./industrial-geometry";

import { cuttingState, productionConfig as config, productionFrame } from "./production-cycle";
import type { ProductionFrame } from "./production-cycle";

export const casterBed = { z: -8.4, rollY: 1.70, radius: .206, firstSegmentX: -8.80, cutterX: 2.35, exitX: 21.6 };

export function createCasterProcess(line: T.Group, hotSteel: T.MeshStandardMaterial) {
  const { z, rollY, radius, firstSegmentX, cutterX } = casterBed;
  const passY = rollY + radius + config.slabThickness / 2;
  const frame = industrialSurface(0x32454a, .47, .12);
  const steel = industrialSurface(0x767f80, .48, .77);
  const graphite = industrialSurface(0x282e2c, .67, .41);
  const refractory = industrialSurface(0x54463e, .89, .08);
  const oxide = industrialSurface(0x624c3b, .72, .31);
  const safety = industrialSurface(0x9e7534, .56, .09);
  const copper = industrialSurface(0x835238, .49, .65);

  const upstream = new T.Group();
  upstream.name = "래들·턴디시·주형 및 2차 냉각";
  line.add(upstream);
  const bendRadius = 3.05;
  const tangentX = firstSegmentX - .42;
  const towerX = tangentX - bendRadius;
  const bend = Array.from({ length: 21 }, (_, i) => {
    const angle = Math.PI * i / 40;
    return new T.Vector3(tangentX - bendRadius * Math.cos(angle), passY + bendRadius * (1 - Math.sin(angle)), z);
  });
  const tower: IndustrialBox[] = [];
  const anchors: IndustrialRod[] = [];
  for (const x of [towerX - 1.44, towerX + 1.44]) for (const dz of [-1.76, 1.76]) {
    tower.push({ at: [x, 3.67, z + dz], size: [.47, 7.42, .25] });
    for (const flange of [-.23, .23]) tower.push({ at: [x + flange, 3.67, z + dz], size: [.092, 7.42, .55] });
    tower.push({ at: [x, .10, z + dz], size: [.84, .36, .78] });
    for (const dx of [-.30,.30]) anchors.push({ from: [x + dx,.27,z+dz+.27], to: [x + dx,.39,z+dz+.27], radius:.052 });
  }
  for (const level of [3.56, 5.68, 7.15]) {
    for (const dz of [-1.76, 1.76]) tower.push({ at: [towerX, level, z + dz], size: [3.25, .29, .28] });
    for (const dx of [-1.44, 1.44]) tower.push({ at: [towerX + dx, level, z], size: [.27, .28, 3.82] });
  }
  industrialBoxes(upstream, frame, tower, "주조 타워 H형강 및 작업층 거더");
  industrialRods(upstream, steel, anchors, "타워 앵커 볼트", 6);
  industrialRods(upstream, frame, [-1.78, 1.78].flatMap(dz => [
    { from: [towerX - 1.4, .35, z+dz], to: [towerX + 1.4, 3.52, z+dz], radius:.091 },
    { from: [towerX + 1.4, 3.65, z+dz], to: [towerX - 1.4, 5.68, z+dz], radius:.081 },
  ]), "주조 타워 가새", 6);

  const ladle = new T.Group();
  ladle.position.set(towerX, 8.36, z);
  const ladleProfile = [[0,-.98],[.78,-.98],[.97,-.79],[1.09,.65],[1.15,.77],[1.15,.91],[1.01,.91],[.95,.77],[.84,-.57],[0,-.57]];
  addIndustrialMesh(ladle, new T.LatheGeometry(ladleProfile.map(([r,y])=>new T.Vector2(r,y)), 36), oxide, [0,0,0], "래들 테이퍼 외함과 내벽");
  for (const [r,y] of [[1.11,.76],[.99,.02],[.94,-.48]]) {
    const rim = addIndustrialMesh(ladle, new T.TorusGeometry(r,.063,8,36), graphite, [0,y,0], "래들 보강 밴드");
    rim.rotation.x = Math.PI / 2;
  }
  industrialRods(ladle, steel, [{ from: [-1.36,.32,0], to: [-.94,.32,0], radius:.20 },
    { from: [.94,.32,0], to: [1.36,.32,0], radius:.20 }], "래들 지지 트러니언", 14);
  industrialRods(ladle, graphite, [{ from: [0,-.96,0], to: [0,-1.63,0], radius:.16 }], "내화 주입관", 18);
  upstream.add(ladle);
  for (const side of [-1, 1]) {
    const x = towerX + side * 1.48;
    industrialBox(upstream, frame, [x, 7.90, z], [.37, 1.49, .58], .042, "래들 지지 암");
    industrialBox(upstream, graphite, [x, 8.61, z], [.43, .21, .58], .034, "트러니언 새들 받침");
    industrialRods(upstream, frame, [{
      from: [x, 7.20, z + 1.65], to: [x, 8.21, z+.19], radius: .087,
    }], "래들 지지 암 가새", 8);
  }
  const tundish = new T.Group();
  tundish.name = "턴디시 및 주형";
  upstream.add(tundish);
  const vessel = new T.Shape();
  vessel.moveTo(-1.48,.45); vessel.lineTo(1.48,.45); vessel.lineTo(1.18,-.42);
  vessel.lineTo(-1.18,-.42); vessel.closePath();
  const tundishShell = new T.ExtrudeGeometry(vessel,{ depth:1.52, bevelEnabled:true, bevelSegments:2, steps:1, bevelSize:.038, bevelThickness:.033 });
  addIndustrialMesh(tundish,tundishShell,refractory,[towerX,6.30,z-.76],"내화 턴디시 하우징");
  industrialBox(tundish, graphite, [towerX,6.78,z],[3.12,.13,1.72],.037,"턴디시 덮개와 보강 가장자리");
  industrialBox(tundish, copper, [towerX,5.51,z],[.94,.56,1.96],.035,"수냉 구리 주형");
  industrialBox(tundish, steel, [towerX,5.78,z],[1.16,.14,2.14],.025,"주형 상부 체결 플랜지");
  industrialPlate(upstream,[towerX,5.67,z+1.93],1.85,.26,["CCM-01", "LADLE / TUNDISH / MOLD"]);
  industrialBoxes(upstream, graphite, Array.from({length:18},(_,i)=>({
    at:[towerX-1.66+i*.195,5.79,z+2.17], size:[.087,.095,.69],
  })), "주형 정비 데크 그레이팅");
  industrialRods(upstream, safety, [.42,.90].map(h=>({
    from:[towerX-1.7,5.83+h,z+2.51], to:[towerX+1.7,5.83+h,z+2.51], radius:.032,
  })), "작업층 난간");
  industrialRods(upstream, safety, [-1.65,0,1.65].map(dx=>({
    from:[towerX+dx,5.8,z+2.51], to:[towerX+dx,6.77,z+2.51], radius:.026,
  })), "작업층 난간 지주");
  const ladderX = towerX + 1.53;
  industrialRods(upstream, safety, [-.22,.22].map(dx=>({
    from:[ladderX+dx,.04,z+1.98], to:[ladderX+dx,6.22,z+1.98], radius:.036,
  })), "고정 사다리 세로대");
  industrialRods(upstream, steel, Array.from({length:20},(_,i)=>({
    from:[ladderX-.22,.24+i*.29,z+1.98], to:[ladderX+.22,.24+i*.29,z+1.98], radius:.018,
  })), "고정 사다리 발판");

  const guideRolls: IndustrialRod[] = [];
  const curveFrames: IndustrialBox[] = [];
  for (let i=0; i<bend.length; i+=2) {
    const p = bend[i];
    const angle = Math.PI*i/40;
    const v = new T.Vector3(-Math.cos(angle),-Math.sin(angle),0);
    for(const side of [-1,1]){
      const a = p.clone().addScaledVector(v,.325*side);
      guideRolls.push({from:[a.x,a.y,z-1.06],to:[a.x,a.y,z+1.06],radius:.151});
    }
    for(const dz of [-1.16,1.16]) curveFrames.push({at:[p.x,p.y,z+dz],size:[.43,.78,.30],rotation:angle-Math.PI/2});
  }
  industrialBoxes(upstream, frame, curveFrames, "곡선형 가이드 롤 지지 베어링 프레임");
  industrialRods(upstream, steel, guideRolls, "2차 냉각 구간 상하부 롤", 16);
  for (const dz of [-1.28,1.28]) industrialTube(upstream, graphite, bend.map(p=>[p.x,p.y,z+dz]), .115, "곡선 세그먼트 측면 프레임");
  industrialTube(upstream, steel, [[towerX-1.08,6.4,z-1.94],[towerX-1.08,3.12,z-1.94],[-10.5,3.09,z-1.47],[-9.3,3.09,-9.88]], .067, "주형 및 세그먼트 냉각수 공급");
  industrialRods(upstream, steel, bend.filter((_,i)=>i%4===0).map(p=>({
    from:[p.x,p.y+.46,z-1.32],to:[p.x,p.y+.25,z-.63],radius:.025,
  })), "2차 냉각 분사 노즐", 8);

  const hotRibbon = new T.BufferGeometry();
  const ribbonPoints = [...bend, new T.Vector3(cutterX,passY,z)];
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const longitudinal = [0];
  for (let i = 1; i < ribbonPoints.length; i++)
    longitudinal.push(longitudinal[i - 1] + ribbonPoints[i - 1].distanceTo(ribbonPoints[i]));
  for (const [i,p] of ribbonPoints.entries()) {
    const angle = Math.min(Math.PI / 2, i * Math.PI / 40);
    for (const [side, edge] of [[1,-1],[1,1],[-1,1],[-1,-1]]) {
      positions.push(p.x + side * config.slabThickness / 2 * Math.cos(angle), p.y + side * config.slabThickness / 2 * Math.sin(angle), z + edge * config.slabWidth / 2);
      // 측면이 텍스처 한 줄만 샘플링하면 균열이 세로 줄무늬가 되므로, 하면 정점의 v를 안쪽으로 당겨 측면에 띠를 할당한다.
      const v = side > 0 ? (edge > 0 ? 1 : 0) : (edge > 0 ? .88 : .12);
      uvs.push(longitudinal[i] / longitudinal[longitudinal.length - 1], v);
    }
    if (i) for (let face = 0; face < 4; face++) {
      const a = (i - 1) * 4 + face;
      const b = (i - 1) * 4 + (face + 1) % 4;
      indices.push(a, b, a + 4, b, b + 4, a + 4);
    }
  }
  const strandVertices = new T.Float32BufferAttribute(positions, 3).setUsage(T.DynamicDrawUsage);
  hotRibbon.setAttribute("position", strandVertices);
  hotRibbon.setAttribute("uv",new T.Float32BufferAttribute(uvs,2));
  hotRibbon.setIndex(indices);
  hotRibbon.computeVertexNormals();
  const strandMaterial = hotSteel.clone();
  strandMaterial.side = T.DoubleSide;
  // 연속주편 길이(약 15m)에 텍스처 한 장을 늘리면 줄무늬가 생기므로, 슬래브와 같은 축척(4.65m당 1회)으로 반복한다.
  const strandLength = longitudinal[longitudinal.length - 1];
  const strandRepeat = strandLength / config.targetSlabLength;
  const strandMaps = [hotSteel.emissiveMap, hotSteel.map, hotSteel.bumpMap].map(map => {
    if (!map) return undefined;
    const tiled = map.clone();
    tiled.wrapS = T.RepeatWrapping;
    tiled.repeat.x = strandRepeat;
    tiled.needsUpdate = true;
    return tiled;
  });
  const movingHeat = strandMaps[0];
  if (movingHeat) strandMaterial.emissiveMap = movingHeat;
  if (strandMaps[1]) strandMaterial.map = strandMaps[1];
  if (strandMaps[2]) strandMaterial.bumpMap = strandMaterial.roughnessMap = strandMaps[2];
  const ribbon = addIndustrialMesh(line, hotRibbon, strandMaterial, [0,0,0], "연속주편");
  ribbon.castShadow = false;
  ribbon.frustumCulled = false;
  const front = addIndustrialMesh(line, new T.BoxGeometry(1, config.slabThickness, config.slabWidth),
    hotSteel, [0, passY, z], "절단 중인 선단");
  const bridge = addIndustrialMesh(line, new T.BoxGeometry(config.kerfWidth, config.slabThickness, 1),
    strandMaterial, [0, passY, z], "절단 전 연결부");
  front.castShadow = bridge.castShadow = false;
  const hotEdge = new T.MeshStandardMaterial({color: 0x6d3020, roughness: .82, emissive: 0xff5c20, emissiveIntensity: 1.1});
  const kerfEdge = addIndustrialMesh(line, new T.PlaneGeometry(1, config.slabThickness), hotEdge,
    [0, passY, z], "진행 중인 절단면");
  kerfEdge.rotation.y = Math.PI / 2;
  kerfEdge.castShadow = false;
  const strandEndMaterial = hotEdge.clone();
  const strandCap = addIndustrialMesh(line, new T.PlaneGeometry(config.slabWidth, config.slabThickness),
    strandEndMaterial, [0, passY, z], "연속주편 선단면");
  strandCap.rotation.y = Math.PI / 2;
  strandCap.castShadow = false;

  const downstream = new T.Group();
  downstream.name = "인발·교정 및 절단·배기";
  line.add(downstream);
  const pressX = -3.4;
  industrialBoxes(downstream, frame, [-1.24,1.24].map(dz=>({
    at:[pressX,1.79,z+dz],size:[1.87,3.41,.33],
  })), "인발 교정기 측면 프레임");
  industrialBox(downstream,frame,[pressX,3.24,z],[1.87,.36,2.82],.041,"교정기 상부 요크");
  industrialRods(downstream,steel,[-.57,0,.57].map(dx=>({
    from:[pressX+dx,2.40,z-1.16],to:[pressX+dx,2.40,z+1.16],radius:.222,
  })), "인발기 상부 압하 롤", 24);
  industrialRods(downstream,graphite,[-.60,.60].map(dx=>({
    from:[pressX+dx,2.63,z],to:[pressX+dx,3.12,z],radius:.135,
  })), "인발기 압하 실린더", 14);
  industrialPlate(downstream,[pressX,3.27,z+1.43],1.36,.22,["WITHDRAWAL", "STRAIGHTENER"]);
  const carriage = new T.Group();
  carriage.name = "동기 주행 절단기";
  downstream.add(carriage);
  for (const dz of [-1.70,1.70]){
    industrialBox(downstream, steel, [cutterX + 1.25,.26,z+dz],[4.6,.15,.26],.018,"절단기 길이 방향 주행 레일");
    industrialBox(carriage, graphite, [cutterX,.49,z+dz],[.72,.31,.43],.03,"주행 대차 및 구동 보호 커버");
    industrialBox(carriage, steel, [cutterX-.31,.53,z+dz],[.23,.22,.26],.025,"주행 구동 감속기");
    industrialBox(carriage,frame,[cutterX,1.95,z+dz],[.34,3.9,.45],.035,"절단기 문형 기둥");
    industrialBox(downstream,graphite,[cutterX,.19,z+dz],[.83,.42,.75],.031,"절단기 가이드 베이스");
  }
  industrialBox(carriage,frame,[cutterX,3.74,z],[.79,.42,3.77],.046,"절단기 횡행 레일");
  industrialRods(carriage,steel,[3.67,3.90].map(y=>({
    from:[cutterX+.13,y,z-1.61],to:[cutterX+.13,y,z+1.61],radius:.055,
  })), "토치 캐리지 가이드", 14);
  const torch = new T.Group();
  const cuttingY = passY + config.slabThickness / 2 + 1.42;
  torch.position.set(cutterX, cuttingY + .22, z);
  industrialBox(carriage, graphite, [cutterX-.22,3.965,z],[.26,.03,2.95],.008,"케이블 캐리어 받침 트레이");
  industrialBox(downstream, graphite, [cutterX+1.05, .41, z],[3.4,.16,1.84],.02,"절단 슬래그 수집 트레이");
  industrialBoxes(downstream, industrialSurface(0x1a1714, .95, .1), Array.from({ length: 9 }, (_, i) => ({
    at: [cutterX + .1 + i * .36 + (i % 3) * .05, .495, z - .6 + ((i * 37) % 11) / 9], size: [.22 + (i % 4) * .06, .012, .16 + (i % 3) * .05],
  })), "슬래그 퇴적 및 그을음");
  industrialBox(torch, steel, [.16,.15,0],[.15,.37,.24],.025,"토치 높이 조절 가이드");
  industrialTube(torch, graphite, [[-.15,.26,.09],[-.26,.04,.12],[-.16,-.44,.10],[0,-.56,.02]], .029,"가스 호스");
  industrialTube(torch, steel, [[.08,.23,-.10],[.20,-.05,-.12],[.12,-.28,-.10]], .013,"토치 전기 배선");
  industrialRods(torch, steel, [{from:[0,-1.31,0],to:[0,-1.40,0],radius:.067}],"교체형 토치 노즐",12);
  industrialBox(torch,graphite,[0,0,0],[.24,.38,.43],.027,"절단 토치 캐리지");
  industrialRods(torch,copper,[{from:[0,-.14,0],to:[0,-1.38,0],radius:.052}],"절단 토치",16);
  carriage.add(torch);
  industrialPlate(carriage,[cutterX,3.78,z+1.91],.72,.22,["CUT-01"]);
  // ── 횡행 트롤리와 토치 승강 장치: 트롤리는 폭 방향(z)으로만, 토치는 그 아래에서 상하로 움직인다.
  const trolley = new T.Group();
  trolley.name = "토치 횡행 트롤리";
  carriage.add(trolley);
  industrialBox(trolley, graphite, [cutterX, 3.47, 0], [.42, .12, .40], .02, "횡행 트롤리 본체");
  industrialBox(trolley, steel, [cutterX - .17, 3.38, 0], [.12, .14, .16], .015, "횡행 구동 모터");
  addIndustrialMesh(trolley, new T.CylinderGeometry(.06, .06, .18, 14), steel, [cutterX + .16, 3.33, 0], "토치 승강 실린더 본체");
  const liftRod = addIndustrialMesh(trolley, new T.CylinderGeometry(.022, .022, 1, 10), steel, [cutterX + .16, 3.2, 0], "토치 승강 실린더 로드");
  // ── 열 차폐판: 토치 통과 슬롯 양옆 수평 판, 문형 기둥 안쪽 수직 판
  industrialBoxes(carriage, steel, [-.36, .36].map(dx => ({ at: [cutterX + dx, 3.30, z], size: [.38, .025, 3.25] })), "수평 열 차폐판");
  industrialBoxes(carriage, steel, [-1.44, 1.44].map(dz => ({ at: [cutterX, 2.55, z + dz], size: [.52, 1.35, .025] })), "기둥 열 차폐판");
  // ── 케이블 캐리어(드래그 체인): 고정단 F, 이동단 M, 루프 위치 P = (L - πr + F + M) / 2
  const chainRadius = .09, chainFixed = z - 1.2, chainSpan = 3.6, chainLinks = 34;
  const chain = new T.InstancedMesh(new T.BoxGeometry(.2, .05, .085), graphite, chainLinks);
  chain.name = "케이블 캐리어 체인";
  chain.instanceMatrix.setUsage(T.DynamicDrawUsage);
  chain.frustumCulled = false;
  carriage.add(chain);
  const hoseSegments = 10;
  const hoses = [0x2f6e9b, 0x8f2f2a].map((color, index) => {
    const mesh = new T.InstancedMesh(new T.CylinderGeometry(.016, .016, 1, 8), industrialSurface(color, .62, .05), hoseSegments);
    mesh.name = index ? "연료 가스 호스" : "산소 호스";
    mesh.instanceMatrix.setUsage(T.DynamicDrawUsage);
    mesh.frustumCulled = false;
    carriage.add(mesh);
    return mesh;
  });
  // ── 절단 위치 감지 센서: 목표 길이 지점에서 슬래브 선단을 감지하는 광전 센서
  const sensorX = cutterX + config.targetSlabLength + config.kerfWidth - config.castingSpeed * config.synchronization / 2;
  industrialBox(downstream, frame, [sensorX, 1.25, z + 1.62], [.12, 2.1, .12], .015, "위치 감지 센서 기둥");
  industrialBox(downstream, frame, [sensorX, 1.25, z - 1.62], [.12, 2.1, .12], .015, "위치 감지 반사판 기둥");
  const sensorLamp = new T.MeshStandardMaterial({ color: 0x1d2a22, emissive: 0x2fbf6a, emissiveIntensity: .6, roughness: .5 });
  addIndustrialMesh(downstream, new T.BoxGeometry(.16, .14, .1), sensorLamp, [sensorX, 2.12, z + 1.55], "위치 감지 센서 헤드");
  const beamMaterial = new T.LineBasicMaterial({ color: 0xff3b2f, transparent: true, opacity: .0, depthWrite: false, toneMapped: false });
  const beam = new T.Line(new T.BufferGeometry().setFromPoints([new T.Vector3(sensorX, 2.12, z + 1.5), new T.Vector3(sensorX, 2.12, z - 1.56)]), beamMaterial);
  beam.name = "위치 감지 광선";
  downstream.add(beam);
  // ── 안전 펜스와 안전 통로(작업자 측)
  const fenceZ = z + 2.45;
  const fencePosts = Array.from({ length: 7 }, (_, i) => cutterX - 1.4 + i * .97);
  industrialRods(downstream, safety, fencePosts.map(x => ({ from: [x, 0, fenceZ], to: [x, 1.15, fenceZ], radius: .028 })), "절단기 안전 펜스 지주", 8);
  industrialRods(downstream, safety, [.45, .8, 1.12].map(h => ({ from: [fencePosts[0], h, fenceZ], to: [fencePosts[6], h, fenceZ], radius: .02 })), "절단기 안전 펜스 난간", 8);
  industrialBoxes(downstream, safety, [fenceZ + .35, fenceZ + 1.25].map(zz => ({ at: [cutterX + 1.5, .012, zz], size: [6.2, .006, .07] })), "안전 통로 바닥 표시선");
  // The flare sits at the torch tip and the sparks fall below the cut face.
  const flare = addIndustrialMesh(torch, new T.ConeGeometry(.057, .14, 8),
    new T.MeshBasicMaterial({ color: 0xffdb9d, toneMapped: false }), [0, -1.43, 0], "절단 불꽃");
  flare.rotation.z = Math.PI;
  flare.castShadow = false;
  flare.visible = false;
  const sparkCount = 40;
  const slagCount = 28;
  const sparkVertices = new T.BufferAttribute(new Float32Array(sparkCount * 6), 3).setUsage(T.DynamicDrawUsage);
  const sparkColors = new T.BufferAttribute(new Float32Array(sparkCount * 6), 3).setUsage(T.DynamicDrawUsage);
  const sparkGeometry = new T.BufferGeometry();
  sparkGeometry.setAttribute("position", sparkVertices);
  sparkGeometry.setAttribute("color", sparkColors);
  const sparks = new T.LineSegments(sparkGeometry, new T.LineBasicMaterial({
    vertexColors: true, transparent: true, opacity: .86, depthWrite: false, toneMapped: false,
    blending: T.AdditiveBlending,
  }));
  sparks.name = "절단부 비산광";
  sparks.frustumCulled = false;
  sparks.visible = false;
  torch.add(sparks);
  const slagPositions = new T.BufferAttribute(new Float32Array(slagCount * 3), 3).setUsage(T.DynamicDrawUsage);
  const slagColors = new T.BufferAttribute(new Float32Array(slagCount * 3), 3).setUsage(T.DynamicDrawUsage);
  const slagGeometry = new T.BufferGeometry();
  slagGeometry.setAttribute("position", slagPositions);
  slagGeometry.setAttribute("color", slagColors);
  const slag = new T.Points(slagGeometry, new T.PointsMaterial({
    size: .035, vertexColors: true, transparent: true, depthWrite: false, toneMapped: false, blending: T.AdditiveBlending,
  }));
  slag.name = "용융 슬래그 낙하";
  slag.frustumCulled = false;
  slag.visible = false;
  downstream.add(slag);
  const glowData = new Uint8Array(32 * 32 * 4);
  for (let gy = 0; gy < 32; gy++) for (let gx = 0; gx < 32; gx++) {
    const fall = Math.max(0, 1 - Math.hypot(gx / 15.5 - 1, gy / 15.5 - 1));
    glowData.set([255, 190, 120, Math.round(fall ** 2.2 * 255)], (gy * 32 + gx) * 4);
  }
  const glowTexture = new T.DataTexture(glowData, 32, 32);
  glowTexture.needsUpdate = true;
  const cutGlow = new T.Sprite(new T.SpriteMaterial({ map: glowTexture, color: 0xffa860, transparent: true,
    depthWrite: false, blending: T.AdditiveBlending, toneMapped: false }));
  cutGlow.name = "절단점 순간 발광";
  cutGlow.scale.setScalar(.34);
  cutGlow.visible = false;
  downstream.add(cutGlow);
  const hoodProfile = [[0,0],[1.26,0],[1.26,.13],[.53,.84],[.53,1.11],[.46,1.11],[.46,.79],[1.15,.09],[1.15,0]];
  const hood = new T.LatheGeometry(hoodProfile.slice(1).map(([r,y])=>new T.Vector2(r,y)), 29);
  const hoodMesh = addIndustrialMesh(downstream,hood,steel,[cutterX,4.07,z],"절단기 집진 후드");
  hoodMesh.scale.z = 1.28;
  industrialTube(downstream, graphite, [[cutterX,5.13,z],[cutterX,6.1,z],[cutterX,6.52,z-.40],[cutterX,6.52,z-4.7],
    [cutterX+.55,7.0,z-5.3],[cutterX+.55,9.55,z-5.3],[9.8,9.55,z-5.3],[10.56,10.14,z-5.3],[10.56,17.7,z-5.3]], .36, "집진 덕트 및 천장 배기 라이저", true);
  industrialRods(downstream,frame,[3.2,6.2,10.0].map(x=>({
    from:[x,9.83,z-5.3],to:[x,17.35,z-5.3],radius:.045,
  })), "배기 덕트 행거", 8);
  batchIndustrialDetails(upstream);
  batchIndustrialDetails(downstream);

  const fogData = new Uint8Array(64*64*4);
  for(let y=0;y<64;y++) for(let x=0;x<64;x++){
    const u=x/63,v=y/63;
    const falloff=Math.max(0,1-Math.hypot((u-.5)*2,(v-.5)*2));
    const alpha=falloff**2*(.52+.48*industrialNoise(u,v,9,41));
    fogData.set([209,218,218,Math.round(alpha*255)],(y*64+x)*4);
  }
  const mistTexture=new T.DataTexture(fogData,64,64);
  mistTexture.colorSpace=T.SRGBColorSpace;
  mistTexture.magFilter=mistTexture.minFilter=T.LinearFilter;
  mistTexture.needsUpdate=true;
  const mist = new T.Group();
  mist.name="2차 냉각 국부 수증기";
  mist.visible=false;
  upstream.add(mist);
  const plumes=Array.from({length:6},(_,i)=>{
    const puff=new T.Sprite(new T.SpriteMaterial({map:mistTexture,transparent:true,opacity:.24,depthWrite:false}));
    puff.position.set(towerX+.65+i*.37,3.05,z-.22);
    mist.add(puff);
    return puff;
  });
  const exhaust = Array.from({ length: 8 }, () => {
    const sprite = new T.Sprite(new T.SpriteMaterial({map:mistTexture, color:0x949395, transparent:true, depthWrite:false}));
    sprite.visible = false;
    downstream.add(sprite);
    return { sprite, birth: -10, x: 0, z: 0 };
  });
  const cutLight = new T.PointLight(0xff742b, 0, 4.6, 1.6);
  cutLight.position.y = -1.36;
  torch.add(cutLight);
  const hosePose = new T.Object3D();
  const up = new T.Vector3(0, 1, 0);
  const [hoseA, hoseB, hoseC, hoseSag, hoseP0, hoseP1, hoseDir] = Array.from({ length: 7 }, () => new T.Vector3());
  const bezier = (a: T.Vector3, b: T.Vector3, c: T.Vector3, t: number, out: T.Vector3) =>
    out.set(0, 0, 0).addScaledVector(a, (1 - t) ** 2).addScaledVector(b, 2 * (1 - t) * t).addScaledVector(c, t * t);
  let smokeClock = -1;
  let smokeCursor = 0;
  return {
    reset() {
      smokeClock = -1;
      smokeCursor = 0;
      for (const puff of exhaust) puff.birth = -10;
    },
    setMistVisible(visible: boolean) { mist.visible = visible; },
    update(seconds: number, frame: ProductionFrame, detail: "low" | "standard" | "high"){
      const split = frame.cutting || frame.state === "PREHEATING";
      const endX = cutterX + frame.front;
      const cutX = cutterX + frame.sled;
      const band = config.slabWidth * frame.cuttingProgress;
      const strandEnd = split ? cutX : endX;
      for (let i = strandVertices.count - 4; i < strandVertices.count; i++) strandVertices.setX(i, strandEnd);
      strandVertices.needsUpdate = true;
      // 텍스처를 주편 이동량만큼 밀어 표면 무늬가 롤과 같은 속도로 흐르게 한다.
      const flow = -((frame.accumulatedCastLength / strandLength * strandRepeat) % 1);
      for (const map of strandMaps) if (map) map.offset.x = flow;
      front.visible = bridge.visible = split;
      strandCap.visible = !split;
      strandCap.position.x = endX;
      strandEndMaterial.emissiveIntensity = frame.cutSlabCount
        ? .24 + .95 * Math.exp(-(seconds - frame.releaseAt) * config.coolingRate) : .35;
      kerfEdge.visible = frame.cutting && band > .001;
      if (split) {
        const frontStart = cutX + config.kerfWidth;
        front.scale.x = endX - frontStart;
        front.position.x = (endX + frontStart) / 2;
        bridge.position.set(cutX + config.kerfWidth / 2, passY, z + band / 2);
        bridge.scale.z = config.slabWidth - band;
        kerfEdge.position.set(cutX + .001, passY, z - (config.slabWidth - band) / 2);
        kerfEdge.scale.x = band;
      }

      carriage.position.x = frame.sled;
      torch.position.y = cuttingY + .24 * (1 - frame.torchIn);
      torch.position.z = z - config.slabWidth / 2 - .21 * (1 - frame.torchIn) + band * frame.torchIn;
      flare.visible = frame.heat;
      const state = cuttingState(seconds, frame);
      const detecting = state === "POSITION_DETECTION";
      beamMaterial.opacity = detecting ? .9 : .18;
      sensorLamp.emissive.setHex(detecting ? 0xffb020 : 0x2fbf6a);
      sensorLamp.emissiveIntensity = detecting ? 1.6 : .6;
      // 트롤리·승강 로드·드래그 체인·호스는 토치 좌표를 따라 매 프레임 재배치(객체 재생성 없음)
      trolley.position.z = torch.position.z;
      const torchTop = torch.position.y + .19;
      liftRod.scale.y = Math.max(.05, 3.24 - torchTop);
      liftRod.position.y = (3.24 + torchTop) / 2;
      const moving = torch.position.z;
      const loop = (chainSpan + chainFixed + moving) / 2;
      const lower = loop - chainFixed, upper = loop - moving, arc = Math.PI * chainRadius;
      const total = lower + arc + upper;
      for (let i = 0; i < chainLinks; i++) {
        const s = (i + .5) / chainLinks * total;
        let cy: number, cz: number, tilt = 0;
        if (s < lower) { cy = 4.0; cz = chainFixed + s; }
        else if (s < lower + arc) {
          const a = (s - lower) / chainRadius;
          cy = 4.0 + chainRadius - Math.cos(a) * chainRadius; cz = loop + Math.sin(a) * chainRadius; tilt = a;
        } else { cy = 4.0 + 2 * chainRadius; cz = loop - (s - lower - arc); tilt = Math.PI; }
        hosePose.position.set(cutterX - .22, cy, cz);
        hosePose.rotation.set(-tilt, 0, 0);
        hosePose.scale.set(1, 1, 1);
        hosePose.updateMatrix();
        chain.setMatrixAt(i, hosePose.matrix);
      }
      chain.instanceMatrix.needsUpdate = true;
      for (const [h, hose] of hoses.entries()) {
        const start = hoseA.set(cutterX - .22 + h * .05, 4.0 + 2 * chainRadius, moving + .03 - h * .06);
        const end = hoseB.set(cutterX - .1 + h * .05, torchTop + .02, torch.position.z - .1 + h * .2);
        const mid = hoseC.copy(start).lerp(end, .5).add(hoseSag.set(-.28, -.1, 0));
        for (let k = 0; k < hoseSegments; k++) {
          const t0 = k / hoseSegments, t1 = (k + 1) / hoseSegments;
          bezier(start, mid, end, t0, hoseP0);
          bezier(start, mid, end, t1, hoseP1);
          hosePose.position.copy(hoseP0).add(hoseP1).multiplyScalar(.5);
          hosePose.quaternion.setFromUnitVectors(up, hoseDir.copy(hoseP1).sub(hoseP0).normalize());
          hosePose.scale.set(1, hoseP0.distanceTo(hoseP1) * 1.08, 1);
          hosePose.updateMatrix();
          hose.setMatrixAt(k, hosePose.matrix);
        }
        hose.instanceMatrix.needsUpdate = true;
      }
      const particleBudget = detail === "low" ? 0 : detail === "standard" ? .6 : 1;
      sparks.visible = frame.cutting && particleBudget > 0;
      const flicker = .82 + .18 * Math.sin(seconds * 31) * Math.sin(seconds * 17.3);
      cutLight.intensity = frame.heat && detail !== "low" ? (frame.cutting ? 6.5 * flicker : 2.4) : 0;
      cutGlow.visible = frame.cutting && detail !== "low";
      if (cutGlow.visible) {
        cutGlow.position.set(cutX + config.kerfWidth / 2, passY + config.slabThickness / 2 + .01, torch.position.z);
        cutGlow.material.opacity = .55 + .3 * flicker;
      }
      slag.visible = frame.cutting && particleBudget > 0;
      if (slag.visible) {
        // 무상태 파티클: 각 입자의 나이는 seconds로부터 계산되므로 누적·누수 없이 고정 개수만 재사용된다.
        const active = Math.round(slagCount * particleBudget);
        const kerfBottom = passY - config.slabThickness / 2;
        for (let i = 0; i < slagCount; i++) {
          const life = .9;
          const age = ((seconds + i * .1371) % life);
          const born = productionFrame(Math.max(0, seconds - age));
          const fall = Math.min(age * age * 4.9, kerfBottom - .5);
          const landed = fall >= kerfBottom - .5;
          const x0 = cutterX + born.sled + config.kerfWidth / 2 + Math.sin(i * 7.1) * .012;
          const z0 = z - config.slabWidth / 2 + config.slabWidth * born.cuttingProgress;
          slagPositions.setXYZ(i, x0 + age * .05 * Math.sin(i * 3.3), kerfBottom - fall, z0 + Math.cos(i * 5.7) * .02);
          const glow = i < active && born.cutting ? (landed ? Math.max(0, 1 - (age - Math.sqrt((kerfBottom - .5) / 4.9)) * 2.2) : 1) : 0;
          slagColors.setXYZ(i, glow, glow * (landed ? .32 : .55), glow * .12);
        }
        slagPositions.needsUpdate = true;
        slagColors.needsUpdate = true;
      }
      if (frame.heat) flare.scale.setScalar(.92 + .08 * Math.sin(seconds * 12));
      if (sparks.visible) {
        const activeSparks = Math.round(sparkCount * particleBudget);
        for (let i = 0; i < sparkCount; i++) {
          const age = (seconds * 4.2 + i * .618) % 1;
          const emission = productionFrame(Math.max(0, seconds - age * .24));
          const worldX = cutterX + emission.sled + age * Math.sin(i * 3.21) * .23;
          const x = worldX - cutX;
          const nearestRoll = -4.66 + Math.round((worldX + 4.66) / .87) * .87;
          const hitRoll = Math.abs(nearestRoll - worldX) < radius && age > .39;
          const drop = -.24 - 1.43 - age * (.13 + .68 * age);
          const spread = (emission.cuttingProgress - frame.cuttingProgress) * config.slabWidth +
            age * Math.cos(i * 2.39) * .26;
          const brightness = i < activeSparks && emission.cutting && !hitRoll ? 1 - age : 0;
          sparkVertices.setXYZ(i * 2, x, drop, spread);
          sparkVertices.setXYZ(i * 2 + 1, x, drop + .068, spread);
          sparkColors.setXYZ(i * 2, brightness, brightness ** 2 * .48, brightness ** 3 * .12);
          sparkColors.setXYZ(i * 2 + 1, brightness * .6, brightness ** 2 * .21, brightness ** 3 * .06);
        }
        sparkVertices.needsUpdate = true;
        sparkColors.needsUpdate = true;
      }
      if (frame.cutting && detail !== "low" && seconds - smokeClock > (detail === "high" ? .15 : .29)) {
        const puff = exhaust[smokeCursor++ % exhaust.length];
        Object.assign(puff, { birth: seconds, x: cutX, z: torch.position.z });
        smokeClock = seconds;
      }
      for (const puff of exhaust) {
        const age = (seconds - puff.birth) / 1.45;
        puff.sprite.visible = detail !== "low" && age >= 0 && age < 1;
        if (!puff.sprite.visible) continue;
        puff.sprite.position.set(T.MathUtils.lerp(puff.x, cutterX, age * age),
          T.MathUtils.lerp(passY + .18, 4.32, age), T.MathUtils.lerp(puff.z, z, age));
        puff.sprite.scale.setScalar(.23 + age * .78);
        puff.sprite.material.opacity = Math.sin(Math.PI * age) * .26;
      }
      if (!mist.visible) return;
      for(const [i,puff] of plumes.entries()){
        puff.visible=detail==="high" || i<3;
        const phase=(seconds*.28+i*.213)%1;
        puff.position.set(towerX+.57+i*.36+phase*.60,2.82+phase*2.08,z-.26+phase*.23);
        puff.scale.setScalar(.71+phase*1.36);
        puff.material.opacity=Math.sin(Math.PI*phase)*.31;
      }
    },
  };
}
