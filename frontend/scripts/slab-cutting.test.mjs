import test from "node:test";
import assert from "node:assert/strict";
import * as T from "three";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { productionConfig: c, productionFrame, slabTravel, cuttingState, cuttingStateMachine } = await jiti.import("../src/production-cycle.ts");
const { createCastingLine } = await jiti.import("../src/casting-line.ts");
const { casterBed: bed } = await jiti.import("../src/caster-process.ts");

function withDocument(run) {
  const previous = globalThis.document;
  globalThis.document = { createElement: () => ({ getContext: () => null }) };
  try { return run(); } finally { globalThis.document = previous; }
}

test("FSM visits the ten cutting states in the defined order and repeats", () => {
  const order = cuttingStateMachine.map(item => item.state);
  const seen = [];
  for (let t = 0; t < 20; t += .01) { const s = cuttingState(t); if (s !== seen.at(-1)) seen.push(s); }
  assert.equal(seen[0], "IDLE");
  for (let i = 1; i < seen.length; i++) {
    const prev = cuttingStateMachine.find(item => item.state === seen[i - 1]);
    assert.equal(prev.next, seen[i], `${seen[i - 1]} -> ${seen[i]}`);
  }
  assert.ok(order.every(state => seen.includes(state)));
});

test("rollers turn with the body resting on them, slabs sit on rollers, no overlaps, no object growth", () => withDocument(() => {
  const g = new T.Group();
  const line = createCastingLine(g);
  let objects = 0; g.traverse(() => objects++);
  const slabs = g.children.filter(o => o.name === "분리 슬래브");
  const rolls = g.getObjectByName("상·하 가이드 롤 및 이송 롤");
  const m = new T.Matrix4(), p = new T.Vector3(), q = new T.Quaternion(), s = new T.Vector3();
  const pose = i => { rolls.getMatrixAt(i, m); m.decompose(p, q, s); return { x: p.x, y: p.y, q: q.clone() }; };
  line.syncRun("t", false);
  let previous, maxSpeedError = 0, contactError = 0;
  for (let ms = 0; ms <= 60_000; ms += 33) {
    line.animate(ms, "standard");
    const sec = ms / 1000, f = productionFrame(sec);
    const visible = slabs.filter(slab => slab.visible);
    const rears = visible.map(slab => slab.position.x - c.targetSlabLength / 2).sort((a, b) => a - b);
    rears.forEach((rear, i) => { if (i) assert.ok(rear - rears[i - 1] - c.targetSlabLength >= c.kerfWidth - 1e-6); });
    for (const slab of visible) contactError = Math.max(contactError, Math.abs(slab.position.y - c.slabThickness / 2 - (bed.rollY + bed.radius)));
    const current = Array.from({ length: rolls.count }, (_, i) => pose(i));
    if (previous && sec > 1) for (const slab of visible) {
      const age = Math.max(0, sec - f.releaseAt + slabs.indexOf(slab) * ((c.targetSlabLength + c.kerfWidth) / c.castingSpeed));
      if (age < .05) continue;
      const v = (slabTravel(age) - slabTravel(age - .033)) / .033;
      const lo = slab.position.x - c.targetSlabLength / 2 + .3, hi = slab.position.x + c.targetSlabLength / 2 - .3;
      current.forEach((r, i) => {
        if (r.x <= lo || r.x >= hi || Math.abs(r.y - bed.rollY) > .01) return;
        const turned = 2 * Math.acos(Math.min(1, Math.abs(r.q.dot(previous[i].q))));
        maxSpeedError = Math.max(maxSpeedError, Math.abs(turned * bed.radius / .033 - v));
      });
    }
    previous = current;
  }
  let after = 0; g.traverse(() => after++);
  assert.ok(maxSpeedError < .05, `roller/slab speed error ${maxSpeedError}`);
  assert.ok(contactError < 1e-9);
  assert.equal(after, objects);
}));

test("cut line grows progressively, sparks and slag fall below the slab only while cutting", () => withDocument(() => {
  const g = new T.Group();
  const line = createCastingLine(g);
  const sparks = g.getObjectByName("절단부 비산광"), slag = g.getObjectByName("용융 슬래그 낙하");
  const kerf = g.getObjectByName("진행 중인 절단면");
  line.syncRun("p", false);
  let lastKerf = 0, slagLit = 0;
  for (let ms = 0; ms < 14_000; ms += 33) {
    line.animate(ms, "standard");
    const state = line.telemetry().state;
    if (state === "CUTTING") {
      if (kerf.visible) { assert.ok(kerf.scale.x >= lastKerf - 1e-9 || kerf.scale.x < .05); lastKerf = kerf.scale.x; }
      const color = slag.geometry.getAttribute("color"), position = slag.geometry.getAttribute("position");
      for (let i = 0; i < color.count; i++) if (color.getX(i) > .05) {
        slagLit++;
        assert.ok(position.getY(i) <= line.passY - c.slabThickness / 2 + 1e-6);
      }
    } else if (state !== "TORCH_PREHEATING") {
      assert.equal(sparks.visible, false);
      assert.equal(slag.visible, false);
    }
  }
  assert.ok(slagLit > 0);
}));
