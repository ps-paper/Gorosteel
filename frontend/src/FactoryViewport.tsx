import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { createPortal } from "react-dom";
import * as T from "three";
import { addFactoryLighting, createFactoryEnvironment, factorySceneColor, pumpCameraDirection, useFactoryTone } from "./factory-scene-lighting";
import { createCastingBay } from "./casting-bay";
import { foundryViews, selectableFoundryViews } from "./foundry-camera";
import type { FoundryView } from "./foundry-camera";
import { createPlantValidation } from "./plant-validation";
import { inspectionPoints, waypoints } from "./casting-layout";
import { addFoundryLight, createFoundryPost, useFoundryReflections } from "./foundry-rendering";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { SVGRenderer } from "three/addons/renderers/SVGRenderer.js";
import { PumpExplorer } from "./PumpExplorer";
import { createNormalPumpFlow, createPumpLiquid } from "./pump-liquid";
import { pumpClearances, pumpParts } from "./pump-model";
import type { ReferenceReading } from "./simulation-model-feed";
import { Icon } from "./Icons";
import { metricDisplay, sensors, statusText } from "./monitoring";
import type { RigData, RigId, Severity } from "./monitoring";
import { ProvenanceTag, TermHelp } from "./ContextHelp";
import { severityColors } from "./severity-colors";
import { createRig, degradationTargets, rigParts } from "./rig-model";
import type { ComponentId } from "./monitoring";
import { getCachedHydraulicModel, loadHydraulicModel } from "./hydraulic-monitor-model";
import type { HydraulicModel, HydraulicPumpView } from "./hydraulic-monitor-model";
import { rigPartPrice } from "./rig-part-prices";
import { formatKrw } from "./spare-parts";
import { hydraulicMotionDescriptions } from "./hydraulic-monitor-motion";
import type { ValveView } from "./valve-degradation";
import { valveSeverity } from "./valve-degradation";
import { valveInspectionVisual } from "./valve-inspection";
import { createHoverOutline } from "./hover-outline";
import { createFieldInspection, type FieldInspection, type FieldView } from "./field-inspection";
import type { MaintenanceRun } from "./maintenance-simulation";

const componentViews = [
  { view: "transparent", icon: "seeThrough", label: "투명 보기" },
] as const;

type Renderer = T.WebGLRenderer | SVGRenderer;
const factoryQuality = {
  low: { pixelRatio: .8, shadows: false },
  standard: { pixelRatio: 1.5, shadows: true },
  high: { pixelRatio: 2, shadows: true },
};
type FactoryQuality = keyof typeof factoryQuality;
type RigObject = { overallSeverity: Severity; root: T.Group; fan: T.Group; statusLamp: T.Mesh; stateMaterial: T.MeshStandardMaterial };

type CachedFactoryStage = {
  canvas: HTMLCanvasElement;
  renderer: T.WebGLRenderer;
  scene: T.Scene;
  environment: T.WebGLRenderTarget;
  keyLight: T.DirectionalLight;
  hotProcess: T.PointLight;
  floor: ReturnType<typeof createCastingBay>;
  machine: RigObject;
  detailedRig: ReturnType<typeof createRig>;
  pumpRoot: T.Group;
  pumpCover: T.Object3D | undefined;
  coverDepth: number;
  pumpPlates: { plate: T.Object3D; depth: number; offset: number }[];
  liveFlow: ReturnType<typeof createNormalPumpFlow>;
  liveLeak: ReturnType<typeof createPumpLiquid>;
  hydraulic?: HydraulicModel;
  hydraulicStatus: "loading" | "ready" | "fallback";
  disposed: boolean;
  listeners: Set<() => void>;
  dispose: () => void;
};

let cachedStage: CachedFactoryStage | undefined;

function attachHydraulicToStage(stage: CachedFactoryStage, model: HydraulicModel) {
  if (stage.disposed) return;
  if (stage.hydraulic === model) {
    if (model.unit.parent !== stage.scene) stage.scene.add(model.unit);
    if (model.pump.parent !== stage.scene) stage.scene.add(model.pump);
    return;
  }
  stage.hydraulic = model;
  model.unit.userData.rigId = stage.machine.root.userData.rigId;
  model.unit.visible = false;
  model.pump.visible = false;
  for (const [name, index] of Object.entries({ housing: 0, leftGear: 1, rightGear: 2, support: 4, seal: 6, cover: 0 })) {
    const part = model.pump.getObjectByName(name);
    if (part) Object.assign(part.userData, { detailPartIndex: index, detailPartName: pumpParts[index].name });
  }
  model.unit.add(stage.machine.statusLamp);
  stage.machine.statusLamp.position.set(-1.68, .86, .62);
  stage.scene.add(model.unit, model.pump);
}

function acquireFactoryStage(forceRebuild = false): CachedFactoryStage | undefined {
  if (cachedStage && (forceRebuild || cachedStage.disposed || cachedStage.renderer.getContext().isContextLost())) {
    cachedStage.dispose();
    cachedStage = undefined;
  }
  if (cachedStage) return cachedStage;

  let canvas: HTMLCanvasElement;
  let renderer: T.WebGLRenderer;
  try {
    canvas = document.createElement("canvas");
    const context = canvas.getContext("webgl2", { antialias: true, alpha: false });
    if (!context) throw new Error("WebGL2 unavailable");
    renderer = new T.WebGLRenderer({ canvas, context, antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
    renderer.localClippingEnabled = true;
    useFactoryTone(renderer);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = T.PCFShadowMap;
    renderer.setSize(640, 360, false);
  } catch {
    return undefined;
  }
  canvas.setAttribute("aria-hidden", "true");
  canvas.style.visibility = "hidden";

  const scene = new T.Scene();
  const keyLight = addFactoryLighting(scene, true);
  const environment = createFactoryEnvironment(renderer);
  scene.environment = environment.texture;
  const releaseReflections = useFoundryReflections(scene);
  const hotProcess = addFoundryLight(scene);
  scene.fog = new T.Fog(factorySceneColor, 53, 126);
  keyLight.castShadow = true;
  keyLight.shadow.mapSize.set(512, 512);
  keyLight.shadow.camera.left = -8;
  keyLight.shadow.camera.right = 8;
  keyLight.shadow.camera.top = 7;
  keyLight.shadow.camera.bottom = -7;
  keyLight.shadow.camera.near = 0.5;
  keyLight.shadow.camera.far = 55;
  keyLight.shadow.bias = -0.00025;
  keyLight.shadow.normalBias = 0.025;
  keyLight.shadow.radius = 4;
  const floor = createCastingBay(scene);

  const machine = createMachine(scene, "HYD-01", "normal", [0, 0, 0]);
  const detailedRig = createRig(scene);
  const pumpRoot = detailedRig.components.pump.root;
  const pumpCover = detailedRig.components.pump.casing.getObjectByName("pump-front-cover");
  const coverDepth = pumpCover?.position.z ?? 0;
  const pumpPlates = detailedRig.components.pump.parts[4].children.map(plate => ({
    plate, depth: plate.position.z, offset: plate.position.z === pumpClearances.plateFace ? 0.82 : -0.42,
  }));
  const liveFlow = createNormalPumpFlow();
  const liveLeak = createPumpLiquid();
  detailedRig.root.visible = false;
  detailedRig.root.scale.setScalar(0.39);
  for (const root of [machine.root, detailedRig.root]) root.traverse((object) => {
    if (object instanceof T.Mesh) {
      object.castShadow = true;
      object.receiveShadow = true;
    }
  });
  liveFlow.dots.visible = false;
  liveLeak.group.visible = false;
  pumpRoot.add(liveFlow.dots, liveLeak.group);


  const existingModel = getCachedHydraulicModel();
  const stage: CachedFactoryStage = {
    canvas,
    renderer,
    scene,
    environment,
    keyLight,
    hotProcess,
    floor,
    machine,
    detailedRig,
    pumpRoot,
    pumpCover,
    coverDepth,
    pumpPlates,
    liveFlow,
    liveLeak,
    hydraulic: undefined,
    hydraulicStatus: existingModel ? "ready" : "loading",
    disposed: false,
    listeners: new Set(),
    dispose: () => {
      if (stage.disposed) return;
      stage.disposed = true;
      stage.listeners.clear();
      if (stage.hydraulic) {
        const ownsAssembly = stage.hydraulic.unit.parent === scene && stage.hydraulic.pump.parent === scene;
        scene.remove(stage.hydraulic.unit, stage.hydraulic.pump);
        if (ownsAssembly) {
          machine.root.add(machine.statusLamp);
          stage.hydraulic.reset();
        }
      }
      pumpRoot.remove(liveLeak.group);
      liveLeak.dispose();
      liveFlow.dots.dispose();
      const geometries = new Set<T.BufferGeometry>();
      const materials = new Set<T.Material>();
      scene.traverse((object) => {
        if (object instanceof T.InstancedMesh) object.dispose();
        if (object instanceof T.Mesh || object instanceof T.Line || object instanceof T.Sprite) {
          if (!(object instanceof T.Sprite)) geometries.add(object.geometry);
          for (const material of Array.isArray(object.material) ? object.material : [object.material])
            materials.add(material);
        }
      });
      geometries.forEach((geometry) => geometry.dispose());
      materials.forEach((material) => material.dispose());
      floor.disposeMaps();
      releaseReflections();
      keyLight.shadow.dispose();
      renderer.dispose();
      environment.dispose();
      canvas.remove();
    },
  };

  canvas.addEventListener("webglcontextlost", () => {
    stage.dispose();
    if (cachedStage === stage) cachedStage = undefined;
  });

  if (existingModel) {
    attachHydraulicToStage(stage, existingModel);
  } else {
    void loadHydraulicModel().then((model) => {
      if (stage.disposed) return;
      attachHydraulicToStage(stage, model);
      stage.hydraulicStatus = "ready";
      stage.listeners.forEach((notify) => notify());
    }).catch((error) => {
      if (stage.disposed) return;
      stage.hydraulicStatus = "fallback";
      console.warn("Hydraulic model unavailable; using the built-in model.", error);
      stage.listeners.forEach((notify) => notify());
    });
  }

  cachedStage = stage;
  return stage;
}

const metal = (color: string, roughness = 0.58) =>
  new T.MeshStandardMaterial({ color, metalness: 0.48, roughness });

function addBox(
  parent: T.Object3D,
  material: T.Material,
  position: T.Vector3Tuple,
  size: T.Vector3Tuple,
) {
  const mesh = new T.Mesh(new T.BoxGeometry(...size), material);
  mesh.position.set(...position);
  parent.add(mesh);
  return mesh;
}

function addCylinder(
  parent: T.Object3D,
  material: T.Material,
  position: T.Vector3Tuple,
  radius: number,
  height: number,
  rotationX = 0,
) {
  const mesh = new T.Mesh(new T.CylinderGeometry(radius, radius, height, 16), material);
  mesh.position.set(...position);
  mesh.rotation.x = rotationX;
  parent.add(mesh);
  return mesh;
}

function addTubeRun(
  parent: T.Object3D,
  points: T.Vector3Tuple[],
  radius: number,
  material: T.Material,
) {
  const curve = new T.CatmullRomCurve3(points.map((point) => new T.Vector3(...point)));
  const mesh = new T.Mesh(new T.TubeGeometry(curve, 28, radius, 8, false), material);
  parent.add(mesh);
  return mesh;
}

function createMachine(scene: T.Scene, rigId: RigId, overallSeverity: Severity, position: T.Vector3Tuple): RigObject {
  const root = new T.Group();
  root.position.set(...position);
  root.userData.rigId = rigId;
  scene.add(root);

  const chassis = metal("#65717a", 0.42);
  chassis.metalness = 0.68;
  const lightMetal = metal("#aeb8bd", 0.3);
  lightMetal.metalness = 0.78;
  const darkMetal = metal("#30383d", 0.68);
  const blue = metal("#536f82", 0.38);
  const glass = new T.MeshStandardMaterial({ color: "#50616b", roughness: 0.34, metalness: 0.3 });
  const statusTone: Record<Severity, string> = {
    normal: "#648575",
    observe: "#547e9d",
    caution: "#a78a50",
    risk: "#98585a",
  };
  const stateMaterial = new T.MeshStandardMaterial({
    color: statusTone[overallSeverity],
    emissive: statusTone[overallSeverity],
    emissiveIntensity: 0.06,
    roughness: 0.48,
  });
  const pilotMaterial = stateMaterial.clone();
  pilotMaterial.emissiveIntensity = 0.16;

  // A compact skid, machine frame, control cabinet and hydraulic power unit.
  addBox(root, darkMetal, [0, 0.15, 0], [4.9, 0.25, 3.1]);
  for (const z of [-1.36, 1.36]) addBox(root, chassis, [0, 0.3, z], [4.72, 0.18, 0.18]);
  for (const x of [-2.22, 0, 2.22]) addBox(root, chassis, [x, 0.3, 0], [0.18, 0.18, 2.68]);
  const foot = metal("#20272b", 0.82);
  for (const x of [-2.19, 2.19])
    for (const z of [-1.34, 1.34]) {
      addBox(root, foot, [x, -0.02, z], [0.48, 0.12, 0.42]);
      addBox(root, lightMetal, [x, 0.33, z], [0.28, 0.08, 0.27]);
    }
  // Status is limited to a narrow edge strip and small pilot lamps.
  addBox(root, darkMetal, [0, 0.3, -1.48], [4.12, 0.036, 0.035]);
  addBox(root, stateMaterial, [0, 0.3, 1.48], [2.55, 0.036, 0.035]);

  // Welded equipment frame with cross rails and small gusset plates.
  for (const x of [-2.05, 2.05])
    for (const z of [-1.18, 1.18]) {
      addBox(root, lightMetal, [x, 1.55, z], [0.16, 2.35, 0.16]);
      addBox(root, darkMetal, [x, 0.48, z], [0.25, 0.18, 0.25]);
    }
  addBox(root, chassis, [0, 2.76, 0], [4.45, 0.2, 2.75]);
  addBox(root, chassis, [-1.44, 1.28, 0], [1.02, 1.52, 1.38]);
  addBox(root, glass, [-1.44, 1.34, 0.704], [0.78, 0.88, 0.035]);

  // Recessed cabinet face, display, switches, vents and door hardware.
  const cabinetFace = metal("#252f35", 0.54);
  const screenMaterial = metal("#73848b", 0.24);
  addBox(root, cabinetFace, [-1.44, 1.4, 0.728], [0.65, 0.78, 0.025]);
  addBox(root, screenMaterial, [-1.44, 1.62, 0.749], [0.42, 0.2, 0.012]);
  addBox(root, darkMetal, [-1.44, 1.39, 0.75], [0.48, 0.036, 0.014]);
  const pilotMaterials = [
    new T.MeshStandardMaterial({ color: "#78a28e", emissive: "#47735e", emissiveIntensity: 0.08 }),
    new T.MeshStandardMaterial({ color: "#b59a61", emissive: "#79623a", emissiveIntensity: 0.08 }),
    new T.MeshStandardMaterial({ color: "#a96a68", emissive: "#713b3a", emissiveIntensity: 0.08 }),
  ];
  for (let index = 0; index < 3; index++) {
    const lamp = addCylinder(
      root,
      pilotMaterials[index],
      [-1.6 + index * 0.16, 1.18, 0.755],
      0.043,
      0.025,
      Math.PI / 2,
    );
    lamp.name = "cabinet-pilot-" + (index + 1);
  }
  for (let index = 0; index < 6; index++)
    addBox(root, darkMetal, [-1.44, 0.83 + index * 0.075, 0.712], [0.38, 0.022, 0.018]);
  addBox(root, lightMetal, [-0.98, 1.38, 0.738], [0.035, 0.32, 0.035]);
  for (const y of [0.73, 1.98]) addCylinder(root, lightMetal, [-1.84, y, 0.15], 0.045, 0.12);

  // Motor shell, cooling ribs, terminal box and coupling.
  const motorBody = addCylinder(root, blue, [0.88, 0.94, 0.02], 0.48, 1.18);
  motorBody.rotation.z = Math.PI / 2;
  for (const x of [0.42, 1.33]) {
    const rib = addCylinder(root, chassis, [x, 0.94, 0.02], 0.49, 0.07);
    rib.rotation.z = Math.PI / 2;
  }
  const motorCap = addCylinder(root, lightMetal, [1.52, 0.94, 0.02], 0.34, 0.16);
  motorCap.rotation.z = Math.PI / 2;
  const motorHub = addCylinder(root, darkMetal, [1.62, 0.94, 0.02], 0.13, 0.12);
  motorHub.rotation.z = Math.PI / 2;
  addBox(root, darkMetal, [0.72, 1.42, -0.08], [0.48, 0.24, 0.42]);
  addBox(root, lightMetal, [0.72, 1.43, 0.14], [0.32, 0.12, 0.025]);

  // Pump casing and serviceable end flange.
  addBox(root, blue, [0.04, 0.91, -0.22], [1.55, 0.72, 1.24]);
  addBox(root, chassis, [0.04, 0.91, 0.42], [1.2, 0.55, 0.12]);
  for (const x of [-0.42, 0.5])
    for (const y of [0.71, 1.11]) {
      const bolt = addCylinder(root, lightMetal, [x, y, 0.505], 0.047, 0.035, Math.PI / 2);
    }
  const pumpOutlet = addCylinder(root, lightMetal, [0.46, 1.35, 0.3], 0.13, 0.2);
  pumpOutlet.rotation.x = Math.PI / 2;
  const pumpGauge = addCylinder(root, darkMetal, [0.46, 1.48, 0.42], 0.16, 0.06, Math.PI / 2);
  addCylinder(root, lightMetal, [0.46, 1.48, 0.462], 0.12, 0.016, Math.PI / 2);
  addBox(root, darkMetal, [0.46, 1.52, 0.474], [0.012, 0.13, 0.012]);

  // Vertical pressure vessel with head bands, charging fitting and a local gauge.
  const fan = new T.Group();
  fan.position.set(1.57, 0.94, 0.02);
  root.add(fan);
  addCylinder(fan, darkMetal, [0, 0, 0], 0.09, 0.07, Math.PI / 2);
  for (let blade = 0; blade < 4; blade++) {
    const vane = addBox(fan, darkMetal, [0, 0, 0.02], [0.1, 0.48, 0.07]);
    vane.rotation.z = (Math.PI / 2) * blade;
  }
  addCylinder(root, blue, [1.89, 1.62, 0.56], 0.34, 1.4);
  for (const y of [0.94, 1.32, 1.9, 2.3])
    addCylinder(root, chassis, [1.89, y, 0.56], y === 0.94 || y === 2.3 ? 0.37 : 0.355, 0.055);
  addCylinder(root, lightMetal, [1.89, 2.35, 0.56], 0.37, 0.12);
  addCylinder(root, darkMetal, [1.89, 2.46, 0.56], 0.12, 0.12);
  addCylinder(root, lightMetal, [1.89, 2.56, 0.56], 0.075, 0.1);
  const vesselGauge = addCylinder(root, darkMetal, [1.89, 1.74, 0.925], 0.16, 0.07, Math.PI / 2);
  const gaugeFace = addCylinder(root, lightMetal, [1.89, 1.74, 0.973], 0.125, 0.018, Math.PI / 2);
  const gaugeNeedle = addBox(root, darkMetal, [1.89, 1.79, 0.989], [0.016, 0.1, 0.014]);
  gaugeNeedle.rotation.z = -0.42;
  addCylinder(root, lightMetal, [1.89, 2.44, 0.56], 0.045, 0.12);
  addBox(root, darkMetal, [1.89, 2.51, 0.56], [0.16, 0.06, 0.16]);

  // Cooler core, manifold and steel tube runs.
  addBox(root, chassis, [-0.13, 1.68, -0.8], [0.88, 1.05, 0.58]);
  for (let fin = 0; fin < 7; fin++)
    addBox(root, lightMetal, [-0.48 + fin * 0.115, 1.68, -0.49], [0.045, 0.91, 0.08]);
  addBox(root, blue, [0.22, 0.68, 0.86], [0.72, 0.48, 0.5]);
  addBox(root, chassis, [0.22, 0.68, 1.115], [0.54, 0.29, 0.035]);
  for (const x of [-0.13, 0.57]) {
    const port = addCylinder(root, lightMetal, [x, 0.68, 1.13], 0.09, 0.08, Math.PI / 2);
  }
  for (const x of [-0.62, 0.52]) {
    const pipe = addCylinder(root, lightMetal, [x, 1.72, 0.7], 0.075, 1.15);
    pipe.rotation.z = Math.PI / 2;
  }
  const pipeMaterial = metal("#89969a", 0.35);
  pipeMaterial.metalness = 0.72;
  addTubeRun(
    root,
    [
      [0.48, 1.45, 0.57],
      [0.8, 1.7, 0.57],
      [1.52, 1.7, 0.57],
      [1.72, 2.16, 0.57],
      [1.89, 2.16, 0.57],
    ],
    0.065,
    pipeMaterial,
  );
  addTubeRun(
    root,
    [
      [1.89, 1.12, 0.56],
      [1.55, 1.08, 0.56],
      [1.12, 0.82, 0.56],
      [0.5, 0.82, 0.56],
      [0.3, 1.2, 0.56],
    ],
    0.052,
    pipeMaterial,
  );
  const hoseMaterial = metal("#22292d", 0.8);
  addTubeRun(
    root,
    [
      [-0.92, 1.02, 0.48],
      [-0.82, 1.42, 0.64],
      [-0.3, 1.48, 0.64],
      [0.12, 1.15, 0.64],
    ],
    0.055,
    hoseMaterial,
  );
  for (const x of [-0.66, 0.56]) {
    const connector = addCylinder(root, lightMetal, [x, 1.72, 0.7], 0.11, 0.1, Math.PI / 2);
  }

  const statusLamp = new T.Mesh(new T.SphereGeometry(0.12, 12, 10), pilotMaterial);
  statusLamp.position.set(-1.9, 2.94, 0.92);
  root.add(statusLamp);
  return { overallSeverity, root, fan, statusLamp, stateMaterial };
}

export function FactoryViewport({
  rig,
  inspectionRun,
  pumpReference,
  retrospective,
  running,
  productionRun,
  onSelect,
  selectedId,
  onOverview,
  onEquipment,
  activePart,
  onPartSelect,
  onPartDetail,
  embedded = false,
  idle = false,
  focusRequest,
}: {
  rig: RigData;
  inspectionRun?: MaintenanceRun;
  pumpReference?: ReferenceReading;
  retrospective?: boolean;
  running: boolean;
  productionRun?: Pick<MaintenanceRun, "id" | "observations">;
  onSelect: (id: RigId) => void;
  selectedId?: RigId;
  onOverview: () => void;
  onEquipment: () => void;
  activePart: ComponentId;
  onPartSelect: (id: ComponentId) => void;
  onPartDetail: (id: ComponentId) => void;
  embedded?: boolean;
  idle?: boolean;
  /** 바깥(대시보드 "상세")에서 특정 구성품의 열화 부위 내부 보기로 줌인을 요청한다. nonce가 바뀔 때마다 한 번 실행. */
  focusRequest?: { id: ComponentId; nonce: number };
}) {
  const host = useRef<HTMLDivElement>(null);
  const label = useRef<HTMLButtonElement>(null);
  const pinRefs = useRef<Partial<Record<ComponentId, HTMLButtonElement | null>>>({});
  const resetCamera = useRef<(exploded?: boolean, opening?: boolean) => void>(() => {});
  const zoomCamera = useRef<(direction: number) => void>(() => {});
  const moveToInspection = useRef<(id: keyof typeof inspectionPoints) => void>(() => {});
  const [step, setStep] = useState<"factory" | "rig" | "component" | "subpart">(
    embedded && selectedId ? "rig" : "factory",
  );
  const [internalPart, setInternalPart] = useState(0);
  const [subpartFocused, setSubpartFocused] = useState(false);
  const [pumpDriving, setPumpDriving] = useState(false);
  const [modelStatus, setModelStatus] = useState<"loading" | "ready" | "fallback">(() =>
    cachedStage && !cachedStage.disposed
      ? cachedStage.hydraulicStatus
      : getCachedHydraulicModel()
        ? "ready"
        : "loading",
  );
  const hydraulicReady = modelStatus === "ready";
  const [cutaway, setCutaway] = useState(false);
  const [foundryView, setFoundryView] = useState<FoundryView>("station");
  // 첫 화면(공장 전체)에서는 "외부 보기"로 설비 외부를 줌인해 본 뒤 "내부 보기"로 내부 투명 모습을 본다.
  const [exteriorZoomed, setExteriorZoomed] = useState(false);
  const [circuitView, setCircuitView] = useState(false);
  const [expandedStage, setExpandedStage] = useState(false);
  const [quality, setQuality] = useState<FactoryQuality>("standard");
  const [motionExample, setMotionExample] = useState<Severity | "current">("current");
  const [componentView, setComponentView] = useState<ValveView>("transparent");
  const pumpExploded = activePart === "pump" && step === "subpart" && componentView === "exploded";
  const valveInspection = useMemo(() => valveInspectionVisual(inspectionRun), [inspectionRun]);
  const [hoveredPart, setHoveredPart] = useState<ComponentId | null>(null);
  const [hoveredDetailName, setHoveredDetailName] = useState<string | null>(null);
  const [rendererAttempt, setRendererAttempt] = useState(0);
  const current = useRef({
    rig,
    running,
    productionRun,
    onSelect,
    selectedId,
    onOverview,
    step,
    activePart,
    onPartSelect,
    internalPart,
    subpartFocused,
    pumpExploded,
    pumpDriving,
    cutaway,
    foundryView,
    circuitView,
    quality,
    motionExample,
    componentView,
    valveInspection,
    embedded,
    idle,
  });
  current.current = {
    running,
    productionRun,
    rig,
    onSelect,
    selectedId,
    onOverview,
    step,
    activePart,
    onPartSelect,
    internalPart,
    subpartFocused,
    pumpExploded,
    pumpDriving,
    cutaway,
    foundryView,
    circuitView,
    quality,
    motionExample,
    componentView,
    valveInspection,
    embedded,
    idle,
  };
  const [renderMode, setRenderMode] = useState<"webgl" | "vector" | "unavailable">("webgl");

  useEffect(() => {
    if (!expandedStage) return;
    const close = (event: KeyboardEvent) => { if (event.key === "Escape") setExpandedStage(false); };
    document.addEventListener("keydown", close);
    return () => document.removeEventListener("keydown", close);
  }, [expandedStage]);

  useLayoutEffect(() => {
    const node = host.current;
    if (!node) return;
    const hostNode = node;
    const stage = acquireFactoryStage(rendererAttempt > 0);
    let plantValidation: ReturnType<typeof createPlantValidation> | undefined;
    let renderer: Renderer;
    let scene: T.Scene;
    let environment: T.WebGLRenderTarget | undefined;
    let floor: ReturnType<typeof createCastingBay>;
    let machine: RigObject;
    let detailedRig: ReturnType<typeof createRig>;
    let pumpRoot: T.Group;
    let pumpCover: T.Object3D | undefined;
    let coverDepth: number;
    let pumpPlates: { plate: T.Object3D; depth: number; offset: number }[];
    let liveFlow: ReturnType<typeof createNormalPumpFlow> | undefined;
    let liveLeak: ReturnType<typeof createPumpLiquid> | undefined;
    let hydraulic: HydraulicModel | undefined;
    let vector = false;

    if (stage) {
      renderer = stage.renderer;
      scene = stage.scene;
      environment = stage.environment;
      floor = stage.floor;
      machine = stage.machine;
      detailedRig = stage.detailedRig;
      pumpRoot = stage.pumpRoot;
      pumpCover = stage.pumpCover;
      coverDepth = stage.coverDepth;
      pumpPlates = stage.pumpPlates;
      liveFlow = stage.liveFlow;
      liveLeak = stage.liveLeak;
      hydraulic = stage.hydraulic;
      setRenderMode("webgl");
      setModelStatus(stage.hydraulicStatus);
    } else {
      setModelStatus("fallback");
      try {
        renderer = new SVGRenderer();
        renderer.setQuality("low");
        renderer.setPrecision(1);
        vector = true;
        setRenderMode("vector");
      } catch {
        setRenderMode("unavailable");
        return;
      }
      renderer.domElement.setAttribute("aria-hidden", "true");
      renderer.domElement.style.visibility = "hidden";
      scene = new T.Scene();
      const keyLight = addFactoryLighting(scene);
      scene.fog = new T.Fog(factorySceneColor, 46, 100);
      keyLight.castShadow = true;
      keyLight.shadow.mapSize.set(512, 512);
      keyLight.shadow.camera.left = -25;
      keyLight.shadow.camera.right = 25;
      keyLight.shadow.camera.top = 24;
      keyLight.shadow.camera.bottom = -24;
      keyLight.shadow.camera.near = 0.5;
      keyLight.shadow.camera.far = 55;
      keyLight.shadow.bias = -0.00025;
      keyLight.shadow.normalBias = 0.025;
      keyLight.shadow.radius = 4;
      floor = createCastingBay(scene, false);
      machine = createMachine(scene, current.current.rig.rigId, current.current.rig.overallSeverity, [0, 0, 0]);
      detailedRig = createRig(scene);
      pumpRoot = detailedRig.components.pump.root;
      pumpCover = detailedRig.components.pump.casing.getObjectByName("pump-front-cover");
      coverDepth = pumpCover?.position.z ?? 0;
      pumpPlates = detailedRig.components.pump.parts[4].children.map(plate => ({
        plate, depth: plate.position.z, offset: plate.position.z === pumpClearances.plateFace ? 0.82 : -0.42,
      }));
      detailedRig.root.visible = false;
      detailedRig.root.scale.setScalar(0.39);
      scene.traverse((object) => {
        if (object instanceof T.Mesh) {
          object.castShadow = true;
          object.receiveShadow = true;
        }
      });
    }

    node.appendChild(renderer.domElement);

    let disposed = false;
    let gearAngle = 0;
    let internalTime = 0;
    let lastMotionComponents: RigData["components"] | undefined;
    let lastMotionExample: Severity | "current" | undefined;
    let motionStates: Record<ComponentId, Severity> = {
      cooler: "normal", valve: "normal", pump: "normal", accumulator: "normal",
    };
    const waitingForModel = false;
    let firstFrame = true;
    let reportedStatus: "loading" | "ready" | "fallback" = stage ? stage.hydraulicStatus : "fallback";

    const syncStageModel = () => {
      if (!stage || disposed) return;
      const attachedNow = !hydraulic && Boolean(stage.hydraulic);
      hydraulic = stage.hydraulic;
      if (attachedNow && current.current.embedded && current.current.step === "rig" && hydraulic) {
        camera.position.copy(rigPosition());
        controls.target.copy(rigTarget());
        camera.lookAt(controls.target);
        controls.update();
      }
      if (stage.hydraulicStatus !== reportedStatus) {
        reportedStatus = stage.hydraulicStatus;
        setModelStatus(stage.hydraulicStatus);
      }
    };
    if (stage && !stage.hydraulic && stage.hydraulicStatus === "loading") {
      stage.listeners.add(syncStageModel);
    }
    // 성능: 한 번의 포인터 이벤트 안에서는 같은 루트를 여러 번 raycast하므로 결과를 캐시한다(이벤트 끝에서 비움).
    let meshCache: Map<T.Object3D, T.Mesh[]> | undefined;
    function collectVisibleMeshes(roots: T.Object3D[]) {
      const meshes: T.Mesh[] = [];
      for (const root of roots) {
        const cached = meshCache?.get(root);
        if (cached) { meshes.push(...cached); continue; }
        const found: T.Mesh[] = [];
        let shown = true;
        for (let parent: T.Object3D | null = root; parent; parent = parent.parent) {
          if (!parent.visible) { shown = false; break; }
        }
        // traverseVisible은 숨겨진 하위 트리를 건너뛰므로 메시마다 조상을 다시 거슬러 올라갈 필요가 없다.
        if (shown) root.traverseVisible((object) => { if (object instanceof T.Mesh) found.push(object); });
        meshCache?.set(root, found);
        meshes.push(...found);
      }
      return meshes;
    }
    const camera = new T.PerspectiveCamera(42, 1, 0.1, 180);
    const walkKeys = new Set<string>();
    const walkPosition = new T.Vector3(...foundryViews.walk.position);
    const walkForward = new T.Vector3();
    let walkYaw = 0;
    moveToInspection.current = id => {
      if (!plantValidation?.report.accessible[id]) return;
      const [x,z] = waypoints[id];
      walkPosition.set(x,foundryViews.walk.position[1],z);
      walkYaw=inspectionPoints[id][1];
      host.current?.focus();
    };
    function onWalkKey(event: KeyboardEvent) {
      const { foundryView, step } = current.current;
      if (foundryView !== "walk" || step !== "rig" || /^(INPUT|SELECT|BUTTON|TEXTAREA)$/.test((event.target as HTMLElement)?.tagName)) return;
      const key = event.key.toLowerCase();
      if (!["w","a","s","d","q","e","arrowup","arrowdown","arrowleft","arrowright"].includes(key)) return;
      event.preventDefault();
      if (event.type === "keydown") walkKeys.add(key);
      else walkKeys.delete(key);
    }
    const clearWalkKeys = () => walkKeys.clear();
    window.addEventListener("keydown", onWalkKey);
    window.addEventListener("keyup", onWalkKey);
    window.addEventListener("blur", clearWalkKeys);
    const overviewPosition = new T.Vector3(...foundryViews.hall.position);
    const overviewTarget = new T.Vector3(...foundryViews.hall.target);
    let post: ReturnType<typeof createFoundryPost> | undefined;
    // 호버한 개별 설비(펌프·축압기·제어밸브·냉각기)의 실제 메시 외곽선 하이라이트.
    let outline: ReturnType<typeof createHoverOutline> | undefined;
    let hoverComponent: ComponentId | undefined;
    // 설비 점검을 현장 모델 자리에서 그대로 들여다보기(B안). 유압 모델이 준비된 경우에만 쓴다.
    let field: FieldInspection | undefined;
    let fieldOwner: unknown;
    let detailPlacement: { id: ComponentId; matrix: T.Matrix4 } | undefined;
    let companionPumpMatrix: T.Matrix4 | undefined;
    let companionPumpRest: T.Matrix4 | undefined;
    let pumpRest: { position: T.Vector3; quaternion: T.Quaternion; scale: T.Vector3 } | undefined;
    function fieldInspection() {
      if (!hydraulic || hydraulic.unit.parent !== scene) return undefined;
      if (fieldOwner !== hydraulic) {
        field?.dispose();
        field = createFieldInspection(hydraulic);
        fieldOwner = hydraulic;
        detailPlacement = undefined;
      }
      return field;
    }
    camera.position.copy(overviewPosition);
    camera.lookAt(overviewTarget);
    const controls = new OrbitControls(camera, node);
    controls.enableDamping = !vector;
    controls.dampingFactor = 0.08;
    controls.target.copy(overviewTarget);
    controls.minDistance = 5.2;
    controls.maxDistance = 26;
    controls.maxPolarAngle = Math.PI * 0.48;
    let width = node.clientWidth || 1;
    let height = node.clientHeight || 1;
    function resizeViewport() {
      if (renderer instanceof T.WebGLRenderer) {
        renderer.setSize(width, height, false);
      } else {
        renderer.setSize(width, height);
      }
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      post?.resize(width, height);
      if (renderer instanceof T.WebGLRenderer) outline?.resize(width, height, Math.min(1.5, renderer.getPixelRatio()));
    }
    if (node.clientWidth && node.clientHeight) {
      resizeViewport();
    }
    let frame = 0;
    let renderingFailed = false;
    let appliedQuality: FactoryQuality | undefined;
    let previousShadowState = "";
    const reportRenderFailure = () => {
      renderingFailed = true;
      setRenderMode("unavailable");
    };
    stage?.canvas.addEventListener("webglcontextlost", reportRenderFailure);
    let down: { x: number; y: number } | undefined;
    let cameraMove:
      | {
          from: T.Vector3;
          to: T.Vector3;
          targetFrom: T.Vector3;
          targetTo: T.Vector3;
          started: number;
          elapsed?: number;
        }
      | undefined;
    let pendingDistanceLimits: [number, number] | undefined;
    let focusedId: RigId | undefined;
    let renderedLabels = "";
    let focusedPart: ComponentId | undefined;
    let focusedInternalPart = 0;
    let focusedSubpart = false;
    let focusedStep: "component" | "subpart" | undefined;
    let hoverPart: ComponentId | undefined;
    const raycaster = new T.Raycaster();
    const pointer = new T.Vector2();
    const projected = new T.Vector3();
    const projection = new T.Matrix4();
    const frustum = new T.Frustum();
    let pinAnchors: Partial<Record<ComponentId, T.Vector3>> | undefined;
    let pinAnchorSource: "hydraulic" | "detailed" | undefined;
    const focusPresets: Record<ComponentId, { direction: T.Vector3Tuple; minDistance: number }> = {
      cooler: { direction: [0.5, 0.24, 1], minDistance: 2.05 },
      valve: { direction: [-0.26, 0.30, 1], minDistance: 2.15 },
      pump: { direction: pumpCameraDirection, minDistance: 1.55 },
      accumulator: { direction: [1, 0.58, 0.42], minDistance: 3.05 },
    };
    // 첫 진입에만 opening 구도를 쓰고, 시점 변경·초기화·내부 보기 후에는 선택한 시점(기본: 설비 보기)을 쓴다.
    let openingView = true;
    const viewFor = () => openingView && current.current.foundryView === "station" ? "opening" : current.current.foundryView;
    function rigPosition() {
      return new T.Vector3(...foundryViews[viewFor()].position);
    }
    function rigTarget() {
      return new T.Vector3(...foundryViews[viewFor()].target);
    }
    if (current.current.embedded && current.current.selectedId) {
      focusedId = current.current.rig.rigId;
      camera.position.copy(rigPosition());
      controls.target.copy(rigTarget());
      camera.lookAt(controls.target);
      controls.minDistance = 4.6;
      controls.maxDistance = foundryViews[current.current.foundryView].maxDistance;
      controls.update();
      detailedRig.root.visible = !hydraulic;
      if (!hydraulic) {
        detailedRig.update(
          "overall",
          current.current.activePart,
          0,
          Object.fromEntries(current.current.rig.components.map(({ id, severity }) => [id, severity])) as Record<
            ComponentId,
            Severity
          >,
        );
      }
      machine.root.visible = false;
    }
    function pumpView(exploded = current.current.pumpExploded): HydraulicPumpView {
      return current.current.step !== "subpart" ? "assembly" : exploded ? "exploded" : "open";
    }
    function usesHydraulicPump(exploded = current.current.pumpExploded) {
      return current.current.step === "subpart" ? exploded || current.current.componentView === "section" : !current.current.embedded;
    }
    // 현장 점검(B안) 구도. 유압펌프는 사용자가 지정한 구도(오른쪽 앞·낮은 시점, 펌프 몸체 중심으로 회전)를 쓴다.
    const fieldDirections: Record<ComponentId, T.Vector3Tuple> = {
      pump: [0.15, 0.18, 0.97], valve: [-0.26, 0.30, 1], accumulator: [0.3, 0.5, 1], cooler: [0.5, 0.24, 1],
    };
    // 화면 높이·너비에서 설비가 차지할 비율(작을수록 주변 설비가 더 보인다).
    const fieldFill: Record<ComponentId, number> = { pump: .45, valve: .45, accumulator: .75, cooler: .5 };
    const pumpFieldDistance = 2;
    function componentCamera(componentId: ComponentId, internalIndex?: number, exploded?: boolean) {
      const exteriorFraming = componentId === "pump" && current.current.step === "component" ? 1.5 : 1;
      const inspection = fieldInspection();
      // 현장 점검 중에는 펌프 분해 보기·내부 부품 선택만 GLB 상세 펌프 경계로 맞추고, 나머지는 펌프 기본 구도를 쓴다.
      if (componentId === "pump" && hydraulic && usesHydraulicPump(exploded) &&
        (!inspection || pumpView(exploded) === "exploded" || internalIndex !== undefined)) {
        const view = pumpView(exploded);
        hydraulic.pose(view, gearAngle);
        const partNames = ["housing", "leftGear", "rightGear", "leftGear", "support", "housing", "seal", "housing"];
        const part = internalIndex === undefined ? undefined : hydraulic.pump.getObjectByName(partNames[internalIndex]);
        const bounds = new T.Box3().setFromObject(part ?? hydraulic.pump);
        const center = bounds.getCenter(new T.Vector3());
        const size = bounds.getSize(new T.Vector3());
        const distance = Math.max(1.55, Math.max(size.x, size.y, size.z) * .57 /
          (Math.tan(T.MathUtils.degToRad(camera.fov / 2)) * Math.min(1, camera.aspect)));
        const direction = new T.Vector3(view === "exploded" ? -.37 : .22, .23, 1).normalize();
        return { position: center.clone().addScaledVector(direction, distance * exteriorFraming), target: center };
      }
      const preset = focusPresets[componentId];
      if (inspection && (internalIndex === undefined || componentId === "cooler" || componentId === "accumulator")) {
        // 현장 설비를 그 자리에서 줌 인한다. 주변 설비·바닥이 함께 보이도록 여유를 둔다.
        const explodedAccumulator = componentId === "accumulator" && current.current.step === "subpart" &&
          current.current.componentView === "exploded";
        // 축압기 분해 부품은 용기 뒤쪽에 놓이므로 더 높은 시점에서 내려다본다.
        const direction = new T.Vector3(...(explodedAccumulator ? [0.25, 1.05, 1] as T.Vector3Tuple : fieldDirections[componentId])).normalize();
        if (componentId === "pump") {
          const center = inspection.shellBounds("pump").getCenter(new T.Vector3());
          return { position: center.clone().addScaledVector(direction, pumpFieldDistance), target: center };
        }
        const box = inspection.bounds(componentId);
        const center = box.getCenter(new T.Vector3());
        const size = box.getSize(new T.Vector3());
        const lifted = current.current.step === "subpart" && current.current.componentView === "exploded" &&
          componentId !== "cooler" && componentId !== "accumulator";
        // 분해 보기는 겉을 들어 올리므로 위로 늘어난 높이까지 담는다.
        // 축압기는 블래더만 위로 뽑으므로 덜 늘어난다.
        const rise = componentId === "accumulator" ? [.35, 1.7] : [.55, 2.1];
        if (lifted) center.y += size.y * rise[0];
        const height = size.y * (lifted ? rise[1] : 1);
        const tan = Math.tan(T.MathUtils.degToRad(camera.fov / 2));
        const fill = explodedAccumulator ? .55 : fieldFill[componentId];
        const distance = Math.max(.9, height / 2 / (tan * fill),
          Math.max(size.x, size.z) / 2 / (tan * camera.aspect * fill));
        return { position: center.clone().addScaledVector(direction, distance), target: center };
      }
      const component = detailedRig.components[componentId];
      const focusObject = componentId === "valve" && internalIndex === 1
        ? component.parts[1].getObjectByName("우측 복귀 스프링") ?? component.parts[1]
        : internalIndex === undefined ? component.root : component.parts[internalIndex];
      focusObject.updateWorldMatrix(true, true);
      const bounds = new T.Box3().setFromObject(focusObject);
      const center = bounds.getCenter(new T.Vector3());
      const size = bounds.getSize(new T.Vector3());
      const maxDimension = Math.max(size.x, size.y, size.z, 0.2);
      const fitDistance = (maxDimension * 0.62) /
        (Math.tan(T.MathUtils.degToRad(camera.fov / 2)) * Math.min(1, camera.aspect));
      const minDistance = internalIndex === undefined ? preset.minDistance : componentId === "valve" ? .82 : 1.2;
      const expanded = current.current.step === "subpart" &&
        current.current.componentView === "exploded" && internalIndex === undefined;
      const distance = Math.max(minDistance, fitDistance) * (expanded ? (componentId === "valve" ? 1.2 : 1.4) : 1);
      const direction = internalIndex === undefined ? new T.Vector3(...preset.direction).normalize()
        : camera.position.clone().sub(controls.target).normalize();
      return {
        position: center.clone().addScaledVector(direction, distance * exteriorFraming),
        target: center,
      };
    }
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    // 모바일 확대·축소 버튼: 휠·핀치와 같은 방식으로 카메라를 바라보는 점 쪽으로 당기거나 민다(거리 제한 안에서).
    zoomCamera.current = (direction: number) => {
      if (current.current.foundryView === "walk" && current.current.step === "rig") return;
      cameraMove = undefined;
      const offset = camera.position.clone().sub(controls.target);
      const distance = T.MathUtils.clamp(
        offset.length() * (direction > 0 ? 1 / 1.25 : 1.25),
        controls.minDistance,
        controls.maxDistance,
      );
      camera.position.copy(controls.target).add(offset.setLength(distance));
      controls.update();
    };
    let initialReset = true;
    resetCamera.current = (exploded = false, opening = false) => {
      if (current.current.foundryView === "walk" && current.current.step === "rig") {
        walkPosition.set(...foundryViews.walk.position);
        walkYaw = 0;
        return;
      }
      if (current.current.step === "factory" || current.current.step === "rig") {
        const factory = current.current.step === "factory";
        // ↺(시점 초기화)는 사이트 첫 화면 구도로, 그 밖의 초기화는 선택한 시점 구도로 이동한다.
        if (opening) openingView = true;
        else if (!initialReset) openingView = false;
        initialReset = false;
        controls.minDistance = 4.6;
        controls.maxDistance = foundryViews[factory ? "hall" : current.current.foundryView].maxDistance;
        cameraMove = { from: camera.position.clone(), to: factory ? overviewPosition : rigPosition(),
          targetFrom: controls.target.clone(), targetTo: factory ? overviewTarget : rigTarget(), started: performance.now() };
        return;
      }
      const preset = componentCamera(current.current.activePart, undefined, exploded);
      if (exploded && !hydraulic) {
        const distance = preset.position.distanceTo(preset.target);
        preset.position.copy(preset.target).addScaledVector(new T.Vector3(-0.62, 0.42, 1).normalize(), distance * 1.22);
      }
      cameraMove = { from: camera.position.clone(), to: preset.position, targetFrom: controls.target.clone(),
        targetTo: preset.target, started: performance.now() };
    };
    const resize = new ResizeObserver(() => {
      if (!node.clientWidth || !node.clientHeight) return;
      if (node.clientWidth === width && node.clientHeight === height) return;
      width = node.clientWidth;
      height = node.clientHeight;
      resizeViewport();
    });
    resize.observe(node);

    function pickRoots() {
      if (hydraulic?.pump.visible) return [hydraulic.pump];
      if (current.current.step === "subpart" && detailedRig.root.visible && fieldInspection())
        return detailedRig.components[current.current.activePart].parts;
      if (hydraulic?.unit.visible) return [hydraulic.unit, ...floor.selectable];
      if (!focusedId) return [machine.root];
      return current.current.step === "subpart" ? detailedRig.components[current.current.activePart].parts
        : Object.values(detailedRig.components).map(({ root }) => root);
    }
    function pickObject() {
      if (focusedId && hydraulic?.internals.visible) {
        const internal = raycaster.intersectObjects(collectVisibleMeshes([hydraulic.internals]), false)[0];
        if (internal) return internal.object;
      }
      const picked = raycaster.intersectObjects(collectVisibleMeshes(pickRoots()), false)[0]?.object;
      if (picked) return picked;
      // 내부(투명) 보기 중에도 주변 다른 설비를 눌러 바로 옮겨 갈 수 있게 현장 유닛도 찾는다.
      if (focusedId && current.current.step === "subpart" && hydraulic?.unit.visible && fieldInspection())
        return raycaster.intersectObjects(collectVisibleMeshes([hydraulic.unit]), false)[0]?.object;
      return undefined;
    }
    function onPointerDown(event: PointerEvent) {
      down = { x: event.clientX, y: event.clientY };
    }
    function onPointerUp(event: PointerEvent) {
      if (!down || Math.hypot(event.clientX - down.x, event.clientY - down.y) > 5) {
        down = undefined;
        return;
      }
      down = undefined;
      const bounds = hostNode.getBoundingClientRect();
      pointer.set(
        ((event.clientX - bounds.left) / bounds.width) * 2 - 1,
        -((event.clientY - bounds.top) / bounds.height) * 2 + 1,
      );
      raycaster.setFromCamera(pointer, camera);
      const hit = pickObject();
      let target: T.Object3D | null = hit ?? null;
      let component: T.Object3D | null = hit ?? null;
      let detailTarget: T.Object3D | null = hit ?? null;
      while (detailTarget && detailTarget.userData.detailPartIndex === undefined)
        detailTarget = detailTarget.parent;
      if (hydraulic?.pump.visible && current.current.step !== "subpart") return;
      const partIndex =
        typeof detailTarget?.userData.detailPartIndex === "number"
          ? (detailTarget.userData.detailPartIndex as number)
          : 0;
      while (component && !component.userData.componentId) component = component.parent;
      // 호버로 넓혀 인식한 설비(하이라이트가 켜진 설비)는 클릭도 같은 설비로 받는다.
      const clickedPart = (component?.userData.componentId as ComponentId | undefined) ??
        (current.current.step === "rig" ? hoverComponent : undefined);
      // 내부 보기에서 다른 설비를 누르면 내부 보기를 유지한 채 그 설비로 이동한다. 같은 설비 겉은 무시.
      const switchInside = current.current.step === "subpart" && !detailTarget && Boolean(fieldInspection());
      if (switchInside && clickedPart === current.current.activePart) return;
      if (focusedId && clickedPart) {
        const nextPart = clickedPart;
        current.current.onPartSelect(nextPart);
        if (current.current.embedded && current.current.idle) return;
        setInternalPart(partIndex);
        setSubpartFocused(Boolean(detailTarget));
        const nextStep = detailTarget || switchInside ? "subpart" : "component";
        setStep(nextStep);
        const active = focusedId ? current.current.rig : undefined;
        if (active) {
          const states = Object.fromEntries(
            active.components.map(({ id, severity }) => [id, severity]),
          ) as Record<ComponentId, Severity>;
          detailedRig.update(
            "inside",
            nextPart,
            partIndex,
            states,
            Boolean(detailTarget),
            true,
          );
          const preset = componentCamera(
            nextPart,
            detailTarget ? partIndex : undefined,
          );
          cameraMove = {
            from: camera.position.clone(),
            to: preset.position,
            targetFrom: controls.target.clone(),
            targetTo: preset.target,
            started: performance.now(),
          };
          controls.minDistance = fieldInspection() ? .6 : 1.05;
          controls.maxDistance = 11;
          // focusedPart 등은 React 상태(step)가 실제로 바뀐 뒤 프레임 루프에서 맞춘다. 여기서 미리 바꾸면
          // 아직 step이 "rig"인 다음 프레임에 '설비 전체로 복귀'로 판단해 줌 아웃했다가 다시 줌 인한다.
        }
        return;
      }
      // 절단 설비(절단기·집진 후드·주행 레일 등)를 누르면 절단 지점으로 부드럽게 다가간다.
      let rigHit: T.Object3D | null = target;
      while (rigHit && !rigHit.userData.rigId) rigHit = rigHit.parent;
      const cut = scene.getObjectByName("인발·교정 및 절단·배기");
      if (!rigHit && cut && (!focusedId || current.current.step === "rig")) {
        raycaster.setFromCamera(pointer, camera);
        const hood = raycaster.intersectObjects(collectVisibleMeshes([cut]), false)[0] && cut.getObjectByName("절단기 집진 후드");
        if (hood) {
          const focus = hood.getWorldPosition(new T.Vector3());
          focus.y -= 1.7 * cut.getWorldScale(new T.Vector3()).y;
          // 라인 앞쪽(+z, 명판 쪽)·약간 상류·조금 위에서 절단 토치와 슬래브를 함께 본다.
          const offset = new T.Vector3(-2.1, 1.9, 6.3)
            .multiply(cut.getWorldScale(new T.Vector3()))
            .applyQuaternion(cut.getWorldQuaternion(new T.Quaternion()));
          cameraMove = { from: camera.position.clone(), to: focus.clone().add(offset), targetFrom: controls.target.clone(),
            targetTo: focus, started: performance.now() };
          return;
        }
      }
      while (target && !target.userData.rigId) target = target.parent;
      if (target?.userData.rigId) current.current.onSelect(target.userData.rigId as RigId);
    }
    node.addEventListener("pointerdown", onPointerDown);
    node.addEventListener("pointerup", onPointerUp);
    // 성능: hover 판정은 프레임당 한 번으로 묶고, 화면을 드래그(회전·이동)하는 동안에는 건너뛴다.
    let pendingPointer: PointerEvent | undefined;
    let pointerFrame = 0;
    function onPointerMove(event: PointerEvent) {
      if (!focusedId || event.buttons !== 0) return;
      pendingPointer = event;
      if (pointerFrame) return;
      pointerFrame = requestAnimationFrame(() => {
        pointerFrame = 0;
        const latest = pendingPointer;
        pendingPointer = undefined;
        if (!latest || disposed) return;
        meshCache = new Map();
        try { updateHover(latest); } finally { meshCache = undefined; }
      });
    }
    function updateHover(event: PointerEvent) {
      const bounds = hostNode.getBoundingClientRect();
      pointer.set(
        ((event.clientX - bounds.left) / bounds.width) * 2 - 1,
        -((event.clientY - bounds.top) / bounds.height) * 2 + 1,
      );
      raycaster.setFromCamera(pointer, camera);
      const hit = pickObject();
      let component: T.Object3D | null = hit ?? null;
      let detailTarget: T.Object3D | null = hit ?? null;
      while (detailTarget && detailTarget.userData.detailPartName === undefined)
        detailTarget = detailTarget.parent;
      setHoveredDetailName((detailTarget?.userData.detailPartName as string | undefined) ?? null);
      while (component && !component.userData.componentId) component = component.parent;
      let id = component?.userData.componentId as ComponentId | undefined;
      // 설비 바로 위가 아니어도 가장자리 가까이(최대 18px)면 인식한다. 커서에 직접 닿은 설비가 항상 우선이고,
      // 가까운 고리부터 찾으므로 이웃 설비 영역을 침범하지 않는다.
      if (!id && current.current.step === "rig") {
        const nearby = new T.Vector2();
        search: for (const radius of [7, 12, 18]) {
          for (let k = 0; k < 8; k++) {
            const angle = k * Math.PI / 4;
            nearby.set(
              pointer.x + Math.cos(angle) * radius * 2 / bounds.width,
              pointer.y + Math.sin(angle) * radius * 2 / bounds.height,
            );
            raycaster.setFromCamera(nearby, camera);
            let near: T.Object3D | null = pickObject() ?? null;
            while (near && !near.userData.componentId) near = near.parent;
            if (near) { id = near.userData.componentId as ComponentId; break search; }
          }
        }
      }
      hoverPart = current.current.step === "rig" && !hydraulic?.unit.visible ? id : undefined;
      const insideOther = current.current.step === "subpart" && id !== current.current.activePart && Boolean(fieldInspection());
      setHoverComponent(current.current.step === "rig" || insideOther ? id : undefined);
      setHoveredPart(id ?? null);
      hostNode.style.cursor = id ? "pointer" : "grab";
    }
    // 설비는 본체·팬·가드·전동기처럼 여러 노드로 나뉘어 있으므로, 같은 설비로 표시된 최상위 노드를 모두 모아 외곽선을 그린다.
    function componentObjects(id: ComponentId) {
      const found: T.Object3D[] = [];
      const visit = (object: T.Object3D) => {
        if (!object.visible) return;
        if (object.userData.componentId === id) { found.push(object); return; }
        object.children.forEach(visit);
      };
      const roots = [...pickRoots()];
      if (current.current.step === "subpart" && hydraulic && !roots.includes(hydraulic.unit)) roots.push(hydraulic.unit);
      roots.forEach(visit);
      return found;
    }
    function setHoverComponent(id: ComponentId | undefined) {
      if (id === hoverComponent) return;
      hoverComponent = id;
      const objects = id ? componentObjects(id) : [];
      if (!id || !objects.length) { outline?.set(undefined); return; }
      if (!outline && renderer instanceof T.WebGLRenderer) {
        outline = createHoverOutline(renderer, scene, camera);
        outline.resize(width, height, Math.min(1.5, renderer.getPixelRatio()));
      }
      const severity = current.current.rig.components.find(item => item.id === id)?.severity ?? "normal";
      outline?.set(objects, severity);
    }
    node.addEventListener("pointermove", onPointerMove);
    function onPointerLeave() {
      hoverPart = undefined;
      setHoverComponent(undefined);
      setHoveredPart(null);
      setHoveredDetailName(null);
      hostNode.style.cursor = "";
    }
    node.addEventListener("pointerleave", onPointerLeave);

    let inView = true;
    let lastFrame: number | undefined;
    let equipmentTime = 0;
    let valveTime = 0;
    let valveStrength = 0;
    let valveSpread = 0;
    let componentViewedExploded = false;
    let separation = 0;
    let lastHousing: Exclude<ComponentId, "valve"> | undefined;
    let displayedHydraulicPump = false;
    let lastPumpView: HydraulicPumpView | undefined;
    let lastTelemetry = 0;
    const pinSizes = new WeakMap<HTMLElement, { w: number; h: number; at: number }>();
    const stopCameraMove = () => { cameraMove = undefined; };
    controls.addEventListener("start", stopCameraMove);
    const visibility = new IntersectionObserver(([entry]) => { inView = entry.isIntersecting; });
    visibility.observe(node);

    // 성능: 투명 내부 보기는 처음 들어갈 때 설비 겉의 투명 재질 복제본과 펌프·밸브 상세 모델 재질을 처음 그리느라
    // 셰이더를 한꺼번에 컴파일해 약 0.2초 멈춘다(줌인 중 끊김). 설비 전체 화면에서 잠시 멈춰 있을 때 한 번 미리 컴파일해 둔다.
    // 같은 동기 작업 안에서 재질·표시 상태를 바꿨다가 되돌리므로 화면에는 나타나지 않는다.
    let internalsWarmed = false;
    let warmTimer: number | undefined;
    function warmInternalViews() {
      warmTimer = undefined;
      if (internalsWarmed || disposed || !(renderer instanceof T.WebGLRenderer)) return;
      const inspection = fieldInspection();
      const active = focusedId ? current.current.rig : undefined;
      if (!inspection || !hydraulic || !active || current.current.step !== "rig" || cameraMove) return;
      internalsWarmed = true;
      const states = Object.fromEntries(active.components.map(({ id, severity }) => [id, severity])) as Record<ComponentId, Severity>;
      const rootVisible = detailedRig.root.visible;
      try {
        for (const id of ["valve", "pump", "cooler", "accumulator"] as ComponentId[]) {
          inspection.apply(id, "transparent", camera.position, 0);
          detailedRig.update("inside", id, 0, states, false, true);
          detailedRig.root.visible = true;
          // compileAsync는 프로그램 생성까지 동기로 하고(병렬 컴파일 확장이 있으면 완료 대기만 비동기) 결과를 캐시한다.
          void renderer.compileAsync(scene, camera).catch(() => undefined);
        }
      } finally {
        inspection.apply(undefined, "exterior", camera.position, 0);
        detailedRig.update("overall", current.current.activePart, 0, states, false, false);
        detailedRig.root.visible = rootVisible;
      }
    }

    function renderFrame(now: number) {
      if (renderingFailed) return;
      if (waitingForModel || !inView || document.hidden) { lastFrame = undefined; return; }
      const quality = current.current.quality;
      if (stage && quality !== appliedQuality) {
        appliedQuality = quality;
        const settings = factoryQuality[quality];
        const pixelRatio = quality === "standard" ? Math.min(settings.pixelRatio, .9) : settings.pixelRatio;
        stage.renderer.setPixelRatio(Math.min(window.devicePixelRatio, pixelRatio));
        stage.renderer.shadowMap.enabled = settings.shadows;
        stage.renderer.shadowMap.autoUpdate = quality === "high";
        stage.renderer.shadowMap.needsUpdate = true;
        const resolution = quality === "high" ? 1024 : 512;
        const shadow = stage.keyLight.shadow;
        if (shadow.mapSize.x !== resolution) {
          shadow.mapSize.set(resolution, resolution);
          shadow.map?.dispose();
          shadow.map = null;
        }
        if (quality === "high") {
          post ??= createFoundryPost(stage.renderer, scene, camera);
          post.resize(width, height);
        } else {
          post?.dispose();
          post = undefined;
        }
      }
      // A cached GLB group can outlive its scene after a route change or renderer rebuild.
      if (stage && hydraulic && (hydraulic.unit.parent !== scene || hydraulic.pump.parent !== scene)) {
        attachHydraulicToStage(stage, hydraulic);
      }
      const assembledModelReady = !!hydraulic && hydraulic.unit.parent === scene;
      if (assembledModelReady && !internalsWarmed && warmTimer === undefined && current.current.step === "rig")
        warmTimer = window.setTimeout(warmInternalViews, 1500);
      if (assembledModelReady && hydraulic && !plantValidation &&
          (import.meta.env.DEV || current.current.foundryView === "walk" || current.current.foundryView === "safety")) {
        plantValidation = createPlantValidation(hydraulic.unit, floor.equipmentObstacles, floor.shellObstacles, floor.utilityRuns);
        if (import.meta.env.DEV && stage) stage.canvas.dataset.plantValidation = JSON.stringify(plantValidation.report);
      }
      const delta = lastFrame === undefined ? 0 : Math.min(50, now - lastFrame);
      lastFrame = now;
      const active = current.current.selectedId ? current.current.rig : undefined;
      if (active && active.rigId !== focusedId) {
        focusedId = active.rigId;
        focusedPart = undefined;
        focusedSubpart = false;
        setStep("rig");
        detailedRig.root.visible = true;
        detailedRig.update(
          "overall",
          current.current.activePart,
          0,
          Object.fromEntries(active.components.map(({ id, severity }) => [id, severity])) as Record<
            ComponentId,
            Severity
          >,
        );
        cameraMove = {
          from: camera.position.clone(),
          to: rigPosition(),
          targetFrom: controls.target.clone(),
          targetTo: rigTarget(),
          started: now,
        };
        controls.minDistance = 5.2;
        controls.maxDistance = foundryViews[current.current.foundryView].maxDistance;
      } else if (
        active &&
        focusedId === active.rigId &&
        (current.current.step === "component" || current.current.step === "subpart") &&
        (current.current.activePart !== focusedPart ||
          current.current.internalPart !== focusedInternalPart ||
          current.current.subpartFocused !== focusedSubpart ||
          current.current.step !== focusedStep)
      ) {
        const componentChanged = current.current.activePart !== focusedPart;
        const internalViewChanged =
          current.current.internalPart !== focusedInternalPart ||
          current.current.subpartFocused !== focusedSubpart ||
          current.current.step !== focusedStep;
        focusedPart = current.current.activePart;
        focusedInternalPart = current.current.internalPart;
        focusedSubpart = current.current.subpartFocused;
        focusedStep = current.current.step;
        detailedRig.update(
          "inside",
          focusedPart,
          focusedInternalPart,
          Object.fromEntries(active.components.map(({ id, severity }) => [id, severity])) as Record<
            ComponentId,
            Severity
          >,
          focusedSubpart,
          true,
        );
        if (componentChanged || (internalViewChanged && focusedSubpart && focusedStep === "subpart")) {
          const focusSubpart =
            current.current.step === "subpart" && focusedSubpart ? focusedInternalPart : undefined;
          const preset = componentCamera(focusedPart, focusSubpart);
          // 클릭 직후 이미 같은 목적지로 이동 중이면 새로 시작하지 않는다(가속이 다시 시작되며 끊겨 보이는 것 방지).
          if (!cameraMove || cameraMove.to.distanceTo(preset.position) > 1e-3 ||
            cameraMove.targetTo.distanceTo(preset.target) > 1e-3) cameraMove = {
            from: camera.position.clone(),
            to: preset.position,
            targetFrom: controls.target.clone(),
            targetTo: preset.target,
            started: now,
          };
          controls.minDistance = fieldInspection() ? .6 : focusedPart === "valve" && focusSubpart !== undefined ? .72 : 1.2;
          controls.maxDistance = 11;
        }
      } else if (
        active &&
        focusedId === active.rigId &&
        current.current.step === "rig" &&
        focusedPart
      ) {
        focusedPart = undefined;
        focusedSubpart = false;
        focusedStep = undefined;
        detailedRig.update(
          "overall",
          current.current.activePart,
          0,
          Object.fromEntries(active.components.map(({ id, severity }) => [id, severity])) as Record<
            ComponentId,
            Severity
          >,
        );
        cameraMove = {
          from: camera.position.clone(),
          to: rigPosition(),
          targetFrom: controls.target.clone(),
          targetTo: rigTarget(),
          started: now,
        };
        controls.minDistance = 5.2;
        controls.maxDistance = foundryViews[current.current.foundryView].maxDistance;
      } else if (!active && focusedId) {
        focusedId = undefined;
        focusedPart = undefined;
        focusedStep = undefined;
        focusedInternalPart = 0;
        setStep("factory");
        detailedRig.root.visible = false;
        cameraMove = {
          from: camera.position.clone(),
          to: overviewPosition,
          targetFrom: controls.target.clone(),
          targetTo: overviewTarget,
          started: now,
        };
        controls.minDistance = 5.2;
        controls.maxDistance = 26;
      }
      const labelKey = active?.components.map(item => item.severity).join("/") ?? "";
      if (active && labelKey !== renderedLabels) {
        const inside = current.current.step === "component" || current.current.step === "subpart";
        detailedRig.update(
          inside ? "inside" : "overall",
          current.current.activePart,
          inside ? current.current.internalPart : 0,
          Object.fromEntries(active.components.map(({ id, severity }) => [id, severity])) as Record<ComponentId, Severity>,
          inside && current.current.subpartFocused,
          inside,
        );
      }
      renderedLabels = labelKey;
      if (cameraMove) {
        // 이동 중에는 확대·축소 한계를 풀어 둔다. 이동 시작과 동시에 새 한계(예: 최대 거리 11)를 적용하면
        // OrbitControls가 카메라를 그 거리로 순간 당겼다가, 보간이 원래 위치 쪽으로 되돌리며 줌 인→아웃→인으로 보인다.
        if (controls.minDistance !== 0 || controls.maxDistance !== Infinity) {
          pendingDistanceLimits = [controls.minDistance, controls.maxDistance];
          controls.minDistance = 0;
          controls.maxDistance = Infinity;
        }
        // 카메라 이동은 OS '동작 줄이기' 설정과 무관하게 부드러운 줌 인으로 보여 준다(사용자 요청 — 이 PC는 해당 설정이 켜져 있다).
        // 벽시계 대신 프레임 시간을 쌓아 진행한다. 클릭 직후 모델·셰이더 준비로 프레임이 멈춰도 중간을 건너뛰지 않는다.
        cameraMove.elapsed = (cameraMove.elapsed ?? 0) + Math.min(delta, 34);
        const t0 = T.MathUtils.clamp(cameraMove.elapsed / 1300, 0, 1);
        const t = t0 < .5 ? 4 * t0 * t0 * t0 : 1 - Math.pow(-2 * t0 + 2, 3) / 2;
        camera.position.lerpVectors(cameraMove.from, cameraMove.to, t);
        controls.target.lerpVectors(cameraMove.targetFrom, cameraMove.targetTo, t);
        if (t0 === 1) {
          cameraMove = undefined;
          if (pendingDistanceLimits) [controls.minDistance, controls.maxDistance] = pendingDistanceLimits;
          pendingDistanceLimits = undefined;
        }
      }
      const componentFocus = Boolean(
        active && (current.current.step === "component" || current.current.step === "subpart"),
      );
      const pumpFocused = componentFocus && current.current.activePart === "pump";
      const pumpOpen = pumpFocused && current.current.step === "subpart";
      const valveFocused = componentFocus && current.current.activePart === "valve";
      const partExploded = componentFocus && current.current.step === "subpart" && current.current.componentView === "exploded";
      if (componentViewedExploded !== partExploded && componentFocus && !current.current.subpartFocused &&
          !(pumpFocused && hydraulic && usesHydraulicPump())) {
        const preset = componentCamera(current.current.activePart);
        cameraMove = { from: camera.position.clone(), to: preset.position, targetFrom: controls.target.clone(),
          targetTo: preset.target, started: now };
      }
      componentViewedExploded = partExploded;
      if (valveFocused) {
        const { componentView, valveInspection } = current.current;
        const inside = current.current.step === "subpart";
        valveTime += delta / 1000;
        // 점검 결과가 없으면 현재 상태(또는 상태 예시)에 맞춘 열화 강도로 스풀 동작을 보인다.
        const example = current.current.motionExample;
        const valveState = example === "current"
          ? current.current.rig.components.find(item => item.id === "valve")?.severity ?? "normal" : example;
        const target = valveInspection.strength > 0 ? valveInspection.strength : valveSeverity[valveState];
        const blend = reducedMotion ? 1 : 1 - Math.exp(-delta / 220);
        valveStrength = Math.abs(target - valveStrength) < .001 ? target : T.MathUtils.lerp(valveStrength, target, blend);
        const spreadTarget = partExploded ? 1 : 0;
        valveSpread = Math.abs(spreadTarget - valveSpread) < .001 ? spreadTarget : T.MathUtils.lerp(valveSpread, spreadTarget, blend);
        const valve = detailedRig.components.valve;
        valve.setView(inside ? (valveSpread > .002 ? "exploded" : componentView) : "exterior", .78, valveSpread);
        if (inside) valve.animate(valveTime, valveStrength, valveInspection.scenario,
          current.current.subpartFocused && current.current.internalPart === 1);
      }
      if (hydraulic && assembledModelReady) {
        hydraulic.unit.visible = true;
        const showInternals = current.current.cutaway && !componentFocus;
        const fieldOwnsInternals = Boolean(fieldInspection()?.owningInternals);
        if (!fieldOwnsInternals) hydraulic.revealInternals(showInternals);
        if (showInternals || fieldOwnsInternals) {
          const components = current.current.rig.components;
          const example = current.current.motionExample;
          const statesChanged = lastMotionComponents !== components || lastMotionExample !== example;
          if (statesChanged) {
            motionStates = Object.fromEntries(components.map(({ id, severity }) => [id, example === "current" ? severity : example])) as Record<ComponentId, Severity>;
            lastMotionComponents = components;
            lastMotionExample = example;
          }
          internalTime += delta / 1000;
          hydraulic.animateInternals(internalTime, motionStates, current.current.valveInspection);
        } else {
          lastMotionComponents = undefined;
        }
        hydraulic.unit.userData.rigId = current.current.rig.rigId;
        const showHydraulicPump = pumpFocused && usesHydraulicPump();
        hydraulic.pump.visible = showHydraulicPump;
        const insideView = current.current.step === "subpart";
        detailedRig.root.visible = componentFocus && insideView && (pumpFocused || valveFocused) && !showHydraulicPump;
        const inspection = fieldInspection();
        // GLB 상세 펌프(단면·분해)는 현장 펌프 내부 기어 자리에 둔다.
        if (showHydraulicPump && inspection) {
          pumpRest ??= { position: hydraulic.pump.position.clone(), quaternion: hydraulic.pump.quaternion.clone(), scale: hydraulic.pump.scale.clone() };
          inspection.pumpTarget()?.decompose(hydraulic.pump.position, hydraulic.pump.quaternion, hydraulic.pump.scale);
        } else if (pumpRest) {
          hydraulic.pump.position.copy(pumpRest.position);
          hydraulic.pump.quaternion.copy(pumpRest.quaternion);
          hydraulic.pump.scale.copy(pumpRest.scale);
          pumpRest = undefined;
        }
        // 상세 펌프·밸브는 현장 설비 겉 안쪽에 맞춰 넣는다.
        if (detailedRig.root.visible && inspection) {
          const id = current.current.activePart;
          const componentRoot = detailedRig.components[id].root;
          componentRoot.updateMatrix();
          if (detailPlacement?.id !== id) {
            const target = inspection.detailTarget(id as "pump" | "valve", componentRoot);
            detailPlacement = target ? { id, matrix: target } : undefined;
          }
          if (detailPlacement) {
            detailedRig.root.matrixAutoUpdate = false;
            detailedRig.root.matrix.copy(detailPlacement.matrix).multiply(componentRoot.matrix.clone().invert());
            detailedRig.root.matrixWorldNeedsUpdate = true;
          }
        } else if (!detailedRig.root.matrixAutoUpdate) {
          detailedRig.root.matrixAutoUpdate = true;
          detailPlacement = undefined;
        }
        // 제어밸브 투명 보기: 옆 유압펌프도 펌프를 눌렀을 때와 같은 상세 모델(투명 겉·기어·흐름)로 현장 펌프 자리에 그린다.
        const pumpModel = detailedRig.components.pump;
        const companionPump = valveFocused && insideView && detailedRig.root.visible && Boolean(detailPlacement) &&
          current.current.componentView === "transparent" && Boolean(inspection);
        if (companionPump && inspection) {
          if (!companionPumpMatrix) {
            pumpModel.root.updateMatrix();
            detailedRig.root.updateMatrixWorld(true);
            const target = inspection.detailTarget("pump", pumpModel.root);
            companionPumpRest = pumpModel.root.matrix.clone();
            companionPumpMatrix = target && detailedRig.root.matrix.clone().invert().multiply(target);
          }
          if (companionPumpMatrix) {
            pumpModel.root.matrixAutoUpdate = false;
            pumpModel.root.matrix.copy(companionPumpMatrix);
            pumpModel.root.matrixWorldNeedsUpdate = true;
            pumpModel.root.visible = true;
            detailedRig.setInspectionView("pump", "transparent");
            const example = current.current.motionExample;
            detailedRig.animate(equipmentTime, "pump", example === "current"
              ? current.current.rig.components.find(item => item.id === "pump")?.severity ?? "normal" : example);
          }
        } else if (companionPumpMatrix || companionPumpRest) {
          if (companionPumpRest) pumpModel.root.matrix.copy(companionPumpRest);
          pumpModel.root.matrixAutoUpdate = true;
          pumpModel.root.visible = current.current.activePart === "pump";
          detailedRig.setInspectionView("pump", "exterior");
          companionPumpMatrix = companionPumpRest = undefined;
        }
        if (showHydraulicPump) {
          const view = pumpView();
          if (view !== "open") gearAngle = 0;
          else if (current.current.pumpDriving) gearAngle = (gearAngle + delta * .00084) % (2 * Math.PI);
          hydraulic.pose(view, gearAngle);
          if (!displayedHydraulicPump || view !== lastPumpView) resetCamera.current(current.current.pumpExploded);
          lastPumpView = view;
        } else if (pumpFocused && displayedHydraulicPump) {
          resetCamera.current(false);
        }
        displayedHydraulicPump = showHydraulicPump;
      } else {
        detailedRig.root.visible = Boolean(active);
        displayedHydraulicPump = false;
      }
      const nextSeparation = partExploded && !valveFocused ? 1 : 0;
      separation = reducedMotion ? nextSeparation : T.MathUtils.clamp(
        separation + Math.sign(nextSeparation - separation) * delta / 620, 0, 1,
      );
      const spread = T.MathUtils.smoothstep(separation, 0, 1);
      const pumpSpread = pumpOpen ? spread : 0;
      if (pumpCover) pumpCover.position.z = coverDepth + 1.62 * pumpSpread;
      pumpPlates.forEach(({ plate, depth, offset }) => { plate.position.z = depth + offset * pumpSpread; });
      floor.visible = true;
      // 현장 설비 겉: 외부 보기는 그대로, 내부 보기는 단면·투명·분리(들어 올림).
      const fieldView: FieldView = componentFocus && current.current.step === "subpart"
        ? (current.current.componentView as FieldView) : "exterior";
      hydraulic?.setAccumulatorSpread(partExploded && current.current.activePart === "accumulator" ? spread : 0);
      hydraulic?.coolerInternals.setSpread(valveFocused || !partExploded || current.current.activePart !== "cooler" ? 0 : spread);
      fieldInspection()?.apply(componentFocus ? current.current.activePart : undefined, fieldView, camera.position,
        valveFocused ? valveSpread : partExploded ? spread : 0);
      const layoutActive = !componentFocus && ["layout", "safety"].includes(current.current.foundryView);
      floor.hall.visible = !layoutActive;
      floor.gallery.visible = !layoutActive;
      floor.circuit.visible = !componentFocus && current.current.circuitView && current.current.foundryView !== "walk";
      floor.access.coverGroup.visible = !floor.circuit.visible;
      floor.access.safety.visible = !componentFocus && current.current.foundryView === "safety";
      if (stage) stage.hotProcess.visible = !componentFocus && !layoutActive && quality === "high";
      const housing = current.current.activePart;
      if (componentFocus && housing !== "valve") {
        if (lastHousing && lastHousing !== housing) detailedRig.setInspectionView(lastHousing, "exterior");
        lastHousing = housing;
        detailedRig.setInspectionView(housing, current.current.step === "subpart" ? current.current.componentView : "exterior", spread);
      } else if (lastHousing) {
        detailedRig.setInspectionView(lastHousing, "exterior");
        lastHousing = undefined;
      }
      machine.root.visible = !active && !assembledModelReady;
      const tag = label.current;
      if (tag) tag.style.display = componentFocus ? "none" : "";
      const latest = current.current.rig;
      if (latest.overallSeverity !== machine.overallSeverity) {
        const tint = severityColors[latest.overallSeverity];
        machine.stateMaterial.color.set(tint);
        machine.stateMaterial.emissive.set(tint);
        const lampMaterial = machine.statusLamp.material as T.MeshStandardMaterial;
        lampMaterial.color.set(tint);
        lampMaterial.emissive.set(tint);
      }
      machine.overallSeverity = latest.overallSeverity;
      // 내부 보기(설비 클릭 후)는 실행 여부·동작 줄이기 설정과 무관하게 상태별 애니메이션을 돌린다.
      const inspecting = componentFocus && current.current.step === "subpart";
      const exampleState = (id: ComponentId): Severity => current.current.motionExample === "current"
        ? active?.components.find(item => item.id === id)?.severity ?? "normal" : current.current.motionExample;
      if (inspecting && !(!reducedMotion && current.current.running)) {
        equipmentTime += delta;
        if (!valveFocused) detailedRig.animate(equipmentTime, current.current.activePart, exampleState(current.current.activePart));
      }
      if (!reducedMotion && current.current.running) {
        equipmentTime += delta;
        machine.fan.rotation.z = equipmentTime * 0.0019;
        hydraulic?.animateExterior(equipmentTime / 1000);
        const material = machine.statusLamp.material as T.MeshStandardMaterial;
        material.emissiveIntensity = 0.14 + (Math.sin(now * 0.0025) + 1) * 0.035;
        if (
          active &&
          (current.current.step === "component" || current.current.step === "subpart")
        ) {
          const state = active.components.find((item) => item.id === current.current.activePart);
          if (state && !valveFocused) detailedRig.animate(equipmentTime, current.current.activePart, exampleState(state.id));
        }
      }
      if (liveFlow && liveLeak) {
        const severity = exampleState("pump");
        // 상세(GLB 아님) 펌프가 보이는 내부 보기(현장 투명 보기 포함)에서 정상 흐름·누설 역류를 상태별로 보인다.
        const detailedPumpShown = (pumpOpen && (!hydraulic || (detailedRig.root.visible && !hydraulic.pump.visible))) || Boolean(companionPumpMatrix);
        liveFlow.dots.visible = detailedPumpShown;
        liveLeak.group.visible = detailedPumpShown && (severity === "caution" || severity === "risk");
        if (liveFlow.dots.visible) liveFlow.update(equipmentTime / 1000);
        if (liveLeak.group.visible) liveLeak.update(equipmentTime / 1000, "sequence", severity === "risk" ? 2 : 1, 0, 0.82 * pumpSpread);
      }
      const walking = !componentFocus && current.current.step === "rig" && current.current.foundryView === "walk";
      controls.enabled = !walking;
      if (walking) {
        const active = (primary:string, alternative:string) => Number(walkKeys.has(primary) || walkKeys.has(alternative));
        walkYaw += (active("e","arrowright") - active("q","arrowleft")) * delta * .002;
        walkForward.set(Math.sin(walkYaw), 0, -Math.cos(walkYaw));
        const fore = active("w","arrowup") - active("s","arrowdown");
        const side = Number(walkKeys.has("d")) - Number(walkKeys.has("a"));
        const speed = delta * .00165 / Math.max(1,Math.hypot(fore,side));
        const x = walkPosition.x+(fore*walkForward.x-side*walkForward.z)*speed;
        const z = walkPosition.z+(fore*walkForward.z+side*walkForward.x)*speed;
        if (plantValidation?.isWalkable(x,walkPosition.z)) walkPosition.x=x;
        if (plantValidation?.isWalkable(walkPosition.x,z)) walkPosition.z=z;
        camera.position.copy(walkPosition);
        controls.target.copy(walkPosition).addScaledVector(walkForward,4);
        camera.lookAt(controls.target);
        if (import.meta.env.DEV && stage) stage.canvas.dataset.workerPosition=JSON.stringify(walkPosition.toArray());
      } else {
        controls.update();
        clearWalkKeys();
      }
      if (now - lastTelemetry > 300) {
        lastTelemetry = now;
        if (import.meta.env.DEV && stage) stage.canvas.dataset.process = JSON.stringify(floor.production.telemetry());
      }
      if (!componentFocus && !walking) {
        // Keep the viewing position under the roof and inside the service aisle.
        controls.target.x = T.MathUtils.clamp(controls.target.x, -6, 6);
        controls.target.y = T.MathUtils.clamp(controls.target.y, .15, 4.1);
        controls.target.z = T.MathUtils.clamp(controls.target.z, -11, 4.8);
        camera.position.x = T.MathUtils.clamp(camera.position.x, -14.6, 14.6);
        camera.position.y = T.MathUtils.clamp(camera.position.y, .36, layoutActive ? 43 : 16.2);
        camera.position.z = T.MathUtils.clamp(camera.position.z, -19, 16.5);
        camera.lookAt(controls.target);
      }
      // 공정 동작은 화면의 핵심 내용이므로 OS의 '동작 줄이기' 설정과 무관하게 재생한다(사용자 요청).
      const productionInView = !vector && !layoutActive &&
        camera.position.distanceTo(floor.production.clip.center) < 43;
      // 연주 공정(슬래브 이송·절단)은 가상 운전 실행 여부와 무관하게 화면에 보이면 항상 자동으로 움직인다.
      floor.production.setMistVisible(productionInView && quality !== "low");
      if (productionInView) {
        camera.updateMatrixWorld();
        frustum.setFromProjectionMatrix(projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
        if (frustum.intersectsSphere(floor.production.clip)) floor.production.animate(now, quality);
        else floor.production.pause();
      } else floor.production.pause();
      if (stage?.renderer.shadowMap.enabled && !stage.renderer.shadowMap.autoUpdate) {
        const shadowState = [
          assembledModelReady, current.current.step, current.current.activePart, current.current.componentView,
          current.current.cutaway, current.current.internalPart, partExploded,
        ].join("/");
        if (shadowState !== previousShadowState || (partExploded && separation !== 0 && separation !== 1)) {
          stage.renderer.shadowMap.needsUpdate = true;
          previousShadowState = shadowState;
        }
      }
      try {
        if (stage && import.meta.env.DEV) {
          stage.renderer.info.autoReset = false;
          stage.renderer.info.reset();
        }
        const outlined = outline?.step(delta) ?? false;
        if (outlined && outline) outline.render();
        else if (post && !componentFocus && !current.current.cutaway && !layoutActive && !current.current.circuitView) post.render();
        else renderer.render(scene, camera);
        if (stage && import.meta.env.DEV) {
          const { calls, triangles } = stage.renderer.info.render;
          const { geometries, textures } = stage.renderer.info.memory;
          stage.canvas.dataset.renderStats = JSON.stringify({ calls, triangles, geometries, textures });
          stage.renderer.info.autoReset = true;
        }
      } catch {
        reportRenderFailure();
        return;
      }
      if (firstFrame) {
        firstFrame = false;
        renderer.domElement.style.visibility = "";
        const nextStatus = stage ? stage.hydraulicStatus : "fallback";
        if (nextStatus !== reportedStatus) {
          reportedStatus = nextStatus;
          setModelStatus(nextStatus);
        }
      }
      if (tag) {
        projected.set(1.15, hydraulic ? 2.85 : 3.4, 0)
          .applyMatrix4(machine.root.matrixWorld).project(camera);
        tag.style.left = `${(projected.x + 1) * 50}%`;
        tag.style.top = `${(1 - projected.y) * 50}%`;
        tag.style.visibility =
          !current.current.embedded && Math.abs(projected.x) < 0.97 && Math.abs(projected.y) < 0.95 ? "visible" : "hidden";
      }
      if (current.current.embedded) {
        const targetSource = assembledModelReady ? "hydraulic" : "detailed";
        if (pinAnchorSource !== targetSource) {
          pinAnchorSource = targetSource;
          pinAnchors = {};
          const sourceNames: Record<ComponentId, string> = {
            pump: "unitPump",
            valve: "unitValve",
            accumulator: "unitAccumulator",
            cooler: "unitCooler",
          };
          if (hydraulic && assembledModelReady) hydraulic.unit.updateWorldMatrix(true, true);
          else detailedRig.root.updateWorldMatrix(true, true);
          for (const id of ["pump", "valve", "accumulator", "cooler"] as ComponentId[]) {
            const obj = hydraulic && assembledModelReady
              ? hydraulic.unit.getObjectByName(sourceNames[id])
              : detailedRig.components[id].root;
            if (!obj) continue;
            const box = new T.Box3().setFromObject(obj);
            const c = box.getCenter(new T.Vector3());
            const s = box.getSize(new T.Vector3());
            pinAnchors[id] = new T.Vector3(c.x, c.y + s.y * (id === "accumulator" ? 0.12 : 0.34), c.z);
          }
        }
        const showPins = current.current.step === "rig" && Boolean(active);
        const visiblePins: { pin: HTMLButtonElement; x: number; y: number; w: number; h: number }[] = [];
        for (const id of ["pump", "valve", "accumulator", "cooler"] as ComponentId[]) {
          const pin = pinRefs.current[id];
          const anchor = pinAnchors?.[id];
          if (!pin || !anchor || !showPins) {
            if (pin) pin.style.visibility = "hidden";
            continue;
          }
          projected.copy(anchor).project(camera);
          const visible = projected.z > -1 && projected.z < 1 && Math.abs(projected.x) < .98 && Math.abs(projected.y) < .94;
          // 상시 이름표 대신 호버한 설비의 이름표만 보이고, 투명도 전환으로 부드럽게 나타나고 사라진다.
          pin.style.visibility = visible ? "visible" : "hidden";
          pin.dataset.hover = String(id === hoverComponent);
          if (visible) {
            // 성능: offsetWidth를 매 프레임 읽으면 스타일 쓰기 직후 강제 레이아웃이 생기므로 크기를 0.5초마다만 잰다.
            let size = pinSizes.get(pin);
            if (!size || now - size.at > 500) {
              size = { w: pin.offsetWidth, h: pin.offsetHeight, at: now };
              pinSizes.set(pin, size);
            }
            visiblePins.push({ pin, x: (projected.x + 1) * width / 2, y: (1 - projected.y) * height / 2, w: size.w, h: size.h });
          }
        }
        const placed: { x: number; y: number; w: number; h: number }[] = [];
        for (const { pin, x, y, w, h } of visiblePins.sort((a, b) => b.y - a.y)) {
          const clampX = (value: number) => T.MathUtils.clamp(value, w / 2 + 6, width - w / 2 - 6);
          const clampY = (value: number) => T.MathUtils.clamp(value, (current.current.circuitView ? 80 : 50) + h, height - 42);
          const avoidsLabels = (candidate: { x: number; y: number }) => placed.every(other =>
            Math.abs(candidate.x - other.x) >= (w + other.w) / 2 + 6 ||
            candidate.y <= other.y - other.h - 6 || candidate.y - h >= other.y + 6);
          const candidates = [-13, -h - 23, 14 + h, -2 * h - 31].flatMap(offsetY =>
            [0, -w * .58, w * .58, -w * 1.12, w * 1.12].map(offsetX =>
              ({ x: clampX(x + offsetX), y: clampY(y + offsetY) })));
          const position = candidates.find(avoidsLabels);
          if (!position) { pin.style.visibility = "hidden"; continue; }
          placed.push({ ...position, w, h });
          pin.style.left = `${position.x / width * 100}%`;
          pin.style.top = `${position.y / height * 100}%`;
          pin.style.setProperty("--pin-leader", `${Math.hypot(x - position.x, y - position.y)}px`);
          pin.style.setProperty("--pin-angle", `${-Math.atan2(x - position.x, y - position.y)}rad`);
        }
      }
    }
    function draw(now: number) {
      if (renderingFailed) return;
      frame = requestAnimationFrame(draw);
      renderFrame(now);
    }
    if (!vector && node.clientWidth && node.clientHeight) {
      renderFrame(performance.now());
    }
    frame = requestAnimationFrame(draw);

    return () => {
      disposed = true;
      moveToInspection.current=()=>{};
      post?.dispose();
      outline?.dispose();
      window.removeEventListener("keydown", onWalkKey);
      window.removeEventListener("keyup", onWalkKey);
      window.removeEventListener("blur", clearWalkKeys);
      stage?.listeners.delete(syncStageModel);
      stage?.canvas.removeEventListener("webglcontextlost", reportRenderFailure);
      cancelAnimationFrame(frame);
      if (pointerFrame) cancelAnimationFrame(pointerFrame);
      window.clearTimeout(warmTimer);
      resize.disconnect();
      visibility.disconnect();
      controls.removeEventListener("start", stopCameraMove);
      controls.dispose();
      resetCamera.current = () => {};
      zoomCamera.current = () => {};
      node.removeEventListener("pointerdown", onPointerDown);
      node.removeEventListener("pointerup", onPointerUp);
      node.removeEventListener("pointermove", onPointerMove);
      node.removeEventListener("pointerleave", onPointerLeave);
      node.style.cursor = "";
      if (stage) {
        if (lastHousing) detailedRig.setInspectionView(lastHousing, "exterior");
        Object.values(detailedRig.components).forEach(component => component.root.scale.setScalar(1));
        detailedRig.root.visible = false;
        if (pumpCover) pumpCover.position.z = coverDepth;
        pumpPlates.forEach(({ plate, depth }) => { plate.position.z = depth; });
        if (liveFlow) liveFlow.dots.visible = false;
        if (liveLeak) liveLeak.group.visible = false;
        floor.visible = true;
        machine.root.visible = false;
        field?.dispose();
        detailedRig.root.matrixAutoUpdate = true;
        if (pumpRest && hydraulic) {
          hydraulic.pump.position.copy(pumpRest.position);
          hydraulic.pump.quaternion.copy(pumpRest.quaternion);
          hydraulic.pump.scale.copy(pumpRest.scale);
        }
        if (hydraulic?.unit.parent === scene) hydraulic.reset();
        renderer.domElement.remove();
        return;
      }
      const geometries = new Set<T.BufferGeometry>();
      const materials = new Set<T.Material>();
      if (liveLeak) {
        pumpRoot.remove(liveLeak.group);
        liveLeak.dispose();
      }
      liveFlow?.dots.dispose();
      scene.traverse((object) => {
        if (object instanceof T.InstancedMesh) object.dispose();
        if (object instanceof T.Mesh || object instanceof T.Line || object instanceof T.Sprite) {
          if (!(object instanceof T.Sprite)) geometries.add(object.geometry);
          for (const material of Array.isArray(object.material)
            ? object.material
            : [object.material])
            materials.add(material);
        }
      });
      geometries.forEach((geometry) => geometry.dispose());
      materials.forEach((material) => material.dispose());
      floor.disposeMaps();
      if (renderer instanceof T.WebGLRenderer) renderer.dispose();
      environment?.dispose();
      renderer.domElement.remove();
    };
  }, [rendererAttempt]);

  useEffect(() => {
    if (step === "rig") resetCamera.current(false);
  }, [foundryView]);
  useEffect(() => {
    if (foundryView === "walk") host.current?.focus();
  }, [foundryView]);

  const attentionCount = (rig: RigData) =>
    rig.components.filter((item) => item.severity !== "normal").length;
  const focusedRig = selectedId ? rig : undefined;
  const focusedPart = focusedRig?.components.find((item) => item.id === activePart);
  const partDetails = focusedPart ? rigParts[focusedPart.id].parts : [];
  const valveTarget = valveInspection.scenario === "inspection-spring" ? 1 : 0;
  const degradedTargets = focusedPart?.id === "valve" && valveInspection.note
    ? { labels: [rigParts.valve.parts[valveTarget].name], partIndices: [valveTarget] }
    : focusedPart ? degradationTargets[focusedPart.id][focusedPart.severity] : undefined;
  const pumpInternal = step === "subpart" && focusedPart?.id === "pump";
  const unitView = hydraulicReady && (step === "factory" || step === "rig");
  const showMotionNotes = unitView && cutaway;
  useEffect(() => {
    if (!pumpInternal) {
      setPumpDriving(false);
    }
  }, [pumpInternal]);
  const activeDetail = partDetails[Math.min(internalPart, partDetails.length - 1)];
  const activeDetailPrice = focusedPart && rigPartPrice(focusedPart.id, internalPart);
  const focusedSensor = focusedPart ? sensors[focusedPart.sensor] : undefined;
  const sensorValue =
    focusedPart && focusedSensor
      ? focusedRig?.series[focusedPart.sensor].at(-1)?.toFixed(focusedSensor.decimals)
      : undefined;
  const priority =
    focusedRig && focusedPart
      ? focusedRig.priority.findIndex((item) => item.id === focusedPart.id) + 1
      : undefined;
  const priorityItem = focusedRig?.priority.find((item) => item.severity !== "normal");

  function selectComponent(id: ComponentId) {
    setComponentView("transparent");
    onPartSelect(id);
    setInternalPart(0);
    setSubpartFocused(false);
    setStep("component");
  }

  function selectInternalPart(index: number) {
    setInternalPart(index);
    setSubpartFocused(true);
    setStep("subpart");
  }

  // 대시보드 "상세": 해당 구성품의 열화 표현 부위(없으면 첫 내부 부품)를 투명 내부 보기로 줌인한다.
  // 열화 부위는 아래 패널의 "열화 예시" 표시와 같은 규칙(밸브는 점검 시나리오, 그 외는 심각도별 대상)으로 고른다.
  useEffect(() => {
    if (!focusRequest) return;
    const { id } = focusRequest;
    const severity = rig.components.find(item => item.id === id)?.severity ?? "normal";
    const target = id === "valve" && valveInspection.note
      ? (valveInspection.scenario === "inspection-spring" ? 1 : 0)
      : degradationTargets[id][severity].partIndices[0] ?? 0;
    setCutaway(false);
    setFoundryView("station");
    setComponentView("transparent");
    setPumpDriving(false);
    // 사용자가 직접 할 때와 같은 순서로 간다(카메라 이동 약 1.3초씩):
    // ① 구성품 외부 줌인 → ② 투명 내부 보기(상세 모델을 현장 설비 안에 배치) → ③ 열화 부위 선택.
    // 중간 단계를 건너뛰면 상세 모델이 배치되기 전 좌표로 카메라를 옮겨 엉뚱한 곳(탱크 덮개)을 확대한다.
    // 사용자 요청: 외부 줌인·부품 선택 단계 없이 투명 내부 구조 보기로 바로 줌인한다(열화 부위는 목록에서 강조).
    void target;
    onPartSelect(id);
    setInternalPart(0);
    setSubpartFocused(false);
    setStep("subpart");
    // 요청(nonce)이 바뀔 때만 실행한다. 다른 값은 요청 시점의 최신값을 쓰면 충분하다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusRequest?.nonce]);

  function showExteriorView() {
    setCutaway(false);
    setComponentView("transparent");
    setPumpDriving(false);
    setSubpartFocused(false);
    if (step !== "rig") {
      setStep("rig");
    } else {
      resetCamera.current(false);
    }
  }

  const inspector = focusedRig && (
    <aside
      className="factory-inspector"
      aria-label={`${focusedRig.rigId} ${focusedRig.rigName} 상세`}
    >
      <div className="factory-inspector-heading">
        <div>
          <h3>
            {step === "rig"
              ? focusedRig.rigName
              : step === "component"
                ? focusedPart?.name
                : subpartFocused ? activeDetail?.name : `${focusedPart?.name ?? ""} 내부 구조`}
          </h3>
          {!embedded && <p>
            <span>{focusedRig.rigId} · UCI 원본 Cycle {focusedRig.sourceCycleId + 1}</span>
          </p>}
        </div>
        {!embedded && step !== "subpart" && <span>{(["normal", "observe", "caution", "risk"] as const).map(level =>
          `${statusText[level]} ${focusedRig.components.filter(item => item.severity === level).length}개`).join(" · ")}</span>}
        {/* 대시보드 3D 상세 창 닫기: 설비 전체 보기로 돌아간다(모바일에서 창이 화면을 가릴 때 빠져나오는 길). */}
        {embedded && step !== "rig" && <button type="button" className="factory-inspector-close"
          aria-label="상세 창 닫기" title="닫기" onClick={showExteriorView}>
          <Icon name="close" size={16} />
        </button>}
      </div>
      {!embedded && focusedPart && <button className="text-link" onClick={() => onPartDetail(focusedPart.id)}>
        {focusedPart.name} 진단 상세 <Icon name="right" size={15} />
      </button>}
      {step === "rig" && (
        <>
          <p className="factory-inspector-lede">
            구성품 상태를 선택해 센서 근거와 점검 권고를 확인하세요.
          </p>
          <ul className="factory-component-list">
            {focusedRig.components.map((item) => (
              <li key={item.id}>
                <button
                  className="factory-component-option"
                  aria-pressed={activePart === item.id}
                  onClick={() => selectComponent(item.id)}
                >
                  <span>{item.name}</span>
                  <span className={`rig-status ${item.severity}`}>
                    <i />
                    {statusText[item.severity]}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {priorityItem && (
            <div className="factory-priority-note">
              <strong>먼저 확인</strong>
              <span>
                {priorityItem.name} · {priorityItem.action}
              </span>
            </div>
          )}
          <details className="factory-sensor-disclosure">
            <summary>센서 6개 요약 보기</summary>
            <dl>
              {(
                Object.entries(sensors) as [
                  keyof typeof sensors,
                  (typeof sensors)[keyof typeof sensors],
                ][]
              ).map(([id, sensor]) => (
                <div key={id}>
                  <dt>
                    {sensor.name} <small>{id}</small>
                  </dt>
                  <dd>
                    {focusedRig.series[id].at(-1)?.toFixed(sensor.decimals)} {sensor.unit}
                  </dd>
                </div>
              ))}
            </dl>
            <small>60초 UCI 실험 사이클의 마지막 샘플</small>
          </details>
        </>
      )}
      {step === "component" && focusedPart && (
        <>
          <div className="factory-state-line">
            <span className={`rig-status ${focusedPart.severity}`}>
              <i />
              {statusText[focusedPart.severity]}
            </span>
            <span>
              {focusedPart.metric}: {metricDisplay(focusedPart).value} {metricDisplay(focusedPart).unit}
            </span>
          </div>
          <dl className="factory-evidence-list">
            <div>
              <dt title="UCI 시험 중 기록된 구성품 상태입니다. 물리적 마모 위치를 측정한 값은 아닙니다.">실험 라벨</dt>
              <dd>{focusedPart.description}</dd>
            </div>
            <div>
              <dt>관련 센서 · 사이클 평균</dt>
              <dd>
                {focusedSensor?.name} ({focusedPart.sensor}) · {sensorValue}{" "}
                {focusedSensor?.unit}
              </dd>
            </div>
            <div>
              <dt>권장 점검</dt>
              <dd>{focusedPart.action}</dd>
            </div>
            {priority !== undefined && priority > 0 && <div>
              <dt>점검 우선순위</dt><dd>{priority}위</dd>
            </div>}
          </dl>
          {!embedded && focusedPart.id !== "pump" && focusedPart.id !== "valve" && <details className="factory-education-note">
            <summary>교육용 열화 표현</summary>
            <TermHelp term="열화">
              구성품의 성능이나 상태 저하를 가리킵니다. 강조 부위는 실험 라벨에 연결한 교육용
              메커니즘 예시이지, 실제 손상 위치 측정값이 아닙니다.
            </TermHelp>
            <p>
              {degradedTargets?.labels.length
                ? `이 상태에서 3D로 강조하는 예시: ${degradedTargets.labels.join(" · ")}`
                : "현재 실험 라벨에서 교육용으로 강조할 열화 부위가 없습니다."}
            </p>
          </details>}
          {!embedded && <button className="factory-secondary-action" onClick={() => setStep("rig")}>
            다른 구성품 선택
          </button>}
        </>
      )}
      {step === "subpart" && focusedPart && activeDetail && (
        <>
          {subpartFocused && <div className="factory-selected-part">
            <strong>{activeDetail.name}</strong>
              <span>{hydraulicReady && (!embedded || pumpExploded) && focusedPart.id === "pump" && internalPart === 7
              ? "상단 파란 링과 측면 포트는 형상을 표현한 것으로, 포트별 유로 역할은 가정하지 않았습니다."
              : activeDetail.desc}</span>
            {activeDetailPrice && <span>가상 조사 단가 {formatKrw(activeDetailPrice.amount)} · {activeDetailPrice.basis}</span>}
            {/* 열화 부위일 때만 배지를 단다. 일반 부품의 "구조 설명" 배지는 지움(사용자 요청). */}
            {degradedTargets?.partIndices.includes(internalPart) &&
              <span className={`part-condition ${focusedPart.severity}`}>교육용 열화 표현</span>}
          </div>}
          <p className="factory-list-label">내부 부품 선택</p>
          <ul className="factory-part-list">
            {partDetails.map((part, index) => {
              const degraded = degradedTargets?.partIndices.includes(index) ?? false;
              return (
                <li key={part.name}>
                  <button
                    className="factory-part-option"
                    aria-pressed={subpartFocused && internalPart === index}
                    onClick={() => selectInternalPart(index)}
                  >
                    <span>{part.name}</span>
                    <small>{degraded ? "열화 예시" : "구조"}</small>
                  </button>
                </li>
              );
            })}
          </ul>
          <dl className="factory-evidence-list factory-subpart-evidence">
            {focusedPart.id === "valve" && <div>
              <dt>현장점검 근거</dt>
              <dd>{valveInspection.note ?? "표현할 열화 근거 없음"}</dd>
            </div>}
            <div>
              <dt>구성품 상태</dt>
              <dd>
                {focusedPart.name} · {statusText[focusedPart.severity]}
              </dd>
            </div>
            <div>
              <dt>관련 센서값</dt>
              <dd>
                {focusedSensor?.name} · {sensorValue} {focusedSensor?.unit}
              </dd>
            </div>
            <div>
              <dt>권장 점검</dt>
              <dd>{focusedPart.action}</dd>
            </div>
          </dl>
          {!embedded && <button className="factory-secondary-action" onClick={() => { setSubpartFocused(false); setStep("component"); }}>
            외형 보기
          </button>}
        </>
      )}
    </aside>
  );
  const motionNotes = showMotionNotes && <section className="factory-motion-notes" aria-labelledby="factory-motion-title">
    <header>
      <h3 id="factory-motion-title">구성품별 내부 동작 예시</h3>
      <label>
        열화 예시 비교
        <select value={motionExample} onChange={event => setMotionExample(event.target.value as Severity | "current")}>
          <option value="current">현재 운전 상태</option>
          {(["normal", "observe", "caution", "risk"] as const).map(severity => (
            <option key={severity} value={severity}>{statusText[severity]} 예시</option>
          ))}
        </select>
      </label>
    </header>
    <p>현재 UCI 등급에 대응하는 교육용 동작입니다. 예시 선택과 재생은 가상 운전 상태에 영향을 주지 않습니다.</p>
    <ul>
      {rig.components.map(({ id, name, severity }) => {
        const displayed = motionExample === "current" ? severity : motionExample;
        return <li key={id}>
          <strong>{name} <small>{statusText[displayed]}{motionExample !== "current" && " 예시"}</small></strong>
          <span>{id === "valve"
            ? valveInspection.note ?? "현장점검에서 확인된 열화 근거 없음"
            : hydraulicMotionDescriptions[id][displayed]}</span>
        </li>;
      })}
    </ul>
  </section>;
  const pumpAnalysis = pumpInternal && (
    <PumpExplorer rig={rig} item={focusedPart} reference={pumpReference} retrospective={retrospective} hideStructure />
  );
  const cameraResetButton = (
    <button
      type="button"
      className="factory-camera-reset factory-camera-reset-icon"
      aria-label="시점 초기화"
      title="시점 초기화"
      onClick={() => {
        setSubpartFocused(false);
        setExteriorZoomed(false);
        resetCamera.current(pumpExploded, true);
      }}
    >
      <Icon name="rotateBack" size={16} />
    </button>
  );
  // 설비 기본 시점(station)은 외부·내부 보기로 보므로 메뉴에서 빼고, 배치도·안전 동선만 토글 버튼으로 둔다.
  // 같은 버튼을 다시 누르면 설비 기본 시점으로 돌아간다.
  const cameraViewControl = (step === "rig" || step === "factory") && <>
    {selectableFoundryViews.filter(id => id !== "station").map(id => <button key={id} type="button"
      className="factory-camera-reset" aria-pressed={foundryView === id} onClick={() => {
        if (step === "factory") onSelect(rig.rigId);
        setFoundryView(foundryView === id ? "station" : id);
      }}>{foundryViews[id].label}</button>)}
  </>;
  const circuitButton = step === "rig" && foundryView !== "walk" && <button type="button" className="factory-camera-reset"
    aria-pressed={circuitView} onClick={() => setCircuitView(view => !view)}>회로</button>;
  const circuitLegend = step === "rig" && foundryView !== "walk" && circuitView && <div className="casting-circuit-legend">
    <span>개념 회로</span><span>공급·고온유</span><span>복귀·냉각유</span><span>전기 제어</span>
  </div>;
  const layoutLegend = step === "rig" && (foundryView === "walk" || (foundryView === "safety" && !circuitView)) &&
    <div className="casting-circuit-legend" data-layout="true">
      {foundryView === "walk" ? <span>WASD 이동 · Q/E 방향 전환</span> :
        <><span>보행 가능</span><span>정비 전용</span><span>고온 제한 구역</span></>}
    </div>;
  const inspectionLocationControl = step === "rig" && foundryView === "walk" &&
    <select className="factory-camera-reset" defaultValue="" aria-label="작업자 점검 위치" onChange={event => {
      if (event.target.value) moveToInspection.current(event.target.value as keyof typeof inspectionPoints);
    }}>
      <option value="">점검 위치</option>
      {Object.entries(inspectionPoints).map(([id,[label]]) => <option key={id} value={id}>{label}</option>)}
    </select>;
  const fullscreenButton = <button type="button" className="factory-camera-reset" aria-pressed={expandedStage}
    onClick={() => setExpandedStage(expanded => !expanded)}>{expandedStage ? "전체화면 닫기" : "전체화면"}</button>;
  const qualityControl = renderMode === "webgl" && <select className="factory-camera-reset"
    aria-label="3D 그래픽 품질" value={quality}
    onChange={(event) => setQuality(event.target.value as FactoryQuality)}>
    <option value="low">저사양</option>
    <option value="standard">표준</option>
    <option value="high">고품질</option>
  </select>;
  const rigBackButton = (step === "component" || step === "subpart") &&
    <button type="button" className="factory-camera-reset factory-camera-reset-icon"
      aria-label="설비 전체 보기" title="설비 전체 보기" onClick={showExteriorView}>
      <Icon name="back" size={16} />
    </button>;
  const componentViewButtons = focusedPart && (step === "component" || step === "subpart") &&
    renderMode !== "unavailable" && <div className="factory-component-view-actions" role="group" aria-label={`${focusedPart.name} 3D 보기`}>
      {componentViews.map(({ view, icon, label }) => <button key={view} type="button"
        className="factory-camera-reset factory-camera-reset-icon" aria-label={label} title={label}
        aria-pressed={step === "subpart" && componentView === view} onClick={() => {
          const returnToExterior = step === "subpart" && componentView === view;
          setComponentView(view);
          setSubpartFocused(false);
          setPumpDriving(false);
          setStep(returnToExterior ? "component" : "subpart");
        }}>
        <Icon name={icon} size={16} />
      </button>)}
    </div>;

  if (embedded) {
    const showInspector = !idle && step !== "rig";
    function toggleInterior() {
      if (foundryView === "layout" || foundryView === "safety") setFoundryView("station");
      if (cutaway) {
        showExteriorView();
      } else {
        setMotionExample("current");
        setCutaway(true);
        // 내부 보기도 설비 보기와 같은 HPU 정면 구도로 맞춘다.
        resetCamera.current(false);
      }
    }
    const pinNames: Record<ComponentId, string> = {
      cooler: "냉각기",
      valve: "밸브",
      pump: "펌프",
      accumulator: "축압기",
    };
    return (
      <section
        className={`factory-view factory-view-embedded${showInspector ? " factory-view-with-inspector" : ""}`}
        aria-label="HYD-01 실시간 3D 모니터링"
      >
        <div className="factory-stage-wrap factory-stage-embedded" data-expanded={expandedStage}>
          <div
            className="factory-stage"
            ref={host}
            tabIndex={foundryView === "walk" ? 0 : undefined}
            aria-label="HYD-01 실시간 3D 모델. 드래그와 휠로 회전하거나 구성품 핀을 선택할 수 있습니다."
          />
          <div className="embedded-stage-topbar">
            <div className="embedded-stage-actions">
              {rigBackButton}
              {/* 한 버튼: 첫 화면 → "외부 보기"(설비 전체 외부 줌인) → "내부 보기"(설비 전체 내부 투명) → "외부 보기"… */}
              {step === "rig" && hydraulicReady && (
                <button type="button" className="factory-camera-reset" onClick={() => {
                  if (cutaway) { showExteriorView(); setExteriorZoomed(true); }
                  else if (!exteriorZoomed) {
                    if (foundryView === "layout" || foundryView === "safety") setFoundryView("station");
                    resetCamera.current(false);
                    setExteriorZoomed(true);
                  } else toggleInterior();
                }}>
                  {cutaway || !exteriorZoomed ? "외부 보기" : "내부 보기"}
                </button>
              )}
              {cameraResetButton}
              {cameraViewControl}
              {inspectionLocationControl}
              {circuitButton}
              {qualityControl}
            </div>
          </div>
          {componentViewButtons}
          {circuitLegend}
          {layoutLegend}
          {renderMode !== "unavailable" && step === "rig" && rig.components.map((item) => (
            <button
              key={item.id}
              type="button"
              ref={(element) => {
                pinRefs.current[item.id] = element;
              }}
              className={`embedded-part-pin ${idle ? "idle" : item.severity}`}
              data-selected={activePart === item.id}
              aria-pressed={activePart === item.id}
              style={{ visibility: "hidden" }}
              onClick={() => idle ? onPartSelect(item.id) : selectComponent(item.id)}
            >
              <i
                style={{
                  background: idle ? "#64748b" : severityColors[item.severity],
                }}
              />
              <span>
                {pinNames[item.id]} ·{" "}
                {idle
                  ? "대기"
                  : item.id === "pump" && (item.severity === "caution" || item.severity === "risk")
                    ? `${statusText[item.severity]} (${item.value}등급)`
                    : statusText[item.severity]}
              </span>
            </button>
          ))}
          {renderMode === "unavailable" && (
            <div className="factory-fallback" role="alert">
              <strong>3D 설비 화면을 불러오지 못했습니다.</strong>
              <span>재시도하거나 오른쪽 구성품 상태 목록에서 진단 결과를 확인하세요.</span>
              <div>
                <button
                  type="button"
                  className="primary-button"
                  onClick={() => setRendererAttempt((attempt) => attempt + 1)}
                >
                  3D 화면 재시도
                </button>
              </div>
            </div>
          )}
          <div className="embedded-stage-bottombar">
            <div className="embedded-stage-legend" aria-label="상태 범례">
              {(["normal", "observe", "caution", "risk"] as const).map((severity) => (
                <span key={severity}>
                  <i style={{ background: severityColors[severity] }} />
                  {statusText[severity]}
                </span>
              ))}
            </div>
          </div>
        </div>
        {showInspector && (
          <div className="embedded-component-details">
            {inspector}
          </div>
        )}
        {/* 모바일 확대·축소 버튼: 오버레이 패널보다 위에 그려야 해서 body에 붙인다. CSS에서 터치 화면·좁은 화면에서만 보인다. */}
        {renderMode !== "unavailable" && createPortal(
          <div className="embedded-zoom-actions" role="group" aria-label="3D 확대·축소">
            <button type="button" aria-label="확대" title="확대" onClick={() => zoomCamera.current(1)}>
              <Icon name="zoomIn" size={20} />
            </button>
            <button type="button" aria-label="축소" title="축소" onClick={() => zoomCamera.current(-1)}>
              <Icon name="zoomOut" size={20} />
            </button>
          </div>,
          document.body,
        )}
      </section>
    );
  }

  return (
    <section className="factory-view" aria-label="공장 내부 3D 설비 배치">
      <div className="factory-heading">
        <div>
          <h2>HYD-01 3D 모니터링</h2>
          <p>HYD-01을 열어 구성품 상태와 내부 구조를 확인합니다.</p>
        </div>
        <div className="rig-legend" aria-label="상태 범례">
          {(["risk", "caution", "observe", "normal"] as const).map((severity) => (
            <span key={severity}>
              <i style={{ background: severityColors[severity] }} />
              {statusText[severity]}
            </span>
          ))}
        </div>
      </div>
      <div className="factory-notice">
        <ProvenanceTag kind="simulation" />
        <TermHelp term="이 화면 안내">
          현재 가상 운전에서 선택된 UCI 원본 Cycle의 센서값을 표시합니다.
        </TermHelp>
      </div>
      {focusedRig && (
        <nav className="factory-breadcrumb" aria-label="3D 설비 탐색 위치">
          <button onClick={onOverview}>설비 외관</button>
          <span aria-hidden="true">/</span>
          <button onClick={() => setStep("rig")} aria-current={step === "rig" ? "step" : undefined}>
            {focusedRig.rigId}
          </button>
          {focusedPart && (
            <>
              <span aria-hidden="true">/</span>
              <button
                onClick={() => setStep("component")}
                aria-current={step === "component" ? "step" : undefined}
              >
                {focusedPart.name}
              </button>
            </>
          )}
          {step === "subpart" && activeDetail && (
            <>
              <span aria-hidden="true">/</span>
              <span aria-current="step">{pumpInternal ? "내부 구조" : activeDetail.name}</span>
            </>
          )}
        </nav>
      )}
      <div className={`factory-explorer ${focusedRig ? "has-inspector" : ""} ${step === "subpart" ? "factory-internal-view" : ""}`}>
        <div className="factory-stage-wrap" data-expanded={expandedStage}>
          <div
            className="factory-stage"
            ref={host}
            tabIndex={foundryView === "walk" ? 0 : undefined}
            aria-label="HYD-01 3D 모델. 설비 라벨과 구성품 목록은 키보드로도 선택할 수 있습니다."
          />
          {renderMode !== "unavailable" && !showMotionNotes && <button
              key={rig.rigId}
              className="factory-rig-tag"
              ref={label}
              style={{ "--factory-status": severityColors[rig.overallSeverity], visibility: "hidden" } as CSSProperties}
              onClick={() => onSelect(rig.rigId)}
              aria-label={`${rig.rigId} ${rig.rigName}, 이상 구성품 ${attentionCount(rig)}개, 선택해 확대`}
            >
              <span className="factory-tag-top">
                <strong>{rig.rigId}</strong>
                <i />
                {running ? "운전 중" : "운전 정지"}
              </span>
              <span className="factory-tag-name">{rig.rigName}</span>
              <small>
                이상 구성품 {attentionCount(rig)}개
              </small>
            </button>}
          {hoveredPart && step !== "factory" && (
            <span className="factory-hover-label">
              {focusedRig?.components.find((item) => item.id === hoveredPart)?.name}
              {hoveredDetailName
                ? ` · ${hoveredDetailName}`
                : step === "rig"
                  ? " · 클릭해 내부 보기"
                  : ""}
            </span>
          )}
          {renderMode === "unavailable" && (
            <div className="factory-fallback" role="alert">
              <strong>3D 설비 화면을 불러오지 못했습니다.</strong>
              <span>재시도하거나 2D 상태 목록에서 진단 결과를 확인하세요.</span>
              <div>
                <button
                  className="primary-button"
                  onClick={() => setRendererAttempt((attempt) => attempt + 1)}
                >
                  3D 화면 재시도
                </button>
                <button className="secondary-button" onClick={onEquipment}>
                  대시보드로 돌아가기
                </button>
              </div>
            </div>
          )}
          <div className="factory-hint">
            <Icon name="mouse" size={15} /> 드래그·휠로 탐색{!showMotionNotes && " · 설비 라벨은 Tab과 Enter로 선택"}
          </div>
          {(hydraulicReady || step === "component" || step === "subpart") && <div className="factory-camera-actions"
            data-component-tools={Boolean(componentViewButtons)}>
            {rigBackButton}
            {qualityControl}
            {unitView && <button type="button" className="factory-camera-reset" aria-pressed={cutaway} onClick={() => {
              if (!cutaway) setMotionExample("current");
              setCutaway(!cutaway);
            }}>{cutaway ? "외부 보기" : "내부 보기"}</button>}
            {hydraulicReady && pumpInternal && componentView === "section" &&
              <button type="button" className="factory-camera-reset" aria-pressed={pumpDriving}
                onClick={() => setPumpDriving(!pumpDriving)}>
                {pumpDriving ? "기어 정지" : "기어 구동"}
              </button>}
            {cameraResetButton}
            {cameraViewControl}
            {inspectionLocationControl}
            {circuitButton}
            {fullscreenButton}
          </div>}
          {circuitLegend}
          {layoutLegend}
          {componentViewButtons}
          <span className="factory-render-mode">
            {renderMode === "vector"
              ? "호환 렌더러"
              : renderMode === "unavailable"
                ? "3D 사용 불가"
                : modelStatus === "fallback"
                  ? "기본 모델 · 최신 모델 로드 실패"
                  : modelStatus === "loading"
                    ? "기본 3D 모델 · 정밀 모델 불러오는 중…"
                    : modelStatus === "ready" ? "UCI 사이클 기반 개념 모델" : ""}
          </span>
        </div>
        {inspector}
      </div>
      {motionNotes}
      {pumpAnalysis}
    </section>
  );
}
