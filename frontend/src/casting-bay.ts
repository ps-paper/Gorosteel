import * as T from "three";
import { createCastingLine } from "./casting-line";
import { createCastingUtilities } from "./casting-utilities";
import { createServiceGallery } from "./foundry-gallery";
import { createAccessInfrastructure, createTrenchedFloor } from "./plant-access";
import { coolerMount, plant, stationFoundation } from "./casting-layout";
import { addIndustrialMesh, industrialBox, industrialBoxes, industrialNoise, industrialPlate, industrialRods, industrialSurface } from "./industrial-geometry";
import { applyFoundryFloorFinish, industrialFinish } from "./industrial-finishes";
import type { IndustrialBox, IndustrialRod } from "./industrial-geometry";

function concreteTexture() {
  const size = 256;
  const pixels = new Uint8Array(size * size * 4);
  let seed = 103589;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const u = x / size, v = y / size;
    const light = 108 + ((seed >>> 24) - 128) * .085
      + 26 * industrialNoise(u, v, 5, 76) + 19 * industrialNoise(u, v, 13, 29)
      + 11 * industrialNoise(u, v, 37, 7);
    const offset = (x + size * y) * 4;
    pixels[offset] = light;
    pixels[offset + 1] = light * 1.01;
    pixels[offset + 2] = light * 1.02;
    pixels[offset + 3] = 255;
  }
  const texture = new T.DataTexture(pixels, size, size);
  texture.wrapS = texture.wrapT = T.RepeatWrapping;
  texture.repeat.set(14, 17);
  texture.magFilter = T.LinearFilter;
  texture.minFilter = T.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}

export function createCastingBay(scene: T.Scene, usePhotoTextures = true) {
  const root = new T.Group();
  root.name = "연속주조 설비 보조 유압 스테이션";
  scene.add(root);
  const texture = concreteTexture();
  const floorMaterial = industrialSurface(0x889095, .88);
  applyFoundryFloorFinish(floorMaterial);
  floorMaterial.map = texture;
  floorMaterial.bumpMap = texture;
  floorMaterial.bumpScale = .015;
  const concrete = addIndustrialMesh(root, createTrenchedFloor(), floorMaterial, [0, 0, 0], "산업용 콘크리트");
  concrete.castShadow = false;
  const loadedMaps: T.Texture[] = [];
  let disposed = false;
  if (usePhotoTextures) {
    const loader = new T.TextureLoader();
    Promise.allSettled(["floor-color.jpg", "floor-normal.jpg", "floor-arm.jpg"]
      .map(file => loader.loadAsync(import.meta.env.BASE_URL + "assets/foundry/" + file))).then(results => {
      const [color, normal, arm] = results.map(result => result.status === "fulfilled" ? result.value : undefined);
      for (const map of [color, normal, arm]) {
        if (!map) continue;
        if (disposed) { map.dispose(); continue; }
        map.wrapS = map.wrapT = T.RepeatWrapping;
        map.repeat.set(38, 52.5);
        map.anisotropy = 4;
        loadedMaps.push(map);
      }
      if (disposed || !color || !normal || !arm) return;
      color.colorSpace = T.SRGBColorSpace;
      floorMaterial.color.set(0xe0e5e8);
      floorMaterial.map = color;
      floorMaterial.bumpMap = null;
      floorMaterial.normalMap = normal;
      floorMaterial.normalScale.set(.62, .62);
      floorMaterial.roughness = .95;
      floorMaterial.roughnessMap = arm;
      floorMaterial.aoMap = arm;
      floorMaterial.aoMapIntensity = .58;
      floorMaterial.needsUpdate = true;
    });
  }

  const graphite = industrialSurface(0x2d3a43, .76, .31);
  const beams = industrialFinish(0x52616a, "paint");
  const zinc = industrialFinish(0x879398, "brushed");
  const anchors = industrialFinish(0x7b858a, "joint");
  const siding = industrialFinish(0x626c70, "paint");
  const railPaint = industrialFinish(0xa78526, "paint");
  const seamPaint = industrialSurface(0x475155, .95);
  const lightPanels = new T.MeshBasicMaterial({ color: 0xd3dee5, toneMapped: false });
  const station = new T.Group();
  station.name = "CCM-HPU-01 통합 유압 스테이션";
  root.add(station);

  const { x1, x2, z1, z2 } = stationFoundation;
  const centerX = (x1 + x2) / 2;
  const width = x2 - x1;
  const depth = z2 - z1;
  const base = industrialBox(station, industrialSurface(0x82827a, .9), [centerX, -.066, 0], [width, .124, depth], .022, "공통 콘크리트 기초");
  const skid = new T.Group();
  skid.name = "공통 강재 스키드";
  station.add(skid);
  const frame = industrialFinish(0x284251, "paint");
  const flange = industrialFinish(0x365769, "paint");
  industrialBoxes(skid, frame, [-1.30, 1.30].map(z => ({
    at: [centerX, .072, z], size: [width - .18, .125, .076],
  })), "종방향 채널 웨브");
  industrialBoxes(skid, flange, [-1.30, 1.30].flatMap(z => [.009, .135].map(y => ({
    at: [centerX, y, z], size: [width - .18, .025, .19],
  }))), "종방향 채널 플랜지");
  const crossMembers = [2.62, plant.cooler[0] - .49, plant.cooler[0] + .49, 4.48];
  industrialBoxes(skid, frame, crossMembers.map(x => ({
    at: [x, .086, 0], size: [.115, .153, 2.52],
  })), "냉각기 확장부 횡보");
  industrialBoxes(skid, flange, [-1, 1].map(side => ({
    at: [plant.cooler[0], coolerMount.top - .065, plant.cooler[2] + side * .30],
    size: [coolerMount.width, .13, .145],
  })), "냉각기 고정용 사각강관");
  industrialBoxes(skid, flange, [-2.24, 2.62, 4.43].flatMap(x => [-1.30, 1.30].map(z => ({
    at: [x, .013, z], size: [.29, .035, .29],
  }))), "스키드 앵커 플레이트");
  industrialRods(skid, anchors, [-2.24, 2.62, 4.43].flatMap(x => [-1.30, 1.30].flatMap(z => [-.105,.105].map(dx => ({
    from: [x+dx,.028,z], to: [x+dx,.067,z], radius: .029,
  })))), "공통 기초 앵커 볼트", 6);
  const contactPixels = new Uint8Array(64 * 64 * 4);
  for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) {
    const insetX = Math.abs(x / 31.5 - 1);
    const insetY = Math.abs(y / 31.5 - 1);
    const offset = (y * 64 + x) * 4;
    contactPixels[offset] = 23;
    contactPixels[offset + 1] = 28;
    contactPixels[offset + 2] = 32;
    contactPixels[offset + 3] = Math.round(Math.max(0, 1 - Math.max(insetX, insetY)) ** .67 * 125);
  }
  const contactMap = new T.DataTexture(contactPixels, 64, 64);
  contactMap.magFilter = contactMap.minFilter = T.LinearFilter;
  contactMap.needsUpdate = true;
  const contact = addIndustrialMesh(station, new T.PlaneGeometry(width - .05, depth - .07),
    new T.MeshBasicMaterial({ map: contactMap, transparent: true, depthWrite: false }), [centerX, -.003, 0], "스키드 접촉 음영");
  contact.rotation.x = -Math.PI / 2;
  contact.castShadow = false;
  const seams: IndustrialBox[] = [];
  for (let i = -3; i <= 3; i++) seams.push({ at: [i * 4.8, -.082, -8], size: [.023, .006, 42] });
  for (let i = -4; i <= 1; i++) seams.push({ at: [0, -.081, i * 4.8], size: [30, .006, .025] });
  industrialBoxes(station, seamPaint, seams, "콘크리트 신축 이음");
  industrialBox(station, graphite, [0, -.081, 2.72], [5.9, .012, .21], 0, "배수로");
  industrialBoxes(station, zinc, Array.from({ length: 66 }, (_, i) => ({
    at: [-2.9 + i * .089, -.074, 2.72], size: [.035, .012, .19],
  })), "배수 그레이팅");

  const access = createAccessInfrastructure(root, !usePhotoTextures);

  const hall = new T.Group();
  hall.name = "제철소 연속주조 생산동";
  hall.scale.y = 1.23;
  root.add(hall);
  const frames: IndustrialBox[] = [];
  const structure: IndustrialRod[] = [];
  const fixtures: IndustrialBox[] = [];
  const baseBolts: IndustrialRod[] = [];
  const corrugation: IndustrialBox[] = [];
  const roofHeight = 15.2;
  const bayFrames = Array.from({ length: 11 }, (_, i) => 11 - i * 7.5);
  for (const z of bayFrames) {
    for (const x of [-15.2, 15.2]) {
      frames.push({ at: [x, 7.2, z], size: [.66, 14.1, .17] });
      for (const offset of [-.33, .33]) frames.push({ at: [x + offset, 7.2, z], size: [.103, 14.1, .62] });
      frames.push({ at: [x, .11, z], size: [1.05, .38, 1.08] });
      frames.push({ at: [x, .33, z], size: [.90, .075, .88] });
      for (const dx of [-.38, .38]) for (const dz of [-.34, .34])
        baseBolts.push({ from: [x + dx, .34, z + dz], to: [x + dx, .46, z + dz], radius: .050 });
      for (const side of [-1, 1]) frames.push({ at: [x + side * .28, 12.05, z], size: [.56, .38, .71] });
    }
    frames.push({ at: [0, roofHeight - 1.53, z], size: [30.7, .20, .25] });
    for (const side of [-1, 1]) {
      structure.push({ from: [0, roofHeight + .58, z], to: [side * 15.2, roofHeight - 1.30, z], radius: .11 });
      for (let i = 0; i < 6; i++) {
        const next = (i + 1) * 2.53;
        structure.push({ from: [side * i * 2.53, roofHeight - 1.51, z],
          to: [side * next, roofHeight + .58 - next * .124, z], radius: .078 });
      }
      fixtures.push({ at: [side * 6.1, roofHeight - 1.75, z], size: [.66, .08, .34] });
    }
  }
  const columns = industrialBoxes(hall, beams, frames, "H형 기둥·베이스 플레이트·크레인 지지보");
  industrialRods(hall, anchors, baseBolts, "기둥 베이스 앵커", 6);
  industrialRods(hall, beams, structure, "용접 강재 지붕 트러스", 6);
  industrialBoxes(hall, lightPanels, fixtures, "고천장 LED 조명");
  const liner = industrialSurface(0x485660, .77, .28);
  const wallRun = (x:number, start:number, end:number):IndustrialBox => ({at:[x,3.36,(start+end)/2],size:[.31,6.9,end-start]});
  const exitStart=plant.exitZ-plant.exitHalfWidth, exitEnd=plant.exitZ+plant.exitHalfWidth;
  const walls = industrialBoxes(hall, siding, [
    ...[-1, 1].flatMap(side => [
      { at: [side * 15.6, 11.60, -25], size: [.31, 4.55, 78] } as IndustrialBox,
      { at: [side * 8.7, 15, -25], size: [13.7, .23, 78] } as IndustrialBox,
    ]),
    wallRun(-15.6,-64.5,exitStart), wallRun(-15.6,exitEnd,17.4),
    wallRun(15.6,-64.5,-11.5), wallRun(15.6,-5.3,exitStart), wallRun(15.6,exitEnd,17.4),
    { at: [15.6, 5.1, -8.4], size: [.31, 3.41, 6.2] },
    ...[-15.6,15.6].map(x=>({at:[x,4.63,plant.exitZ],size:[.31,4.28,2.60]} satisfies IndustrialBox)),
    { at: [0, 6.6, -64.5], size: [31.5, 13.4, .31] },
    { at: [0, 6.6, 17.4], size: [31.5, 13.4, .31] },
  ], "골강판 벽체와 지붕");
  for (const x of [-15.41, 15.41]) for (let i = 0; i < 154; i++) {
    const z = 13 - i * .50;
    if ((z < exitStart || z > exitEnd) && (x < 0 || z < -11.5 || z > -5.3)) corrugation.push({ at: [x, 3.36, z], size: [.09, 6.75, .071] });
    corrugation.push({ at: [x, 11.60, z], size: [.09, 4.53, .071] });
  }
  industrialBoxes(hall, liner, corrugation, "골강판 리브");
  industrialBoxes(hall, lightPanels, bayFrames.flatMap(z => [
    { at: [-15.53, 8.24, z - 2.4], size: [.12, 2.35, 6.9] } as IndustrialBox,
    { at: [15.53, 8.24, z - 2.4], size: [.12, 2.35, 6.9] } as IndustrialBox,
    { at: [0, 15.25, z - 2.4], size: [3.65, .08, 6.8] } as IndustrialBox,
  ]), "측벽 창과 연속 천장 채광창");
  industrialBoxes(hall, beams, [-12.8, -8.3, -3.7, 3.7, 8.3, 12.8].map(x => ({
    at: [x, 14.52, -25], size: [.14, .19, 78],
  })), "지붕 종방향 퍼린");
  industrialBoxes(hall, graphite, [-14.7, 14.7].map(x => ({
    at: [x, 12.24, -25], size: [.27, .42, 78],
  })), "천장 크레인 주행 레일");
  for (const [i, z] of [-12.6, -38.8].entries()) {
    industrialBoxes(hall, railPaint, [
      { at: [0, 12.64, z], size: [29.62, .81, .56] },
      { at: [0, 12.64, z - 1.52], size: [29.62, .81, .56] },
      { at: [3.7, 13.08, z - .75], size: [1.48, .31, 2.04] },
    ], "천장 크레인 거더 및 트롤리");
    industrialRods(hall, graphite, [{ from: [3.7, 12.94, z - .75], to: [3.7, 10.05, z - .75], radius: .025 }], "크레인 권상 로프", 8);
    const hook = addIndustrialMesh(hall, new T.TorusGeometry(.19, .048, 9, 20, Math.PI * 1.58), graphite, [3.7, 9.83, z - .75], "크레인 후크");
    hook.rotation.z = Math.PI * .63;
    industrialPlate(hall, [-2, 12.67, z + .287], 1.12, .31, [`CCM-CR-0${i + 1}`], "#716027", "#f8e4a5");
  }
  industrialBoxes(hall, graphite, [
    { at: [-12.75, 6.45, -26], size: [.48, .12, 73] },
    { at: [-13.03, 6.50, -26], size: [.065, .19, 73] },
    { at: [-12.48, 6.50, -26], size: [.065, .19, 73] },
  ], "천장 케이블 트레이");
  industrialRods(hall, zinc, [-12.05, -11.62].map(x => ({
    from: [x, 7.05, 10], to: [x, 7.05, -63], radius: .127,
  })), "공용 냉각수 및 서비스 배관", 12);
  industrialBoxes(hall, graphite, [-12.75, -10.9].flatMap(x => bayFrames.map(z => ({
    at: [x, 6.32, z], size: [1.18, .16, .12],
  }))), "케이블 트레이 배관 지지 브래킷");
  const dispatch = new T.Group();
  dispatch.name = "후속 이송동 연결 통로";
  hall.add(dispatch);
  industrialBoxes(dispatch, siding, [
    { at: [19.7, 2.12, -5.31], size: [8.4, 4.35, .22] },
    { at: [19.7, 2.12, -11.49], size: [8.4, 4.35, .22] },
    { at: [19.7, 4.34, -8.40], size: [8.4, .19, 6.42] },
  ], "후속 이송동 외피");
  industrialBoxes(dispatch, beams, [15.67, 18.15, 21, 23.9].flatMap(x => [
    { at: [x, 2.13, -5.43], size: [.21, 4.26, .34] } as IndustrialBox,
    { at: [x, 2.13, -11.37], size: [.21, 4.26, .34] } as IndustrialBox,
    { at: [x, 3.94, -8.4], size: [.24, .33, 6.04] } as IndustrialBox,
  ]), "이송 개구부 문형 보강 프레임");
  const gallery = createServiceGallery(root);
  industrialBox(hall, graphite, [8.7, 3.31, -64.26], [5.4, 6.7, .15], .025, "설비 반입 셔터");
  industrialBoxes(hall, zinc, Array.from({ length: 25 }, (_, i) => ({
    at: [8.7, .26 + i * .248, -64.16], size: [5.23, .053, .065],
  })), "반입 셔터 수평 슬랫");
  industrialBox(hall, liner, [-5.8, 3.04, 17.20], [6.1, 6.24, .13], .03, "정비 출입 셔터");
  industrialBoxes(hall, beams, Array.from({ length: 22 }, (_, i) => ({
    at: [-5.8, .26 + i * .252, 17.09], size: [5.99, .056, .065],
  })), "정비 출입 셔터 보강 슬랫");

  const line = new T.Group();
  line.name = "연속주조 슬래브 이송 구역";
  line.userData.equipmentLabel = "세그먼트 및 슬래브 이송 설비";
  line.userData.focusAtHit = true;
  root.add(line);
  const production = createCastingLine(line);
  const utilities = createCastingUtilities(station);
  return Object.assign(root, {
    circuit: utilities.overlay,
    access,
    shellObstacles: [columns, walls, base, skid, ...access.blockers],
    equipmentObstacles: utilities.obstacles,
    utilityRuns: utilities.utilityRuns,
    selectable: [...utilities.selectable, line],
    production,
    hall,
    gallery,
    disposeMaps() {
      disposed = true;
      const textures = new Set<T.Texture>();
      [texture, ...loadedMaps].forEach(map => textures.add(map));
      root.traverse(object => {
        if (object instanceof T.Mesh || object instanceof T.Sprite) {
          for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
            for (const entry of Object.values(material)) if (entry instanceof T.Texture) textures.add(entry);
          }
        }
      });
      textures.forEach(map => map.dispose());
    },
  });
}


