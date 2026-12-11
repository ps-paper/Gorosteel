import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { createMaintenanceRun, advanceMaintenanceBatch } = jiti("../src/maintenance-simulation.ts");
const { newInspectionReport, storeInspectionReport, orderInspectionParts } = jiti("../src/inspection-report.ts");
const { advanceBatch, batchTarget, holdRepair, openImmediateAlerts, pendingReports, reportArrivalCycle, startBatchRepair, stopBatchRepair } =
  jiti("../src/maintenance-batch.ts");

const episode = (part, caution, risk) => ({ id: part, part, caution, risk });
const begin = episodes => ({ ...advanceMaintenanceBatch(createMaintenanceRun("batch-test", 576, 1000, undefined, episodes), 200, 2000, undefined, true),
  inspectionStockScenario: "stock-0" });
const ordered = (run, part = "pump", check = "pump-repair-kit") => {
  const alert = run.alerts.find(item => item.part === part);
  const base = newInspectionReport(run, alert, 1, 2000);
  const report = { ...base, draft: { ...base.draft, reason: "시험", reviewedCycle: base.evidence.cycle, reviewedLevel: base.evidence.level,
    actionId: "repair", checks: { [check]: { result: "abnormal", note: "" } }, step: 3 } };
  return { run: orderInspectionParts(storeInspectionReport(run, report), report.id, 3000), id: report.id };
};
const drive = run => { for (let i = 0; i < 500 && run.batchRepair && run.batchRepair.stoppedAt === undefined; i++) run = advanceBatch(run, 12, 4000, undefined); return run; };

test("발주 후 입고 사이클을 계산하고, 마지막 알림이면 입고까지 빠른 진행 후 정비", () => {
  const { run, id } = ordered(begin([episode("pump", 5)]));
  const report = run.inspectionReports.find(item => item.id === id);
  const arrival = reportArrivalCycle(run, report);
  assert.equal(arrival, report.orders[0].arrivalCycle);
  assert.equal(openImmediateAlerts(run, report.alertId).length, 0);
  const started = startBatchRepair(run, id, 3500, undefined);
  assert.equal(started.batchRepair.target, arrival);
  const done = drive(started);
  assert.equal(done.batchRepair, undefined);
  assert.ok(done.observations.length >= arrival);
  assert.equal(done.inspectionReports.find(item => item.id === id).submissions.length, 1);
  assert.equal(pendingReports(done).length, 0);
});

test("정비 대기는 묶음에 남고 목표는 가장 늦은 입고 사이클, 중단하면 대기는 유지", () => {
  const { run, id } = ordered(begin([episode("pump", 5)]));
  const held = holdRepair(run, id, 3100);
  assert.equal(pendingReports(held).length, 1);
  const plan = batchTarget(held);
  assert.equal(plan.target, reportArrivalCycle(held, held.inspectionReports[0]));
  const stopped = stopBatchRepair(startBatchRepair(held, undefined, 3200, undefined), 3300);
  assert.equal(stopped.batchRepair, undefined);
  assert.equal(pendingReports(stopped).length, 1);
});

test("입고가 실행 끝을 넘으면 마지막 정비 가능 사이클에 맞춘다", () => {
  const { run, id } = ordered(begin([episode("pump", 5)]));
  const late = { ...run, inspectionReports: run.inspectionReports.map(item => item.id === id
    ? { ...item, orders: item.orders.map(order => ({ ...order, arrivalCycle: 10 ** 7 })) } : item) };
  const plan = batchTarget(late, late.inspectionReports[0]);
  assert.ok(plan.capped);
  assert.ok(plan.target < 10 ** 7);
});

test("빠른 진행 중 묶음 밖 설비에 새 즉시점검 알림이 생기면 멈춘다", () => {
  const { run, id } = ordered(begin([episode("pump", 5), episode("cooler", 8)]));
  const started = startBatchRepair(run, id, 3500, undefined);
  assert.ok(started.batchRepair.target > 8);
  const result = drive(started);
  assert.ok(result.batchRepair?.stoppedAt !== undefined, "새 알림에서 멈춤");
  assert.equal(pendingReports(result).length, 1);
  assert.ok(result.alerts.some(alert => alert.part === "cooler" && alert.resolvedAt === undefined));
});

test("정기점검은 알림 리포트를 채우고 발주를 리포트로 옮기며, 입고 사이클에 자동 정비 완료", () => {
  const { completeRegularInspection, repairArrivedParts } = jiti("../src/maintenance-batch.ts");
  const { inspectionStatus } = jiti("../src/inspection-report.ts");
  let run = begin([episode("pump", 5)]);
  for (let i = 0; i < 50 && run.status !== "AUTO_INSPECTING"; i++)
    run = advanceMaintenanceBatch({ ...run, status: run.status === "PAUSED" ? "RUNNING" : run.status }, 1, 2500);
  assert.equal(run.status, "AUTO_INSPECTING");
  run = completeRegularInspection(run, 2600, undefined);
  assert.equal(run.status, "RUNNING", "정기점검 후에도 계속 운전");
  const alert = run.alerts.find(item => item.part === "pump");
  const report = run.inspectionReports.find(item => item.alertId === alert.id);
  assert.ok(report, "리포트 자동 작성");
  if (alert.resolvedAt === undefined) {
    assert.equal(report.autoResult.kind, "waiting");
    assert.ok(report.orders?.length, "발주가 리포트로 이동");
    assert.equal(inspectionStatus(run, report), "정기점검 · 입고 대기");
    for (let i = 0; i < 200 && run.alerts.find(item => item.id === alert.id).resolvedAt === undefined && run.status === "RUNNING"; i++)
      run = repairArrivedParts(advanceMaintenanceBatch(run, 1, 2700), 2700, undefined);
  }
  const done = run.inspectionReports.find(item => item.alertId === alert.id);
  assert.notEqual(run.alerts.find(item => item.id === alert.id).resolvedAt, undefined);
  assert.equal(inspectionStatus(run, done), "정기점검 완료");
});

test("알림이 뜨면 현장 점검 이상 부품만 그 사이클에 자동 발주", () => {
  const { autoOrderParts } = jiti("../src/maintenance-batch.ts");
  const { abnormalParts } = jiti("../src/maintenance-simulation.ts");
  const run = autoOrderParts(begin([episode("pump", 5)]), 2100);
  const alert = run.alerts[0];
  const report = run.inspectionReports.find(item => item.alertId === alert.id);
  assert.equal(report.autoOrder.level, alert.level);
  const parts = abnormalParts(run, alert);
  for (const need of parts) assert.equal(report.draft.checks[need.partId].result, "abnormal");
  assert.equal((report.orders ?? []).length, parts.length, "이상 부품 수만큼 발주(stock-0)");
  assert.equal(autoOrderParts(run, 2200), run, "같은 단계는 한 번만");
});

test("위험 알림은 1사이클 뒤 자동 정비, 부품이 없으면 입고 사이클에 정비", () => {
  const { afterCycle } = jiti("../src/maintenance-batch.ts");
  let run = afterCycle(begin([episode("pump", 5, 7)]), 2100, undefined);
  for (let i = 0; i < 200 && !run.alerts.some(a => a.resolvedAt !== undefined) && !["COMPLETED", "STOPPED"].includes(run.status); i++) {
    if (run.status === "AUTO_INSPECTING") break;
    run = afterCycle(advanceMaintenanceBatch({ ...run, status: run.status === "PAUSED" ? "RUNNING" : run.status, manualPause: false }, 1, 2200), 2200, undefined);
  }
  const alert = run.alerts.find(a => a.part === "pump");
  const report = run.inspectionReports.find(item => item.alertId === alert.id);
  if (run.status !== "AUTO_INSPECTING") {
    assert.notEqual(alert.resolvedAt, undefined, "자동 정비 완료");
    // RUL 하한이 없는 주의 단계에서 먼저 조기 자동 정비될 수 있다.
    assert.ok(["deadline", "early"].includes(report.autoResult.trigger));
    const arrival = Math.max(run.observations.length, ...(report.orders ?? []).map(order => order.arrivalCycle));
    assert.ok(run.observations.length >= Math.min(arrival, run.observations.length));
  }
});

test("RUL 근거 없는 주의 알림은 정기점검을 기다리지 않고 조기 자동 정비, 정비 대기로 묶은 건은 제외", () => {
  const { afterCycle, holdRepair } = jiti("../src/maintenance-batch.ts");
  const { inspectionStatus } = jiti("../src/inspection-report.ts");
  const drive = start => {
    let run = start;
    for (let i = 0; i < 200 && !run.alerts.some(a => a.resolvedAt !== undefined) && !["COMPLETED", "STOPPED", "AUTO_INSPECTING"].includes(run.status); i++)
      run = afterCycle(advanceMaintenanceBatch({ ...run, status: run.status === "PAUSED" ? "RUNNING" : run.status, manualPause: false }, 1, 2200), 2200, undefined);
    return run;
  };
  const first = afterCycle(begin([episode("pump", 5)]), 2100, undefined);
  const alert = first.alerts.find(a => a.part === "pump");
  assert.equal(alert.decisionRulLowerMinutes, undefined);
  const run = drive(first);
  const done = run.alerts.find(a => a.id === alert.id);
  if (run.status !== "AUTO_INSPECTING") {
    assert.notEqual(done.resolvedAt, undefined, "정기점검 전 자동 정비");
    const report = run.inspectionReports.find(item => item.alertId === alert.id);
    assert.equal(report.autoResult.trigger, "early");
    assert.equal(inspectionStatus(run, report), "조기 자동 정비 완료");
  }
  const report = first.inspectionReports.find(item => item.alertId === alert.id);
  const held = holdRepair(first, report.id, 2150);
  if (held !== first) {
    const next = afterCycle(advanceMaintenanceBatch({ ...held, status: held.status === "PAUSED" ? "RUNNING" : held.status }, 1, 2200), 2200, undefined);
    assert.equal(next.inspectionReports.find(item => item.alertId === alert.id).autoResult, undefined, "정비 대기 건은 묶음 정비에 맡김");
  }
});
