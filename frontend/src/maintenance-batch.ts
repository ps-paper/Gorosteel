import { automaticInspection, inspectionOptions, inspectionStockScenario, newInspectionReport, reportEvidence, storeInspectionReport, submitInspection } from "./inspection-report";
import type { InspectionReport } from "./inspection-report";
import { maintenanceConfig } from "./maintenance-dataset";
import { abnormalParts, activeMaintenanceAlerts, advanceMaintenance, completeAutomaticInspection, partStock, rankMaintenance, requestRepair, requiresMaintenance, setMaintenancePaused, verifyRepair } from "./maintenance-simulation";
import type { MaintenanceAlert, MaintenanceRun, ModelLookup, Observation } from "./maintenance-simulation";
import type { ComponentId } from "./monitoring";
import { equipment } from "./monitoring";

/*
 * 정비 대기 묶음(사용자 요청, decisions-log 참고).
 * - 부품을 발주해 입고를 기다리는 알림은 "정비 완료 및 복구 확인"을 누를 수 있다.
 *   다른 즉시점검 알림이 남아 있으면 대신 "정비 대기"로 묶어 둔다(보류·예정 점검은 세지 않는다).
 * - 마지막 즉시점검 알림을 완료하거나 알림센터의 "대기 정비 실행"을 누르면, 묶음 전체에서 가장 늦은 입고 사이클까지
 *   빠른 진행(중간 사이클도 모두 계산)한 뒤 묶음을 한 번에 정비한다. 실행 끝을 넘으면 마지막 정비 가능 사이클에 맞춘다.
 * - 빠른 진행 중 묶음 밖 설비에서 새 즉시점검 알림이 생기면 멈춘다. 묶음 설비의 단계 상승으로는 멈추지 않고 기록만 남긴다.
 */

const cycleOf = (run: MaintenanceRun) => run.observations.length;
// 마지막 사이클에 도달하면 운전이 완료 처리되므로, 실행 끝 정비는 그 직전 사이클에서 한다.
const lastRepairCycle = () => maintenanceConfig.cycles - 1;
const name = (alert: MaintenanceAlert) => equipment.find(item => item.id === alert.part)?.name ?? alert.part;

/** '정비 대기'로 묶어 둔 리포트(경보가 아직 열려 있는 것만). */
export function pendingReports(run: MaintenanceRun) {
  return (run.inspectionReports ?? []).filter(report => report.pendingRepair &&
    run.alerts.some(alert => alert.id === report.alertId && alert.resolvedAt === undefined));
}

export const isPendingRepair = (run: MaintenanceRun, alertId: string) =>
  pendingReports(run).some(report => report.alertId === alertId);

/** 아직 처리하지 않은 즉시점검 알림(정비 대기·정기점검 부품 대기·보류·예정 점검 제외). */
export function openImmediateAlerts(run: MaintenanceRun, exceptId?: string) {
  return activeMaintenanceAlerts(run).filter(alert => alert.id !== exceptId && requiresMaintenance(alert) &&
    !alert.waitingParts && !isPendingRepair(run, alert.id));
}

/** 조치에 필요한 부품이 모두 확보되는 사이클. 재고만으로 되면 현재 사이클, 발주가 부족하면 undefined. */
export function reportArrivalCycle(run: MaintenanceRun, report: InspectionReport) {
  const alert = run.alerts.find(item => item.id === report.alertId);
  if (!alert) return undefined;
  const action = inspectionOptions(run, alert).actions.find(item => item.id === report.draft.actionId);
  if (!action || action.id === "review" || action.id === "scheduled") return undefined;
  const scenario = inspectionStockScenario(run);
  let arrival = cycleOf(run);
  for (const { partId, qty } of action.parts) {
    const stock = partStock(run, partId, scenario);
    if (!stock) return undefined;
    let have = stock.usable;
    if (have >= qty) continue;
    let reached: number | undefined;
    for (const order of [...stock.pending].sort((a, b) => a.arrivalCycle - b.arrivalCycle)) {
      have += order.qty;
      if (have >= qty) { reached = order.arrivalCycle; break; }
    }
    if (reached === undefined) return undefined;
    arrival = Math.max(arrival, reached);
  }
  return arrival;
}

/** 묶음(정비 대기 + 지금 리포트)의 목표 사이클. */
export function batchTarget(run: MaintenanceRun, extra?: InspectionReport) {
  const reports = [...pendingReports(run).filter(item => item.id !== extra?.id), ...(extra ? [extra] : [])];
  if (!reports.length) return undefined;
  const arrivals = reports.map(report => reportArrivalCycle(run, report));
  if (arrivals.some(value => value === undefined)) return undefined;
  const latest = Math.max(...arrivals as number[]);
  return { latest, target: Math.min(latest, lastRepairCycle()), capped: latest > lastRepairCycle(), count: reports.length };
}

// 정비 대기를 걸고 풀 수 있는 상태: 운전·일시정지·정비 필요이고, 복구 확인·오류·빠른 진행 중이 아닐 때.
const operable = (run: MaintenanceRun) => ["RUNNING", "PAUSED", "MAINTENANCE_REQUIRED"].includes(run.status) &&
  !run.verifying && !run.issue && !(run.batchRepair && run.batchRepair.stoppedAt === undefined);

/** 리포트를 '정비 대기'로 묶는다(부품 입고 사이클이 정해진 경우만). */
export function holdRepair(run: MaintenanceRun, reportId: string, at: number): MaintenanceRun {
  const report = run.inspectionReports?.find(item => item.id === reportId);
  const alert = run.alerts.find(item => item.id === report?.alertId);
  if (!report || !alert || alert.resolvedAt !== undefined || !operable(run) || reportArrivalCycle(run, report) === undefined) return run;
  const next = storeInspectionReport(run, { ...report, updatedAt: at, pendingRepair: { at, cycle: cycleOf(run), level: alert.level } });
  return { ...next, events: [...next.events, { kind: "parts-wait", part: alert.part, cycle: cycleOf(run), at,
    message: `${name(alert)} 정비 대기 · 다른 알림 처리 후 입고 사이클에 함께 정비` }] };
}

/** 정비 대기 해제(빠른 진행 중에는 풀 수 없다). */
export function releaseHold(run: MaintenanceRun, reportId: string, at: number): MaintenanceRun {
  const report = run.inspectionReports?.find(item => item.id === reportId);
  if (!report?.pendingRepair || (run.batchRepair && run.batchRepair.stoppedAt === undefined)) return run;
  return storeInspectionReport(run, { ...report, updatedAt: at, pendingRepair: undefined });
}

/** 묶음 정비 시작: 목표 사이클이 지금이면 바로 정비하고, 아니면 빠른 진행을 건다. */
export function startBatchRepair(run: MaintenanceRun, reportId: string | undefined, at: number, lookup: ModelLookup): MaintenanceRun {
  if (!["RUNNING", "PAUSED", "MAINTENANCE_REQUIRED"].includes(run.status) || run.verifying || run.issue) return run;
  let next = run;
  if (reportId) {
    const report = run.inspectionReports?.find(item => item.id === reportId);
    const alert = run.alerts.find(item => item.id === report?.alertId);
    if (!report || !alert || alert.resolvedAt !== undefined) return run;
    if (!report.pendingRepair) next = storeInspectionReport(run, { ...report, updatedAt: at,
      pendingRepair: { at, cycle: cycleOf(run), level: alert.level } });
  }
  const plan = batchTarget(next);
  if (!plan) return run;
  next = { ...next, batchRepair: { target: plan.target, capped: plan.capped, at, from: cycleOf(next) } };
  if (plan.target <= cycleOf(next)) return executeBatch(next, at, lookup);
  next = { ...next, events: [...next.events, { kind: "resume", cycle: cycleOf(next), at,
    message: `정비 대기 ${plan.count}건 · ${plan.target.toLocaleString("ko-KR")} Cycle 입고까지 빠른 진행` }] };
  return forceRunning(next, at);
}

/** 빠른 진행을 멈춘다(중단 버튼). 정비 대기 표시는 남는다. */
export function stopBatchRepair(run: MaintenanceRun, at: number): MaintenanceRun {
  if (!run.batchRepair) return run;
  const paused = setMaintenancePaused({ ...run, batchRepair: undefined }, true, at);
  return { ...paused, events: [...paused.events, { kind: "pause", cycle: cycleOf(run), at, message: "정비 대기 빠른 진행 중단" }] };
}

/** 빠른 진행을 위해 일시정지·정비 필요 상태를 운전 중으로 돌린다(대기 시간은 정산). */
function forceRunning(run: MaintenanceRun, at: number): MaintenanceRun {
  if (run.status === "RUNNING") return { ...run, manualPause: false, riskPaused: false };
  if (run.status === "PAUSED") return { ...setMaintenancePaused(run, false, at), riskPaused: false };
  if (run.status === "MAINTENANCE_REQUIRED") return { ...run, status: "RUNNING", manualPause: false, riskPaused: false,
    runningSince: at, waitingSince: undefined,
    waitingMs: run.waitingMs + (run.waitingSince !== undefined ? Math.max(0, at - run.waitingSince) : 0) };
  return run;
}

/** 빠른 진행 한 번(최대 count 사이클). 정기점검 자동 정비(AUTO_INSPECTING)는 기존 흐름이 끝낸 뒤 이어 간다. */
export function advanceBatch(run: MaintenanceRun, count: number, at: number, lookup: ModelLookup): MaintenanceRun {
  const batch = run.batchRepair;
  if (!batch || batch.stoppedAt !== undefined) return run;
  if (!pendingReports(run).length) return { ...run, batchRepair: undefined };
  const parts = new Set(pendingReports(run).flatMap(report => run.alerts.filter(alert => alert.id === report.alertId).map(alert => alert.part)));
  for (let index = 0; index < count; index++) {
    if (cycleOf(run) >= batch.target) return executeBatch(run, at, lookup);
    if (run.status === "PAUSED" || run.status === "MAINTENANCE_REQUIRED") run = forceRunning(run, at);
    if (run.status !== "RUNNING") return run;
    const before = new Map(run.alerts.map(alert => [alert.id, alert]));
    run = afterCycle(advanceMaintenance(run, at, lookup), at, lookup);
    if (run.status === "COMPLETED" || run.status === "STOPPED") return { ...run, batchRepair: undefined };
    const fresh = run.alerts.find(alert => !parts.has(alert.part) && alert.resolvedAt === undefined && requiresMaintenance(alert) &&
      !alert.waitingParts && (!before.has(alert.id) || before.get(alert.id)!.level !== alert.level || !requiresMaintenance(before.get(alert.id)!)));
    if (fresh) {
      const paused = run.status === "RUNNING" ? setMaintenancePaused(run, true, at) : run;
      return { ...paused, batchRepair: { ...batch, stoppedAt: cycleOf(run) },
        events: [...paused.events, { kind: "pause", cycle: cycleOf(run), at,
          message: `${name(fresh)} 새 즉시점검 알림 · 정비 대기 빠른 진행 멈춤` }] };
    }
  }
  return run;
}

/** 목표 사이클 도달: 묶인 리포트를 하나씩 정비·복구 확인하고, 대기 중 위험 진입·실행 끝 정비 여부를 메모로 남긴다. */
function executeBatch(run: MaintenanceRun, at: number, lookup: ModelLookup): MaintenanceRun {
  const capped = run.batchRepair?.capped;
  const done: string[] = [];
  for (const report of pendingReports(run)) {
    const alert = run.alerts.find(item => item.id === report.alertId)!;
    const escalated = alert.level === "risk" && report.pendingRepair?.level !== "risk";
    if (run.status === "PAUSED" && run.riskPaused) run = { ...run, riskPaused: false };
    // 빠른 진행 중 정기점검이 같은 부품을 다시 '부품 대기'로 걸어 둔 경우: 이미 입고된 발주분으로 정비하므로 풀어 준다.
    if (alert.waitingParts) run = { ...run, alerts: run.alerts.map(item => item.id === alert.id ? { ...item, waitingParts: undefined } : item) };
    const submitted = submitInspection(run, report.id, at, false, true);
    if (submitted === run) continue;
    const verified = verifyRepair(submitted, at, lookup);
    const index = submitted.repairs.length;
    const repair = verified.repairs[index];
    const notes = [repair?.note, escalated ? "대기 중 위험 단계 진입 · 확정 조치로 정비" : undefined,
      capped ? "실행 종료 시점 정비 · 이후 운전 데이터로 복구 확인 불가" : undefined].filter(Boolean).join(" · ");
    run = repair ? { ...verified, repairs: verified.repairs.map((item, i) => i === index ? { ...item, note: notes || undefined } : item) } : verified;
    done.push(name(alert));
  }
  run = { ...run, batchRepair: undefined, events: [...run.events, { kind: "recovery", cycle: cycleOf(run), at,
    message: done.length ? `정비 대기 묶음 정비 완료 · ${done.join(", ")}` : "정비 대기 묶음 · 정비할 수 있는 항목 없음" }] };
  // 결과를 확인할 수 있게 정비 직후에는 일시정지한다.
  return run.status === "RUNNING" ? setMaintenancePaused(run, true, at) : run;
}

/*
 * 정기점검 자동 처리(사용자 요청).
 * - 정기점검은 기존 방식(실제 상태 기준 표본 선택·부품 사용/발주)으로 정비하고, 그때 열려 있던 알림마다 점검 리포트를
 *   자동으로 채운다(권장 조치·현장 점검). 알림이 있는 설비의 정기점검 발주는 그 리포트의 발주 내역으로 옮긴다.
 * - 조치 조건이 맞지 않아도 정기점검이 처리했으면 '정기점검 완료'로 둔다.
 * - 부품이 없어 발주한 알림은 정상 속도로 운전을 이어 가다 입고 사이클에 자동으로 정비 완료한다(repairArrivedParts).
 * - 정기점검이 끝나도 운전은 계속한다(기존 동작 유지).
 */
export function completeRegularInspection(run: MaintenanceRun, at: number, lookup: ModelLookup): MaintenanceRun {
  const next = completeAutomaticInspection(run, at, lookup);
  const inspection = next.automaticInspection;
  if (next === run || !inspection?.after || run.automaticInspection?.after) return next;
  const cycle = inspection.cycle;
  const ranks = new Map(rankMaintenance(run).map(entry => [entry.event.id, entry.rank]));
  const before = new Set(run.alerts.filter(alert => alert.resolvedAt === undefined).map(alert => alert.id));
  const handled = next.alerts.filter(alert => before.has(alert.id) || (alert.origin === "regular" && alert.cycle === cycle && alert.waitingParts));
  const newOrders = (next.regularOrders ?? []).slice((run.regularOrders ?? []).length);
  const moved = new Set<string>();
  let result: MaintenanceRun = next;
  for (const alert of handled) {
    const waiting = alert.resolvedAt === undefined && alert.waitingParts;
    if (alert.resolvedAt === undefined && !waiting) continue;
    const existing = result.inspectionReports?.find(item => item.alertId === alert.id);
    const base = existing ?? newInspectionReport(result, alert, ranks.get(alert.id) ?? 1, at);
    const evidence = reportEvidence(result, alert, base.evidence.rank);
    const draft = { ...base.draft, ...automaticInspection(result, alert), step: 3, reviewedCycle: evidence.cycle, reviewedLevel: evidence.level };
    draft.actionId = draft.actionId ?? draft.recommendedActionId;
    const orders = waiting ? newOrders.filter(order => alert.waitingParts!.partIds.includes(order.partId) && !moved.has(order.id)) : [];
    orders.forEach(order => moved.add(order.id));
    let note: string | undefined;
    if (waiting) {
      const rulDays = alert.decisionRulLowerMinutes === undefined ? undefined : alert.decisionRulLowerMinutes / 1440;
      const perDay = result.timing?.cyclesPerDay ?? maintenanceConfig.cyclesPerDay;
      const arrivalDays = Math.max(0, alert.waitingParts!.arrivalCycle - cycle) / perDay;
      if (rulDays !== undefined && arrivalDays > rulDays)
        note = `입고(${arrivalDays.toFixed(1)}일 후)가 위험 진입 예상(RUL 하한 ${Math.max(0, rulDays).toFixed(1)}일)보다 늦음 · 대기 중 위험 단계 진입 가능`;
    }
    result = storeInspectionReport(result, { ...base, draft, updatedAt: at, pendingRepair: undefined,
      orders: orders.length ? [...base.orders ?? [], ...orders] : base.orders,
      autoResult: { kind: waiting ? "waiting" : "completed", cycle, at, note,
        recovery: waiting ? undefined : recoveryOf(inspection.after, alert.part),
        parts: waiting ? abnormalParts(result, alert) : undefined } });
  }
  if (moved.size) result = { ...result, regularOrders: (result.regularOrders ?? []).filter(order => !moved.has(order.id)) };
  return result;
}

/** 정기점검에서 발주한 부품이 입고된 알림을 자동으로 정비 완료한다(입고 사이클, 정상 속도 운전 중). */
export function repairArrivedParts(run: MaintenanceRun, at: number, lookup: ModelLookup): MaintenanceRun {
  for (const report of run.inspectionReports ?? []) {
    if (report.autoResult?.kind !== "waiting") continue;
    const alert = run.alerts.find(item => item.id === report.alertId);
    if (!alert || alert.resolvedAt !== undefined || alert.waitingParts) continue;
    if ((report.autoResult.parts ?? []).some(need => (partStock(run, need.partId)?.usable ?? 0) < need.qty)) continue;
    if (!["RUNNING", "PAUSED", "MAINTENANCE_REQUIRED"].includes(run.status) || run.verifying || run.issue) break;
    const paused = run.manualPause;
    const requested = requestRepair(run, alert.id, at);
    if (requested === run) continue;
    const cycle = cycleOf(run);
    const uses = (report.autoResult.parts ?? []).map(need => ({ cycle, part: alert.part, partId: need.partId, qty: need.qty }));
    let verified = verifyRepair({ ...requested, regularPartUses: [...requested.regularPartUses ?? [], ...uses] }, at, lookup);
    // 복구 확인에 실패하면 기존처럼 알림을 남겨 사용자가 처리한다(완료로 바꾸지 않음).
    const fixed = verified.alerts.find(item => item.id === alert.id)?.resolvedAt !== undefined;
    verified = storeInspectionReport(verified, { ...report, updatedAt: at,
      autoResult: fixed ? { ...report.autoResult, kind: "completed", at,
        recovery: recoveryOf(verified.repairs.at(-1)?.after, alert.part) } : undefined });
    verified = { ...verified, events: [...verified.events, { kind: "recovery", part: alert.part, cycle, at,
      message: report.autoResult.trigger === "deadline" ? `${name(alert)} 정비 기한 도달 · 자동 정비 완료`
        : report.autoResult.trigger === "early" ? `${name(alert)} RUL 근거 없음 · 조기점검 자동 정비 완료`
        : `${name(alert)} 정기점검 발주 부품 입고 · 자동 정비 완료` }] };
    // 정기점검 자동 정비는 운전을 멈추지 않는다(사용자 요청). 원래 일시정지였다면 그대로 둔다.
    run = !paused && verified.status === "PAUSED" && !verified.riskPaused ? setMaintenancePaused(verified, false, at) : verified;
  }
  return run;
}

/** 정비 직후 표본에서 본 부품 판정·건강지수(리포트의 복구 확인 칸). */
function recoveryOf(frame: Observation | undefined, part: ComponentId) {
  if (!frame) return undefined;
  const reading = frame.models[part];
  return { repairCycle: frame.cycle, source: frame.source, predicted: reading?.reference?.predicted ?? reading?.predicted,
    health: reading?.reference?.health ?? reading?.health };
}

/*
 * 알림 발생일 자동 발주 · 정비 기한 자동 정비(사용자 요청).
 * - 알림이 뜨거나 단계가 오르면 리포트를 자동 작성하고, 현장 점검에서 '이상'으로 나온 부품 중 부족분만 그 사이클에 발주한다.
 * - 정비 기한(위험 진입 RUL 하한 - 안전 여유)이 0 이하가 되거나 위험 알림이 되면 자동 정비한다. 알림이 뜬 사이클에는
 *   하지 않고 최소 1사이클 뒤에 한다(알림센터에서 한 번은 보이도록). 부품이 입고 전이면 입고 사이클에 정비한다.
 * - 검증된 위험 진입 RUL 하한이 없는 주의 알림(판정 '조기점검')도 정기점검을 기다리지 않고 같은 방식으로 자동 정비한다
 *   (trigger "early"). 사용자가 보류한 알림도 포함한다(사용자 결정). 정비 대기로 묶어 둔 건은 묶음 정비에 맡긴다.
 */
export function afterCycle(run: MaintenanceRun, at: number, lookup: ModelLookup): MaintenanceRun {
  return repairArrivedParts(scheduleDeadlineRepairs(autoOrderParts(run, at), at), at, lookup);
}

/** 알림 발생·단계 상승 때 리포트를 자동으로 채우고, 이상 부품 중 부족분만 발주한다(같은 단계에서는 한 번). */
export function autoOrderParts(run: MaintenanceRun, at: number): MaintenanceRun {
  if (run.status === "COMPLETED" || run.status === "STOPPED") return run;
  const cycle = cycleOf(run);
  const perDay = run.timing?.cyclesPerDay ?? maintenanceConfig.cyclesPerDay;
  const ranks = new Map(rankMaintenance(run).map(entry => [entry.event.id, entry.rank]));
  for (const alert of run.alerts) {
    if (alert.resolvedAt !== undefined || alert.waitingParts) continue;
    const existing = run.inspectionReports?.find(item => item.alertId === alert.id);
    if (existing?.autoOrder?.level === alert.level) continue;
    const base = existing ?? newInspectionReport(run, alert, ranks.get(alert.id) ?? 1, at);
    const draft = { ...base.draft, ...automaticInspection(run, alert) };
    run = storeInspectionReport(run, { ...base, draft, updatedAt: at });
    const orders = [];
    for (const need of abnormalParts(run, alert)) {
      const stock = partStock(run, need.partId, inspectionStockScenario(run));
      if (!stock) continue;
      const coming = stock.pending.reduce((total, order) => total + order.qty, 0);
      if (stock.usable + coming >= need.qty) continue;
      const qty = need.qty + 1 - stock.usable - coming;
      const part = stock.part;
      orders.push({ id: `${alert.id}:auto-${alert.level}-${need.partId}-${cycle}`, partId: need.partId, name: part.name, unit: part.unit, qty,
        costKrw: Number.isFinite(part.unitPriceKrw) ? qty * part.unitPriceKrw : undefined, at,
        arrivalCycle: cycle + Math.ceil(part.leadTimeDays * perDay) });
    }
    const saved = run.inspectionReports!.find(item => item.alertId === alert.id)!;
    run = storeInspectionReport(run, { ...saved, updatedAt: at, autoOrder: { level: alert.level, cycle },
      orders: orders.length ? [...saved.orders ?? [], ...orders] : saved.orders });
    if (orders.length) run = { ...run, inspectionStockScenario: inspectionStockScenario(run), events: [...run.events, { kind: "parts-wait", part: alert.part, cycle, at,
      message: `${name(alert)} 현장 점검 이상 부품 자동 발주 · ${orders.map(order => `${order.name} ${order.qty}${order.unit}`).join(", ")}` }] };
  }
  return run;
}

/** 정비 기한이 지났거나 위험이 된 알림, RUL 근거가 없는 주의 알림에 자동 정비를 예약한다(실행은 repairArrivedParts). */
function scheduleDeadlineRepairs(run: MaintenanceRun, at: number): MaintenanceRun {
  if (!["RUNNING", "PAUSED", "MAINTENANCE_REQUIRED"].includes(run.status)) return run;
  const cycle = cycleOf(run);
  for (const alert of run.alerts) {
    if (alert.resolvedAt !== undefined || alert.waitingParts || cycle <= alert.cycle) continue;
    const report = run.inspectionReports?.find(item => item.alertId === alert.id);
    if (!report || report.autoResult) continue;
    const deadline = alert.level === "risk" || (alert.deadline !== undefined && alert.deadline <= 0);
    const early = !deadline && alert.level === "caution" && !alert.scheduled && alert.decisionRulLowerMinutes === undefined;
    if (!deadline && !early) continue;
    if (early && report.pendingRepair) continue;
    const parts = abnormalParts(run, alert);
    const missing = parts.some(need => (partStock(run, need.partId)?.usable ?? 0) < need.qty);
    run = storeInspectionReport(run, { ...report, updatedAt: at, pendingRepair: undefined,
      autoResult: { kind: "waiting", cycle, at, parts, trigger: deadline ? "deadline" : "early",
        note: !missing ? undefined : deadline ? "정비 기한 도달 · 부품 입고 대기 중 위험 진입 가능"
          : "RUL 근거 없음 · 조기점검 부품 입고 대기 중 위험 진입 가능" } });
  }
  return run;
}
