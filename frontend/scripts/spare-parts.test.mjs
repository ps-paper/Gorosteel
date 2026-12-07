// 예비품 가상 데이터(D10, FR-32~35, DR-12) 형식과 손 계산 정답(checks)을 검증한다.
// 화면 계산 함수를 만들면 같은 checks로 그 함수도 검증하면 된다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const data = JSON.parse(readFileSync(new URL("../src/spare-parts-virtual.json", import.meta.url), "utf8"));
const parts = new Map(data.parts.map(part => [part.partId, part]));
const scenarios = new Map(data.scenarios.map(scenario => [scenario.id, scenario]));
const partIn = (partId, scenarioId) => {
  const part = parts.get(partId);
  const override = scenarios.get(scenarioId).overrides[partId] ?? {};
  return { ...part, stock: { ...part.stock, ...override } };
};
const components = ["cooler", "valve", "pump", "accumulator"];
const severities = ["normal", "observe", "caution", "risk"];

// 요구사항 FR-33·FR-34의 계산식 그대로
function prepare(part, required, inspectionInDays) {
  const usable = part.stock.available - part.stock.reserved;
  const arriving = part.inbound.filter(item => item.arrivalInDays <= inspectionInDays).reduce((sum, item) => sum + item.qty, 0);
  const shortage = Math.max(0, required - usable - arriving);
  const orderSlackDays = inspectionInDays - part.leadTimeDays;
  const method = shortage === 0 ? "reserve" : orderSlackDays >= 0 ? "order" : "review";
  return { shortage, orderSlackDays, prepDeadlineInDays: inspectionInDays - part.leadTimeDays, method,
    estimatedCostKrw: required * part.unitPriceKrw };
}

test("부품마다 가상 여부와 단가 출처가 있다 (DR-12, NFR-12)", () => {
  for (const part of data.parts) {
    for (const key of ["partNo", "stock", "inbound", "leadTimeDays", "unitPrice"])
      assert.equal(typeof part.virtual[key], "boolean", `${part.partId}.virtual.${key}`);
    assert.ok(part.price.assumed ? part.virtual.unitPrice : /^https:\/\//.test(part.price.source), part.partId);
    if (!part.price.assumed)
      assert.equal(part.unitPriceKrw, Math.round(part.price.usd * data.fxAssumption.usdToKrw), part.partId);
    assert.ok(part.stock.reserved <= part.stock.available && part.leadTimeDays >= 0, part.partId);
  }
});

test("규칙의 부품·상태·후보가 모두 유효하다 (FR-35)", () => {
  for (const rule of data.rules) {
    assert.ok(components.includes(rule.component) && severities.includes(rule.severity), JSON.stringify(rule));
    for (const item of [...rule.candidates, ...(rule.alternatives ?? [])])
      assert.ok(parts.has(item.partId) && item.qty > 0, item.partId);
  }
  for (const rule of data.rules.filter(rule => rule.component === "accumulator")) {
    assert.equal(rule.lowConfidence, true, "축압기는 항상 신뢰도 낮음");
    if (rule.candidates.length) assert.deepEqual(rule.heldWhen, { component: "cooler", severity: "risk" });
  }
});

test("손 계산 정답과 계산식 결과가 같다 (FR-33, FR-34)", () => {
  assert.ok(data.checks.length >= 7);
  for (const check of data.checks) {
    const result = prepare(partIn(check.partId, check.scenario), check.required, check.inspectionInDays);
    for (const key of ["shortage", "orderSlackDays", "prepDeadlineInDays", "method", "estimatedCostKrw"])
      assert.equal(result[key], check[key], `${check.partId}.${key}`);
  }
  assert.deepEqual(new Set(data.checks.map(check => check.method)), new Set(["reserve", "order", "review"]));
});

test("요구사항 대표 예시: 펌프, 점검 8일, 납기 5일, 재고 0 → 부족 1, 여유 3일, 발주", () => {
  const result = prepare(parts.get("pump-repair-kit"), 1, 8);
  assert.deepEqual([result.shortage, result.orderSlackDays, result.method], [1, 3, "order"]);
});

test("사전 확보 시나리오: 펌프·밸브 주요 예비품 1세트 → 즉시 예약", () => {
  for (const [partId, override] of Object.entries(scenarios.get("prestock-1").overrides)) {
    assert.equal(parts.get(partId).prestockRecommended, true, partId);
    assert.equal(prepare(partIn(partId, "prestock-1"), 1, 8).method, "reserve", partId);
    assert.ok(override.available >= 1);
  }
  for (const part of data.parts.filter(part => part.partId.startsWith("accumulator") || part.partId === "oil-cooler"))
    assert.equal(part.prestockRecommended, false, "검증된 RUL이 없는 부품은 정기점검 기준");
});
