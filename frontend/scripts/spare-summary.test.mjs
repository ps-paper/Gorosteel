// 대시보드·2주 리포트 화면의 '예비품·발주' 요약이 알림 상세와 같은 규칙으로 계산되는지 손 계산과 비교한다 (FR-32~36).
import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { createMaintenanceRun } = jiti("../src/maintenance-simulation.ts");
const { spareAdvice, spareMailNotes, spareSummary } = jiti("../src/spare-summary.ts");

// seed가 짝수면 사전 확보 1세트(stock-1), 홀수면 재고 0(stock-empty). 다음 정기점검은 14일째.
function runWith(seed, models, cycle = 6) {
  const run = createMaintenanceRun("r", seed, 0, "model-test");
  return { ...run, observations: Array.from({ length: cycle }, (_, index) => ({ cycle: index + 1, source: 0, models })) };
}
const row = (summary, partId) => summary.rows.find(item => item.partId === partId);

test("재고 0에서 펌프 주의: 수리 키트 부족 1 → 발주 (필요 1 + 예비 1), 납기 5일 < 점검까지 8일", () => {
  const summary = spareSummary(runWith(1, { pump: { predicted: "caution" } }));
  assert.equal(summary.days, 8);
  const kit = row(summary, "pump-repair-kit");
  assert.deepEqual([kit.needed, kit.decision, kit.shortage, kit.orderQty, kit.slackDays, kit.orderKrw],
    [1, "order", 1, 2, 3, 2 * 830186]);
  assert.deepEqual(kit.neededBy, ["pump"]);
  assert.equal(summary.rows[0].partId, "pump-repair-kit");          // 발주가 필요한 부품이 맨 위
  assert.deepEqual([summary.orderCount, summary.reserveCount, summary.orderKrw], [1, 0, 2 * 830186]);
});

test("사전 확보 1세트면 같은 상황이 예약 + 보충 발주 1로 바뀐다", () => {
  const kit = row(spareSummary(runWith(2, { pump: { predicted: "caution" } })), "pump-repair-kit");
  assert.deepEqual([kit.usable, kit.decision, kit.shortage, kit.orderQty], [1, "reserve", 0, 1]);
});

test("납기가 점검까지 남은 날보다 길면 검토 (밸브 위험: 비례 밸브 납기 21일)", () => {
  const summary = spareSummary(runWith(1, { valve: { predicted: "risk" } }));
  const valve = row(summary, "proportional-valve");
  assert.deepEqual([valve.decision, valve.slackDays], ["review", 8 - 21]);
  assert.equal(row(summary, "return-filter-element").decision, "order");
});

test("냉각기 위험이면 축압기 예비품 안내는 보류된다 (FR-24·35)", () => {
  const summary = spareSummary(runWith(2, { cooler: { predicted: "risk" }, accumulator: { predicted: "caution" } }));
  assert.equal(row(summary, "accumulator-charging-kit").needed, 0);
  assert.match(summary.heldNote, /냉각기 위험/);
  assert.equal(row(summary, "oil-cooler").decision, "reserve");
});

test("필요한 부품이 없으면 모두 '필요 없음'이고, 재고 0인 사전 확보 권장 부품을 표시한다", () => {
  const summary = spareSummary(runWith(1, {}));
  assert.ok(summary.rows.every(item => item.decision === "none"));
  assert.equal(summary.orderKrw, 0);
  assert.deepEqual(summary.rows.filter(item => item.prestock).map(item => item.partId),
    ["pump-repair-kit", "return-filter-element", "proportional-valve"]);
});

test("판단을 담당자가 읽을 문장으로 바꾼다 (왜 · 무엇을 · 근거)", () => {
  const order = spareAdvice(row(spareSummary(runWith(1, { pump: { predicted: "caution" } })), "pump-repair-kit"));
  assert.equal(order.why, "유압 펌프 주의 판정");
  assert.equal(order.action, "2세트 발주 · 3일 안에 주문");
  assert.equal(order.detail, "보유 0세트로 1세트 부족합니다. 납기가 5일이라 3일 안에 주문해야 점검 전에 받습니다.");
  const reserve = spareAdvice(row(spareSummary(runWith(2, { pump: { predicted: "caution" } })), "pump-repair-kit"));
  assert.equal(reserve.action, "재고 1세트 예약");
  assert.match(reserve.detail, /보유 1세트로 충분합니다.*1세트 보충 발주를 권장/);
  const review = spareAdvice(row(spareSummary(runWith(1, { valve: { predicted: "risk" } })), "proportional-valve"));
  assert.equal(review.why, "제어 밸브 위험 판정");
  assert.equal(review.action, "검토 필요 · 지금 주문해도 늦음");
  assert.match(review.detail, /납기가 21일이라 지금 주문해도 점검보다 13일 늦습니다/);
});

test("메일에는 이번 점검에 필요한 부품만 화면 카드와 같은 문장으로 싣는다", () => {
  const notes = spareMailNotes(spareSummary(runWith(1, { valve: { predicted: "risk" } })));
  assert.deepEqual(notes.map(item => [item.partNo, item.decision]), [["GS-VLV-PD-06", "review"], ["GS-FLT-RE-10", "order"]]);
  assert.equal(notes[0].action, "검토 필요 · 지금 주문해도 늦음");
  assert.deepEqual(spareMailNotes(spareSummary(runWith(1, {}))), []);
});
