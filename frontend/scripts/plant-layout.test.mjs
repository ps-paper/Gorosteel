import test from "node:test";
import assert from "node:assert/strict";
import * as T from "three";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { createPlantValidation } = await jiti.import("../src/plant-validation.ts");
const { createTrenchedFloor } = await jiti.import("../src/plant-access.ts");

function validate(obstacles = [], pipes = []) {
  const unit = new T.Group();
  unit.add(new T.Mesh(new T.BoxGeometry(4.9, 2.4, 2.6)));
  return createPlantValidation(unit, {}, obstacles, pipes);
}

test("public circulation connects both exits and the HPU rear while excluding the hot zone", () => {
  const { report, isWalkable } = validate();
  assert.ok(Object.values(report.accessible).every(Boolean));
  assert.equal(isWalkable(9.1, -4.55), false);
  assert.equal(isWalkable(0, 0), false);
});

test("head clearance and recessed utilities remain passable; a raised crossing interrupts the exit route", () => {
  const beam = new T.Mesh(new T.BoxGeometry(.2, .16, 2.25));
  beam.position.set(-12, 2.2, 5.65);
  const pipe = y => ({
    name: "test supply",
    radius: .08,
    curve: new T.LineCurve3(new T.Vector3(-12, y, 4.49), new T.Vector3(-12, y, 6.82)),
  });
  const clear = validate([beam], [pipe(-.45)]);
  assert.equal(clear.report.accessible.exitA, true);
  assert.deepEqual(clear.report.routeIntrusions.main, []);
  const obstructed = validate([beam], [pipe(.24)]);
  assert.equal(obstructed.report.accessible.exitA, false);
  assert.equal(obstructed.report.accessible.exitB, true);
  assert.deepEqual(obstructed.report.routeIntrusions.main, ["test supply"]);
});

test("the concrete surface contains true trench openings", () => {
  const floor = new T.Mesh(createTrenchedFloor(), new T.MeshBasicMaterial());
  const ray = (x,z) => new T.Raycaster(new T.Vector3(x,1,z),new T.Vector3(0,-1,0)).intersectObject(floor);
  assert.equal(ray(4, 0).length, 0);
  assert.ok(ray(4, 2).length > 0);
  floor.geometry.dispose();
  floor.material.dispose();
});
