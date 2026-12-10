import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { maintenanceConfig, operatingMinutes, cycleIntervalMs, buildMaintenancePlan, conditionAt, stableConditionCounts, conditionCounts, normalRows, normalLabels, sourceRow, recoveryOptions, supportsDeferredPath } =
  await jiti.import("../src/maintenance-dataset.ts");
const { advanceMaintenance, advanceMaintenanceBatch, completeAutomaticInspection, retryAutomaticInspection, maintenanceDecision, createMaintenanceRun, rankMaintenance, activeMaintenanceAlerts, currentObservation, deferMaintenance, requiresMaintenance,
  requestRepair, verifyRepair, setMaintenancePaused, finishMaintenanceRun, reopenMaintenanceRun, rewindMaintenanceRun, historyRul } = await jiti.import("../src/maintenance-simulation.ts");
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

const runUntilAlert = (run, lookup) => advanceMaintenanceBatch(run, 90, 2000, lookup, true);

const inspect = (run, lookup, selectNormal) => completeAutomaticInspection(run, run.automaticInspection.startedAt + 125, lookup, selectNormal);
// One virtual Cycle is one day (decision D13): regular inspections fall on days 14, 28, ..., 84 of the 90-day run.
const untilAlertThroughInspections = (run, lookup) => {
  for (;;) {
    run = runUntilAlert(run, lookup);
    if (run.status !== "AUTO_INSPECTING" || run.alerts.some(alert => alert.cycle === run.observations.length)) return run;
    run = inspect(run, lookup);
  }
};
const runToEnd = (run, lookup) => {
  for (;;) {
    run = runUntilPause(run, lookup);
    if (run.status !== "AUTO_INSPECTING") return run;
    run = inspect(run, lookup);
  }
};
const parts = ["cooler", "valve", "pump", "accumulator"];
const defer = (run, alert = run.alerts[0]) => deferMaintenance(run, alert.id, 50000);

test("the shared monitoring snapshot keeps the entire source row and exposes same-cycle recovery", () => {
  assert.equal(monitoringRig(undefined), undefined);
  const started = begin([episode("pump", 10)]);
  assert.equal(monitoringRig(started), undefined);
  const stopped = runUntilAlert(started);
  const before = currentObservation(stopped);
  const stoppedRig = monitoringRig(stopped);
  assert.equal(stoppedRig.localCycle, 10);
  assert.equal(stoppedRig.totalCycles, 90);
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
  const run = advanceMaintenanceBatch(begin([episode("cooler", 10)]), 5, 2000);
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
  assert.deepEqual(advanceMaintenanceBatch(setMaintenancePaused(rewound, false, 6000), 5, 6100).observations, run.observations);

  const warning = runUntilAlert(run);
  const pending = reopenMaintenanceRun(finishMaintenanceRun(warning, 5000, true), 6000);
  assert.equal(pending.status, "PAUSED");
  assert.equal(pending.alerts, warning.alerts);
});

test("operator deferral preserves the alert, source row and episode until the same alert escalates", () => {
  const stopped = runUntilAlert(begin([episode("cooler", 5, undefined, 12)]));
  const held = defer(stopped);
  assert.equal(held.status, "RUNNING");
  assert.equal(currentObservation(held), currentObservation(stopped));
  assert.equal(held.cleared.length, 0);
  assert.equal(held.repairs.length, 0);
  assert.equal(held.alerts[0].acknowledged, stopped.alerts[0].acknowledged);
  assert.equal(held.alerts[0].resolvedAt, undefined);
  assert.equal(defer(held), held);
  const risk = advanceMaintenanceBatch(held, 12, 52000);
  assert.equal(risk.observations.length, 12);
  assert.equal(risk.status, "PAUSED");
  assert.equal(risk.riskPaused, true);
  assert.equal(risk.waitingSince, undefined);
  assert.equal(risk.waitingMs, held.waitingMs);
  assert.equal(risk.events.filter(event => event.kind === "replay-pause").length, 1);
  assert.equal(advanceMaintenanceBatch(risk, 10, 53000), risk);
  const resumedFromRisk = setMaintenancePaused(risk, false, 54000);
  assert.equal(resumedFromRisk.status, "RUNNING");
  assert.equal(resumedFromRisk.pureMs, risk.pureMs);
  assert.equal(advance(resumedFromRisk).observations.length, 13);
  assert.equal(risk.alerts.length, 1);
  assert.equal(risk.alerts[0].id, stopped.alerts[0].id);
  assert.equal(risk.alerts[0].level, "risk");
  assert.equal(risk.alerts[0].deferred, false);
  assert.equal(risk.deferrals[0].cautionCycles, 6);
  assert.equal(risk.deferrals[0].riskAt.cycle, 12);
  const target = new URL(alertRigPath(risk, risk.alerts[0]), "http://localhost");
  assert.equal(target.pathname, "/rig/HYD-01/alerts/cooler");
  assert.equal(target.searchParams.get("cycle"), "12");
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
  const stopped = runUntilAlert(begin([episode("cooler", 8), episode("pump", 8)]));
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
  const early = runUntilAlert(begin([episode("cooler", 5)]));
  const due = runUntilPause(defer(early));
  const automatic = inspect(due);
  assert.equal(due.observations.length, 14);
  assert.equal(automatic.deferrals[0].recovery.kind, "automatic");
  assert.equal(automatic.alerts[0].deferred, false);
  assert.equal(automatic.repairs.length, 0);
  const late = untilAlertThroughInspections(begin([episode("pump", 86)]));
  assert.equal(late.observations.length, 86);
  const completed = runUntilPause(defer(late));
  assert.equal(completed.status, "COMPLETED");
  assert.equal(completed.observations.length, 90);
  assert.equal(completed.deferrals[0].recovery, undefined);
  assert.equal(completed.alerts[0].resolvedAt, undefined);
  assert.equal(sourceRow(currentObservation(completed).source).labels[2], 1);
});

test("A: one virtual day per Cycle keeps the 90-day horizon, 14-day inspection and speed schedule", () => {
  for (const day of [1, 7, 14, 90]) assert.equal(operatingMinutes(day), day * 24 * 60);
  assert.equal(maintenanceConfig.cycles, 90);
  assert.equal(maintenanceConfig.inspectionInterval, 14);
  assert.equal(maintenanceConfig.defaultPlaybackRate, 4);
  assert.deepEqual(maintenanceConfig.speeds.map(({ label }) => label), ["X1", "X2", "X3", "X4"]);
  assert.deepEqual(maintenanceConfig.speeds.map(({ rate }) => Math.round(cycleIntervalMs(rate) * maintenanceConfig.cycles / 1000)), [90, 45, 30, 23]);
});

test("A: replay clock excludes manual pauses and automatic inspection", () => {
  const started = begin([]);
  const first = advanceMaintenanceBatch(started, 10, 3000);
  const paused = setMaintenancePaused(first, true, 4000);
  const resumed = setMaintenancePaused(paused, false, 9000);
  const due = advanceMaintenanceBatch(resumed, 1000, 10000);
  assert.equal(due.observations.length, 14);
  assert.equal(due.pureMs, 4000);
  const inspected = completeAutomaticInspection(due, 10300);
  assert.equal(inspected.automaticInspection.processingMs, 300);
  assert.equal(inspected.pureMs, 4000);
  const finished = advanceMaintenanceBatch(inspected, 1000, 11000);
  assert.equal(finished.pureMs, 4700);
});

test("A/I: inspection and completion stop at exact boundaries inside a batch", () => {
  const due = runUntilPause(begin([]));
  assert.equal(due.observations.length, 14);
  assert.equal(due.status, "AUTO_INSPECTING");
  assert.equal(due.events.filter(event => event.kind === "regular").length, 1);
  assert.equal(advanceMaintenanceBatch(due, 100, 1), due);
  const resumed = inspect(due);
  assert.equal(resumed.nextInspection, 28);
  assert.equal(resumed.automaticInspection.checked.length, 4);
  assert.equal(resumed.automaticInspection.restored.length, 0);
  assert.equal(resumed.automaticInspection.processingMs, 125);
  assert.equal(resumed.events.filter(event => event.kind === "regular-complete").length, 1);
  assert.equal(completeAutomaticInspection(resumed, 0), resumed);
  const run = runToEnd(resumed);
  assert.equal(run.status, "COMPLETED");
  assert.equal(run.observations.length, 90);
  assert.equal(run.events.filter(event => event.kind === "regular").length, 6);
  assert.equal(run.alerts.length, 0);
  assert.deepEqual(run.observations[0], beginAndAdvance([]));
  for (const { source } of run.observations) assert.deepEqual(sourceRow(source).labels, [...normalLabels, 0]);
  assert.ok(new Set(run.observations.map(frame => frame.source)).size <= normalRows.length);
});

test("I: scheduled caution after the last inspection (day 84) remains unresolved at day 90", () => {
  const lookup = id => Object.fromEntries(parts.map((part, index) => [part,
    sourceRow(id).labels[index] === normalLabels[index] ? { predicted: "normal" } : validated("caution", 30_000),
  ]));
  const due = runUntilPause(begin([episode("cooler", 86)], "fixture"), lookup);
  assert.equal(due.observations.length, 14);
  const run = runToEnd(inspect(due, lookup), lookup);
  assert.equal(run.observations.length, 90);
  assert.equal(run.status, "COMPLETED");
  assert.equal(run.nextInspection, 98);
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
  const plan = [episode("cooler", 10, undefined, 14), episode("pump", 10), episode("valve", 16, 15)];
  const due = runUntilPause(begin(plan, "fixture"), lookup);
  assert.equal(due.status, "AUTO_INSPECTING");
  assert.equal(due.observations.length, 14);
  assert.equal(due.signal.urgent, true);
  assert.equal(due.events.filter(event => event.cycle === 14 && event.kind === "risk").length, 1);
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
  assert.ok(future.observations.slice(14).every(frame => sourceRow(frame.source).labels[0] === 100 && sourceRow(frame.source).labels[2] === 0));
});

test("I: failed model or missing normal row blocks advancement and can be retried", () => {
  const lookup = () => Object.fromEntries(parts.map(part => [part, { predicted: "normal" }]));
  const due = runUntilPause(begin([], "fixture"), lookup);
  for (const failed of [inspect(due, () => undefined), inspect(due, lookup, () => undefined)]) {
    assert.equal(failed.status, "INSPECTION_FAILED");
    assert.equal(failed.automaticInspection.after, undefined);
    assert.equal(currentObservation(failed), due.automaticInspection.before);
    assert.equal(failed.nextInspection, 14);
    assert.equal(advanceMaintenanceBatch(failed, 80, 1), failed);
    assert.ok(failed.issue);
    const retried = retryAutomaticInspection(failed, failed.automaticInspection.startedAt + 500);
    assert.equal(inspect(retried, lookup).status, "RUNNING");
  }
});

test("B/G: accelerated batches surface new alerts and continue through existing ones", () => {
  const run = runUntilAlert(begin([episode("cooler", 5, undefined, 12)]));
  assert.equal(run.status, "RUNNING");
  assert.deepEqual(run.alerts.map(({ part, level, cycle }) => ({ part, level, cycle })), [{ part: "cooler", level: "caution", cycle: 5 }]);
  assert.deepEqual(run.signal, { cycle: 5, urgent: false });
  const progressed = advanceMaintenanceBatch(run, 5, 9000, undefined, true);
  assert.equal(currentObservation(progressed).cycle, 10);
  assert.equal(progressed.status, "RUNNING");
  const escalated = advanceMaintenanceBatch(progressed, 60, 9100, undefined, true);
  assert.equal(currentObservation(escalated).cycle, 12);
  assert.deepEqual(escalated.signal, { cycle: 12, urgent: true });
  assert.equal(advance(run).observations.at(-1).cycle, 6);
  assert.equal(setMaintenancePaused(run, false, 9000), run);
  const verifying = requestRepair(run, run.alerts[0].id);
  assert.equal(verifying.status, "MAINTENANCE_VERIFYING");
  assert.equal(advance(verifying), verifying);
  const resumed = verifyRepair(verifying, 9000);
  assert.equal(resumed.status, "RUNNING");
  assert.equal(currentObservation(resumed).cycle, 5);
  assert.deepEqual(sourceRow(currentObservation(resumed).source).labels, [...normalLabels, 0]);
  assert.equal(advance(resumed).observations.at(-1).cycle, 6);
  const done = runToEnd(resumed);
  assert.equal(done.status, "COMPLETED");
  assert.equal(done.alerts.length, 1);
  assert.equal(sourceRow(done.observations[4].source).labels[0], 20);
});

test("C/F: simultaneous faults are atomic, share one sound signal, and each repair preserves the other component", () => {
  const run = runUntilAlert(begin([episode("pump", 8), episode("cooler", 8)]));
  assert.equal(run.observations.length, 8);
  assert.equal(run.alerts.length, 2);
  assert.equal(run.events.filter(event => event.cycle === 8 && event.kind === "pause").length, 0);
  assert.deepEqual(run.signal, { cycle: 8, urgent: false });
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
  assert.equal(advance(one).observations.at(-1).cycle, 9);
  const manual = setMaintenancePaused(one, true, 9000);
  const both = repair(manual);
  assert.equal(both.status, "PAUSED");
  assert.deepEqual(sourceRow(currentObservation(both).source).labels, [...normalLabels, 0]);
  assert.equal(setMaintenancePaused(both, false, 9999).status, "RUNNING");
});

const validated = (predicted, rulLowerMinutes) => ({ predicted, rulLowerMinutes, rulUnit: "virtual-minutes", rulLimit: "risk-entry",
  rulValidated: true, continuedOperationAllowed: true });

test("D/E/F/G: caution reevaluates, insufficient margins and risk require inspection, unvalidated RUL is ignored", () => {
  // 25 days of lower RUL: enough for the 2-day weak-evidence margin plus up to 13 days to the inspection,
  // so the alert is linked to the regular inspection from its first cycle.
  let reading = validated("caution", 36000);
  const lookup = () => ({ cooler: reading });
  const initial = advanceMaintenanceBatch(begin([], "fixture"), 10, 1000, lookup);
  assert.equal(initial.status, "RUNNING");
  assert.equal(initial.alerts[0].scheduled, true);
  assert.equal(initial.events.filter(event => event.kind === "caution").length, 1);
  assert.equal(maintenanceDecision(validated("caution", 240), 120, "caution").scheduled, false);
  assert.equal(maintenanceDecision({ rulCycles: 77777 }, 120, "caution").scheduled, false);
  assert.equal(maintenanceDecision({ ...validated("caution", 50000), rulUnit: undefined }, 120, "caution").scheduled, false);
  // Day 11: 3 days (4,320 min) to the inspection. No health value means weak evidence, so the safety margin is
  // 2 units = 2 days (2,880 min): 7,000 - 2,880 - 4,320 < 0, not enough to wait.
  reading = validated("caution", 7000);
  const short = advanceMaintenanceBatch(initial, 1, 1100, lookup);
  assert.equal(short.status, "RUNNING");
  assert.equal(short.observations.length, 11);
  assert.equal(short.alerts[0].id, initial.alerts[0].id);
  assert.equal(short.alerts[0].scheduled, false);
  reading = validated("risk", 25000);
  const risk = advanceMaintenanceBatch(initial, 21, 1100, lookup);
  assert.equal(risk.signal.urgent, true);
  assert.equal(risk.alerts[0].level, "risk");
});

test("상세 근거가 안전 여유를 바꾸고 정기점검 연계는 즉시점검보다 뒤에 배치된다", () => {
  // 4.5 days of lower RUL, 3 days to the inspection: a 1-day margin leaves 0.5 day, a 2-day margin does not.
  const source = { ...validated("caution", 6480), health: 0.6247 };
  const decision = maintenanceDecision(source, 4320, "caution", "valve");
  assert.equal(decision.safetyMarginMinutes, 1440);
  assert.equal(decision.margin, 720);
  assert.equal(decision.scheduled, true);
  assert.match(decision.safetyMarginReason, /P-F 중간값 .+ 이상/);
  const lower = maintenanceDecision({ ...source, health: 0.4 }, 4320, "caution", "valve");
  assert.equal(lower.safetyMarginMinutes, 2880);
  assert.equal(lower.scheduled, false);
  assert.equal(maintenanceDecision({ ...source, health: 0.13 }, 1440, "caution", "valve").scheduled, false);
  assert.equal(maintenanceDecision({ ...source, health: undefined }, 1440, "caution", "valve").safetyMarginMinutes, 2880);
  const run = advance({ ...begin([], "fixture"), nextInspection: 4 }, () => ({
    valve: source, pump: validated("caution", 4320),
  }));
  assert.deepEqual(rankMaintenance(run).map(({ event }) => [event.part, event.scheduled]),
    [["pump", false], ["valve", true]]);
  assert.ok(run.events.some(event => event.kind === "scheduled" && /안전 여유 단위 1회/.test(event.message)));
});

test("C: pump recovery preserves the cooler and revalidates deferred operation", () => {
  const labels = { cooler: 0, pump: 2 };
  const lookup = id => Object.fromEntries(Object.entries(labels).map(([part, i]) => [
    part, sourceRow(id).labels[i] === normalLabels[i] ? { predicted: "normal" }
      : validated("caution", part === "cooler" ? 30000 : 1000),
  ]));
  const run = runUntilAlert(begin([episode("cooler", 8), episode("pump", 8)], "fixture"), lookup);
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

test("D14: history-based RUL counts down from the first abnormal day and resets after repair", () => {
  const pump = predicted => ({ predicted, rulPfCycles: 41, rulDetectDelayCycles: 6, rulCycles: 20, rulLowerCycles: 1 });
  assert.deepEqual(historyRul(pump("normal"), undefined), { predicted: "normal", rulPfCycles: 41, rulDetectDelayCycles: 6,
    rulUnit: "virtual-minutes", rulLimit: "risk-entry", rulValidated: true, continuedOperationAllowed: true,
    rulLowerCycles: 35, rulLowerMinutes: 35 * 1440 });
  assert.equal(historyRul(pump("risk"), 30).rulLowerCycles, 0);
  assert.equal(historyRul(pump("risk"), 30).continuedOperationAllowed, false);
  assert.equal(historyRul({ predicted: "caution", held: true }, 3).rulCycles, undefined);
  assert.equal(historyRul({ predicted: "caution" }, 3).rulCycles, undefined);

  let state = "normal";
  const lookup = () => ({ cooler: { predicted: "normal" }, valve: { predicted: "normal" }, pump: pump(state),
    accumulator: { predicted: "normal" } });
  let run = advanceMaintenanceBatch(begin([], "fixture"), 3, 1000, lookup);
  assert.equal(currentObservation(run).models.pump.rulCycles, undefined);
  state = "caution";
  run = advanceMaintenanceBatch(run, 1, 1100, lookup);
  const first = currentObservation(run).models.pump;
  assert.deepEqual([first.rulCycles, first.rulLowerCycles, run.abnormalSince.pump], [41, 35, 4]);
  // 35 days lower bound - 2 days margin > 10 days to the day-14 inspection: keep running until the inspection.
  assert.equal(run.alerts[0].scheduled, true);
  run = advanceMaintenanceBatch(run, 5, 1200, lookup);
  assert.deepEqual([currentObservation(run).models.pump.rulCycles, currentObservation(run).models.pump.rulLowerCycles], [36, 30]);
  assert.equal(run.observations[3].models.pump.rulCycles, 41);
  const due = runUntilPause(run, lookup);
  assert.equal(due.observations.length, 14);
  assert.equal(currentObservation(due).models.pump.rulLowerCycles, 25);
  state = "normal";
  const inspected = inspect(due, lookup);
  assert.equal(inspected.status, "RUNNING");
  assert.deepEqual(inspected.abnormalSince, {});
  state = "caution";
  const again = advanceMaintenanceBatch(setMaintenancePaused(inspected, false, 1300), 1, 1400, lookup);
  assert.deepEqual([currentObservation(again).models.pump.rulCycles, again.abnormalSince.pump], [41, 15]);
});

test("priority within an urgency group follows the FR-04 risk score; urgency still comes first", () => {
  const run = begin([], "fixture");
  const lookup = (cooler, pump) => () => ({ cooler, pump });
  const scored = (predicted, riskScore) => ({ ...validated(predicted, 50000), riskScore });
  const caution = rankMaintenance(advance(run, lookup(scored("caution", 2.5), scored("caution", 1.2))));
  assert.deepEqual(caution.map(entry => entry.event.part), ["cooler", "pump"]);
  assert.match(caution[0].comparison, /위험 점수/);
  assert.ok(caution[0].reasons.some(reason => reason.startsWith("위험 점수 2.5점")));
  const urgent = rankMaintenance(advance(run, lookup(scored("risk", 0.5), scored("caution", 3))));
  assert.deepEqual(urgent.map(entry => entry.event.part), ["cooler", "pump"]);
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
  const run = runUntilAlert(begin([episode("cooler", 7), episode("pump", 7)]));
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
    onlyBefore += Number(plan.every(event => event.caution < 14));
    onlyAfter += Number(plan.every(event => event.caution > 14));
    for (const event of plan) {
      assert.ok(event.caution <= maintenanceConfig.cycles);
      parts[event.part]++;
      days.add(event.caution);
      if (event.part === "pump" && event.risk !== undefined) assert.equal(event.risk - event.caution, 41);
      if (event.part === "valve") {
        assert.equal(event.caution - event.observation, 10);
        if (event.risk !== undefined) assert.equal(event.risk - event.caution, 10);
      }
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
  assert.ok(Math.min(...days) >= 11 && Math.max(...days) <= 85 && days.size > 60);
  assert.ok(simultaneous && onlyBefore && onlyAfter);
  assert.deepEqual(buildMaintenancePlan(42), buildMaintenancePlan(42));
  console.info({ counts, parts, simultaneous, onlyBefore, onlyAfter });
});
