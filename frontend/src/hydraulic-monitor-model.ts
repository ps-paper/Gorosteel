import * as T from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import type { ComponentId, Severity } from "./monitoring";
import { createHydraulicMotion } from "./hydraulic-monitor-motion";
import { createValveAssembly } from "./valve-model";
import { cleanValve, valveSeverity } from "./valve-degradation";
import type { ValveInspectionVisual } from "./valve-degradation";
import { applyIndustrialFinish } from "./industrial-finishes";
import { createHpuExterior } from "./hpu-exterior";
import { coolerOffset, hpuScale, plant } from "./casting-layout";
import { coolerSize, createCoolerInternals } from "./cooler-model";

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

const assetFinishes = new Map<string, Parameters<typeof applyIndustrialFinish>[1]>([
  ["blue", "paint"], ["darkBlue", "paint"], ["cast", "castPaint"],
  ["steel", "brushed"], ["silver", "brushed"], ["brass", "joint"], ["rubber", "rubber"],
]);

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
  const exterior = createHpuExterior(unit, {
    unitPump: byName.get("unitPump"), unitValve: byName.get("unitValve"),
    unitAccumulator: byName.get("unitAccumulator"), unitCooler: byName.get("unitCooler"),
  });
  const resources = new Set<T.BufferGeometry | T.Material | T.Texture>();
  const instances = new Set<T.InstancedMesh>();
  const refinished = new Set<T.Material>();
  for (const root of [unit, pump]) root.traverse(object => {
    if (!(object instanceof T.Mesh)) return;
    if (object instanceof T.InstancedMesh) instances.add(object);
    object.castShadow = true;
    object.receiveShadow = true;
    resources.add(object.geometry);
    for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
      if (material instanceof T.MeshStandardMaterial && !refinished.has(material)) {
        refinished.add(material);
        const finish = assetFinishes.get(material.name);
        if (finish) applyIndustrialFinish(material, finish);
        if (material.name === "blue" || material.name === "darkBlue") material.color.multiplyScalar(.76);
        for (const value of Object.values(material)) if (value instanceof T.Texture) resources.add(value);
      }
      resources.add(material);
    }
  });
  pump.userData.componentId = "pump";
  unit.scale.setScalar(hpuScale);
  const cooler = byName.get("unitCooler");
  const relocation = new T.Vector3(...coolerOffset);
  const legacyGuard = byName.get("unitGuard");
  // This GLB node combines the former cooler lines with unrelated HPU hose geometry.
  if (legacyGuard) legacyGuard.visible = false;
  if (cooler) {
    cooler.position.add(relocation);
    cooler.rotation.y = plant.coolerYaw;
    const exteriorFan = byName.get("unitFan");
    if (exteriorFan) cooler.add(exteriorFan);
  }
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
  const motion = createHydraulicMotion(left, right, phase, relocation, plant.coolerYaw);
  const exteriorValve = byName.get("unitValve");
  const valve = exteriorValve && createValveAssembly();
  if (exteriorValve && valve) {
    // Keep the authored exterior and its mounting points on the assembled rig.
    unit.updateWorldMatrix(true, true);
    const exteriorBounds = new T.Box3().setFromObject(exteriorValve);
    const sectionBounds = new T.Box3().setFromObject(valve.root);
    const center = unit.worldToLocal(exteriorBounds.getCenter(new T.Vector3()));
    const width = exteriorBounds.getSize(new T.Vector3()).x / unit.scale.x;
    const scale = width / sectionBounds.getSize(new T.Vector3()).x;
    valve.root.name = "unitValveCutaway";
    valve.root.userData.componentId = "valve";
    valve.root.scale.setScalar(scale);
    valve.root.position.copy(center).addScaledVector(sectionBounds.getCenter(new T.Vector3()), -scale);
    valve.root.visible = false;
    valve.setView("section");
  }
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
  // 냉각기 내부는 현장 냉각기 겉에 맞춰 재구성한 모델을 쓴다(기존 단순 입자 모델은 겉 밖에 떠 보였다).
  const coolerInternals = createCoolerInternals();
  const legacyCooler = motion.root.children.find(child => child.userData.componentId === "cooler");
  if (legacyCooler) motion.root.remove(legacyCooler);
  if (cooler) {
    unit.updateWorldMatrix(true, true);
    const box = new T.Box3().setFromObject(cooler);
    const center = box.getCenter(new T.Vector3());
    const size = box.getSize(new T.Vector3());
    // 팬이 있는 면을 앞(+z)으로 맞춘다.
    const fanCenter = fan ? new T.Box3().setFromObject(fan).getCenter(new T.Vector3()).sub(center) : new T.Vector3(0, 0, 1);
    const sideways = Math.abs(fanCenter.x) > Math.abs(fanCenter.z);
    const yaw = sideways ? Math.sign(fanCenter.x) * Math.PI / 2 : fanCenter.z >= 0 ? 0 : Math.PI;
    const width = sideways ? size.z : size.x;
    const depth = sideways ? size.x : size.z;
    const worldScale = unit.getWorldScale(new T.Vector3()).x;
    const fit = .9 * Math.min(width / coolerSize.x, size.y / coolerSize.y, depth / coolerSize.z);
    const holder = new T.Group();
    holder.userData.componentId = "cooler";
    holder.add(coolerInternals.root);
    coolerInternals.root.position.copy(motion.root.worldToLocal(center.clone()));
    coolerInternals.root.rotation.y = yaw;
    coolerInternals.root.scale.setScalar(fit / worldScale);
    motion.root.add(holder);
  }
  if (valve) {
    unit.add(valve.root);
    valve.root.traverse(object => {
      if (!(object instanceof T.Mesh)) return;
      resources.add(object.geometry);
      for (const material of Array.isArray(object.material) ? object.material : [object.material]) resources.add(material);
    });
  }

  function revealInternals(enabled: boolean) {
    if (motion.root.visible === enabled) return;
    motion.root.visible = enabled;
    if (valve) valve.root.visible = enabled;
    for (const { object, original, transparent } of shells) {
      object.material = enabled ? transparent : original;
      object.castShadow = !enabled;
    }
  }
  let valveLevel = 0;
  let lastValveTime = 0;
  function animateInternals(time: number, states: Record<ComponentId, Severity>, inspection: ValveInspectionVisual = cleanValve) {
    motion.animate(time, states);
    coolerInternals.animate(time, states.cooler);
    // 점검 결과가 없으면 현재 상태(상태 예시 포함)의 열화 강도로 스풀을 움직인다.
    const target = inspection.strength > 0 ? inspection.strength : valveSeverity[states.valve];
    const elapsed = T.MathUtils.clamp(time - lastValveTime, 0, .08);
    valveLevel = Math.abs(target - valveLevel) < .001 ? target :
      T.MathUtils.lerp(valveLevel, target, 1 - Math.exp(-elapsed / .22));
    lastValveTime = time;
    valve?.animate(time, valveLevel, inspection.scenario);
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
    valveLevel = 0;
    lastValveTime = 0;
    pose("assembly", 0);
    unit.visible = false;
    pump.visible = false;
    if (fan) fan.rotation.z = 0;
    exterior.fan.rotation.x = 0;
  }

  function animateExterior(time: number) {
    exterior.fan.rotation.x = time * 5.2;
    if (fan && !motion.root.visible) fan.rotation.z = time * 1.9;
  }

  function dispose() {
    motion.dispose();
    coolerInternals.dispose();
    valve?.root.traverse(object => { if (object instanceof T.InstancedMesh) object.dispose(); });
    instances.forEach(instance => instance.dispose());
    for (const resource of resources) resource.dispose();
  }
  pose("assembly", 0);
  return { unit, pump, fan, pose, reset, dispose, revealInternals, animateInternals, animateExterior, internals: motion.root, coolerInternals,
    setAccumulatorSpread: motion.setAccumulatorSpread };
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
