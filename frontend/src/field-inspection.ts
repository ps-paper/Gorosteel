import * as T from "three";
import type { ComponentId } from "./monitoring";
import type { HydraulicModel } from "./hydraulic-monitor-model";

/**
 * 현장 모델 기반 설비 점검(B안).
 * 설비를 눌러도 다른 화면으로 바꾸지 않고, 공장·유압 유닛을 그대로 둔 채 그 자리에서 들여다본다.
 * - 현장 설비의 겉(shell)을 그대로 보여 주고, 내부 보기에서는 겉을 단면(앞쪽 절반 제거)·투명·분리(들어 올림)한다.
 * - 제어밸브·유압펌프: 기존 상세 모델을 현장 겉 안쪽에 맞춰 넣는다(겉을 씌운 상세 모델).
 * - 축압기·냉각기: 현장 모델 위치에 맞춰 만든 내부 모델(블래더·오일, 코어 유로·공기 흐름)을 쓴다.
 */
export type FieldView = "exterior" | "section" | "transparent" | "exploded";

const shellNames: Record<ComponentId, string> = {
  pump: "unitPump", valve: "unitValve", accumulator: "unitAccumulator", cooler: "unitCooler",
};

type Swap = { mesh: T.Mesh; original: T.Material | T.Material[] };

export function createFieldInspection(hydraulic: HydraulicModel) {
  const unit = hydraulic.unit;
  const shell = (id: ComponentId) => unit.getObjectByName(shellNames[id]);
  const motionGroup = (id: ComponentId) => hydraulic.internals.children.find(child => child.userData.componentId === id);
  const clipPlane = new T.Plane();
  const transparentCache = new Map<T.Material, T.Material>();
  const clippedCache = new Map<T.Material, T.Material>();
  let swaps: Swap[] = [];
  let lifted: { object: T.Object3D; position: T.Vector3; fan?: T.Object3D; fanPosition?: T.Vector3 } | undefined;
  let active: { id: ComponentId; view: FieldView } | undefined;
  // 활성화 시점(원위치)의 겉 경계. 매 프레임 다시 재지 않도록 보관한다.
  let shellBox: T.Box3 | undefined;
  let internalsOwned = false;

  function variant(material: T.Material, view: "section" | "transparent") {
    const cache = view === "section" ? clippedCache : transparentCache;
    let result = cache.get(material);
    if (!result) {
      result = material.clone();
      if (view === "section") {
        result.clippingPlanes = [clipPlane];
        result.side = T.DoubleSide;
      } else {
        result.transparent = true;
        result.opacity = .2;
        result.depthWrite = false;
      }
      cache.set(material, result);
    }
    return result;
  }

  function restore() {
    for (const { mesh, original } of swaps) mesh.material = original;
    swaps = [];
    if (lifted) lifted.object.position.copy(lifted.position);
    if (lifted?.fan && lifted.fanPosition) {
      lifted.fan.position.copy(lifted.fanPosition);
      lifted.fan.visible = true;
    }
    lifted = undefined;
    if (internalsOwned) {
      hydraulic.internals.visible = false;
      hydraulic.internals.children.forEach(child => { child.visible = true; });
      motionGroup("pump")?.children.forEach(child => { child.visible = true; });
      const cutaway = unit.getObjectByName("unitValveCutaway");
      if (cutaway) cutaway.visible = false;
      internalsOwned = false;
    }
    active = undefined;
    shellBox = undefined;
  }

  /** 설비 겉(현장 모델)만의 경계. */
  function shellBounds(id: ComponentId) {
    unit.updateWorldMatrix(true, true);
    const object = shell(id);
    return object ? new T.Box3().setFromObject(object) : new T.Box3();
  }

  /** 점검 대상 설비의 겉 경계(카메라 구도용). 펌프는 전동기까지 함께 잡는다. */
  function bounds(id: ComponentId) {
    const box = new T.Box3();
    unit.updateWorldMatrix(true, true);
    const object = shell(id);
    if (object) box.expandByObject(object);
    if (id === "pump") {
      const drive = unit.getObjectByName("전동기 및 커플링");
      if (drive) box.expandByObject(drive);
    }
    return box;
  }

  /**
   * 설비 겉의 표시 방식을 정한다. cameraPosition은 단면 방향(카메라 쪽 절반을 잘라 냄)에 쓴다.
   * spread(0~1)는 분리 보기에서 겉을 들어 올리는 정도.
   */
  function apply(id: ComponentId | undefined, view: FieldView, cameraPosition: T.Vector3, spread = 0) {
    if (!id) { if (active) restore(); return; }
    const object = shell(id);
    if (!object) return;
    if (!active || active.id !== id || active.view !== view) {
      restore();
      active = { id, view };
      shellBox = shellBounds(id);
      const surface = view;
      // 투명 보기는 모든 설비 겉을 함께 투명하게 하고, 각 설비 내부 동작을 함께 보인다.
      // (선택 설비가 펌프·밸브면 상세 모델이 따로 보이므로 그 설비의 단순 내부 모델은 숨긴다.)
      if (surface === "transparent") {
        // 설비 사이 배관·전선관도 함께 투명하게 해 투명한 설비 안으로 들어가는 끝단이 떠 보이지 않게 한다.
        const routing = unit.getObjectByName("상부 배관 및 전선관");
        for (const target of [...(Object.keys(shellNames) as ComponentId[]).map(shell), routing]) {
          target?.traverse(child => {
            if (!(child instanceof T.Mesh)) return;
            const original = child.material;
            swaps.push({ mesh: child, original });
            child.material = Array.isArray(original) ? original.map(item => variant(item, surface)) : variant(original, surface);
          });
        }
        hydraulic.internals.visible = true;
        hydraulic.internals.children.forEach(child => {
          const owner = child.userData.componentId as ComponentId | undefined;
          // 밸브를 볼 때 펌프도 상세 모델(펌프 선택 시와 같은 모습)로 그리므로 단순 펌프 모델은 숨긴다.
          child.visible = Boolean(owner) && !(owner === id && (id === "pump" || id === "valve")) && !(owner === "pump" && id === "valve");
        });
        // 제어밸브를 보고 있지 않을 때는 현장 밸브 자리의 단면 밸브(스풀 애니메이션)를 보인다.
        const cutaway = unit.getObjectByName("unitValveCutaway");
        if (cutaway) cutaway.visible = id !== "valve";
        internalsOwned = true;
      }
      if (surface === "section") {
        object.traverse(child => {
          if (!(child instanceof T.Mesh)) return;
          const original = child.material;
          swaps.push({ mesh: child, original });
          child.material = Array.isArray(original) ? original.map(item => variant(item, surface)) : variant(original, surface);
        });
      }
      if (view === "exploded") {
        const fan = id === "cooler" ? unit.getObjectByName("unitFan") : undefined;
        lifted = { object, position: object.position.clone(), fan, fanPosition: fan?.position.clone() };
      }
      // 축압기·냉각기는 현장 위치에 맞춘 내부 모델을, 내부 보기일 때 해당 설비 것만 보인다.
      // 펌프 단면·분해(GLB 기어 표시)에서는 같은 자리의 흐름 입자만 겹쳐 상태별 정방향 흐름·내부 역류를 보인다.
      const pumpFlow = id === "pump" && (view === "section" || view === "exploded");
      if (((view === "section" || view === "exploded") && (id === "accumulator" || id === "cooler")) || pumpFlow) {
        hydraulic.internals.visible = true;
        hydraulic.internals.children.forEach(child => { child.visible = child === motionGroup(id); });
        if (pumpFlow) motionGroup("pump")?.children.forEach(child => { child.visible = child instanceof T.InstancedMesh; });
        internalsOwned = true;
      }
    }
    if (view === "section" && shellBox) {
      const center = shellBox.getCenter(new T.Vector3());
      const size = shellBox.getSize(new T.Vector3());
      const toward = cameraPosition.clone().sub(center);
      // 단면 법선은 카메라 쪽 수평축(x 또는 z). 축압기처럼 한쪽으로 길게 늘어선 설비는
      // 늘어선 방향을 따라 잘라 용기마다 반씩 보이게 한다.
      const elongated = Math.max(size.x, size.z) > 2.5 * Math.min(size.x, size.z);
      const alongX = elongated ? size.x < size.z : Math.abs(toward.x) > Math.abs(toward.z);
      const normal = alongX ? new T.Vector3(Math.sign(toward.x) || 1, 0, 0) : new T.Vector3(0, 0, Math.sign(toward.z) || 1);
      // 카메라 쪽 절반을 잘라 내부가 보이게 한다(평면 음수 쪽이 잘림).
      clipPlane.set(normal.clone().negate(), normal.dot(center));
    }
    if (lifted && shellBox) {
      const height = shellBox.getSize(new T.Vector3()).y;
      const parentScale = object.parent ? object.parent.getWorldScale(new T.Vector3()).y : 1;
      object.position.copy(lifted.position);
      if (id === "cooler") {
        // 냉각기 분해도: 팬은 앞으로 빠지고(내부 모델), 하우징은 뒤로 밀어 코어를 가운데 남긴다.
        const depth = shellBox.getSize(new T.Vector3()).z;
        object.position.z -= depth * 1.25 * spread / parentScale;
        // 현장 팬은 단순 형상이라 분해도에서는 숨기고, 내부 모델 팬(슈라우드 포함)을 앞으로 빼서 보여 준다.
        if (lifted.fan) lifted.fan.visible = spread < .01;
      } else if (id === "accumulator") {
        // 축압기 분해도: 용기(현장 겉)는 제자리에 두고 블래더·밸브를 위아래로 뽑아낸다(내부 모델 쪽에서 처리).
      } else object.position.y += height * 1.05 * spread / parentScale;
    }
  }

  /** 상세 모델 루트를 현장 설비 자리(겉 안쪽)에 맞출 월드 행렬. */
  function detailTarget(id: "pump" | "valve", detailRoot: T.Object3D) {
    unit.updateWorldMatrix(true, true);
    if (id === "valve") {
      const cutaway = unit.getObjectByName("unitValveCutaway");
      return cutaway ? cutaway.matrixWorld.clone() : undefined;
    }
    const group = motionGroup("pump");
    const field = shell("pump");
    if (!group || !field) return undefined;
    const rotation = group.getWorldQuaternion(new T.Quaternion());
    // 상세 펌프를 자기 좌표계에서 잰 크기로 현장 펌프 겉 안쪽(약 88%)에 맞춘다.
    detailRoot.updateWorldMatrix(true, true);
    const local = new T.Box3().setFromObject(detailRoot, true)
      .applyMatrix4(detailRoot.matrixWorld.clone().invert());
    const fieldBox = new T.Box3().setFromObject(field);
    const fieldSize = fieldBox.getSize(new T.Vector3());
    const localSize = local.getSize(new T.Vector3()).applyQuaternion(rotation);
    const scale = .88 * Math.min(
      fieldSize.x / Math.max(.001, Math.abs(localSize.x)),
      fieldSize.y / Math.max(.001, Math.abs(localSize.y)),
      fieldSize.z / Math.max(.001, Math.abs(localSize.z)),
    );
    const offset = local.getCenter(new T.Vector3()).multiplyScalar(scale).applyQuaternion(rotation);
    const position = fieldBox.getCenter(new T.Vector3()).sub(offset);
    return new T.Matrix4().compose(position, rotation, new T.Vector3(scale, scale, scale));
  }

  /** GLB 상세 펌프(단면·분해용)를 현장 내부 기어 자리와 같은 좌표에 둔다. */
  function pumpTarget() {
    unit.updateWorldMatrix(true, true);
    return motionGroup("pump")?.matrixWorld.clone();
  }

  function dispose() {
    restore();
    for (const material of [...transparentCache.values(), ...clippedCache.values()]) material.dispose();
  }

  return { apply, bounds, shellBounds, detailTarget, pumpTarget, restore, dispose, get owningInternals() { return internalsOwned; } };
}

export type FieldInspection = ReturnType<typeof createFieldInspection>;
