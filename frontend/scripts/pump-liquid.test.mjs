import test from "node:test";
import assert from "node:assert/strict";
import * as T from "three";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { createPumpAssembly, createRig } = await jiti.import("../src/rig-model.ts");
const { createPumpLiquid, leakageRoute, leakScene, leakProfiles, normalPumpFlow, pumpSpeed } =
  await jiti.import("../src/pump-liquid.ts");

test("the sequence sends a single front through each route before starting the next", () => {
  assert.equal(leakScene(0, "sequence").stage, "pressure");
  assert.equal(leakScene(2, "sequence").stage, "travel");
  assert.ok(leakScene(3, "sequence").front > leakScene(2, "sequence").front);
  assert.equal(leakScene(8, "sequence").stage, "merge");
  assert.equal(leakScene(11, "sequence").stage, "rest");
  assert.equal(leakScene(12, "sequence").mode, "side");
  assert.ok(leakScene(12, "sequence").front < 0);
  assert.equal(leakScene(24, "sequence").mode, "tip");
  assert.equal(leakScene(24, "sequence").passes, 1);
  assert.equal(leakScene(9, "tip").mode, "tip");
});

test("both leakage films return from discharge toward suction", () => {
  const a = new T.Vector3();
  const b = new T.Vector3();
  for (const side of [-1, 1]) {
    for (const mode of ["tip", "side"]) {
      const route = leakageRoute(mode, side);
      route(0, a);
      route(1, b);
      assert.ok(a.y < 0 && b.y > 0);
    }
  }
});

test("normal flow shares the inlet and outlet while following opposite sides of the gears", () => {
  const inlet = new T.Vector3();
  const outlet = new T.Vector3();
  const point = new T.Vector3();
  normalPumpFlow(0, 1, inlet);
  normalPumpFlow(1, 1, outlet);
  assert.ok(inlet.y > 0 && outlet.y < 0);
  for (const side of [-1, 1]) {
    normalPumpFlow(0, side, point);
    assert.ok(point.distanceTo(inlet) < 1e-9);
    normalPumpFlow(0.5, side, point);
    assert.ok(point.x * side > 1);
    normalPumpFlow(1, side, point);
    assert.ok(point.distanceTo(outlet) < 1e-9);
  }
});

test("equipment reveals its existing housing without fading the internal meshes", () => {
  const rig = createRig(new T.Scene());
  const states = { cooler: "normal", valve: "normal", pump: "caution", accumulator: "normal" };
  for (const [id, model] of Object.entries(rig.components)) {
    rig.update("inside", id, 1, states, true, true);
    const casing = model.casing.children.find(child => child.isMesh).material;
    const position = model.root.position.clone();
    assert.equal(casing.opacity, 1);
    const interior = [];
    model.parts[1].traverse(object => { if (object.isMesh) interior.push(object.material); });
    const materialOpacities = interior.map(material => material.opacity);
    rig.setHousingReveal(id, 1);
    assert.ok(Math.abs(casing.opacity - 0.2) < 1e-8);
    assert.equal(casing.depthWrite, false);
    assert.deepEqual(interior.map(material => material.opacity), materialOpacities);
    assert.deepEqual(model.root.position.toArray(), position.toArray());
    rig.setHousingReveal(id, 0);
    assert.equal(casing.opacity, 1);
    assert.equal(casing.depthWrite, true);
  }
});

test("section, transparency and exploded poses share the original component assembly", () => {
  const rig = createRig(new T.Scene());
  for (const id of ["cooler", "accumulator", "pump"]) {
    const model = rig.components[id];
    const shell = model.casing.children.find(child => child.isMesh);
    const pose = model.parts[0].position.clone();
    rig.setInspectionView(id, "section");
    assert.equal((id === "pump" ? model.casing.getObjectByName("pump-front-cover") : model.cut).visible, id !== "pump");
    rig.setInspectionView(id, "transparent");
    assert.ok(shell.material.opacity < 1);
    assert.ok(model.parts[1].visible);
    rig.setInspectionView(id, "exploded", 1);
    assert.equal(shell.material.opacity, 1);
    if (id !== "pump") assert.notDeepEqual(model.parts[0].position.toArray(), pose.toArray());
    rig.setInspectionView(id, "exterior");
    assert.deepEqual(model.parts[0].position.toArray(), pose.toArray());
    assert.ok(model.casing.visible && model.parts.every(detail => !detail.visible));
  }
});

test("animated leakage surfaces clear the metal over sampled gear positions", () => {
  const { root, parts, rotate } = createPumpAssembly(new T.Scene());
  root.position.set(0, 0, 0);
  root.rotation.set(0, 0, 0);
  root.scale.setScalar(1);
  root.updateWorldMatrix(true, false);
  assert.equal(parts[1].position.x, parts[3].children[0].position.x);
  const solids = [];
  for (const part of parts) part.traverse(mesh => {
    if (!mesh.isMesh) return;
    mesh.material.side = T.DoubleSide;
    solids.push({ mesh, bounds: new T.Box3() });
  });
  const direction = new T.Vector3(0.863, 0.252, 0.438).normalize();
  const ray = new T.Raycaster();
  const point = new T.Vector3();
  const faceNormal = new T.Vector3();
  const liquid = createPumpLiquid();
  function checkPoint(name) {
    ray.set(point, direction);
    for (const { mesh, bounds } of solids) {
      if (!bounds.containsPoint(point)) continue;
      const hit = ray.intersectObject(mesh, false)[0];
      const inside = hit?.face && faceNormal.copy(hit.face.normal).transformDirection(mesh.matrixWorld).dot(direction) > 0.0001;
      assert.ok(!inside, `${name} enters metal at ${point.toArray()}`);
    }
  }
  try {
    for (const mode of ["tip", "side"]) {
      for (let frame = 0; frame < 18; frame++) {
        const time = frame * 0.17;
        rotate(time * pumpSpeed);
        for (const { mesh, bounds } of solids) bounds.setFromObject(mesh);
        liquid.update(time, mode, 2);
        liquid.group.traverseVisible(object => {
          if (object.isMesh) {
            const positions = object.geometry.attributes.position;
            for (let i = 0; i < positions.count; i++) {
              point.fromBufferAttribute(positions, i);
              assert.ok(point.z <= 0.502, `${mode} film extends in front of the housing cutaway`);
              checkPoint(`${mode} film at frame ${frame}`);
            }
          }
        });
      }
    }
  } finally {
    liquid.dispose();
    new Set(solids.map(({ mesh }) => mesh.geometry)).forEach(geometry => geometry.dispose());
    new Set(solids.map(({ mesh }) => mesh.material)).forEach(material => material.dispose());
  }
});

test("grade zero draws no leak, caution draws a short narrow pulse, and risk sustains a full reverse path", () => {
  const liquid = createPumpLiquid();
  const visibleMeshes = (wet = false) => {
    const meshes = [];
    liquid.group.traverseVisible(object => {
      if (object.isMesh && object.material.uniforms.wet.value === Number(wet)) meshes.push(object);
    });
    return meshes;
  };
  try {
    liquid.update(3, "tip", 0);
    assert.deepEqual(visibleMeshes(), []);
    liquid.update(3, "tip", 1);
    const [caution] = visibleMeshes();
    assert.equal(visibleMeshes().length, 1);
    assert.equal(caution.material.uniforms.width.value, leakProfiles[1].width);
    assert.equal(caution.material.uniforms.oilColor.value.getHexString(), "ffcf48");
    const cautionSpacing = caution.material.uniforms.spacing.value;
    assert.ok(cautionSpacing < 0.09);
    const cautionTail = caution.material.uniforms.tail.value;
    liquid.update(3, "tip", 2);
    const [risk] = visibleMeshes();
    assert.equal(visibleMeshes().length, 1);
    assert.ok(risk.material.uniforms.width.value > leakProfiles[1].width * 3);
    assert.equal(risk.material.uniforms.oilColor.value.getHexString(), "ff525a");
    assert.ok(risk.material.uniforms.spacing.value < cautionSpacing);
    assert.ok(risk.material.uniforms.tail.value > cautionTail * 6);
    liquid.update(6, "tip", 2);
    assert.ok(risk.material.uniforms.tail.value > risk.material.uniforms.front.value);
    liquid.update(11, "sequence", 2);
    assert.deepEqual(visibleMeshes(), []);
    const [residue] = visibleMeshes(true);
    assert.ok(residue.material.uniforms.depositLimit.value > leakProfiles[1].depositLimit * 2);
    assert.equal(residue.material.uniforms.passes.value, 0);
    liquid.update(12.2, "sequence", 2);
    assert.equal(visibleMeshes(true)[0], residue);
    assert.equal(residue.material.uniforms.passes.value, 1);
    liquid.update(16, "sequence", 2, -0.9, 0.82);
    assert.deepEqual(visibleMeshes().map(mesh => mesh.position.z), [0]);
    // 기어 이끝 유막은 분해 시에도 기어에 고정(0), 하우징 절단면 유막만 하우징과 이동(-0.9), 측판 유막은 측판과 이동(0.82)
    assert.deepEqual(visibleMeshes(true).map(mesh => mesh.position.z), [0, -0.9, 0.82]);
    liquid.update(16, "sequence", 2);
    assert.ok(visibleMeshes(true).every(mesh => mesh.position.z === 0));
    liquid.update(24.2, "sequence", 2);
    assert.equal(visibleMeshes(true)[0], residue);
    assert.equal(residue.material.uniforms.passes.value, 1);
    liquid.update(0, "sequence", 2);
    assert.deepEqual(visibleMeshes(true), []);
  } finally {
    liquid.dispose();
  }
});
