import test from "node:test";
import assert from "node:assert/strict";
import * as T from "three";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { productionConfig: config, productionFrame, slabTravel } = await jiti.import("../src/production-cycle.ts");
const { createCastingLine } = await jiti.import("../src/casting-line.ts");
const { casterBed } = await jiti.import("../src/caster-process.ts");

test("consecutive cuts follow the strand and only release target-length slabs after completion", () => {
  let releases = 0;
  let sampledCuts = 0;
  for (let step = 0; step <= 2500; step++) {
    const time = step / 100;
    const frame = productionFrame(time);
    assert.ok(frame.sled >= 0 && frame.sled <= 3.1);
    if (frame.cutting && productionFrame(time + .001).cutting) {
      sampledCuts++;
      assert.ok(Math.abs(frame.front - frame.sled - config.kerfWidth - config.targetSlabLength) < 1e-8);
      const delta = productionFrame(time + .001).sled - frame.sled;
      assert.ok(Math.abs(delta - config.castingSpeed * .001) < 1e-8);
    }
    if (frame.cutSlabCount !== releases) {
      assert.equal(frame.cutSlabCount, releases + 1);
      assert.equal(frame.cuttingProgress, 1);
      assert.equal(frame.state, "TORCH_RETRACT");
      assert.ok(Math.abs(frame.front - frame.sled) < 1e-8);
      releases++;
    }
  }
  assert.ok(sampledCuts > 450);
  assert.equal(releases, 4);
  assert.ok(slabTravel(1) > config.castingSpeed);
});

test("scene keeps the cut geometry and motion frozen during pause, and clears slabs on rewind", () => {
  const previousDocument = globalThis.document;
  globalThis.document = { createElement: () => ({ getContext: () => null }) };
  try {
    const group = new T.Group();
    const animation = createCastingLine(group);
    const slabs = group.children.filter(item => item.name === "분리 슬래브");
    const bridge = group.getObjectByName("절단 전 연결부");
    const cutter = group.getObjectByName("동기 주행 절단기");
    animation.syncRun("test-run", false);
    let sawBridge = false;
    for (let time = 0; time < 24_000; time += 40) {
      animation.animate(time, "standard");
      sawBridge ||= bridge.visible && bridge.scale.z > 0 && bridge.scale.z < config.slabWidth;
      const rears = slabs.filter(slab => slab.visible).map(slab => slab.position.x - config.targetSlabLength / 2).sort((a,b) => a-b);
      assert.ok(rears.every((x, index) => x < casterBed.exitX &&
        (!index || x - rears[index - 1] >= config.targetSlabLength)));
    }
    assert.ok(sawBridge);
    assert.ok(slabs.some(slab => slab.visible));
    const snapshot = { cutter: cutter.position.x, slabs: slabs.map(slab => slab.position.x) };
    animation.pause();
    animation.animate(80_000, "standard");
    assert.equal(cutter.position.x, snapshot.cutter);
    assert.deepEqual(slabs.map(slab => slab.position.x), snapshot.slabs);
    animation.syncRun("test-run", true);
    assert.equal(cutter.position.x, 0);
    assert.ok(slabs.every(slab => !slab.visible));
    assert.equal(bridge.visible, false);
  } finally {
    globalThis.document = previousDocument;
  }
});
