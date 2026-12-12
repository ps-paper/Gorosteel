// 12/12 방법 A: 화면 점검 순서(screenOrder) = 대시보드 점검 순위(경보 부품) → 나머지는 모델 순위.
// 2주 리포트·자동 발송·부품 상세 'N위'가 이 순서를 쓰므로, 리포트 1순위 = 화면 1순위가 된다.
import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { advanceMaintenanceBatch, completeAutomaticInspection, createMaintenanceRun, rankMaintenance, screenOrder, withScreenOrder } =
  await jiti.import("../src/maintenance-simulation.ts");
const { sourceRow, normalLabels } = await jiti.import("../src/maintenance-dataset.ts");

const parts = ["cooler", "valve", "pump", "accumulator"];
const runUntilPause = (run, lookup) => {
  while (run.status === "RUNNING") run = advanceMaintenanceBatch(run, 256, 1000 + run.observations.length * 100, lookup);
  return run;
};
// 모델 순위를 일부러 '경보 부품이 3위'로 준다: 화면 순서는 그래도 경보 부품이 먼저여야 한다.
const feedRank = { valve: 1, pump: 2, cooler: 3, accumulator: 4 };
const lookup = id => Object.fromEntries(parts.map((part, index) => [part, {
  ...(sourceRow(id).labels[index] === normalLabels[index] ? { predicted: "normal" }
    : { predicted: "caution", rulLowerMinutes: 30_000, rulUnit: "virtual-minutes", rulLimit: "risk-entry", rulValidated: true, continuedOperationAllowed: true }),
  rank: feedRank[part], riskScore: 5 - feedRank[part] }]));

test("화면 순서: 경보가 있는 부품(대시보드 순위)을 먼저, 경보 없는 부품은 모델 순위 순", () => {
  // 경보가 뜬 직후(운전 중)에서 멈춘다. 운전이 끝나면 활성 경보가 없어진다.
  let run = createMaintenanceRun("t", 576, 1000, "fixture", [{ id: "cooler:86", part: "cooler", caution: 86 }]);
  while (!run.alerts.some(alert => alert.resolvedAt === undefined)) {
    run = run.status === "AUTO_INSPECTING" ? completeAutomaticInspection(run, run.automaticInspection.startedAt + 125, lookup)
      : advanceMaintenanceBatch(run, 1, 1000 + run.observations.length * 100, lookup);
  }
  const alerted = [...new Set(rankMaintenance(run).map(({ event }) => event.part))];
  assert.deepEqual(alerted, ["cooler"]);
  assert.deepEqual(screenOrder(run), ["cooler", "valve", "pump", "accumulator"]);
});

test("경보가 없으면 모델 순위 그대로, 서버로 보내는 기록에는 같은 순서가 실린다", () => {
  const run = runUntilPause(createMaintenanceRun("t", 576, 1000, "fixture", []), lookup);
  assert.equal(rankMaintenance(run).length, 0);
  assert.deepEqual(screenOrder(run), ["valve", "pump", "cooler", "accumulator"]);
  assert.deepEqual(withScreenOrder(run).screenOrder, screenOrder(run));
  assert.equal(withScreenOrder(run).id, run.id);
});
