import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { createMaintenanceApi } = jiti("../src/maintenance-api.ts");
const { createMaintenanceSync } = jiti("../src/maintenance-sync.ts");
const { requestJson } = jiti("../src/api-client.ts");
const { createMaintenanceRun, advanceMaintenance, finishMaintenanceRun, rewindMaintenanceRun } = jiti("../src/maintenance-simulation.ts");
const { frameForRun, observationHealth, parseSimulationModelFeed } = jiti("../src/simulation-model-feed.ts");
const { checkpointSession, readSession, writeSession, writeRecovery, recoverLatest } = jiti("../src/local-maintenance.ts");

const fresh = () => createMaintenanceRun("test/run", 41, 100);
const flush = () => new Promise(resolve => setImmediate(resolve));
const json = data => new Response(JSON.stringify(data));

test("maintenance API uses CRUD endpoints, whole payloads, notes and no-content deletion", async t => {
  const run = { ...fresh(), operatorNotes: [{ alertId: "one", result: "checked", at: 120 }] };
  const base = "http://mock";
  const responses = [new Response(null, { status: 201 }), json([{ id: run.id, status: run.status,
    startedAt: run.startedAt, finishedAt: null, modelVersion: null, updatedAt: "unknown" }]),
    json({ payload: run, notes: [...run.operatorNotes, { alertId: "two", result: "reviewed", at: 122 }] }),
    new Response(null, { status: 204 }), new Response(null, { status: 201 }), new Response(null, { status: 204 })];
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    calls.push([url.slice(base.length), options.method, options.body && JSON.parse(options.body)]);
    return responses.shift();
  });
  const api = createMaintenanceApi(base);
  await api.create(run);
  assert.equal((await api.list())[0].id, run.id);
  assert.equal((await api.get(run.id)).operatorNotes.length, 2);
  await api.update(run);
  const note = { alertId: "one", result: "checked" };
  await api.addNote(run.id, note);
  await api.remove(run.id);
  // 저장 기록에는 화면 점검 순서가 함께 실린다 (12/12 방법 A, 경보가 없으면 모델 순위 → 부품 순서).
  const serialized = JSON.parse(JSON.stringify({ ...run, screenOrder: ["cooler", "valve", "pump", "accumulator"] }));
  assert.deepEqual(calls, [
    ["/api/maintenance-runs", "POST", serialized],
    ["/api/maintenance-runs", "GET", undefined],
    ["/api/maintenance-runs/test%2Frun", "GET", undefined],
    ["/api/maintenance-runs/test%2Frun", "PUT", serialized],
    ["/api/maintenance-runs/test%2Frun/notes", "POST", note],
    ["/api/maintenance-runs/test%2Frun", "DELETE", undefined],
  ]);
});

test("separates 404, 409, invalid JSON, network failures and cancellation", async t => {
  const api = createMaintenanceApi("http://mock");
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 404 }));
  await assert.rejects(api.get("missing"), { kind: "http", status: 404 });
  fetch.mock.mockImplementation(async () => new Response(null, { status: 409 }));
  await assert.rejects(api.create(fresh()), { kind: "http", status: 409 });
  fetch.mock.mockImplementation(async () => new Response("<html>"));
  await assert.rejects(api.list(), { kind: "response" });
  fetch.mock.mockImplementation(async () => { throw new TypeError("offline"); });
  await assert.rejects(api.list(), { kind: "network" });
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(requestJson("http://mock", { signal: controller.signal }), { kind: "cancelled" });
});

test("serializes create, coalesces queued updates and prevents writes after deletion", async () => {
  const calls = [];
  const run = fresh();
  let create;
  let update;
  const sync = createMaintenanceSync({
    create: async snapshot => { calls.push(["create", snapshot]); await new Promise(resolve => { create = resolve; }); },
    update: async snapshot => { calls.push(["update", snapshot]); await new Promise(resolve => { update = resolve; }); },
    remove: async id => calls.push(["delete", id]),
  }, () => {});
  sync.save(run, "create");
  await flush();
  for (let i = 0; i < 2520; i++) sync.save({ ...run, pureMs: i });
  assert.equal(calls.length, 1);
  create();
  await flush();
  assert.equal(calls[1][1].pureMs, 2519);
  const removal = sync.remove(run.id);
  sync.save({ ...run, pureMs: 2520 });
  update();
  await removal;
  sync.save(run);
  await flush();
  assert.deepEqual(calls.map(call => call[0]), ["create", "update", "delete"]);
});

test("deleting an already missing run succeeds, while other delete failures can be retried", async t => {
  const run = fresh();
  let status = 201;
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response(null, { status }));
  const sync = createMaintenanceSync(createMaintenanceApi("http://mock"), () => {});
  sync.save(run, "create");
  await flush();
  status = 503;
  await assert.rejects(sync.remove(run.id), { kind: "http", status: 503 });
  status = 404;
  await sync.remove(run.id);
  sync.save({ ...run, pureMs: 1 });
  await flush();
  assert.deepEqual(fetch.mock.calls.map(call => call.arguments[1].method), ["POST", "DELETE", "DELETE"]);
});

test("continuing a known server run updates the existing ID", async t => {
  const run = fresh();
  const fetch = t.mock.method(globalThis, "fetch", async () => json({ id: run.id }));
  const sync = createMaintenanceSync(createMaintenanceApi("http://mock"), () => {});
  sync.save(run, "update");
  await flush();
  assert.equal(fetch.mock.calls.length, 1);
  assert.equal(fetch.mock.calls[0].arguments[1].method, "PUT");
});

test("pagehide recovery preserves an archived stop and clears old observations on rewind", t => {
  const data = new Map();
  const before = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value),
  } });
  t.after(() => {
    if (before) Object.defineProperty(globalThis, "localStorage", before);
    else delete globalThis.localStorage;
  });
  const current = advanceMaintenance(fresh(), 110);
  const stored = { current, records: [], savedAt: 110 };
  const ended = finishMaintenanceRun(current, 120, true);
  writeRecovery(checkpointSession({ records: [ended] }, stored, 121));
  const archived = recoverLatest(stored);
  assert.equal(archived.current, undefined);
  assert.deepEqual(archived.records, [JSON.parse(JSON.stringify(ended))]);
  const rewound = rewindMaintenanceRun(current, 130);
  writeRecovery(checkpointSession({ current: rewound, records: [] }, stored, 131));
  assert.deepEqual(recoverLatest(stored).current.observations, []);
});

test("ambiguous write preserves browser recovery and does not overwrite on reconnect", async () => {
  const data = new Map();
  const before = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value),
  } });
  try {
    const run = advanceMaintenance(fresh(), 110);
    const states = [];
    let writes = 0;
    const sync = createMaintenanceSync({
      create: async () => { writes++; throw new TypeError("offline"); },
      update: async () => { writes++; },
      remove: async () => {},
    }, state => states.push(state));
    writeSession({ current: run, records: [], savedAt: 110 });
    sync.save(run, "create");
    await flush();
    const next = advanceMaintenance(run, 120);
    writeRecovery({ savedAt: 120, baseCycle: 1, current: { ...next, observations: next.observations.slice(1) } });
    sync.save(next);
    await flush();
    assert.equal(writes, 1);
    assert.deepEqual(states, ["saving", "pending"]);
    assert.deepEqual(recoverLatest(readSession()).current.observations, next.observations);
  } finally {
    if (before) Object.defineProperty(globalThis, "localStorage", before);
    else delete globalThis.localStorage;
  }
});

test("reference evidence stays separate from the operational grade and pinned to the run version", () => {
  const reference = { version: "test-reference", predicted: "risk", health: 0, evidence: "fixture",
    explanation: {
      lda: { alternative: "caution", baseline: -0.4, total: 0.2, contributions: [{ sensor: "FS1", value: 0.6 }] },
      health: { method: "RF", baseline: 0.5, total: 0, contributions: [{ sensor: "SE", value: -0.5 }] },
    },
  };
  const feed = parseSimulationModelFeed({
    rigId: "HYD-01", version: "uci-label-v0", referenceVersion: reference.version,
    scoreDirection: "higher-is-more-anomalous",
    cycles: [{ sourceCycle: 1, components: { pump: { predicted: "normal", reference,
      rulCycles: 20, rulLowerMinutes: 120, rulLimit: "risk-entry", rulUnit: "virtual-minutes",
      rulValidated: true, continuedOperationAllowed: true } } }],
  });
  const reading = frameForRun(feed, 0, feed.version, reference.version).pump;
  assert.equal(reading.predicted, "normal");
  assert.deepEqual(reading.reference, reference);
  assert.equal(observationHealth(reading), 0);
  assert.equal(reading.rulCycles, 20);
  assert.equal(reading.rulLowerMinutes, 120);
  assert.equal(reading.rulValidated, true);
  assert.deepEqual(frameForRun(feed, 0, feed.version, "old-version").pump, { predicted: "normal" });
});

test("full label feed preserves source mapping and optional fields", () => {
  const payload = { rigId: "HYD-01", version: "uci-label-v0", scoreDirection: "higher-is-more-anomalous",
    cycles: Array.from({ length: 2205 }, (_, index) => ({ sourceCycle: index + 1, components: {
      cooler: { predicted: "normal" }, valve: { predicted: "observe" },
      pump: { predicted: "caution" }, accumulator: { predicted: "risk", evidence: "UCI" },
    } })) };
  const feed = parseSimulationModelFeed(payload);
  assert.equal(feed.frames.size, 2205);
  assert.equal(feed.frames.get(2204).valve.predicted, "observe");
  assert.equal(feed.frames.get(0).cooler.health, undefined);
  assert.throws(() => parseSimulationModelFeed({ ...payload, rigId: "other" }));
  assert.throws(() => parseSimulationModelFeed({ ...payload, cycles: [payload.cycles[0], payload.cycles[0]] }));
  assert.throws(() => parseSimulationModelFeed({ ...payload, cycles: [{ ...payload.cycles[0], sourceCycle: 2206 }] }));
  assert.throws(() => parseSimulationModelFeed({ ...payload, cycles: [{ ...payload.cycles[0], components: { invalid: {} } }] }));
});
