import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { createMaintenanceRun, advanceMaintenanceBatch, rewindMaintenanceRun, verifyRepair } = jiti("../src/maintenance-simulation.ts");
const { automaticInspection, newInspectionReport, reportEvidence, storeInspectionReport, inspectionOptions, inspectionBlock, inspectionDays,
  estimateAction, inspectionStockScenario, inspectionWorkSummary, orderInspectionParts, submitInspection } = jiti("../src/inspection-report.ts");
const { rigPartPrice } = jiti("../src/rig-part-prices.ts");
const { defaultStockScenario, emptyStockScenario, partInScenario, sparePart, spareParts } = jiti("../src/spare-parts.ts");

const episode = (part, caution, risk) => ({ id: part, part, caution, risk });
const begin = (episodes, lookup, model = lookup ? "fixture" : undefined) =>
  advanceMaintenanceBatch(createMaintenanceRun("report-test", 576, 1000, model, episodes), 200, 2000, lookup, true);
const draftFor = (run, actionId, scenario = "stock-0", checks = { "check-0": { result: "abnormal", note: "" } }) => {
  const alert = run.alerts[0];
  const report = newInspectionReport(run, alert, 1, 2000);
  return { ...report, draft: { ...report.draft, technician: "가상 정비원", symptoms: "시험 증상", reason: "시험 근거",
    reviewedCycle: report.evidence.cycle, reviewedLevel: report.evidence.level, actionId, scenario,
    checks, step: 3 } };
};

test("새 실행에는 재고 0개와 1개가 모두 나오며 기존 실행의 재고 정책을 보존한다", () => {
  const run = begin([episode("pump", 5)]);
  const empty = createMaintenanceRun("empty-stock", 577, 1000, undefined, []);
  assert.equal(inspectionStockScenario(empty), emptyStockScenario);
  assert.equal(inspectionStockScenario(rewindMaintenanceRun(empty, 2000)), emptyStockScenario);
  assert.equal(inspectionStockScenario({ ...empty, inspectionStockScenario: undefined }), defaultStockScenario);
  assert.equal(newInspectionReport(run, run.alerts[0], 1, 2000).draft.scenario, defaultStockScenario);
  for (const part of spareParts.parts) {
    assert.deepEqual(partInScenario(part, defaultStockScenario).stock, { available: 1, reserved: 0 });
    const emptyPart = partInScenario(part, emptyStockScenario);
    assert.deepEqual(emptyPart.stock, { available: 0, reserved: 0 });
    assert.deepEqual(emptyPart.inbound, []);
  }
  assert.equal(inspectionStockScenario({ ...run, inspectionStockScenario: "stock-0" }), "stock-0");
  const action = inspectionOptions(run, run.alerts[0]).actions.find(item => item.id === "repair");
  const quote = estimateAction(run, action, inspectionStockScenario(run));
  assert.equal(quote.parts[0].onHand, 1);
  assert.equal(quote.parts[0].orderQty, 1);
  const emptyQuote = estimateAction(run, action, emptyStockScenario);
  assert.equal(emptyQuote.parts[0].onHand, 0);
  assert.equal(emptyQuote.parts[0].orderQty, 2);
});

test("정기점검 연계가 가능한 경보의 리포트에는 보류 근거를 저장하고 즉시 정비하지 않는다", () => {
  const reading = { predicted: "caution", health: 0.6247, rulValidated: true, rulUnit: "virtual-minutes",
    rulLimit: "risk-entry", rulLowerMinutes: 13080, continuedOperationAllowed: true };
  const initial = { ...createMaintenanceRun("scheduled-test", 576, 1000, "fixture", []), nextInspection: 4 };
  const run = advanceMaintenanceBatch(initial, 1, 1100, () => ({ valve: reading }));
  const report = newInspectionReport(run, run.alerts[0], 1, 1100);
  const saved = storeInspectionReport(run, report);
  assert.equal(saved.inspectionReports[0].evidence.safetyMarginMinutes, 1440);
  assert.equal(saved.inspectionReports[0].evidence.margin, 7320);
  assert.equal(report.draft.actionId, "scheduled");
  assert.match(report.draft.reason, /점검 보류 · 정기점검 연계/);
  assert.equal(submitInspection(saved, report.id, 1200, false), saved);
});

test("자동 현장점검은 알림 시점의 센서 근거와 별도로 가상 누설 결과를 작성하고 수리비를 연결한다", () => {
  const caution = begin([episode("pump", 5)]);
  const alert = caution.alerts[0];
  const initial = newInspectionReport(caution, alert, 1, 2000);
  assert.equal(initial.draft.technician, "시스템 점검");
  assert.match(initial.draft.symptoms, /시뮬레이션 5/);
  assert.equal(initial.draft.checks["pump-repair-kit"].result, "abnormal");
  assert.match(initial.draft.checks["pump-repair-kit"].note, /내부 누설을 확인했고/);
  assert.doesNotMatch(initial.draft.checks["pump-repair-kit"].note, /가상 설정/);
  assert.equal(initial.draft.recommendedActionId, "repair");
  assert.match(initial.draft.recommendation, /하우징·축을 재사용/);
  const action = inspectionOptions(caution, alert).actions.find(item => item.id === initial.draft.recommendedActionId);
  assert.equal(estimateAction(caution, action, "prestock-1").estimatedCostKrw, 830186);
  assert.match(initial.draft.checks["sensor-FS1_mean"].note, /L\/min/);
  const advanced = advanceMaintenanceBatch(caution, 4, 3000);
  assert.deepEqual(automaticInspection(advanced, advanced.alerts[0]), automaticInspection(caution, alert));
  assert.equal(caution.repairs.length, 0);
});

test("초안과 무부품 조치는 비용·재고·복구에 부작용이 없고 확정할 때만 복구 요청", () => {
  const run = begin([episode("cooler", 5)]);
  const report = draftFor(run, "no-parts");
  const saved = storeInspectionReport(run, report);
  assert.equal(saved.status, run.status);
  assert.equal(saved.repairs.length, 0);
  assert.equal(saved.inspectionReports[0].submissions.length, 0);
  const action = inspectionOptions(saved, saved.alerts[0]).actions.find(item => item.id === "no-parts");
  const preview = inspectionWorkSummary("cooler", action, estimateAction(saved, action, "stock-0"));
  assert.match(preview.performed, /예정/);
  const inspection = submitInspection(saved, report.id, 3000, false);
  assert.equal(inspection.status, "MAINTENANCE_VERIFYING");
  assert.equal(inspection.inspectionReports[0].submissions[0].estimatedCostKrw, 0);
  assert.match(inspection.inspectionReports[0].submissions[0].draft.performed, /수행했습니다/);
  assert.match(inspection.inspectionReports[0].submissions[0].draft.notes, /냉각 효율/);
  assert.equal(submitInspection(inspection, report.id, 3100, false), inspection);
  assert.equal(verifyRepair(inspection, 3500).repairs[0].result, "confirmed");
});

test("부족 부품은 복구 전에 차단하고 같은 시드에서 두 재고 정책을 비교", () => {
  const run = { ...begin([episode("pump", 5)]), inspectionStockScenario: "stock-0" };
  const checks = { "pump-repair-kit": { result: "abnormal", note: "내부 누설 확인" } };
  const report = draftFor(run, "repair", "stock-0", checks);
  const action = inspectionOptions(run, run.alerts[0]).actions.find(item => item.id === "repair");
  const stock0 = estimateAction(run, action, "stock-0");
  const stock1 = estimateAction(run, action, "prestock-1");
  assert.equal(stock0.parts[0].shortage, 1);
  assert.equal(stock0.readyInDays, 5);
  assert.equal(stock1.parts[0].method, "reserve");
  assert.equal(stock1.readyInDays, 0);
  assert.equal(stock0.parts[0].orderQty, 2);
  assert.equal(stock0.estimatedOrderKrw, stock0.estimatedCostKrw * 2);
  assert.equal(stock1.parts[0].orderQty, 1);
  assert.equal(stock1.estimatedOrderKrw, stock1.estimatedCostKrw);
  assert.equal(stock1.estimatedCostKrw, stock0.estimatedCostKrw);
  assert.match(inspectionBlock(run, run.alerts[0], report), /부품을 확보/);
  assert.deepEqual(inspectionDays({ ...run, nextInspection: undefined }), { days: 8, fallback: true });
});

test("재고 0은 두 세트를 한 번 발주하고 입고 후 하나를 사용해도 중복 발주하지 않는다", () => {
  const run = { ...begin([episode("pump", 5)]), inspectionStockScenario: "stock-0" };
  const report = draftFor(run, "repair", "stock-0", { "pump-repair-kit": { result: "abnormal", note: "" } });
  const saved = storeInspectionReport(run, report);
  const ordered = orderInspectionParts(saved, report.id, 3000);
  const [order] = ordered.inspectionReports[0].orders;
  assert.equal(order.qty, 2);
  assert.equal(order.costKrw, sparePart("pump-repair-kit").unitPriceKrw * 2);
  assert.equal(orderInspectionParts(ordered, report.id, 3001), ordered);
  assert.equal(submitInspection(ordered, report.id, 3100, false), ordered);
  const arrived = advanceMaintenanceBatch(ordered, order.arrivalCycle - ordered.observations.length, 3200);
  const submitted = submitInspection(arrived, report.id, 3300, false);
  assert.equal(submitted.status, "MAINTENANCE_VERIFYING");
  assert.equal(submitted.inspectionReports[0].orders.length, 1);
});

test("정비 비용은 확정 당시 값으로 한 번 저장하고 실패 후 복구 확인만 재시도", () => {
  const run = { ...begin([episode("pump", 5)], () => ({ pump: { predicted: "caution" } })),
    inspectionStockScenario: "prestock-1" };
  const report = draftFor(run, "review", "prestock-1");
  const pending = submitInspection(storeInspectionReport(run, report), report.id, 3000, false);
  assert.equal(pending.inspectionReports[0].submissions[0].action.id, "repair");
  assert.match(pending.inspectionReports[0].submissions[0].draft.reason, /하우징·축을 재사용/);
  assert.equal(pending.inspectionReports[0].orders[0].qty, 1);
  const failed = verifyRepair(pending, 3500, () => undefined);
  assert.equal(failed.repairs[0].result, "unverified");
  assert.equal(failed.inspectionReports[0].submissions[0].estimatedCostKrw, sparePart("pump-repair-kit").unitPriceKrw);
  assert.match(failed.inspectionReports[0].submissions[0].draft.performed, /펌프 수리 키트.*사용해/);
  assert.equal(submitInspection(failed, report.id, 3550, false), failed);
  const retried = submitInspection(failed, report.id, 3600, true);
  const restored = verifyRepair(retried, 3800, () => ({ pump: { predicted: "normal" } }));
  assert.equal(restored.repairs[1].result, "confirmed");
  assert.equal(restored.inspectionReports[0].submissions.length, 1);
  assert.equal(restored.inspectionReports[0].orders.length, 1);
  assert.deepEqual(restored.inspectionReports[0].submissions[0].verificationIndices, [0, 1]);
  const action = inspectionOptions(run, run.alerts[0]).actions.find(item => item.id === "repair");
  assert.equal(estimateAction(restored, action, "prestock-1").parts[0].onHand, 0);
});

test("위험으로 승격되면 기존 확인과 별개로 근거를 재확인하고 축압기 안내 보류를 적용", () => {
  const caution = begin([episode("cooler", 5, 12)]);
  const report = draftFor(caution, "no-parts");
  const risk = advanceMaintenanceBatch(storeInspectionReport(caution, report), 30, 3300, undefined, true);
  assert.equal(risk.inspectionReports[0].draft.symptoms, "시험 증상");
  assert.equal(reportEvidence(risk, risk.alerts[0]).initialCycle, 5);
  assert.equal(reportEvidence(risk, risk.alerts[0]).cycle, 12);
  assert.match(inspectionBlock(risk, risk.alerts[0], report), /다시 확인/);
  const accumulator = { ...risk.alerts[0], part: "accumulator" };
  assert.equal(inspectionOptions(risk, accumulator).held, true);
  assert.equal(inspectionOptions(risk, accumulator).actions.some(action => action.parts.length), false);
  assert.equal(rigPartPrice("accumulator", 0).amount, 694386);
  assert.equal(rigPartPrice("accumulator", 0).amount, sparePart("accumulator-bladder-kit").unitPriceKrw);
});

test("정상 참고 범위는 부품별 정상 표본 5~95%라 정상 사이클 대부분이 범위 안에 있고, RUL 하한은 일 단위로 적는다", async () => {
  const { partSensorBaselines } = await jiti.import("../src/maintenance-dataset.ts");
  const { componentIndicators } = await jiti.import("../src/component-sensors.ts");
  const { replayCycles } = await jiti.import("../src/uci-mapping.ts");
  const { equipment } = await jiti.import("../src/monitoring.ts");
  equipment.forEach((item, index) => {
    const normal = replayCycles.filter(row => row.labels[4] === 0 && row.labels[index] === item.baseline);
    for (const metric of componentIndicators[item.id].primary) {
      const range = partSensorBaselines[item.id][metric];
      const values = normal.map(row => row.features[metric]).filter(Number.isFinite);
      const outside = values.filter(value => value < range.min || value > range.max).length / values.length;
      assert.ok(outside <= 0.12, `${item.id} ${metric} 정상 이탈 ${(outside * 100).toFixed(1)}%`);
    }
  });
  const reading = { predicted: "caution", health: 0.6247, rulValidated: true, rulUnit: "virtual-minutes",
    rulLimit: "risk-entry", rulLowerMinutes: 35 * 1440, continuedOperationAllowed: false };
  const run = advanceMaintenanceBatch(createMaintenanceRun("rul-days", 576, 1000, "fixture", []), 1, 1100, () => ({ pump: reading }));
  const report = newInspectionReport(run, run.alerts[0], 1, 1100);
  const text = JSON.stringify(report);
  assert.match(text, /RUL 하한은 35일/);
  assert.doesNotMatch(text, /50400분/);
});
