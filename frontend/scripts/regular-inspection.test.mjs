// 12/8 결정 ①·②: 정기점검은 관찰 단계를 고치지 않고, 부품이 없으면 발주하고 부품 대기로 둔다.
import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const sim = await jiti.import("../src/maintenance-simulation.ts");
const { maintenanceExperimentStatus, sourceRow } = await jiti.import("../src/maintenance-dataset.ts");
const { equipment } = await jiti.import("../src/monitoring.ts");
const { estimateAction, inspectionBlock, inspectionOptions, newInspectionReport } = await jiti.import("../src/inspection-report.ts");

const episode = (part, caution, observation, risk) => ({ id: `${part}:${caution}`, part, caution, observation, risk });
// Even seeds start with one of every spare part (stock-1), odd seeds with none (stock-empty).
const begin = (episodes, seed = 576) => sim.createMaintenanceRun("ri", seed, 1000, "fixture", episodes);
// The model judges exactly the experiment stage, so the engine is tested without model noise.
const exact = source => Object.fromEntries(equipment.map((item, index) =>
  [item.id, { predicted: maintenanceExperimentStatus(item, sourceRow(source).labels[index]) }]));
// Advance one cycle at a time up to `cycle`, completing regular inspections on the way and resuming risk pauses.
// A regular inspection that falls exactly on `cycle` is left pending for the test to complete.
const until = (run, cycle, lookup = exact) => {
  for (let guard = 0; run.observations.length < cycle; guard++) {
    if (guard > 1000) throw new Error("run did not advance");
    if (run.status === "RUNNING") run = sim.advanceMaintenanceBatch(run, 1, 1000 + run.observations.length * 100, lookup);
    else if (run.status === "AUTO_INSPECTING") run = sim.completeAutomaticInspection(run, run.automaticInspection.startedAt + 100, lookup);
    else if (run.status === "PAUSED" && run.riskPaused) run = sim.setMaintenancePaused(run, false, 5000 + run.observations.length);
    else throw new Error(`unexpected status ${run.status} at ${run.observations.length}`);
  }
  return run;
};
const inspectAt14 = (run, lookup = exact) => {
  run = until(run, 14, lookup);
  assert.equal(run.status, "AUTO_INSPECTING");
  return sim.completeAutomaticInspection(run, run.automaticInspection.startedAt + 100, lookup);
};
const labels = run => sourceRow(sim.currentObservation(run).source).labels.slice(0, 4);
const active = (run, part) => run.alerts.find(alert => alert.part === part && alert.resolvedAt === undefined);
const repairNow = (run, alert) => sim.verifyRepair(sim.requestRepair(run, alert.id, 90000), 90001, exact);

test("① 관찰 단계 부품은 정기점검에서 그대로 두고, 이력 RUL 경과도 이어서 센다", () => {
  const run = inspectAt14(begin([episode("valve", 20, 10)]));
  assert.deepEqual(run.automaticInspection.kept, ["valve"]);
  assert.deepEqual(run.automaticInspection.restored, []);
  assert.equal(labels(run)[1], 90, "valve stays at 90%");
  assert.equal(run.abnormalSince.valve, 10, "D14 clock is not reset");
  assert.ok(!run.cleared.includes("valve:20"));
  assert.match(run.events.at(-1).message, /관찰 유지 1개/);
  const later = until(run, 20);
  assert.equal(active(later, "valve")?.level, "caution", "the episode goes on to caution and raises an alert");
});

test("② 재고가 없으면 고치지 않고 발주·부품 대기, 입고 뒤에 정비할 수 있다", () => {
  let run = inspectAt14(begin([episode("pump", 10)], 577));
  assert.equal(run.inspectionStockScenario, "stock-empty");
  assert.deepEqual(run.automaticInspection.waiting, ["pump"]);
  assert.deepEqual(run.automaticInspection.restored, []);
  assert.equal(labels(run)[2], 1, "pump keeps leaking");
  assert.equal(run.abnormalSince.pump, 10);
  const alert = active(run, "pump");
  assert.deepEqual(alert.waitingParts, { partIds: ["pump-repair-kit"], arrivalCycle: 19 });
  assert.match(alert.decision, /부품 대기 · 5일 후 입고 예정/);
  assert.equal(alert.scheduled, false);
  assert.deepEqual(run.regularOrders.map(({ partId, qty, arrivalCycle }) => ({ partId, qty, arrivalCycle })),
    [{ partId: "pump-repair-kit", qty: 2, arrivalCycle: 19 }]);
  assert.ok(run.events.some(event => event.kind === "parts-wait" && /펌프 수리 키트/.test(event.message) && /5일 후 입고 예정/.test(event.message)));
  assert.equal(sim.canRequestRepair(run, alert), false);
  assert.equal(sim.requestRepair(run, alert.id, 1), run, "the engine refuses repair while waiting");
  const report = newInspectionReport(run, alert, 1, 1);
  assert.match(inspectionBlock(run, alert, report), /발주한 부품을 기다리는 중/);
  assert.equal(sim.partStock(run, "pump-repair-kit").usable, 0);
  assert.deepEqual(sim.partsWaitingNow(run), [{ part: "pump", level: "caution", arrivalCycle: 19, daysLeft: 5 }]);
  assert.equal(sim.partsWaitingNow(until(run, 17))[0].daysLeft, 2, "the countdown follows the run");

  run = until(run, 19);
  const arrived = active(run, "pump");
  assert.equal(arrived.waitingParts, undefined);
  assert.deepEqual(sim.partsWaitingNow(run), [], "nothing waits once the parts arrived");
  assert.ok(run.events.some(event => event.kind === "parts-arrival" && event.cycle === 19));
  assert.equal(sim.partStock(run, "pump-repair-kit").usable, 2);
  assert.equal(sim.canRequestRepair(run, arrived), true);
  const action = inspectionOptions(run, arrived).actions.find(item => item.id === "repair");
  assert.equal(estimateAction(run, action, run.inspectionStockScenario).available, true);
  const repaired = repairNow(run, arrived);
  assert.equal(repaired.repairs.at(-1).result, "confirmed");
  assert.deepEqual(sim.partsWaitSummary(repaired), { count: 1, days: 5, risk: 0, riskDays: 0 });
  assert.equal(repaired.partWaits[0].arrivedAt, 19);
});

test("② 입고 뒤 수동 정비를 안 하면 다음 정기점검이 입고된 부품으로 고친다", () => {
  const run = until(inspectAt14(begin([episode("pump", 10)], 577)), 28);
  assert.equal(run.status, "AUTO_INSPECTING");
  const done = sim.completeAutomaticInspection(run, run.automaticInspection.startedAt + 100, exact);
  assert.deepEqual(done.automaticInspection.restored, ["pump"]);
  assert.equal(labels(done)[2], 0);
  assert.equal(active(done, "pump"), undefined);
  assert.deepEqual(done.regularPartUses.map(({ partId, qty, cycle }) => ({ partId, qty, cycle })),
    [{ partId: "pump-repair-kit", qty: 1, cycle: 28 }]);
  assert.equal(sim.partStock(done, "pump-repair-kit").usable, 1, "ordered 2, used 1");
  assert.equal(done.partWaits[0].resolvedAt, 28);
});

test("② 사전 재고 1개는 정기점검이 쓰고, 다음 이상 때는 재고가 없어 발주한다", () => {
  let run = inspectAt14(begin([episode("pump", 10), episode("pump", 20)]));
  assert.equal(run.inspectionStockScenario, "stock-1");
  assert.deepEqual(run.automaticInspection.restored, ["pump"]);
  assert.equal(sim.partStock(run, "pump-repair-kit").usable, 0, "regular inspection usage is counted");
  run = until(run, 28);
  run = sim.completeAutomaticInspection(run, run.automaticInspection.startedAt + 100, exact);
  assert.deepEqual(run.automaticInspection.waiting, ["pump"]);
  assert.equal(run.regularOrders.at(-1).qty, 2);
  const action = inspectionOptions(run, active(run, "pump")).actions.find(item => item.id === "repair");
  assert.equal(estimateAction(run, action, run.inspectionStockScenario).parts[0].onHand, 0);
});

test("② 부품 대기 중 위험으로 넘어가면 기록하고, 입고 전에는 정비할 수 없다", () => {
  let run = inspectAt14(begin([episode("pump", 10, undefined, 16)], 577));
  run = until(run, 16);
  const risk = active(run, "pump");
  assert.equal(risk.level, "risk");
  assert.match(risk.decision, /위험 · 부품 대기/);
  assert.equal(sim.canRequestRepair(run, risk), false);
  run = until(run, 19);
  assert.equal(sim.canRequestRepair(run, active(run, "pump")), true);
  assert.deepEqual(sim.partsWaitSummary(run), { count: 1, days: 5, risk: 1, riskDays: 3 });
});

test("정기점검은 실제로 정상인 부품의 오경보는 부품 없이 해소하고, 부품이 필요 없는 정비는 재고와 무관하다", () => {
  // The model wrongly calls the pump caution until the inspection; on the new row it judges correctly again.
  const falseAlarm = source => ({ ...exact(source), pump: { predicted: "caution" } });
  const due = until(begin([], 577), 14, falseAlarm);
  assert.equal(active(due, "pump")?.level, "caution");
  const cleared = sim.completeAutomaticInspection(due, due.automaticInspection.startedAt + 100, exact);
  assert.deepEqual(cleared.automaticInspection.restored, ["pump"]);
  assert.equal(cleared.automaticInspection.waiting.length, 0);
  assert.equal((cleared.regularOrders ?? []).length, 0);
  assert.ok(cleared.alerts.every(alert => alert.resolvedAt !== undefined));

  const cooler = inspectAt14(begin([episode("cooler", 10)], 577));
  assert.deepEqual(cooler.automaticInspection.restored, ["cooler"], "cooler caution is cleaning, no parts");
  assert.equal(labels(cooler)[0], 100);
});

test("정기점검에서 실제 위험을 처음 확인하면 위험 경보로 올리고 시뮬레이터를 멈춘다", () => {
  // The model lags: it calls every abnormal pump row caution, so the alert never reached risk before day 14.
  const lagging = source => ({ ...exact(source), pump: { predicted: sourceRow(source).labels[2] === 0 ? "normal" : "caution" } });
  const due = until(begin([episode("pump", 10, undefined, 13)], 577), 14, lagging);
  assert.equal(active(due, "pump").level, "caution");
  const run = sim.completeAutomaticInspection(due, due.automaticInspection.startedAt + 100, lagging);
  assert.equal(active(run, "pump").level, "risk");
  assert.match(active(run, "pump").decision, /위험 · 부품 대기/);
  assert.equal(run.status, "PAUSED");
  assert.equal(run.riskPaused, true);
  assert.equal(run.signal.urgent, true);
  assert.ok(run.events.some(event => event.kind === "risk" && /정기점검에서 위험 확인/.test(event.message)));
  assert.equal(run.partWaits[0].riskAt, 14);
  const resumed = sim.setMaintenancePaused(run, false, 99999);
  assert.equal(resumed.status, "RUNNING");
});
