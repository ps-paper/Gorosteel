import * as T from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import type { ComponentId, Severity } from "./monitoring";
import { createHydraulicMotion } from "./hydraulic-monitor-motion";

const unitComponents: Record<string, ComponentId> = {
  unitPump: "pump", unitValve: "valve", unitAccumulator: "accumulator",
  unitCooler: "cooler", unitFan: "cooler", unitGuard: "cooler",
};
const offsets: Record<string, T.Vector3Tuple> = {
  housing: [-.79, -.025, -.035], leftGear: [-.26, .02, .24],
  rightGear: [-.26, .02, .24], support: [.25, .045, .43],
  seal: [.73, .075, .63], cover: [1.17, .105, .85],
};
const openOffset = new T.Vector3(.86, .035, .04);
const phase = Math.PI - Math.PI / 20;
export type HydraulicPumpView = "assembly" | "open" | "exploded";

function surfaceTexture(brushed: boolean) {
  const size = 128;
  const pixels = new Uint8Array(size * size * 4);
  let seed = 982451653;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const grain = (seed >>> 24) - 128;
      const height = Math.round(128 + grain * (brushed ? .14 : .34)
        + (brushed ? 21 * Math.sin(y * Math.PI / 4) : 0));
      const offset = (y * size + x) * 4;
      pixels.set([height, height, height, 255], offset);
    }
  }
  const texture = new T.DataTexture(pixels, size, size);
  texture.wrapS = texture.wrapT = T.RepeatWrapping;
  texture.minFilter = T.LinearMipmapLinearFilter;
  texture.magFilter = T.LinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}

async function buildHydraulicModel() {
  const { scene } = await new GLTFLoader().loadAsync(
    import.meta.env.BASE_URL + "assets/hydraulic-monitor.glb",
  );
  const unit = new T.Group();
  const pump = new T.Group();
  const byName = new Map<string, T.Object3D>();
  const rest = new Map<T.Object3D, T.Vector3>();
  for (const object of [...scene.children]) {
    byName.set(object.name, object);
    const component = unitComponents[object.name];
    if (object.name.startsWith("unit")) {
      unit.add(object);
      if (component) object.userData.componentId = component;
    } else {
      pump.add(object);
      rest.set(object, object.position.clone());
    }
  }
  const grain = surfaceTexture(false);
  const toolMarks = surfaceTexture(true);
  const bumpScales: Record<string, number> = { blue: .001, darkBlue: .001, cast: .0022, silver: .00035, steel: .0003, brass: .00027 };
  const resources = new Set<T.BufferGeometry | T.Material | T.Texture>([grain, toolMarks]);
  for (const root of [unit, pump]) root.traverse(object => {
    if (!(object instanceof T.Mesh)) return;
    object.castShadow = true;
    object.receiveShadow = true;
    resources.add(object.geometry);
    for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
      if (material instanceof T.MeshStandardMaterial && material.name in bumpScales) {
        material.bumpMap = ["silver", "steel", "brass"].includes(material.name) ? toolMarks : grain;
        material.bumpScale = bumpScales[material.name];
      }
      resources.add(material);
    }
  });
  pump.userData.componentId = "pump";
  unit.scale.setScalar(1.22);
  pump.position.y = 1.15;
  pump.scale.setScalar(2.15);
  const fan = byName.get("unitFan");
  const left = byName.get("leftGear");
  const right = byName.get("rightGear");
  if (!left || !right) {
    resources.forEach(resource => resource.dispose());
    throw new Error("Hydraulic model is missing the gear pair.");
  }
  const gears = { left, right };
  const motion = createHydraulicMotion(left, right, phase);
  const shellMaterials = new Map<T.Material, T.Material>();
  const shells: { object: T.Mesh; original: T.Material; transparent: T.Material }[] = [];
  unit.traverse(object => {
    if (!(object instanceof T.Mesh) || Array.isArray(object.material) || fan?.getObjectById(object.id)) return;
    const original = object.material as T.Material;
    let transparent = shellMaterials.get(original);
    if (!transparent) {
      transparent = original.clone();
      transparent.transparent = true;
      transparent.opacity = .23;
      transparent.depthWrite = false;
      shellMaterials.set(original, transparent);
      resources.add(transparent);
    }
    shells.push({ object, original, transparent });
  });
  motion.root.visible = false;
  unit.add(motion.root);

  function revealInternals(enabled: boolean) {
    if (motion.root.visible === enabled) return;
    motion.root.visible = enabled;
    for (const { object, original, transparent } of shells) {
      object.material = enabled ? transparent : original;
      object.castShadow = !enabled;
    }
  }
  function animateInternals(time: number, states: Record<ComponentId, Severity>) {
    motion.animate(time, states);
    if (fan) fan.rotation.z = time * 4.6;
  }
  let previousView: HydraulicPumpView | undefined;

  function pose(view: HydraulicPumpView, angle: number) {
    if (view !== previousView) {
      for (const [object, position] of rest) {
        object.position.copy(position);
        if (view === "exploded") object.position.add(new T.Vector3(...offsets[object.name]));
        if (view === "open" && object.name === "cover") object.position.add(openOffset);
      }
      const cover = byName.get("cover");
      if (cover) cover.rotation.y = view === "open" ? .36 : 0;
      previousView = view;
    }
    gears.left.rotation.z = angle;
    gears.right.rotation.z = phase - angle;
  }

  function reset() {
    revealInternals(false);
    pose("assembly", 0);
    unit.visible = false;
    pump.visible = false;
    if (fan) fan.rotation.z = 0;
  }

  function dispose() {
    motion.dispose();
    for (const resource of resources) resource.dispose();
  }
  pose("assembly", 0);
  return { unit, pump, fan, pose, reset, dispose, revealInternals, animateInternals, internals: motion.root };
}

export type HydraulicModel = Awaited<ReturnType<typeof buildHydraulicModel>>;

let cachedModel: HydraulicModel | undefined;
let pendingLoad: Promise<HydraulicModel> | undefined;

export function getCachedHydraulicModel(): HydraulicModel | undefined {
  return cachedModel;
}

export function loadHydraulicModel(): Promise<HydraulicModel> {
  if (cachedModel) return Promise.resolve(cachedModel);
  if (!pendingLoad) {
    pendingLoad = buildHydraulicModel()
      .then(model => {
        cachedModel = model;
        return model;
      })
      .catch(error => {
        pendingLoad = undefined;
        throw error;
      });
  }
  return pendingLoad;
}

export function preloadHydraulicModel() {
  if (cachedModel || pendingLoad) return;
  void loadHydraulicModel().catch(() => {});
}
