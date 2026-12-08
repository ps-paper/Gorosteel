import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import * as T from "three";
import { addFactoryLighting, createFactoryEnvironment, factorySceneColor, pumpCameraDirection, useFactoryTone } from "./factory-scene-lighting";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { SVGRenderer } from "three/addons/renderers/SVGRenderer.js";
import { PumpExplorer } from "./PumpExplorer";
import { createNormalPumpFlow, createPumpLiquid } from "./pump-liquid";
import { pumpClearances, pumpParts } from "./pump-model";
import type { ReferenceReading } from "./simulation-model-feed";
import { Icon } from "./Icons";
import { sensors, statusText } from "./monitoring";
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

type Renderer = T.WebGLRenderer | SVGRenderer;
type RigObject = { overallSeverity: Severity; root: T.Group; fan: T.Group; statusLamp: T.Mesh; stateMaterial: T.MeshStandardMaterial };

type CachedFactoryStage = {
  canvas: HTMLCanvasElement;
  renderer: T.WebGLRenderer;
  scene: T.Scene;
  environment: T.WebGLRenderTarget;
  floor: T.Group;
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
  warmupCamera: T.PerspectiveCamera;
  warmed: boolean;
  disposed: boolean;
  listeners: Set<() => void>;
  dispose: () => void;
};

let cachedStage: CachedFactoryStage | undefined;

function attachHydraulicToStage(stage: CachedFactoryStage, model: HydraulicModel) {
  if (stage.hydraulic === model || stage.disposed) return;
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
    useFactoryTone(renderer);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = T.PCFSoftShadowMap;
    renderer.setSize(640, 360, false);
  } catch {
    return undefined;
  }
  canvas.setAttribute("aria-hidden", "true");
  canvas.style.visibility = "hidden";

  const scene = new T.Scene();
  const keyLight = addFactoryLighting(scene);
  const environment = createFactoryEnvironment(renderer);
  scene.environment = environment.texture;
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
  const floor = addFloor(scene);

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
  scene.traverse((object) => {
    if (object instanceof T.Mesh) {
      object.castShadow = true;
      object.receiveShadow = true;
    }
  });
  liveFlow.dots.visible = false;
  liveLeak.group.visible = false;
  pumpRoot.add(liveFlow.dots, liveLeak.group);

  const warmupCamera = new T.PerspectiveCamera(38, 16 / 9, 0.1, 120);
  warmupCamera.position.set(6.4, 4.8, 8.2);
  warmupCamera.lookAt(0, 1.45, 0);

  const existingModel = getCachedHydraulicModel();
  const stage: CachedFactoryStage = {
    canvas,
    renderer,
    scene,
    environment,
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
    warmupCamera,
    warmed: false,
    disposed: false,
    listeners: new Set(),
    dispose: () => {
      if (stage.disposed) return;
      stage.disposed = true;
      stage.listeners.clear();
      if (stage.hydraulic) {
        scene.remove(stage.hydraulic.unit, stage.hydraulic.pump);
        machine.root.add(machine.statusLamp);
        stage.hydraulic.reset();
      }
      pumpRoot.remove(liveLeak.group);
      liveLeak.dispose();
      liveFlow.dots.dispose();
      const geometries = new Set<T.BufferGeometry>();
      const materials = new Set<T.Material>();
      scene.traverse((object) => {
        if (object instanceof T.Mesh || object instanceof T.Line || object instanceof T.LineLoop) {
          geometries.add(object.geometry);
          for (const material of Array.isArray(object.material) ? object.material : [object.material])
            materials.add(material);
        }
      });
      geometries.forEach((geometry) => geometry.dispose());
      materials.forEach((material) => material.dispose());
      renderer.dispose();
      environment.dispose();
      canvas.remove();
    },
  };

  canvas.addEventListener("webglcontextlost", () => {
    stage.disposed = true;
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

let stagePrewarmStarted = false;
export function prewarmFactoryStage() {
  if (stagePrewarmStarted) return;
  stagePrewarmStarted = true;
  const stage = acquireFactoryStage(false);
  if (!stage) {
    void loadHydraulicModel().catch(() => {});
    return;
  }
  const warm = async () => {
    try {
      // Compile procedural machine/rig materials first, then GLB + internals once ready.
      if (!stage.canvas.isConnected && !stage.disposed) {
        stage.machine.root.visible = !stage.hydraulic;
        stage.detailedRig.root.visible = true;
        stage.liveFlow.dots.visible = true;
        stage.liveLeak.group.visible = true;
        await stage.renderer.compileAsync(stage.scene, stage.warmupCamera);
        if (!stage.canvas.isConnected && !stage.disposed) {
          stage.detailedRig.root.visible = false;
          stage.liveFlow.dots.visible = false;
          stage.liveLeak.group.visible = false;
          stage.machine.root.visible = false;
        }
      }
      const model = stage.hydraulic ?? await loadHydraulicModel().catch(() => undefined);
      if (stage.disposed || stage.canvas.isConnected || stage.warmed) return;
      stage.warmed = true;
      if (model) {
        attachHydraulicToStage(stage, model);
        model.unit.visible = true;
        model.pump.visible = true;
        model.revealInternals(true);
        stage.detailedRig.root.visible = true;
        await stage.renderer.compileAsync(stage.scene, stage.warmupCamera);
        if (stage.disposed || stage.canvas.isConnected) return;
        model.pump.visible = false;
        model.revealInternals(false);
        stage.detailedRig.root.visible = false;
        stage.renderer.render(stage.scene, stage.warmupCamera);
        model.reset();
      } else {
        stage.machine.root.visible = true;
        stage.renderer.render(stage.scene, stage.warmupCamera);
        stage.machine.root.visible = false;
      }
    } catch {
      stagePrewarmStarted = false;
    }
  };
  void warm();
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

function addFloor(scene: T.Scene) {
  const group = new T.Group();
  scene.add(group);
  const floor = new T.Mesh(
    new T.PlaneGeometry(120, 210),
    new T.MeshStandardMaterial({ color: "#454c50", roughness: 0.48, metalness: 0.18 }),
  );
  floor.rotation.x = -Math.PI / 2;
  floor.position.set(0, -0.08, -55);
  floor.receiveShadow = true;
  group.add(floor);

  const bayLine = new T.LineBasicMaterial({ color: 0xa09064, transparent: true, opacity: 0.72 });
  {
    const x = 0;
    const z = 0;
    const label = "HYD TEST ZONE A";
    const points = [
      new T.Vector3(x - 2.7, -0.073, z - 2.1),
      new T.Vector3(x + 2.7, -0.073, z - 2.1),
      new T.Vector3(x + 2.7, -0.073, z + 2.1),
      new T.Vector3(x - 2.7, -0.073, z + 2.1),
    ];
    const outline = new T.LineLoop(new T.BufferGeometry().setFromPoints(points), bayLine);
    group.add(outline);

    const canvas = document.createElement("canvas");
    canvas.width = 512;
    canvas.height = 96;
    const context = canvas.getContext("2d");
    if (context) {
      context.clearRect(0, 0, canvas.width, canvas.height);
      context.font = "600 58px Arial, sans-serif";
      context.textAlign = "center";
      context.textBaseline = "middle";
      context.fillStyle = "#c3b88f";
      context.fillText(label, canvas.width / 2, canvas.height / 2);
      const map = new T.CanvasTexture(canvas);
      map.colorSpace = T.SRGBColorSpace;
      const labelMaterial = new T.MeshBasicMaterial({
        map,
        transparent: true,
        opacity: 0.82,
        depthWrite: false,
        side: T.DoubleSide,
      });
      const floorLabel = new T.Mesh(new T.PlaneGeometry(3.3, 0.55), labelMaterial);
      floorLabel.rotation.x = -Math.PI / 2;
      floorLabel.position.set(x, -0.07, z + 1.66);
      group.add(floorLabel);
    }
  }
  return group;
}

export function FactoryViewport({
  rig,
  pumpReference,
  retrospective,
  running,
  onSelect,
  selectedId,
  onOverview,
  onEquipment,
  activePart,
  onPartSelect,
  onPartDetail,
  embedded = false,
  idle = false,
  onExpand3D,
}: {
  rig: RigData;
  pumpReference?: ReferenceReading;
  retrospective?: boolean;
  running: boolean;
  onSelect: (id: RigId) => void;
  selectedId?: RigId;
  onOverview: () => void;
  onEquipment: () => void;
  activePart: ComponentId;
  onPartSelect: (id: ComponentId) => void;
  onPartDetail: (id: ComponentId) => void;
  embedded?: boolean;
  idle?: boolean;
  onExpand3D?: () => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const label = useRef<HTMLButtonElement>(null);
  const pinRefs = useRef<Partial<Record<ComponentId, HTMLButtonElement | null>>>({});
  const resetCamera = useRef<(exploded?: boolean) => void>(() => {});
  const [step, setStep] = useState<"factory" | "rig" | "component" | "subpart">(
    embedded && selectedId ? "rig" : "factory",
  );
  const [internalPart, setInternalPart] = useState(0);
  const [subpartFocused, setSubpartFocused] = useState(false);
  const [pumpExploded, setPumpExploded] = useState(false);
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
  const [motionExample, setMotionExample] = useState<Severity | "current">("current");
  const [hoveredPart, setHoveredPart] = useState<ComponentId | null>(null);
  const [hoveredDetailName, setHoveredDetailName] = useState<string | null>(null);
  const [rendererAttempt, setRendererAttempt] = useState(0);
  const current = useRef({
    rig,
    running,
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
    motionExample,
    embedded,
  });
  current.current = {
    running,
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
    motionExample,
    embedded,
  };
  const [renderMode, setRenderMode] = useState<"webgl" | "vector" | "unavailable">("webgl");

  useLayoutEffect(() => {
    const node = host.current;
    if (!node) return;
    const hostNode = node;
    const stage = acquireFactoryStage(rendererAttempt > 0);
    let renderer: Renderer;
    let scene: T.Scene;
    let environment: T.WebGLRenderTarget | undefined;
    let floor: T.Group;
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
      floor = addFloor(scene);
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
    function collectVisibleMeshes(roots: T.Object3D[]) {
      const meshes: T.Mesh[] = [];
      for (const root of roots) {
        root.traverse((object) => {
          if (!(object instanceof T.Mesh)) return;
          for (let parent: T.Object3D | null = object; parent; parent = parent.parent) {
            if (!parent.visible) return;
          }
          meshes.push(object);
        });
      }
      return meshes;
    }
    const camera = new T.PerspectiveCamera(38, 1, 0.1, 120);
    const overviewPosition = new T.Vector3(6.4, 4.8, 8.2);
    const overviewTarget = new T.Vector3(0, 1.45, 0);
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
    if (node.clientWidth && node.clientHeight) {
      renderer.setSize(width, height);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
    }
    let frame = 0;
    let renderingFailed = false;
    let down: { x: number; y: number } | undefined;
    let cameraMove:
      | {
          from: T.Vector3;
          to: T.Vector3;
          targetFrom: T.Vector3;
          targetTo: T.Vector3;
          started: number;
        }
      | undefined;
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
    let pinAnchors: Partial<Record<ComponentId, T.Vector3>> | undefined;
    let pinAnchorSource: "hydraulic" | "detailed" | undefined;
    const focusPresets: Record<ComponentId, { direction: T.Vector3Tuple; minDistance: number }> = {
      cooler: { direction: [0.5, 0.24, 1], minDistance: 2.05 },
      valve: { direction: [-1, 0.16, 0.62], minDistance: 2.15 },
      pump: { direction: pumpCameraDirection, minDistance: 1.55 },
      accumulator: { direction: [1, 0.58, 0.42], minDistance: 3.05 },
    };
    function rigPosition() {
      return hydraulic ? new T.Vector3(4.5, 3.35, 5.7) : new T.Vector3(6.8, 5.3, 7.5);
    }
    function rigTarget() {
      return new T.Vector3(0, 1.25, 0);
    }
    if (current.current.embedded && current.current.selectedId) {
      focusedId = current.current.rig.rigId;
      camera.position.copy(rigPosition());
      controls.target.copy(rigTarget());
      camera.lookAt(controls.target);
      controls.minDistance = 4.6;
      controls.maxDistance = 16;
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
    function componentCamera(componentId: ComponentId, internalIndex?: number, exploded?: boolean) {
      if (componentId === "pump" && hydraulic) {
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
        return { position: center.clone().addScaledVector(direction, distance), target: center };
      }
      const preset = focusPresets[componentId];
      const component = detailedRig.components[componentId];
      const focusObject =
        internalIndex === undefined ? component.root : component.parts[internalIndex];
      focusObject.updateWorldMatrix(true, true);
      const bounds = new T.Box3().setFromObject(focusObject);
      const center = bounds.getCenter(new T.Vector3());
      const size = bounds.getSize(new T.Vector3());
      const maxDimension = Math.max(size.x, size.y, size.z, 0.2);
      const fitDistance = (maxDimension * 0.62) /
        (Math.tan(T.MathUtils.degToRad(camera.fov / 2)) * Math.min(1, camera.aspect));
      const minDistance = internalIndex === undefined ? preset.minDistance : 1.2;
      const distance = Math.max(minDistance, fitDistance);
      const direction = internalIndex === undefined ? new T.Vector3(...preset.direction).normalize()
        : camera.position.clone().sub(controls.target).normalize();
      return {
        position: center.clone().addScaledVector(direction, distance),
        target: center,
      };
    }
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    resetCamera.current = (exploded = false) => {
      if (current.current.step === "factory" || current.current.step === "rig") {
        const factory = current.current.step === "factory";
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
      renderer.setSize(width, height);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
    });
    resize.observe(node);

    function pickRoots() {
      if (hydraulic?.pump.visible) return [hydraulic.pump];
      if (hydraulic?.unit.visible) return [hydraulic.unit];
      if (!focusedId) return [machine.root];
      return current.current.step === "subpart" ? detailedRig.components[current.current.activePart].parts
        : Object.values(detailedRig.components).map(({ root }) => root);
    }
    function pickObject() {
      if (focusedId && hydraulic?.internals.visible) {
        const internal = raycaster.intersectObjects(collectVisibleMeshes([hydraulic.internals]), false)[0];
        if (internal) return internal.object;
      }
      return raycaster.intersectObjects(collectVisibleMeshes(pickRoots()), false)[0]?.object;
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
      if (focusedId && component?.userData.componentId) {
        const nextPart = component.userData.componentId as ComponentId;
        current.current.onPartSelect(nextPart);
        if (current.current.embedded && current.current.step === "rig") {
          return;
        }
        setInternalPart(partIndex);
        setSubpartFocused(Boolean(detailTarget));
        const nextStep = detailTarget ? "subpart" : "component";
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
          controls.minDistance = 1.05;
          controls.maxDistance = 11;
          focusedPart = nextPart;
          focusedInternalPart = partIndex;
          focusedSubpart = Boolean(detailTarget);
          focusedStep = nextStep;
        }
        return;
      }
      while (target && !target.userData.rigId) target = target.parent;
      if (target?.userData.rigId) current.current.onSelect(target.userData.rigId as RigId);
    }
    node.addEventListener("pointerdown", onPointerDown);
    node.addEventListener("pointerup", onPointerUp);
    function onPointerMove(event: PointerEvent) {
      if (!focusedId) return;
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
      const id = component?.userData.componentId as ComponentId | undefined;
      if (hoverPart) detailedRig.components[hoverPart].root.scale.setScalar(1);
      hoverPart = current.current.step === "rig" && !hydraulic?.unit.visible ? id : undefined;
      if (hoverPart) detailedRig.components[hoverPart].root.scale.setScalar(1.035);
      setHoveredPart(id ?? null);
      hostNode.style.cursor = id ? "pointer" : "grab";
    }
    node.addEventListener("pointermove", onPointerMove);
    function onPointerLeave() {
      if (hoverPart) detailedRig.components[hoverPart].root.scale.setScalar(1);
      hoverPart = undefined;
      setHoveredPart(null);
      setHoveredDetailName(null);
      hostNode.style.cursor = "";
    }
    node.addEventListener("pointerleave", onPointerLeave);

    let inView = true;
    let lastFrame: number | undefined;
    let equipmentTime = 0;
    let reveal = 0;
    let separation = 0;
    let lastHousing: ComponentId | undefined;
    let displayedHydraulicPump = false;
    let lastPumpView: HydraulicPumpView | undefined;
    const stopCameraMove = () => { cameraMove = undefined; };
    controls.addEventListener("start", stopCameraMove);
    const visibility = new IntersectionObserver(([entry]) => { inView = entry.isIntersecting; });
    visibility.observe(node);

    function renderFrame(now: number) {
      if (renderingFailed) return;
      if (waitingForModel || !inView || document.hidden) { lastFrame = undefined; return; }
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
        controls.maxDistance = 16;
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
          cameraMove = {
            from: camera.position.clone(),
            to: preset.position,
            targetFrom: controls.target.clone(),
            targetTo: preset.target,
            started: now,
          };
          controls.minDistance = 1.2;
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
        controls.maxDistance = 16;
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
        const t0 = reducedMotion ? 1 : T.MathUtils.clamp((now - cameraMove.started) / 850, 0, 1);
        const t = t0 * t0 * (3 - 2 * t0);
        camera.position.lerpVectors(cameraMove.from, cameraMove.to, t);
        controls.target.lerpVectors(cameraMove.targetFrom, cameraMove.targetTo, t);
        if (t0 === 1) cameraMove = undefined;
      }
      const componentFocus = Boolean(
        active && (current.current.step === "component" || current.current.step === "subpart"),
      );
      const pumpFocused = componentFocus && current.current.activePart === "pump";
      const pumpOpen = pumpFocused && current.current.step === "subpart";
      if (hydraulic) {
        hydraulic.unit.visible = !componentFocus;
        const showInternals = current.current.cutaway && !componentFocus;
        hydraulic.revealInternals(showInternals);
        if (showInternals) {
          const components = current.current.rig.components;
          const example = current.current.motionExample;
          const statesChanged = lastMotionComponents !== components || lastMotionExample !== example;
          if (statesChanged) {
            motionStates = Object.fromEntries(components.map(({ id, severity }) => [id, example === "current" ? severity : example])) as Record<ComponentId, Severity>;
            lastMotionComponents = components;
            lastMotionExample = example;
          }
          internalTime += delta / 1000;
          hydraulic.animateInternals(internalTime, motionStates);
        } else {
          lastMotionComponents = undefined;
        }
        hydraulic.unit.userData.rigId = current.current.rig.rigId;
        hydraulic.pump.visible = pumpFocused;
        detailedRig.root.visible = componentFocus && !pumpFocused;
        if (pumpFocused) {
          const view = pumpView();
          if (view !== "open") gearAngle = 0;
          else if (current.current.pumpDriving) gearAngle = (gearAngle + delta * .00084) % (2 * Math.PI);
          hydraulic.pose(view, gearAngle);
          if (!displayedHydraulicPump || view !== lastPumpView) resetCamera.current(current.current.pumpExploded);
          lastPumpView = view;
        }
        displayedHydraulicPump = pumpFocused;
      }
      const nextSeparation = pumpOpen && current.current.pumpExploded ? 1 : 0;
      separation = reducedMotion ? nextSeparation : T.MathUtils.clamp(
        separation + Math.sign(nextSeparation - separation) * delta / 620, 0, 1,
      );
      const spread = T.MathUtils.smoothstep(separation, 0, 1);
      if (pumpCover) pumpCover.position.z = coverDepth + 1.62 * spread;
      pumpPlates.forEach(({ plate, depth, offset }) => { plate.position.z = depth + offset * spread; });
      floor.visible = !componentFocus;
      if (componentFocus) {
        const housing = current.current.activePart;
        if (lastHousing && lastHousing !== housing) {
          detailedRig.setHousingReveal(lastHousing, 0);
          reveal = 0;
        }
        lastHousing = housing;
        const targetReveal = current.current.step === "subpart" ? 1 : 0;
        reveal = reducedMotion ? targetReveal : T.MathUtils.clamp(reveal + Math.sign(targetReveal - reveal) * delta / 780, 0, 1);
        if (Math.abs(targetReveal - reveal) < 0.002) reveal = targetReveal;
        detailedRig.setHousingReveal(housing, T.MathUtils.smoothstep(reveal, 0, 1), housing === "pump" ? spread : 0);
      } else if (lastHousing) {
        detailedRig.setHousingReveal(lastHousing, 0);
        lastHousing = undefined;
        reveal = 0;
      }
      machine.root.visible = !active && !hydraulic;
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
      if (!reducedMotion && current.current.running) {
        equipmentTime += delta;
        machine.fan.rotation.z = equipmentTime * 0.0019;
        if (hydraulic?.fan && !hydraulic.internals.visible) hydraulic.fan.rotation.z = machine.fan.rotation.z;
        const material = machine.statusLamp.material as T.MeshStandardMaterial;
        material.emissiveIntensity = 0.14 + (Math.sin(now * 0.0025) + 1) * 0.035;
        if (
          active &&
          (current.current.step === "component" || current.current.step === "subpart")
        ) {
          const state = active.components.find((item) => item.id === current.current.activePart);
          if (state) detailedRig.animate(equipmentTime, current.current.activePart, state.severity);
        }
      }
      if (liveFlow && liveLeak) {
        const severity = active?.components.find(item => item.id === "pump")?.severity;
        liveFlow.dots.visible = pumpOpen && !hydraulic;
        liveLeak.group.visible = pumpOpen && !hydraulic && (severity === "caution" || severity === "risk");
        if (liveFlow.dots.visible) liveFlow.update(equipmentTime / 1000);
        if (liveLeak.group.visible) liveLeak.update(equipmentTime / 1000, "sequence", severity === "risk" ? 2 : 1, 0, 0.82 * spread);
      }
      controls.update();
      try {
        renderer.render(scene, camera);
      } catch {
        renderingFailed = true;
        setRenderMode("unavailable");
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
        const targetSource = hydraulic ? "hydraulic" : "detailed";
        if (pinAnchorSource !== targetSource) {
          pinAnchorSource = targetSource;
          pinAnchors = {};
          const sourceNames: Record<ComponentId, string> = {
            pump: "unitPump",
            valve: "unitValve",
            accumulator: "unitAccumulator",
            cooler: "unitCooler",
          };
          if (hydraulic) hydraulic.unit.updateWorldMatrix(true, true);
          else detailedRig.root.updateWorldMatrix(true, true);
          for (const id of ["pump", "valve", "accumulator", "cooler"] as ComponentId[]) {
            const obj = hydraulic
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
        for (const id of ["pump", "valve", "accumulator", "cooler"] as ComponentId[]) {
          const pin = pinRefs.current[id];
          const anchor = pinAnchors?.[id];
          if (!pin || !anchor || !showPins) {
            if (pin) pin.style.visibility = "hidden";
            continue;
          }
          projected.copy(anchor).project(camera);
          const visible = projected.z < 1 && Math.abs(projected.x) < 0.92 && Math.abs(projected.y) < 0.88;
          pin.style.left = `${(projected.x + 1) * 50}%`;
          pin.style.top = `${(1 - projected.y) * 50}%`;
          pin.style.visibility = visible ? "visible" : "hidden";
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
      stage?.listeners.delete(syncStageModel);
      cancelAnimationFrame(frame);
      resize.disconnect();
      visibility.disconnect();
      controls.removeEventListener("start", stopCameraMove);
      controls.dispose();
      resetCamera.current = () => {};
      node.removeEventListener("pointerdown", onPointerDown);
      node.removeEventListener("pointerup", onPointerUp);
      node.removeEventListener("pointermove", onPointerMove);
      node.removeEventListener("pointerleave", onPointerLeave);
      node.style.cursor = "";
      if (stage) {
        if (lastHousing) detailedRig.setHousingReveal(lastHousing, 0);
        Object.values(detailedRig.components).forEach(component => component.root.scale.setScalar(1));
        detailedRig.root.visible = false;
        if (pumpCover) pumpCover.position.z = coverDepth;
        pumpPlates.forEach(({ plate, depth }) => { plate.position.z = depth; });
        if (liveFlow) liveFlow.dots.visible = false;
        if (liveLeak) liveLeak.group.visible = false;
        floor.visible = true;
        machine.root.visible = false;
        hydraulic?.reset();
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
        if (object instanceof T.Mesh || object instanceof T.Line || object instanceof T.LineLoop) {
          geometries.add(object.geometry);
          for (const material of Array.isArray(object.material)
            ? object.material
            : [object.material])
            materials.add(material);
        }
      });
      geometries.forEach((geometry) => geometry.dispose());
      materials.forEach((material) => material.dispose());
      if (renderer instanceof T.WebGLRenderer) renderer.dispose();
      environment?.dispose();
      renderer.domElement.remove();
    };
  }, [rendererAttempt]);

  const attentionCount = (rig: RigData) =>
    rig.components.filter((item) => item.severity !== "normal").length;
  const focusedRig = selectedId ? rig : undefined;
  const focusedPart = focusedRig?.components.find((item) => item.id === activePart);
  const partDetails = focusedPart ? rigParts[focusedPart.id].parts : [];
  const degradedTargets = focusedPart
    ? degradationTargets[focusedPart.id][focusedPart.severity]
    : undefined;
  const pumpInternal = step === "subpart" && focusedPart?.id === "pump";
  const unitView = hydraulicReady && (step === "factory" || step === "rig");
  const showMotionNotes = unitView && cutaway;
  useEffect(() => {
    if (!pumpInternal) {
      setPumpExploded(false);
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

  function openPumpExploded() {
    onPartSelect("pump");
    setCutaway(false);
    setInternalPart(0);
    setSubpartFocused(false);
    setPumpDriving(false);
    setPumpExploded(true);
    setStep("subpart");
  }

  function showExteriorView() {
    setCutaway(false);
    setPumpExploded(false);
    setPumpDriving(false);
    setSubpartFocused(false);
    if (step !== "rig") {
      setStep("rig");
    } else {
      resetCamera.current(false);
    }
  }

  if (embedded) {
    const pinNames: Record<ComponentId, string> = {
      cooler: "냉각기",
      valve: "밸브",
      pump: "펌프",
      accumulator: "축압기",
    };
    return (
      <section className="factory-view factory-view-embedded" aria-label="HYD-01 실시간 3D 모니터링">
        <div className="factory-stage-wrap factory-stage-embedded">
          <div
            className="factory-stage"
            ref={host}
            aria-label="HYD-01 실시간 3D 모델. 드래그와 휠로 회전하거나 구성품 핀을 선택할 수 있습니다."
          />
          <div className="embedded-stage-topbar">
            <span className="embedded-stage-chip">
              <i
                style={{
                  background: idle ? "#94a3b8" : severityColors[rig.overallSeverity],
                }}
              />
              {pumpInternal
                ? `${rig.rigId} › 펌프 내부 분해`
                : `${rig.rigId} 실시간 3D · ${idle ? "운전 대기" : "유압 시험장치"}`}
            </span>
            <div className="embedded-stage-actions">
              <button
                type="button"
                className="factory-camera-reset"
                aria-pressed={!cutaway && !pumpInternal}
                onClick={showExteriorView}
              >
                외부 보기
              </button>
              {!pumpInternal && hydraulicReady && (
                <button
                  type="button"
                  className="factory-camera-reset"
                  aria-pressed={cutaway}
                  onClick={() => {
                    if (!cutaway) setMotionExample("current");
                    setCutaway(!cutaway);
                  }}
                >
                  내부 보기
                </button>
              )}
              {pumpInternal ? (
                <>
                  <button
                    type="button"
                    className="factory-camera-reset"
                    aria-pressed={pumpExploded}
                    onClick={() => {
                      setPumpExploded(!pumpExploded);
                      setPumpDriving(false);
                      setSubpartFocused(false);
                      resetCamera.current(!pumpExploded);
                    }}
                  >
                    조립/분해
                  </button>
                  {hydraulicReady && (
                    <button
                      type="button"
                      className="factory-camera-reset"
                      aria-pressed={pumpDriving}
                      disabled={pumpExploded}
                      onClick={() => setPumpDriving(!pumpDriving)}
                    >
                      {pumpDriving ? "기어 정지" : "기어 구동"}
                    </button>
                  )}
                </>
              ) : (
                <button
                  type="button"
                  className="factory-camera-reset"
                  aria-pressed={false}
                  onClick={openPumpExploded}
                >
                  펌프 분해
                </button>
              )}
              {onExpand3D && (
                <button
                  type="button"
                  className="factory-camera-reset embedded-expand-button"
                  onClick={onExpand3D}
                >
                  전체 3D ↗
                </button>
              )}
            </div>
          </div>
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
              onClick={() => onPartSelect(item.id)}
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
          {hoveredPart && step === "rig" && (
            <span className="factory-hover-label">
              {rig.components.find((item) => item.id === hoveredPart)?.name} · 클릭해 상태·센서 연동
            </span>
          )}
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
              {(["risk", "caution", "observe", "normal"] as const).map((severity) => (
                <span key={severity}>
                  <i style={{ background: severityColors[severity] }} />
                  {statusText[severity]}
                </span>
              ))}
            </div>
            <span className="embedded-stage-chip embedded-hint-chip">
              {pumpInternal ? "드래그 회전 · 기어·하우징·시일 분해 상태" : "클릭 시 우측 상태·센서 연동"}
            </span>
          </div>
        </div>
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
        <div className="factory-stage-wrap">
          <div
            className="factory-stage"
            ref={host}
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
          {(hydraulicReady || step === "component" || step === "subpart") && <div className="factory-camera-actions">
            {unitView && <button type="button" className="factory-camera-reset" aria-pressed={cutaway} onClick={() => {
              if (!cutaway) setMotionExample("current");
              setCutaway(!cutaway);
            }}>{cutaway ? "외부 보기" : "내부 보기"}</button>}
            {pumpInternal && <button type="button" className="factory-camera-reset" aria-pressed={pumpExploded} onClick={() => {
              setPumpExploded(!pumpExploded);
              setPumpDriving(false);
              setSubpartFocused(false);
              resetCamera.current(!pumpExploded);
            }}>{pumpExploded ? (hydraulicReady ? "커버 개방" : "조립 보기") : "펌프 분해"}</button>}
            {hydraulicReady && pumpInternal && <>
              <button type="button" className="factory-camera-reset" onClick={() => setStep("component")}>펌프 조립</button>
              <button type="button" className="factory-camera-reset" aria-pressed={pumpDriving}
                disabled={pumpExploded} onClick={() => setPumpDriving(!pumpDriving)}>
                {pumpDriving ? "기어 정지" : "기어 구동"}
              </button>
            </>}
            <button type="button" className="factory-camera-reset" onClick={() => {
              setSubpartFocused(false);
              resetCamera.current(pumpExploded);
            }}>기본 시점</button>
          </div>}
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
        {focusedRig && (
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
                <p>
                  <span>{focusedRig.rigId} · UCI 원본 Cycle {focusedRig.sourceCycleId + 1}</span>
                </p>
              </div>
              {step !== "subpart" && <span>{(["normal", "observe", "caution", "risk"] as const).map(level =>
                `${statusText[level]} ${focusedRig.components.filter(item => item.severity === level).length}개`).join(" · ")}</span>}
            </div>
            {focusedPart && <button className="text-link" onClick={() => onPartDetail(focusedPart.id)}>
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
                    {focusedPart.metric}: {focusedPart.value} {focusedPart.unit}
                  </span>
                </div>
                <dl className="factory-evidence-list">
                  <div>
                    <dt>
                      <TermHelp term="실험 라벨">
                        UCI 시험 중 기록된 구성품 상태입니다. 물리적 마모 위치를 측정한 값은
                        아닙니다.
                      </TermHelp>
                    </dt>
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
                {focusedPart.id !== "pump" && <details className="factory-education-note">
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
                <button
                  className="primary-button factory-next-action"
                  onClick={() => setStep("subpart")}
                >
                  {hydraulicReady && focusedPart.id === "pump" ? "커버 개방" : "내부 부품과 구조 보기"} <Icon name="forward" size={16} />
                </button>
                <button className="factory-secondary-action" onClick={() => setStep("rig")}>
                  다른 구성품 선택
                </button>
              </>
            )}
            {step === "subpart" && focusedPart && activeDetail && (
              <>
                {subpartFocused && <div className="factory-selected-part">
                  <strong>{activeDetail.name}</strong>
                  <span>{hydraulicReady && focusedPart.id === "pump" && internalPart === 7
                    ? "상단 파란 링과 측면 포트는 형상을 표현한 것으로, 포트별 유로 역할은 가정하지 않았습니다."
                    : activeDetail.desc}</span>
                  {activeDetailPrice && <span>가상 조사 단가 {formatKrw(activeDetailPrice.amount)} · {activeDetailPrice.basis}</span>}
                  <span
                    className={
                      degradedTargets?.partIndices.includes(internalPart)
                        ? `part-condition ${focusedPart.severity}`
                        : "part-condition neutral"
                    }
                  >
                    {degradedTargets?.partIndices.includes(internalPart)
                      ? "교육용 열화 표현"
                      : "구조 설명"}
                  </span>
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
                <details className="factory-education-note">
                  <summary>상태 해석 안내</summary>
                  <p>
                    {focusedPart.description} 이 설명은 실험 라벨을 바탕으로 한 교육용 안내이며
                    원인을 확정하지 않습니다.
                  </p>
                </details>
                <button className="factory-secondary-action" onClick={() => { setSubpartFocused(false); setStep("component"); }}>
                  외형 보기
                </button>
              </>
            )}
          </aside>
        )}
      </div>
      {showMotionNotes && <section className="factory-motion-notes" aria-labelledby="factory-motion-title">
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
              <span>{hydraulicMotionDescriptions[id][displayed]}</span>
            </li>;
          })}
        </ul>
      </section>}
      {pumpInternal && <PumpExplorer rig={rig} item={focusedPart} reference={pumpReference} retrospective={retrospective} hideStructure />}
    </section>
  );
}
