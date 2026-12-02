import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
const jiti = createJiti(import.meta.url);
const { actionableIncidents, recoveryRows, startRecovery, scenarioOptions, buildScenario, createScenarioRun, advanceScenario, inspectionAction, evaluateScenario } =
  await jiti.import("../src/reconstructed-simulation.ts");
const { detailSpecs } = await jiti.import("../src/component-detail.ts");
const { parseSimulationModelFeed } = await jiti.import("../src/simulation-model-feed.ts");
const { readSimulationHistory, saveSimulationHistory } = await jiti.import("../src/simulation-history.ts");
const { replayCycles } = await jiti.import("../src/uci-mapping.ts");
const { createUciRun, seekUci } = await jiti.import("../src/rig-playback.ts");
const { visibleEvents } = await jiti.import("../src/simulation.ts");

test("scenario samples reproduce original rows and keep order within each condition", () => {
  for (const [id, count] of Object.entries({ cooler: 30, valve: 40, pump: 30, accumulator: 49,
    simultaneous: 30, coolerFirst: 50, pumpFirst: 50, normal: 10 })) {
    const scenario = buildScenario(id);
    assert.equal(scenario.rows.length, count);
    assert.equal(new Set(scenario.rows).size, count);
    for (const row of scenario.rows) {
      assert.equal(row, replayCycles[row.id]);
      assert.equal(row.labels[4], 0);
    }
    for (const group of scenario.groups) assert.deepEqual(group.rows, [...group.rows].sort((a,b) => a.id-b.id));
  }
  const targets = scenarioOptions("valve");
  const target = targets.find(row => row.labels[1] === 80);
  const scenario = buildScenario("valve", target.id);
  assert.ok(scenario.rows.includes(target));
  assert.ok(scenario.rows.every(row => row.labels[1] >= 80));
  assert.equal(buildScenario("valve", -1).rows.length, 0);
  assert.equal(buildScenario("valve", undefined, []).rows.length, 0);
});

test("single-mode alert pauses before the next observation; compound stays in monitoring", () => {
  for (const scenario of ["pump", "simultaneous"]) {
    let run = { ...createScenarioRun(buildScenario(scenario), scenario), status: "running" };
    for (let i = 0; i < 10; i++) run = advanceScenario(run, {
      pump: { predicted: i === 9 ? "caution" : "normal" },
    });
    assert.equal(run.status, scenario === "pump" ? "paused" : "running");
    assert.equal(run.incidents[0].earlyCycle, 10);
    if (scenario === "pump") assert.equal(advanceScenario(run), run);
  }
});

test("a lower-ranked inspection requires a reason and a failed repair retains its incident", () => {
  let run = { ...createScenarioRun(buildScenario("simultaneous"), "priority"), status: "running" };
  const risk = { predicted: "risk", score: 2, threshold: 1, health: .1 };
  for (let i = 0; i < 21; i++) run = advanceScenario(run, i === 20 ? { cooler: risk, pump: risk } : {});
  const { id } = run.incidents[1];
  run = inspectionAction(run, id, "schedule");
  assert.equal(inspectionAction(run, id, "start", { assignedTo: "QA" }), run);
  run = completeInspection(run, id, "pump", "ready", "가용 인력");
  assert.equal(run.incidents[1].orderReason, "가용 인력");
  run = startRecovery(run, [id]);
  while (run.status === "running") run = advanceScenario(run, { cooler: risk, pump: risk });
  assert.equal(run.incidents.length, 2);
  assert.equal(run.incidents[1].recovery, "additional");
  assert.equal(run.incidents[1].resolved, undefined);
});

test("model-free scenario stops once at the first caution Cycle with the option enabled", () => {
  let run = { ...createScenarioRun(buildScenario("pump"), "demo"), status: "running" };
  while (run.status === "running") run = advanceScenario(run);
  assert.equal(run.status, "paused");
  assert.equal(run.frames.length, 11);
  assert.equal(run.incidents.length, 1);
  assert.equal(run.incidents[0].origin, "scenario-caution");
  assert.equal(evaluateScenario(run, "pump").firstEarly, undefined);
  run = { ...run, status: "running" };
  while (run.status === "running") run = advanceScenario(run);
  assert.equal(run.frames.length, 30);
  assert.equal(run.incidents.length, 1);
});

test("original monitoring and model-free replay without auto-stop do not generate alerts", () => {
  const raw = seekUci(createUciRun("HYD-01"), 2205);
  assert.equal(raw.alert, undefined);
  assert.ok(visibleEvents(raw).every(event => !["warning", "risk"].includes(event.kind)));
  const initial = createScenarioRun(buildScenario("pump"), "run-1");
  let run = { ...initial, control: { ...initial.control, pauseEarly: false }, status: "running" };
  while (run.status === "running") run = advanceScenario(run);
  assert.equal(run.frames.length, 30);
  assert.deepEqual(run.incidents, []);
  assert.equal(evaluateScenario(run, "pump").lead, undefined);
  assert.equal(evaluateScenario(run, "pump").riskCycle, 21);
  let normal = { ...createScenarioRun(buildScenario("normal"), "normal"), status: "running" };
  while (normal.status === "running") normal = advanceScenario(normal, { cooler: { predicted: "risk" } });
  const evaluation = evaluateScenario(normal, "cooler");
  assert.equal(evaluation.riskCycle, 0);
  assert.equal(evaluation.lead, undefined);
  assert.equal(evaluation.falseAlerts, 1);
  assert.equal(evaluation.misdiagnoses, 10);
});

test("sensor-only model output raises one incident, escalates and keeps inspection independent", () => {
  let run = { ...createScenarioRun(buildScenario("pump"), "run-2"), status: "running", control: undefined };
  for (let cycle = 1; cycle <= 21; cycle++) {
    run = advanceScenario(run, { pump: { score: 2, threshold: 1, health: 1-cycle/30,
      predicted: cycle >= 21 ? "risk" : "normal" } });
  }
  assert.equal(run.incidents.length, 1);
  assert.equal(run.incidents[0].earlyCycle, 10);
  assert.equal(run.incidents[0].riskCycle, 21);
  assert.equal(run.incidents[0].riskSource, run.frames[20].row.id + 1);
  assert.equal(evaluateScenario(run, "pump").lead, 11);
  const id = run.incidents[0].id;
  assert.equal(inspectionAction(run, id, "complete"), run);
  run = completeInspection(run, id, "pump", "deferred");
  assert.equal(run.status, "paused");
  run = { ...run, status: "running" };
  assert.equal(run.incidents[0].inspection, "complete");
  assert.equal(run.incidents[0].resolved, undefined);
  const paused = { ...run, status: "paused" };
  assert.equal(advanceScenario(paused), paused);
  for (let i=0;i<5;i++) run = advanceScenario(run, { pump: { score: 0, threshold: 1, health: 1, predicted: "normal" } });
  assert.equal(run.incidents[0].resolved, 26);
  assert.equal(run.incidents[0].inspection, "complete");
});

test("alarm decisions are invariant to evaluation labels and never run after completion", () => {
  const scenario = buildScenario("normal");
  const alternate = { ...scenario, rows: scenario.rows.map(row => ({ ...row, labels: [3, 73, 2, 90, 0] })) };
  let original = { ...createScenarioRun(scenario, "comparison"), status: "running" };
  let relabeled = { ...createScenarioRun(alternate, "comparison"), status: "running" };
  for (let i = 0; i < scenario.rows.length; i++) {
    const input = { valve: { predicted: i === 3 ? "risk" : "normal", score: 0.5, threshold: 1 } };
    original = advanceScenario(original, input, false, i);
    relabeled = advanceScenario(relabeled, input, false, i);
  }
  assert.deepEqual(original.incidents, relabeled.incidents);
  assert.equal(original.status, "ended");
  assert.equal(advanceScenario(original, { pump: { predicted: "risk" } }), original);
});

function completeInspection(run, id, component, outcome, orderReason) {
  for (const [action, details] of [
    ["ack"], ["schedule"], ["start", { assignedTo: "검증 담당자", orderReason }],
    ["checklist", { checks: detailSpecs[component].checks }],
    ["check"], ["result", { result: "검증용 기록", outcome }], ["complete"],
  ]) run = inspectionAction(run, id, action, details);
  return run;
}

test("compound repair uses exact source conditions, rechecks every component and reranks", () => {
  let run = { ...createScenarioRun(buildScenario("simultaneous"), "compound"), status: "running" };
  const risk = { predicted: "risk", score: 2, threshold: 1, health: .1, normalizedScore: .9 };
  const normal = { predicted: "normal", score: 0, threshold: 1, health: 1, normalizedScore: .1 };
  for (let i = 0; i < 21; i++) {
    run = advanceScenario(run, i === 20 ? { cooler: risk, pump: risk } : {});
  }
  assert.equal(run.status, "running");
  assert.deepEqual(actionableIncidents(run.incidents).map(item => item.component), ["cooler", "pump"]);
  const [cooler, pump] = run.incidents;
  run = completeInspection(run, cooler.id, "cooler", "ready");
  const waiting = run;
  assert.equal(advanceScenario(run, {}, true), waiting);
  assert.equal(waiting.incidents[0].resolved, undefined);
  const partial = recoveryRows(run, [cooler.id]);
  assert.ok(partial.length >= 5);
  assert.ok(partial.every(row => row === replayCycles[row.id] && row.labels.join("/") === "100/100/2/130/0"));
  run = startRecovery(run, [cooler.id]);
  while (run.status === "running") run = advanceScenario(run, { cooler: normal, pump: risk, valve: normal, accumulator: normal });
  assert.equal(run.incidents[0].recovery, "confirmed");
  assert.deepEqual(actionableIncidents(run.incidents).map(item => item.component), ["pump"]);
  assert.deepEqual(Object.keys(run.frames.at(-1).models).sort(), ["accumulator", "cooler", "pump", "valve"]);
  run = completeInspection(run, pump.id, "pump", "ready");
  assert.ok(recoveryRows(run, [pump.id]).every(row => row.labels.join("/") === "100/100/0/130/0"));
  run = startRecovery(run, [pump.id]);
  while (run.status === "running") run = advanceScenario(run);
  assert.equal(run.incidents[1].recovery, "unverified");
  assert.equal(run.incidents[1].resolved, undefined);
});

test("model artifact rejects duplicate and out-of-range records and keeps missing fields missing", () => {
  const base = { rigId: "HYD-01", version: "unit", scoreDirection: "higher-is-more-anomalous" };
  const row = { sourceCycle: 2205, components: { pump: { score: 0, health: null } } };
  const feed = parseSimulationModelFeed({ ...base, cycles: [row] });
  assert.deepEqual(feed.frames.get(2204), { pump: { score: 0 } });
  assert.throws(() => parseSimulationModelFeed({ ...base, cycles: [row, row] }));
  assert.throws(() => parseSimulationModelFeed({ ...base, cycles: [{ ...row, sourceCycle: 0 }] }));
});

test("model artifact preserves observation and validated virtual-time RUL metadata", () => {
  const base = { rigId: "HYD-01", version: "unit", scoreDirection: "higher-is-more-anomalous" };
  const pump = {
    predicted: "observe", rulCycles: 25, rulLowerMinutes: 120, rulUnit: "virtual-minutes",
    rulLimit: "risk-entry", rulValidated: true, continuedOperationAllowed: true, safetyStop: false,
  };
  const payload = { ...base, cycles: [{ sourceCycle: 1, components: { pump } }] };
  assert.deepEqual(parseSimulationModelFeed(payload).frames.get(0), { pump });
  assert.throws(() => parseSimulationModelFeed({
    ...base, cycles: [{ sourceCycle: 1, components: { pump: { ...pump, rulLowerMinutes: -1 } } }],
  }), /Invalid model field rulLowerMinutes/);
});

test("browser snapshot restores observed rows and pauses the active run without duplicating events", () => {
  let value;
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: () => value, setItem: (_, data) => { value = data; },
  } });
  try {
    const initial = { ...createScenarioRun(buildScenario("simultaneous"), "restore"), status: "running" };
    const running = advanceScenario(initial, { pump: { predicted: "risk" } });
    saveSimulationHistory({ simulationRun: running, archivedRuns: {} });
    const { simulationRun } = readSimulationHistory();
    assert.equal(simulationRun.status, "paused");
    assert.equal(simulationRun.frames[0].row, running.frames[0].row);
    assert.deepEqual(simulationRun.incidents, JSON.parse(JSON.stringify(running.incidents)));
    assert.equal(advanceScenario(simulationRun), simulationRun);
  } finally {
    if (previous) Object.defineProperty(globalThis, "localStorage", previous);
    else delete globalThis.localStorage;
  }
});
