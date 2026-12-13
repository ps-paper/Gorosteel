import { alertSnapshot } from "./alert-rig-path";
import { detailSpecs } from "./component-detail";
import { maintenanceConfig, partSensorBaselines, recoveryOptions, sourceRow } from "./maintenance-dataset";
import { componentIndicators, formatIndicator, indicators } from "./component-sensors";
import { canRequestRepair, currentObservation, partStock, requestRepair, scheduledInspectionLabel } from "./maintenance-simulation";
import type { MaintenanceAlert, MaintenanceRun, Observation } from "./maintenance-simulation";
import type { ComponentId } from "./monitoring";
import { equipment, statusText } from "./monitoring";
import { defaultStockScenario, formatKrw, preparePart, sparePart, spareParts } from "./spare-parts";
import type { PartOrder, PartRequirement, SparePart, StockScenario } from "./spare-parts";
import { virtualFieldScenario } from "./virtual-field-scenarios";

/*
 * 예방정비 점검 리포트 (알림 한 건마다 하나).
 * 경보 근거(evidence) → 현장 점검 체크리스트(가상 현장 시나리오로 자동 기입) → 조치 선택과 부품·비용 견적
 * → 발주 → 정비 제출(복구 확인은 maintenance-simulation.verifyRepair)까지의 내용을 운전 기록 안에 저장한다.
 * 예비품 재고·단가·납기는 가상 데이터(D10, spare-parts-virtual.json).
 */

// 예비품마다 현장에서 확인할 교체 조건(체크리스트 문구).
const checksByPart: Record<string, string> = {
  "pump-repair-kit": "내부 누설 확인 및 하우징·축 재사용 가능 여부",
  "pump-unit": "기어·하우징의 심한 마모 또는 수리비가 신품의 절반을 초과하는지 확인",
  "return-filter-element": "필터 차압 상승 또는 오염 확인",
  "proportional-valve": "오염 조치 후에도 밸브 전환 응답 이상 지속 여부",
  "oil-cooler": "코어 청소와 팬 점검 후에도 냉각 효율 저하 지속 여부",
  "accumulator-charging-kit": "질소 예압 저하 및 충전 공구 추가 확보 필요 여부",
  "accumulator-bladder-kit": "가스 밸브 코어 점검 후 블래더 손상 징후 확인",
};

type Rule = {
  component: string; severity: string; work: string; note?: string; lowConfidence?: boolean;
  candidates: PartRequirement[]; alternatives?: PartRequirement[];
  heldWhen?: { component: string; severity: string };
};
const rules: Rule[] = spareParts.rules;
export type CheckResult = "normal" | "abnormal" | "unknown";
export type WorkResult = "complete" | "partial" | "unresolved" | "review" | "held";
export type InspectionDraft = {
  step: number; technician: string; symptoms: string; cause: string; notes: string;
  checks: Record<string, { result: CheckResult; note: string }>;
  actionId?: string; reason: string; outcome?: WorkResult; performed: string;
  scenario: StockScenario;
  reviewedCycle?: number; reviewedLevel?: MaintenanceAlert["level"];
  fieldFinding?: string; recommendedActionId?: string; recommendation?: string;
};
export type InspectionEvidence = {
  cycle: number; source: number; frame?: Observation; level: MaintenanceAlert["level"]; decision?: string;
  margin?: number; nextInspection?: number; rank?: number; initialCycle: number; initialSource: number;
  scheduled?: boolean; safetyMarginMinutes?: number; safetyMarginReason?: string; decisionRulLowerMinutes?: number;
};
type PreparedPart = ReturnType<typeof preparePart> & { part: SparePart; qty: number; orderQty: number };
type InspectionOrder = PartOrder;
type InspectionAction = {
  id: string; name: string; work: string; condition: string; requiredChecks: string[];
  parts: PartRequirement[];
};
export type InspectionSubmission = {
  id: string; at: number; action: InspectionAction; evidence: InspectionEvidence; draft: InspectionDraft;
  parts: PreparedPart[]; estimatedCostKrw?: number; estimatedOrderKrw?: number; repairIndex: number;
  verificationIndices: number[]; checklist: { id: string; label: string }[];
};
export type InspectionReport = {
  id: string; runId: string; alertId: string; part: ComponentId; createdAt: number; updatedAt: number;
  evidence: InspectionEvidence; draft: InspectionDraft; submissions: InspectionSubmission[];
  orders?: InspectionOrder[];
  // 정비 대기(사용자 요청): 부품 입고를 기다리며 다른 알림과 묶어 마지막 입고 사이클에 함께 정비한다.
  pendingRepair?: { at: number; cycle: number; level: MaintenanceAlert["level"] };
  // 정기점검 자동 처리(사용자 요청): 정기점검이 리포트를 채우고 발주·정비 완료까지 대신한 결과.
  // waiting: 발주 후 입고 대기(입고 사이클에 자동 정비), completed: 정기점검 완료.
  // 알림 발생·단계 상승 때 이상 부품을 자동 발주한 단계(같은 단계에서는 한 번만).
  autoOrder?: { level: MaintenanceAlert["level"]; cycle: number };
  autoResult?: { kind: "waiting" | "completed"; cycle: number; at: number; parts?: PartRequirement[]; note?: string;
    trigger?: "regular" | "deadline" | "early";
    // 정비 직후 표본에서 본 복구 확인(모델 판정). repairCycle: 실제 정비한 사이클(입고 대기였다면 입고 사이클).
    recovery?: { repairCycle: number; source: number; predicted?: string; health?: number } };
};

/** 리포트 근거: 경보가 처음 뜬(또는 단계가 오른) 사이클의 관측·판단·순위를 고정해 둔다. */
export function reportEvidence(run: MaintenanceRun, alert: MaintenanceAlert, rank?: number): InspectionEvidence {
  const { cycle, source, frame } = alertSnapshot(run, alert);
  return { cycle, source, frame, level: alert.level, decision: alert.decision, margin: alert.margin,
    scheduled: alert.scheduled, safetyMarginMinutes: alert.safetyMarginMinutes, safetyMarginReason: alert.safetyMarginReason,
    decisionRulLowerMinutes: alert.decisionRulLowerMinutes,
    nextInspection: run.nextInspection, rank: alert.initialRank ?? rank, initialCycle: alert.cycle, initialSource: alert.source };
}

/** 새 리포트: 근거를 고정하고 현장 점검 초안을 자동으로 채운다. */
export function newInspectionReport(run: MaintenanceRun, alert: MaintenanceAlert, rank: number, at: number): InspectionReport {
  return { id: alert.id, runId: run.id, alertId: alert.id, part: alert.part, createdAt: at, updatedAt: at,
    evidence: reportEvidence(run, alert, rank), submissions: [],
    draft: { ...automaticInspection(run, alert), step: 0, notes: "", performed: "",
      scenario: inspectionStockScenario(run) } };
}

export function inspectionStockScenario(run: MaintenanceRun) {
  return run.inspectionStockScenario ?? defaultStockScenario;
}

/** 고를 수 있는 조치와 체크리스트. D10 규칙의 부품 교체·대체 부품·부품 없이 점검·보류를 만들고,
 * D12 조건(냉각기 위험 중 축압기)이면 부품 교체를 빼며, 정기점검 연계 주의 경보는 '정기점검 연계' 하나만 둔다. */
export function inspectionOptions(run: MaintenanceRun, alert: MaintenanceAlert) {
  const rule = rules.find(entry => entry.component === alert.part && entry.severity === alert.level);
  const hold = rule?.heldWhen;
  const held = !!hold && run.alerts.some(item => item.part === hold.component &&
    item.level === hold.severity && item.resolvedAt === undefined);
  const candidates = rule?.candidates ?? [];
  const alternatives = rule?.alternatives ?? [];
  const actions: InspectionAction[] = [
    { id: "no-parts", name: alert.part === "cooler" ? "코어 청소 및 팬 점검" : "부품 없이 점검·조정",
      work: candidates.length ? detailSpecs[alert.part].reason : rule?.work ?? detailSpecs[alert.part].reason,
      condition: "점검 결과에 근거해 부품 사용 없이 수행한 작업을 기록합니다.", requiredChecks: [], parts: [] },
    { id: "review", name: "추가 점검 또는 작업 보류", work: rule?.work ?? detailSpecs[alert.part].reason,
      condition: "원인 미확정 또는 부품 미확보", requiredChecks: [], parts: [] },
  ];
  if (rule && !held && candidates.length) {
    actions.splice(1, 0, { id: "repair", name: candidates.map(item => sparePart(item.partId)?.name ?? item.partId).join(" + "),
      work: rule.work, condition: rule.note ?? "정비원이 교체 조건을 확인한 경우",
      requiredChecks: candidates.map(item => item.partId), parts: candidates },
    ...alternatives.map(item => ({ id: item.partId, name: `대체 검토 · ${sparePart(item.partId)?.name ?? item.partId}`,
      work: rule.work, condition: item.when ?? "정비 담당자 확인", requiredChecks: [item.partId], parts: [item] })));
  }
  const checklist = componentIndicators[alert.part].primary.map(metric =>
    ({ id: `sensor-${metric}`, label: `${indicators[metric].name} (${metric})` }));
  checklist.push(...detailSpecs[alert.part].checks.map((label, index) => ({ id: `check-${index}`, label })));
  if (!held) checklist.push(...[...candidates, ...alternatives].map(item =>
    ({ id: item.partId, label: checksByPart[item.partId] ?? sparePart(item.partId)?.name ?? item.partId })));
  const planned: InspectionAction = { id: "scheduled", name: scheduledInspectionLabel,
    work: "운전 상태를 계속 확인하고 다음 정기점검에서 구성품을 점검합니다.",
    condition: alert.decision ?? "위험 진입 RUL 하한과 안전 여유 충족", requiredChecks: [], parts: [] };
  return { actions: alert.scheduled && alert.level === "caution" ? [planned] : actions,
    checklist, held, lowConfidence: !!rule?.lowConfidence, work: rule?.work, note: rule?.note };
}

/** 시스템 자동 점검: 가상 현장 시나리오로 체크 결과를 채우고, 이상으로 나온 부품에 맞는 권장 조치를 고른다. */
export function automaticInspection(run: MaintenanceRun, alert: MaintenanceAlert) {
  const { cycle, source, frame } = reportEvidence(run, alert);
  const row = sourceRow(source);
  const reading = frame?.models[alert.part];
  const diagnosis = reading?.reference?.predicted;
  const health = reading?.reference?.health ?? reading?.health;
  const options = inspectionOptions(run, alert);
  const scenario = row ? virtualFieldScenario(alert.part, alert.level, run.seed) : undefined;
  const checks: InspectionDraft["checks"] = Object.fromEntries(options.checklist.map(item => {
    const finding = item.id.startsWith("check-") ? scenario?.findings[Number(item.id.slice(6))] : scenario?.parts[item.id];
    return [item.id, finding ? { result: finding[0], note: finding[1] }
      : { result: "unknown", note: "점검 근거 미확보" }];
  }));
  for (const metric of componentIndicators[alert.part].primary) {
    const measured = row?.features[metric];
    const baseline = partSensorBaselines[alert.part][metric];
    const id = `sensor-${metric}`;
    if (measured === undefined || !Number.isFinite(measured) || !baseline) {
      checks[id] = { result: "unknown", note: "센서값 또는 정상 참고 범위 미확보" };
      continue;
    }
    const outside = measured < baseline.min || measured > baseline.max;
    checks[id] = { result: outside ? "abnormal" : "normal",
      note: `${formatIndicator(metric, measured)} · 정상 참고 범위(정상 표본 5~95%) ${formatIndicator(metric, baseline.min)} ~ ${formatIndicator(metric, baseline.max)}` };
  }
  const measured = componentIndicators[alert.part].primary.filter(metric => checks[`sensor-${metric}`]?.result !== "unknown");
  const deviations = measured.filter(metric => checks[`sensor-${metric}`].result === "abnormal");
  const assessment = diagnosis ? `LDA 판정 ${statusText[diagnosis]}` :
    reading?.predicted ? `운전 판정 ${statusText[reading.predicted]}` : "모델 판정 미확보";
  const symptoms = [
    `시뮬레이션 ${cycle}사이클에서 ${statusText[alert.level]} 경보가 발생했습니다(UCI 원본 ${source + 1}사이클). 기록된 진단은 ‘${assessment}’입니다.`,
    health === undefined ? undefined : `건강지수는 ${health.toFixed(2)}입니다.`,
    reading?.rulUnit === "virtual-minutes" && reading.rulLimit === "risk-entry" && reading.rulLowerMinutes !== undefined
      ? `기록된 위험 진입 RUL 하한은 ${Math.round(reading.rulLowerMinutes / maintenanceConfig.minutesPerCycle * 10) / 10}일입니다.` : undefined,
    !measured.length ? "비교할 센서값 또는 정상 참고 범위가 확보되지 않았습니다."
      : deviations.length ? `${deviations.map(metric => `${indicators[metric].name}(${formatIndicator(metric, row?.features[metric])})`).join(", ")} 측정값이 정상 참고 범위를 벗어났습니다.`
      : "확인 가능한 주요 센서값은 정상 참고 범위 안에 있었습니다.",
  ].filter(Boolean).join(" ");
  const action = options.actions.find(item => item.id === "scheduled" || (item.id === scenario?.actionId
    && item.requiredChecks.every(id => checks[id]?.result === "abnormal")));
  const recommendation = action?.id === "scheduled" ? `${action.condition} ${action.work}`
    : options.held ? spareParts.messages.heldByCoolerRisk
    : (action && scenario?.reason) || "확인 가능한 근거가 부족하므로 추가 점검 후 조치를 결정하는 편이 적절합니다.";
  const actionId = action?.id ?? "review";
  return { technician: "시스템 점검", symptoms, cause: scenario?.observation ?? "점검 조건 미확보", checks,
    fieldFinding: scenario?.observation, recommendedActionId: actionId, recommendation, actionId, reason: recommendation };
}

/** 다음 정기점검까지 남은 일수(운전 시간 정보가 없으면 가상 데이터의 기본값). */
export function inspectionDays(run: MaintenanceRun) {
  const days = run.timing?.cyclesPerDay ?? maintenanceConfig.cyclesPerDay;
  return Number.isFinite(run.nextInspection) && days > 0
    ? { days: Math.max(0, run.nextInspection - run.observations.length) / days, fallback: false }
    : { days: spareParts.scenario.inspectionInDays, fallback: true };
}

function sum(parts: PreparedPart[], key: "estimatedCostKrw" | "estimatedOrderKrw" | "stockValueKrw" | "inboundValueKrw") {
  if (parts.some(part => part[key] === undefined)) return undefined;
  return parts.reduce((total, part) => total + (part[key] ?? 0), 0);
}

/** 조치 견적: 품목별 재고·입고·납기로 지금 정비 가능 여부, 준비 일수, 부품비와 보충 발주액(필요 + 예비 1 - 가용 - 입고 예정)을 낸다. */
export function estimateAction(run: MaintenanceRun, action: InspectionAction, scenario: StockScenario) {
  const days = inspectionDays(run);
  const parts = action.parts.flatMap(({ partId, qty }) => {
    // 공용 장부: 시나리오 재고, 수동 리포트·정기점검이 쓴 부품, 모든 발주를 함께 본다.
    const stock = partStock(run, partId, scenario);
    if (!stock) return [];
    const { part, pending } = stock;
    const prepared = preparePart(part, qty, days.days);
    const usable = part.stock.available - part.stock.reserved;
    const orderQty = Math.max(0, qty + 1 - usable - pending.reduce((total, order) => total + order.qty, 0));
    return [{ part, qty, ...prepared, orderQty,
      estimatedOrderKrw: orderQty === 0 ? 0 : Number.isFinite(part.unitPriceKrw) ? orderQty * part.unitPriceKrw : undefined }];
  });
  const complete = parts.length === action.parts.length;
  return { parts, days, complete, available: complete && parts.every(item => item.onHand >= item.qty),
    readyInDays: complete ? Math.max(0, ...parts.map(item => item.readyInDays)) : undefined,
    estimatedCostKrw: complete ? sum(parts, "estimatedCostKrw") : undefined,
    estimatedOrderKrw: complete ? sum(parts, "estimatedOrderKrw") : undefined,
    stockValueKrw: complete ? sum(parts, "stockValueKrw") : undefined,
    inboundValueKrw: complete ? sum(parts, "inboundValueKrw") : undefined };
}

/** 보충이 필요한 품목만 발주 기록으로 만든다. 입고 사이클 = 지금 + 납기(일) × 하루 사이클 수. */
function makeOrders(run: MaintenanceRun, report: InspectionReport, parts: PreparedPart[], at: number) {
  const cyclesPerDay = run.timing?.cyclesPerDay ?? maintenanceConfig.cyclesPerDay;
  return parts.filter(item => item.orderQty > 0).map((item, index): InspectionOrder => ({
    id: `${report.id}:${(report.orders?.length ?? 0) + index}`, partId: item.part.partId,
    name: item.part.name, unit: item.part.unit, qty: item.orderQty, costKrw: item.estimatedOrderKrw, at,
    arrivalCycle: run.observations.length + Math.ceil(item.part.leadTimeDays * cyclesPerDay),
  }));
}

/** '부품 발주' 버튼: 현재 경보 근거를 확인했고 교체 조건이 '이상'으로 확인된 경우에만 부족분을 발주한다. */
export function orderInspectionParts(run: MaintenanceRun, reportId: string, at: number) {
  const report = run.inspectionReports?.find(item => item.id === reportId);
  const alert = run.alerts.find(item => item.id === report?.alertId);
  if (!report || !alert || alert.resolvedAt !== undefined || run.verifying ||
      run.status === "STOPPED" || run.status === "COMPLETED") return run;
  const evidence = reportEvidence(run, alert);
  if (report.draft.reviewedCycle !== evidence.cycle || report.draft.reviewedLevel !== evidence.level) return run;
  const draft = { ...report.draft, ...automaticInspection(run, alert) };
  const action = inspectionOptions(run, alert).actions.find(item => item.id === draft.actionId);
  if (!action || action.requiredChecks.some(id => draft.checks[id]?.result !== "abnormal")) return run;
  const scenario = inspectionStockScenario(run);
  const quote = estimateAction(run, action, scenario);
  if (!quote.complete) return run;
  const orders = makeOrders(run, report, quote.parts.filter(item => item.onHand < item.qty), at);
  if (!orders.length) return run;
  return storeInspectionReport({ ...run, inspectionStockScenario: scenario },
    { ...report, draft, updatedAt: at, orders: [...report.orders ?? [], ...orders] });
}

/** 정비 제출을 막는 이유(없으면 undefined): 근거 미확인, 체크 미완료, 부품 미확보 등. 화면에 그대로 보인다. */
export function inspectionBlock(run: MaintenanceRun, alert: MaintenanceAlert, report: InspectionReport) {
  const { draft } = report;
  const options = inspectionOptions(run, alert);
  const action = options.actions.find(item => item.id === draft.actionId);
  if (alert.waitingParts && alert.resolvedAt === undefined)
    return `정기점검에서 발주한 부품을 기다리는 중입니다 · ${Math.max(0, alert.waitingParts.arrivalCycle - run.observations.length)}일 후 입고 예정`;
  if (!canRequestRepair(run, alert)) return "현재 운전 상태에서는 복구 확인을 실행할 수 없습니다.";
  const evidence = reportEvidence(run, alert);
  if (draft.reviewedCycle !== evidence.cycle || draft.reviewedLevel !== evidence.level) return "진단 근거 단계에서 현재 경보의 근거를 다시 확인하세요.";
  const row = sourceRow(currentObservation(run)?.source);
  const index = equipment.findIndex(item => item.id === alert.part);
  if (!row || (row.labels[index] !== equipment[index].baseline && !recoveryOptions(row.labels).some(edge => edge.part === alert.part)))
    return "현재 상태에 맞는 개별 복구 표본이 부족합니다.";
  if (!sourceRow(evidence.source)) return "알림 시점의 원본 표본이 없어 점검 근거를 확인할 수 없습니다.";
  if (!action || action.id === "review" || !draft.reason.trim()) return "추가 점검이 필요해 정비를 실행할 수 없습니다.";
  if (action.requiredChecks.some(id => draft.checks[id]?.result !== "abnormal")) return "선택한 조치에 필요한 이상을 먼저 확인하세요.";
  const last = report.submissions.at(-1);
  if (last?.action.id === action.id) return "이미 수행한 조치입니다. 기존 조치의 복구 확인을 다시 실행하세요.";
  const estimate = estimateAction(run, action, inspectionStockScenario(run));
  if (!estimate.complete) return "필요한 부품의 재고 또는 납기 정보가 미확보 상태입니다.";
  if (!estimate.available) return "현재 재고로 부품을 확보할 수 없습니다. 입고 후 정비를 진행하세요.";
}

/** 작업 내용·비고 문장 자동 작성(예정형/완료형). */
export function inspectionWorkSummary(part: ComponentId, action: InspectionAction, estimate: ReturnType<typeof estimateAction>,
  completed = false) {
  const parts = estimate.parts.map(item => `${item.part.name} ${item.qty}${item.part.unit}`);
  const replenishment = estimate.parts.filter(item => item.orderQty > 0)
    .map(item => `${item.part.name} ${item.orderQty}${item.part.unit}`);
  const metrics = componentIndicators[part].primary.map(metric => indicators[metric].name).join("·");
  const operation = parts.length ? (completed ? `${parts.join(", ")}을(를) 사용해 선택한 정비를 수행했습니다.`
    : `${parts.join(", ")}을(를) 사용해 정비할 예정입니다.`) :
    completed ? `‘${action.name}’ 작업을 수행했습니다. 사용 부품은 없습니다.` :
      `‘${action.name}’ 작업을 진행할 예정입니다. 필요한 부품은 없습니다.`;
  const cost = `${completed ? "사용" : "예상"} 부품비는 ${formatKrw(estimate.estimatedCostKrw)}입니다.`;
  return {
    performed: action.id === "review" ? action.condition : !estimate.available && !completed
      ? `${operation} 부품 입고와 재고 확보가 필요합니다.` : operation,
    notes: action.id === "review" ? "추가 점검 결과를 확인한 뒤 조치를 다시 선택하세요." : [
      cost,
      replenishment.length ? `${replenishment.join(", ")} 발주 ${completed ? "등록" : "예정"}액은 ${formatKrw(estimate.estimatedOrderKrw)}입니다.` : "",
      `복구 확인에서는 ${metrics} 및 구성품 판정을 확인합니다.`,
    ].filter(Boolean).join(" "),
  };
}

/** 리포트 저장(같은 id는 교체). 정기점검 연계 주의 경보는 근거를 최신 관측으로 갱신한다. */
export function storeInspectionReport(run: MaintenanceRun, report: InspectionReport) {
  const reports = run.inspectionReports ?? [];
  const alert = run.alerts.find(item => item.id === report.alertId);
  if (report.runId !== run.id || !alert) return run;
  const saved = alert.scheduled && alert.level === "caution" && alert.resolvedAt === undefined
    ? { ...report, evidence: reportEvidence(run, alert, report.evidence.rank) } : report;
  return { ...run, inspectionReports: [...reports.filter(item => item.id !== report.id), saved] };
}

/** 정비 제출: 조치와 사용 부품·보충 발주를 기록하고 정비 요청(requestRepair)으로 복구 확인을 시작한다.
 * retry는 같은 조치로 복구 확인만 다시, batch는 정비 대기 묶음에서 미리 확정한 조치로 정비. */
export function submitInspection(run: MaintenanceRun, reportId: string, at: number, retry: boolean, batch = false) {
  const saved = run.inspectionReports?.find(item => item.id === reportId);
  const alert = run.alerts.find(item => item.id === saved?.alertId);
  if (!saved || !alert || !canRequestRepair(run, alert)) return run;
  const report = retry ? saved : { ...saved, draft: { ...saved.draft, ...automaticInspection(run, alert) } };
  const prior = report.submissions.at(-1);
  const repairIndex = run.repairs.length;
  const previousAttempt = prior && run.repairs[prior.verificationIndices.at(-1) ?? prior.repairIndex];
  if (retry && (!prior || !previousAttempt || previousAttempt.result === "confirmed")) return run;
  if (!retry && !batch && inspectionBlock(run, alert, report)) return run;
  const action = inspectionOptions(run, alert).actions.find(item => item.id === report.draft.actionId);
  if (!retry && !action) return run;
  // 일괄 정비: 정비 대기 때 확정한 조치를 그대로 쓴다. 입고가 끝나 재고가 있어야 한다.
  if (batch && (!action || action.id === "review" || action.id === "scheduled" ||
    !estimateAction(run, action, inspectionStockScenario(run)).available)) return run;
  const next = requestRepair(run, alert.id, at);
  if (next === run) return run;
  const scenario = inspectionStockScenario(run);
  const updated = [...report.submissions];
  let orders = report.orders;
  if (retry && prior) updated[updated.length - 1] = { ...prior, verificationIndices: [...prior.verificationIndices, repairIndex] };
  if (!retry && action) {
    const estimate = estimateAction(run, action, scenario);
    const replenishment = makeOrders(run, report, estimate.parts, at);
    if (replenishment.length) orders = [...orders ?? [], ...replenishment];
    updated.push({ id: `${report.id}:${repairIndex}`, at, action, evidence: reportEvidence(run, alert, report.evidence.rank),
      draft: { ...report.draft, ...inspectionWorkSummary(alert.part, action, estimate, true), outcome: "complete", scenario },
      parts: estimate.parts, estimatedCostKrw: estimate.estimatedCostKrw,
      estimatedOrderKrw: estimate.estimatedOrderKrw, repairIndex, verificationIndices: [repairIndex],
      checklist: inspectionOptions(run, alert).checklist });
  }
  return storeInspectionReport({ ...next, inspectionStockScenario: scenario },
    { ...report, submissions: updated, orders, updatedAt: at, pendingRepair: undefined,
      draft: retry ? report.draft : { ...report.draft, outcome: undefined, performed: "" } });
}

/** 자동 처리 주체 이름: 정기점검 / 정비 기한 자동 정비 / RUL 근거 없는 조기점검 자동 정비. */
export const autoResultLabel = (trigger?: "regular" | "deadline" | "early") =>
  trigger === "deadline" ? "기한 자동 정비" : trigger === "early" ? "조기 자동 정비" : "정기점검";

/** 리포트 목록에 보일 진행 상태 한 줄. */
export function inspectionStatus(run: MaintenanceRun, report: InspectionReport) {
  const submission = report.submissions.at(-1);
  const repair = submission && run.repairs[submission.verificationIndices.at(-1) ?? submission.repairIndex];
  if (run.verifying === report.alertId) return "복구 검증 중";
  const resolved = run.alerts.find(item => item.id === report.alertId)?.resolvedAt !== undefined;
  if (report.autoResult?.kind === "completed" && resolved) return `${autoResultLabel(report.autoResult.trigger)} 완료`;
  if (report.autoResult?.kind === "waiting" && !resolved) return `${autoResultLabel(report.autoResult.trigger)} · 입고 대기`;
  if (repair?.result === "confirmed") return "정상 복구";
  const alert = run.alerts.find(item => item.id === report.alertId);
  if (alert?.scheduled && alert.level === "caution")
    return alert.resolvedAt === undefined ? scheduledInspectionLabel : "정기점검에서 확인 완료";
  if (alert?.resolvedAt !== undefined) return "알림 해소 · 수동 정비 미확정";
  if (repair) return "복구 실패";
  if (report.draft.outcome === "held" || report.draft.actionId === "review") return "재점검 필요";
  if (report.draft.step === 3 && report.draft.actionId) return "정비 확인 대기";
  return report.draft.step >= 2 && report.draft.actionId ? "조치 확정" : "점검 작성 중";
}
