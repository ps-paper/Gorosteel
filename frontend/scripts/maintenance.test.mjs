import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { maintenanceConfig, operatingMinutes, cycleIntervalMs, buildMaintenancePlan, conditionAt, stableConditionCounts, conditionCounts, normalRows, normalLabels, sourceRow, recoveryOptions, supportsDeferredPath } =
  await jiti.import("../src/maintenance-dataset.ts");
const { advanceMaintenance, advanceMaintenanceBatch, completeAutomaticInspection, retryAutomaticInspection, maintenanceDecision, createMaintenanceRun, rankMaintenance, activeMaintenanceAlerts, currentObservation, deferMaintenance, requiresMaintenance,
  requestRepair, verifyRepair, setMaintenancePaused, finishMaintenanceRun, reopenMaintenanceRun, rewindMaintenanceRun } = await jiti.import("../src/maintenance-simulation.ts");
const { parseSimulationModelFeed } = await jiti.import("../src/simulation-model-feed.ts");
const { monitoringRig } = await jiti.import("../src/maintenance-monitoring.ts");
const { restoredSession } = await jiti.import("../src/local-maintenance.ts");
const { alertRigPath } = await jiti.import("../src/alert-rig-path.ts");

const episode = (part, caution, observation, risk) => ({ id: part + ":" + caution, part, caution, observation, risk });
const begin = (episodes, modelVersion) => createMaintenanceRun("test", 576, 1000, modelVersion, episodes);
const advance = (run, lookup) => advanceMaintenance(run, 1000 + run.observations.length * 100, lookup);
const repair = (run, event = activeMaintenanceAlerts(run)[0], lookup) =>
  verifyRepair(requestRepair(run, event.id), 50000 + run.repairs.length, lookup);
const runUntilPause = (run, lookup) => {
  while (run.status === "RUNNING") run = advanceMaintenanceBatch(run, 256, 1000 + run.observations.length * 100, lookup);
  return run;
};

const runUntilAlert = (run, lookup) => advanceMaintenanceBatch(run, 2520, 2000, lookup, true);

const inspect = (run, lookup, selectNormal) => completeAutomaticInspection(run, run.automaticInspection.startedAt + 125, lookup, selectNormal);
const parts = ["cooler", "valve", "pump", "accumulator"];
const defer = (run, alert = run.alerts[0]) => deferMaintenance(run, alert.id, 50000);

test("the shared monitoring snapshot keeps the entire source row and exposes same-cycle recovery", () => {
  assert.equal(monitoringRig(undefined), undefined);
  const started = begin([episode("pump", 30)]);
  assert.equal(monitoringRig(started), undefined);
  const stopped = runUntilAlert(started);
  const before = currentObservation(stopped);
  const stoppedRig = monitoringRig(stopped);
  assert.equal(stoppedRig.localCycle, 30);
  assert.equal(stoppedRig.totalCycles, 2520);
  assert.equal(stoppedRig.sourceCycleId, before.source);
  assert.equal(stoppedRig.values, sourceRow(before.source).values);
  assert.equal(stoppedRig.components.find(part => part.id === "pump").severity, "caution");
  assert.deepEqual(stoppedRig.priority.map(part => part.id), ["pump"]);

  const recovered = repair(stopped);
  const after = currentObservation(recovered);
  const recoveredRig = monitoringRig(recovered);
  assert.equal(recoveredRig.localCycle, stoppedRig.localCycle);
  assert.notEqual(recoveredRig.sourceCycleId, stoppedRig.sourceCycleId);
  assert.equal(recoveredRig.values, sourceRow(after.source).values);
  assert.equal(recoveredRig.components.find(part => part.id === "pump").severity, "normal");
  assert.equal(recovered.observations.at(-1), before);
  for (const [sensor, value] of Object.entries(recoveredRig.values))
    assert.deepEqual(recoveredRig.series[sensor], [value]);
});

test("reload pauses a validated current run and archives incompatible observations", () => {
  const active = advance(begin([]));
  const restored = restoredSession({ current: active, records: [] });
  assert.equal(restored.current.id, active.id);
  assert.equal(restored.current.status, "PAUSED");
  assert.equal(monitoringRig(restored.current).sourceCycleId, active.observations[0].source);
  const invalid = { ...active, observations: [{ ...active.observations[0], source: 2205 }] };
  const archived = restoredSession({ current: invalid, records: [] });
  assert.equal(archived.current, undefined);
  assert.equal(archived.records[0].id, invalid.id);
});

test("a saved stop continues the same samples and a rewind reproduces the start", () => {
  const run = advanceMaintenanceBatch(begin([episode("cooler", 30)]), 12, 2000);
  const stopped = finishMaintenanceRun(run, 3000, true);
  const reopened = reopenMaintenanceRun(stopped, 4000);
  assert.equal(reopened.status, "PAUSED");
  assert.equal(reopened.finishedAt, undefined);
  assert.equal(reopened.observations, run.observations);
  assert.equal(advance(setMaintenancePaused(reopened, false, 4000)).observations.at(-1).source, advance(run).observations.at(-1).source);

  const rewound = rewindMaintenanceRun(stopped, 5000);
  assert.equal(restoredSession({ current: rewound, records: [] }).current.status, "PAUSED");
  assert.equal(rewound.id, run.id);
  assert.equal(rewound.seed, run.seed);
  assert.equal(rewound.episodes, run.episodes);
  assert.equal(rewound.observations.length, 0);
  assert.deepEqual(advanceMaintenanceBatch(setMaintenancePaused(rewound, false, 6000), 12, 6100).observations, run.observations);

  const warning = runUntilAlert(run);
  const pending = reopenMaintenanceRun(finishMaintenanceRun(warning, 5000, true), 6000);
  assert.equal(pending.status, "PAUSED");
  assert.equal(pending.alerts, warning.alerts);
});

test("operator deferral preserves the alert, source row and episode until the same alert escalates", () => {
  const stopped = runUntilAlert(begin([episode("cooler", 30, undefined, 42)]));
  const held = defer(stopped);
  assert.equal(held.status, "RUNNING");
  assert.equal(currentObservation(held), currentObservation(stopped));
  assert.equal(held.cleared.length, 0);
  assert.equal(held.repairs.length, 0);
  assert.equal(held.alerts[0].acknowledged, stopped.alerts[0].acknowledged);
  assert.equal(held.alerts[0].resolvedAt, undefined);
  assert.equal(defer(held), held);
  const risk = advanceMaintenanceBatch(held, 12, 52000);
  assert.equal(risk.observations.length, 42);
  assert.equal(risk.status, "PAUSED");
  assert.equal(risk.riskPaused, true);
  assert.equal(risk.waitingSince, undefined);
  assert.equal(risk.waitingMs, held.waitingMs);
  assert.equal(risk.events.filter(event => event.kind === "replay-pause").length, 1);
  assert.equal(advanceMaintenanceBatch(risk, 10, 53000), risk);
  const resumedFromRisk = setMaintenancePaused(risk, false, 54000);
  assert.equal(resumedFromRisk.status, "RUNNING");
  assert.equal(resumedFromRisk.pureMs, risk.pureMs);
  assert.equal(advance(resumedFromRisk).observations.length, 43);
  assert.equal(risk.alerts.length, 1);
  assert.equal(risk.alerts[0].id, stopped.alerts[0].id);
  assert.equal(risk.alerts[0].level, "risk");
  assert.equal(risk.alerts[0].deferred, false);
  assert.equal(risk.deferrals[0].cautionCycles, 11);
  assert.equal(risk.deferrals[0].riskAt.cycle, 42);
  const target = new URL(alertRigPath(risk, risk.alerts[0]), "http://localhost");
  assert.equal(target.pathname, "/rig/HYD-01/alerts/cooler");
  assert.equal(target.searchParams.get("cycle"), "42");
  assert.equal(target.searchParams.get("sourceCycle"), String(risk.deferrals[0].riskAt.source + 1));
  assert.equal(target.searchParams.get("level"), "risk");
  assert.equal(risk.signal.urgent, true);
  assert.equal(risk.events.filter(event => event.kind === "caution").length, 1);
  assert.equal(defer(risk), risk);
});

test("alert comparison links preserve risk samples when several observations share an event timestamp", () => {
  const alert = { part: "pump", level: "risk", cycle: 2, source: 10, at: 1000 };
  const run = { events: [{ part: "pump", kind: "risk", cycle: 3, at: 1000, source: 18 }], repairs: [], observations: [] };
  const maintenance = new URL(alertRigPath(run, alert), "http://localhost").searchParams;
  assert.equal(maintenance.get("cycle"), "3");
  assert.equal(maintenance.get("sourceCycle"), "19");
});

test("a deferred component and another active alert can both be repaired during replay", () => {
  const stopped = runUntilAlert(begin([episode("cooler", 38), episode("pump", 38)]));
  const held = defer(stopped, stopped.alerts.find(event => event.part === "cooler"));
  assert.equal(held.status, "RUNNING");
  assert.deepEqual(held.alerts.filter(requiresMaintenance).map(event => event.part), ["pump"]);
  const resumed = repair(held, held.alerts.find(event => event.part === "pump"));
  assert.equal(resumed.status, "RUNNING");
  assert.deepEqual(sourceRow(currentObservation(resumed).source).labels, [20, 100, 0, 130, 0]);
  const pending = requestRepair(resumed, resumed.alerts.find(event => event.part === "cooler").id, 51000);
  assert.equal(pending.status, "MAINTENANCE_VERIFYING");
  assert.equal(advanceMaintenanceBatch(pending, 5, 52000), pending);
  const fixed = verifyRepair(pending, 52000);
  assert.deepEqual(sourceRow(currentObservation(fixed).source).labels, [...normalLabels, 0]);
  assert.equal(fixed.deferrals[0].recovery.kind, "manual");
  assert.equal(fixed.status, "RUNNING");
});

test("automatic inspection resolves a held alert; post-inspection deferral stays open at completion", () => {
  const early = runUntilAlert(begin([episode("cooler", 30)]));
  const due = runUntilPause(defer(early));
  const automatic = inspect(due);
  assert.equal(due.observations.length, 1680);
  assert.equal(automatic.deferrals[0].recovery.kind, "automatic");
  assert.equal(automatic.alerts[0].deferred, false);
  assert.equal(automatic.repairs.length, 0);
  const late = runUntilAlert(inspect(runUntilPause(begin([episode("pump", 1800)]))));
  const completed = runUntilPause(defer(late));
  assert.equal(completed.status, "COMPLETED");
  assert.equal(completed.observations.length, 2520);
  assert.equal(completed.deferrals[0].recovery, undefined);
  assert.equal(completed.alerts[0].resolvedAt, undefined);
  assert.equal(sourceRow(currentObservation(completed).source).labels[2], 1);
});

test("A: 12-minute virtual cycles preserve the full 21-day horizon and speed schedule", () => {
  for (const [cycle, day] of [[120, 1], [840, 7], [1680, 14], [2520, 21], [3360, 28]]) {
    assert.equal(operatingMinutes(cycle), day * 24 * 60);
  }
  assert.deepEqual(maintenanceConfig.speeds.map(({ label }) => label), ["기본", "2배속", "3배속"]);
  assert.deepEqual(maintenanceConfig.speeds.map(({ rate }) => Math.round(cycleIntervalMs(rate) * maintenanceConfig.cycles / 1000)), [2520, 84, 42]);
});

test("A: replay clock excludes manual pauses and automatic inspection", () => {
  const started = begin([]);
  const first = advanceMaintenanceBatch(started, 1000, 3000);
  const paused = setMaintenancePaused(first, true, 4000);
  const resumed = setMaintenancePaused(paused, false, 9000);
  const due = advanceMaintenanceBatch(resumed, 1000, 10000);
  assert.equal(due.observations.length, 1680);
  assert.equal(due.pureMs, 4000);
  const inspected = completeAutomaticInspection(due, 10300);
  assert.equal(inspected.automaticInspection.processingMs, 300);
  assert.equal(inspected.pureMs, 4000);
  const finished = advanceMaintenanceBatch(inspected, 1000, 11000);
  assert.equal(finished.pureMs, 4700);
});

test("A/I: inspection and completion stop at exact boundaries inside a batch", () => {
  const due = runUntilPause(begin([]));
  assert.equal(due.observations.length, 1680);
  assert.equal(due.status, "AUTO_INSPECTING");
  assert.equal(due.events.filter(event => event.kind === "regular").length, 1);
  assert.equal(advanceMaintenanceBatch(due, 100, 1), due);
  const resumed = inspect(due);
  assert.equal(resumed.nextInspection, 3360);
  assert.equal(resumed.automaticInspection.checked.length, 4);
  assert.equal(resumed.automaticInspection.restored.length, 0);
  assert.equal(resumed.automaticInspection.processingMs, 125);
  assert.equal(resumed.events.filter(event => event.kind === "regular-complete").length, 1);
  assert.equal(completeAutomaticInspection(resumed, 0), resumed);
  const run = runUntilPause(resumed);
  assert.equal(run.status, "COMPLETED");
  assert.equal(run.observations.length, 2520);
  assert.equal(run.alerts.length, 0);
  assert.deepEqual(run.observations[0], beginAndAdvance([]));
  for (const { source } of run.observations) assert.deepEqual(sourceRow(source).labels, [...normalLabels, 0]);
  assert.equal(new Set(run.observations.map(frame => frame.source)).size, normalRows.length);
});

test("I: scheduled caution after day 14 remains unresolved at day 21", () => {
  const lookup = id => Object.fromEntries(parts.map((part, index) => [part,
    sourceRow(id).labels[index] === normalLabels[index] ? { predicted: "normal" } : validated("caution", 30_000),
  ]));
  const due = runUntilPause(begin([episode("cooler", 1_850)], "fixture"), lookup);
  assert.equal(due.observations.length, 1_680);
  const run = runUntilPause(inspect(due, lookup), lookup);
  assert.equal(run.observations.length, 2_520);
  assert.equal(run.status, "COMPLETED");
  assert.equal(run.nextInspection, 3_360);
  assert.equal(run.alerts[0].scheduled, true);
  assert.equal(run.alerts[0].resolvedAt, undefined);
});

function beginAndAdvance(episodes) {
  return advance(begin(episodes)).observations[0];
}

test("C/E: coincident risk pauses playback after automatic inspection", () => {
  const lookup = source => Object.fromEntries(parts.map((part, index) => {
    const label = sourceRow(source).labels[index];
    return [part, label === normalLabels[index] ? { predicted: "normal" }
      : validated(part === "cooler" && label === 3 ? "risk" : "caution", 40000)];
  }));
  const plan = [episode("cooler", 1600, undefined, 1680), episode("pump", 1600), episode("valve", 1720, 1710)];
  const due = runUntilPause(begin(plan, "fixture"), lookup);
  assert.equal(due.status, "AUTO_INSPECTING");
  assert.equal(due.observations.length, 1680);
  assert.equal(due.signal.urgent, true);
  assert.equal(due.events.filter(event => event.cycle === 1680 && event.kind === "risk").length, 1);
  const repaired = inspect(due, lookup);
  assert.equal(repaired.status, "PAUSED");
  assert.equal(repaired.riskPaused, true);
  assert.deepEqual(repaired.automaticInspection.restored, ["cooler", "pump"]);
  assert.deepEqual(sourceRow(repaired.automaticInspection.before.source).labels, [3,100,1,130,0]);
  assert.deepEqual(sourceRow(currentObservation(repaired).source).labels, [...normalLabels,0]);
  assert.equal(repaired.observations, due.observations);
  assert.ok(repaired.alerts.every(event => event.resolvedAt !== undefined));
  assert.equal(repaired.cleared.length, 2);
  const future = runUntilPause(setMaintenancePaused(repaired, false, 6000), lookup);
  assert.ok(future.alerts.some(alert => alert.part === "valve" && alert.scheduled));
  assert.ok(future.observations.slice(1680).every(frame => sourceRow(frame.source).labels[0] === 100 && sourceRow(frame.source).labels[2] === 0));
});

test("I: failed model or missing normal row blocks advancement and can be retried", () => {
  const lookup = () => Object.fromEntries(parts.map(part => [part, { predicted: "normal" }]));
  const due = runUntilPause(begin([], "fixture"), lookup);
  for (const failed of [inspect(due, () => undefined), inspect(due, lookup, () => undefined)]) {
    assert.equal(failed.status, "INSPECTION_FAILED");
    assert.equal(failed.automaticInspection.after, undefined);
    assert.equal(currentObservation(failed), due.automaticInspection.before);
    assert.equal(failed.nextInspection, 1680);
    assert.equal(advanceMaintenanceBatch(failed, 80, 1), failed);
    assert.ok(failed.issue);
    const retried = retryAutomaticInspection(failed, failed.automaticInspection.startedAt + 500);
    assert.equal(inspect(retried, lookup).status, "RUNNING");
  }
});

test("B/G: accelerated batches surface new alerts and continue through existing ones", () => {
  const run = runUntilAlert(begin([episode("cooler", 30, undefined, 42)]));
  assert.equal(run.status, "RUNNING");
  assert.deepEqual(run.alerts.map(({ part, level, cycle }) => ({ part, level, cycle })), [{ part: "cooler", level: "caution", cycle: 30 }]);
  assert.deepEqual(run.signal, { cycle: 30, urgent: false });
  const progressed = advanceMaintenanceBatch(run, 5, 9000, undefined, true);
  assert.equal(currentObservation(progressed).cycle, 35);
  assert.equal(progressed.status, "RUNNING");
  const escalated = advanceMaintenanceBatch(progressed, 60, 9100, undefined, true);
  assert.equal(currentObservation(escalated).cycle, 42);
  assert.deepEqual(escalated.signal, { cycle: 42, urgent: true });
  assert.equal(advance(run).observations.at(-1).cycle, 31);
  assert.equal(setMaintenancePaused(run, false, 9000), run);
  const verifying = requestRepair(run, run.alerts[0].id);
  assert.equal(verifying.status, "MAINTENANCE_VERIFYING");
  assert.equal(advance(verifying), verifying);
  const resumed = verifyRepair(verifying, 9000);
  assert.equal(resumed.status, "RUNNING");
  assert.equal(currentObservation(resumed).cycle, 30);
  assert.deepEqual(sourceRow(currentObservation(resumed).source).labels, [...normalLabels, 0]);
  assert.equal(advance(resumed).observations.at(-1).cycle, 31);
  const done = runUntilPause(inspect(runUntilPause(resumed)));
  assert.equal(done.status, "COMPLETED");
  assert.equal(done.alerts.length, 1);
  assert.equal(sourceRow(done.observations[29].source).labels[0], 20);
});

test("C/F: simultaneous faults are atomic, share one sound signal, and each repair preserves the other component", () => {
  const run = runUntilAlert(begin([episode("pump", 38), episode("cooler", 38)]));
  assert.equal(run.observations.length, 38);
  assert.equal(run.alerts.length, 2);
  assert.equal(run.events.filter(event => event.cycle === 38 && event.kind === "pause").length, 0);
  assert.deepEqual(run.signal, { cycle: 38, urgent: false });
  const priority = rankMaintenance(run);
  assert.deepEqual(priority.map(item => item.rank), [1, 2]);
  assert.equal(priority[0].event.part, "pump");
  assert.match(priority[0].comparison, /임시 경제적 중요도/);
  assert.deepEqual(recoveryOptions([20, 100, 1, 130]).map(edge => edge.part), ["cooler", "pump"]);
  const one = repair(run, run.alerts.find(item => item.part === "cooler"));
  assert.equal(one.status, "RUNNING");
  assert.equal(activeMaintenanceAlerts(one).length, 1);
  assert.equal(rankMaintenance(one)[0].comparison, undefined);
  assert.equal(one.repairs[0].rank, 2);
  assert.deepEqual(sourceRow(currentObservation(one).source).labels, [100, 100, 1, 130, 0]);
  assert.deepEqual(one.observations, run.observations);
  assert.equal(advance(one).observations.at(-1).cycle, 39);
  const manual = setMaintenancePaused(one, true, 9000);
  const both = repair(manual);
  assert.equal(both.status, "PAUSED");
  assert.deepEqual(sourceRow(currentObservation(both).source).labels, [...normalLabels, 0]);
  assert.equal(setMaintenancePaused(both, false, 9999).status, "RUNNING");
});

const validated = (predicted, rulLowerMinutes) => ({ predicted, rulLowerMinutes, rulUnit: "virtual-minutes", rulLimit: "risk-entry",
  rulValidated: true, continuedOperationAllowed: true });

test("D/E/F/G: caution reevaluates, insufficient margins and risk require inspection, unvalidated RUL is ignored", () => {
  let reading = validated("caution", 25000);
  const lookup = () => ({ cooler: reading });
  const initial = advanceMaintenanceBatch(begin([], "fixture"), 21, 1000, lookup);
  assert.equal(initial.status, "RUNNING");
  assert.equal(initial.alerts[0].scheduled, true);
  assert.equal(initial.events.filter(event => event.kind === "caution").length, 1);
  assert.equal(maintenanceDecision(validated("caution", 240), 120, "caution").scheduled, false);
  assert.equal(maintenanceDecision({ rulCycles: 77777 }, 120, "caution").scheduled, false);
  assert.equal(maintenanceDecision({ ...validated("caution", 50000), rulUnit: undefined }, 120, "caution").scheduled, false);
  reading = validated("caution", 20000);
  const short = advanceMaintenanceBatch(initial, 1, 1100, lookup);
  assert.equal(short.status, "RUNNING");
  assert.equal(short.observations.length, 22);
  assert.equal(short.alerts[0].id, initial.alerts[0].id);
  assert.equal(short.alerts[0].scheduled, false);
  reading = validated("risk", 25000);
  const risk = advanceMaintenanceBatch(initial, 21, 1100, lookup);
  assert.equal(risk.signal.urgent, true);
  assert.equal(risk.alerts[0].level, "risk");
});

test("상세 근거가 안전 여유를 바꾸고 정기점검 연계는 즉시점검보다 뒤에 배치된다", () => {
  const source = { ...validated("caution", 109), health: 0.6247 };
  const decision = maintenanceDecision(source, 36, "caution", "valve");
  assert.equal(decision.safetyMarginMinutes, 60);
  assert.equal(decision.margin, 13);
  assert.equal(decision.scheduled, true);
  assert.match(decision.safetyMarginReason, /P-F 중간값 .+ 이상/);
  const lower = maintenanceDecision({ ...source, health: 0.4 }, 36, "caution", "valve");
  assert.equal(lower.safetyMarginMinutes, 120);
  assert.equal(lower.scheduled, false);
  assert.equal(maintenanceDecision({ ...source, health: 0.13 }, 12, "caution", "valve").scheduled, false);
  assert.equal(maintenanceDecision({ ...source, health: undefined }, 12, "caution", "valve").safetyMarginMinutes, 120);
  const run = advance({ ...begin([], "fixture"), nextInspection: 4 }, () => ({
    valve: source, pump: validated("caution", 36),
  }));
  assert.deepEqual(rankMaintenance(run).map(({ event }) => [event.part, event.scheduled]),
    [["pump", false], ["valve", true]]);
  assert.ok(run.events.some(event => event.kind === "scheduled" && /확인 구간 1회/.test(event.message)));
});

test("C: pump recovery preserves the cooler and revalidates deferred operation", () => {
  const labels = { cooler: 0, pump: 2 };
  const lookup = id => Object.fromEntries(Object.entries(labels).map(([part, i]) => [
    part, sourceRow(id).labels[i] === normalLabels[i] ? { predicted: "normal" }
      : validated("caution", part === "cooler" ? 30000 : 1000),
  ]));
  const run = runUntilAlert(begin([episode("cooler", 35), episode("pump", 35)], "fixture"), lookup);
  const fixed = repair(run, run.alerts.find(alert => alert.part === "pump"), lookup);
  assert.equal(fixed.status, "RUNNING");
  assert.deepEqual(sourceRow(currentObservation(fixed).source).labels, [20, 100, 0, 130, 0]);
  assert.equal(activeMaintenanceAlerts(fixed)[0].scheduled, true);
});

test("H: priority uses urgency, then validated deadline, then configured economic importance", () => {
  const run = begin([], "fixture");
  const lookup = (cooler, pump) => () => ({ cooler, pump });
  assert.equal(rankMaintenance(advance(run, lookup(validated("risk", 5000), validated("caution", 2))))[0].event.part, "cooler");
  assert.equal(rankMaintenance(advance(run, lookup(validated("caution", 2), validated("caution", 5000))))[0].event.part, "cooler");
  assert.equal(rankMaintenance(advance(run, lookup(validated("caution", 2), validated("caution", 2))))[0].event.part, "pump");
  const original = maintenanceConfig.economicImportance.cooler;
  try {
    maintenanceConfig.economicImportance.cooler = 5;
    const first = rankMaintenance(advance(run, lookup(validated("caution", 2), validated("caution", 2))))[0];
    assert.equal(first.event.part, "cooler");
    assert.ok(first.reasons.some(reason => reason.includes("5")));
  } finally {
    maintenanceConfig.economicImportance.cooler = original;
  }
  const feed = parseSimulationModelFeed({ rigId: "HYD-01", version: "model", scoreDirection: "higher-is-more-anomalous",
    cycles: [{ sourceCycle: 1, components: { valve: { ...validated("caution", 0), rulCycles: 0 } } }] });
  assert.equal(feed.frames.get(0).valve.rulCycles, 0);
  assert.equal(feed.frames.get(0).valve.rulLowerMinutes, 0);
});

test("with the model, a direct risk pauses replay and failed repair cannot manufacture a normal diagnosis", () => {
  const run = advance(begin([], "fixture"), () => ({ cooler: { predicted: "risk" }, pump: { predicted: "caution" } }));
  assert.equal(run.status, "PAUSED");
  assert.equal(run.signal.urgent, true);
  assert.equal(rankMaintenance(run)[0].event.part, "cooler");
  const caution = run.alerts.find(item => item.part === "pump");
  const missing = repair(run, caution, () => undefined);
  assert.equal(missing.repairs.at(-1).result, "unverified");
  assert.equal(missing.status, "MAINTENANCE_REQUIRED");
  const escalated = repair(missing, caution, () => ({ pump: { predicted: "risk" } }));
  assert.equal(escalated.alerts.find(item => item.id === caution.id).level, "risk");
  assert.equal(escalated.alerts.length, 2);
  const verified = repair(escalated, caution, () => ({ pump: { predicted: "normal", health: 0 } }));
  assert.equal(verified.repairs.at(-1).result, "confirmed");
  assert.equal(verified.status, "PAUSED");
  assert.equal(currentObservation(verified).models.pump.health, 0);
});

test("H: terminal and replacement runs do not expose stale active alerts", () => {
  const run = runUntilAlert(begin([episode("cooler", 27), episode("pump", 27)]));
  const stopped = finishMaintenanceRun(run, 9999, true);
  assert.equal(stopped.status, "STOPPED");
  assert.equal(stopped.alerts.length, 2);
  assert.deepEqual(activeMaintenanceAlerts(stopped), []);
  assert.deepEqual(activeMaintenanceAlerts(undefined), []);
  assert.deepEqual(activeMaintenanceAlerts(createMaintenanceRun("next", 432, 9000, undefined, [])), []);
});

test("A/B: 450 seeds use stable, recoverable stages with one episode per selected component", () => {
  assert.equal(Object.keys(stableConditionCounts).length, 144);
  assert.equal(Object.values(stableConditionCounts).reduce((sum, n) => sum + n, 0), 1449);
  assert.equal(Object.values(conditionCounts).reduce((sum, pair) => sum + pair[1], 0), 756);
  assert.equal(normalRows.length, 10);
  const counts = [0, 0, 0, 0, 0];
  const parts = { cooler: 0, valve: 0, pump: 0, accumulator: 0 };
  const days = new Set();
  let simultaneous = 0, onlyBefore = 0, onlyAfter = 0;
  for (let seed = 0; seed < 450; seed++) {
    const plan = buildMaintenancePlan(seed);
    assert.equal(supportsDeferredPath(plan, 1, []), true);
    assert.ok(plan.length >= 1 && plan.length <= 4);
    assert.equal(new Set(plan.map(event => event.part)).size, plan.length);
    counts[plan.length]++;
    simultaneous += Number(new Set(plan.map(event => event.caution)).size !== plan.length);
    onlyBefore += Number(plan.every(event => event.caution < 1680));
    onlyAfter += Number(plan.every(event => event.caution > 1680));
    for (const event of plan) {
      assert.ok(event.caution <= maintenanceConfig.cycles);
      parts[event.part]++;
      days.add(Math.ceil(event.caution / 120));
    }
    for (const cycle of [1, ...plan.flatMap(event => [event.observation, event.caution, event.risk].filter(Boolean))]) {
      for (let mask = 0; mask < 1 << plan.length; mask++) {
        const cleared = plan.filter((_, i) => mask & (1 << i)).map(event => event.id);
        assert.ok(stableConditionCounts[conditionAt(plan, cycle, cleared).join("/")]);
      }
    }
  }
  assert.equal(counts[0], 0);
  assert.ok(counts.slice(1).every(Boolean));
  assert.equal(days.size, 21);
  assert.ok(simultaneous && onlyBefore && onlyAfter);
  assert.deepEqual(buildMaintenancePlan(42), buildMaintenancePlan(42));
  console.info({ counts, parts, simultaneous, onlyBefore, onlyAfter });
});
