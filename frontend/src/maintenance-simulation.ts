import { equipment } from "./monitoring";
import type { ComponentId, Severity } from "./monitoring";
import { activeEpisode, buildMaintenancePlan, conditionAt, hasStableCondition, maintenanceConfig, maintenanceExperimentStatus, normalLabels, operatingMinutes, selectStableRow, sourceRow, supportsDeferredPath } from "./maintenance-dataset";
import type { Episode } from "./maintenance-dataset";
import type { ModelFrame, ModelReading } from "./simulation-model-feed";
import type { InspectionReport } from "./inspection-report";
import { defaultStockScenario, emptyStockScenario, partInScenario, sparePart, spareParts, type PartOrder, type PartRequirement, type SparePart, type StockScenario } from "./spare-parts";
import { detailSpecs } from "./component-detail";

/*
 * 정비 시뮬레이션 엔진 (대시보드의 가상 운전 한 건).
 * 한 사이클 = 가상 1일(D13, 하루 1회 측정 가정), 한 운전은 90일. 사이클마다 고장 계획(episodes)이 정한 4부품 상태 조합에 맞는 UCI 원본 사이클을 하나 골라
 * 모델 판정을 붙이고(관측), 주의·위험이면 경보를 만든다. 경보는 정비 판단(정기점검까지 버틸 수 있나)과
 * 점검 순위를 함께 갖는다. 14 사이클(14일)마다 정기점검이 자동으로 돌아 부품을 정비하거나 부품 대기로 둔다.
 * 모든 함수는 운전 기록을 바꾸지 않고 새 기록을 돌려준다(화면은 React 상태로 교체). 시간 흐름은 use-maintenance.ts가 맡는다.
 *
 * 상태: RUNNING 운전 중 · PAUSED 일시정지 · MAINTENANCE_REQUIRED 정비 필요(멈춤) · MAINTENANCE_VERIFYING 복구 확인 중
 *      · AUTO_INSPECTING 정기점검 중 · INSPECTION_FAILED 정기점검 표본 실패 · COMPLETED 완료 · STOPPED 사용자 종료
 */
export type RunStatus = "IDLE" | "RUNNING" | "PAUSED" | "MAINTENANCE_REQUIRED" | "MAINTENANCE_VERIFYING" | "AUTO_INSPECTING" | "INSPECTION_FAILED" | "COMPLETED" | "STOPPED";
type AlertLevel = "caution" | "risk";
/** 관측 한 사이클: source = 사용한 UCI 원본 사이클 번호, models = 그 사이클의 4부품 모델 판정. */
export type Observation = { cycle: number; source: number; models: ModelFrame };
export type MaintenanceAlert = {
  id: string; part: ComponentId; episode?: string; level: AlertLevel; cycle: number; at: number;
  source: number; sustained: number; acknowledged?: boolean; resolvedAt?: number; escalatedAt?: number;
  scheduled?: boolean; deadline?: number; margin?: number; decision?: string;
  safetyMarginMinutes?: number; safetyMarginReason?: string; decisionRulLowerMinutes?: number;
  deferred?: boolean;
  // 정기점검에서 정비할 부품을 찾았지만 예비품이 없어 발주하고 입고를 기다리는 중.
  waitingParts?: { partIds: string[]; arrivalCycle: number };
  origin?: "model" | "experiment" | "regular";
  initialRank?: number; initialReasons?: string[];
};
type EventKind = "regular" | "regular-complete" | "scheduled" | "deferred" | "start" | "observe" | "caution" | "risk" | "pause" | "replay-pause" | "inspection" | "recovery" | "retry" | "resume" | "end" | "parts-wait" | "parts-arrival";
type RunEvent = { kind: EventKind; cycle: number; at: number; part?: ComponentId; source?: number; message: string };
export type Repair = { alertId: string; before: Observation; after?: Observation; result: "confirmed" | "abnormal" | "unverified" | "unavailable"; at: number; note?: string; rank?: number; comparison?: string; decision?: string };
export type AutomaticInspection = {
  cycle: number; startedAt: number; before: Observation; after?: Observation;
  attemptedSource?: number; attempts?: number; completedAt?: number; processingMs?: number;
  restored: ComponentId[]; checked: ComponentId[]; ranks: { part: ComponentId; rank: number; reasons: string[] }[];
  // 관찰 단계라 그대로 둔 부품, 예비품을 기다리는 부품.
  kept?: ComponentId[]; waiting?: ComponentId[];
};
type PartUse = { cycle: number; part: ComponentId; partId: string; qty: number };
export type PartWait = { alertId: string; part: ComponentId; partIds: string[]; from: number; arrivalCycle: number;
  arrivedAt?: number; riskAt?: number; resolvedAt?: number };
type Deferral = {
  runId: string; alertId: string; part: ComponentId; episode?: string; detectedCycle: number;
  at: number; before: Observation; status: "caution"; decision?: string;
  cautionCycles: number; riskAt?: Observation; repairedAt?: number;
  recovery?: { kind: "manual" | "automatic"; at: number; frame: Observation };
};
/** 가상 운전 한 건의 전체 기록(서버·브라우저에 그대로 저장된다). */
export type MaintenanceRun = {
  id: string; seed: number; startedAt: number; status: RunStatus; episodes: Episode[];
  datasetVersion: string; modelVersion?: string; policyVersion?: string; baselineVersion?: string;
  referenceVersion?: string;
  observations: Observation[]; repairs: Repair[]; alerts: MaintenanceAlert[]; events: RunEvent[];
  deferrals?: Deferral[];
  inspectionReports?: InspectionReport[];
  inspectionStockScenario?: StockScenario;
  cleared: string[]; manualPause: boolean; riskPaused?: boolean; verifying?: string; verificationNote?: string; issue?: string; finishedAt?: number;
  timing?: { totalCycles: number; cyclesPerDay: number; minutesPerCycle: number; inspectionCycle?: number };
  stoppedFrom?: RunStatus;
  nextInspection: number; automaticInspection?: AutomaticInspection;
  inspectionResults: { cycle: number; part: ComponentId; result: string; at: number }[];
  operatorNotes?: { alertId: string; at: number; result: string }[];
  pureMs: number; runningSince?: number; waitingSince?: number; waitingMs: number; modelLookupMs: number;
  signal?: { cycle: number; urgent: boolean; routine?: boolean };
  // 결정 D14: 부품마다 모델 판정이 정상을 벗어난 첫 사이클. 이력 기반 RUL 계산에 쓴다.
  abnormalSince?: Partial<Record<ComponentId, number>>;
  // 정기점검이 쓴·발주한 예비품(수동 정비분은 inspectionReports에 있음)과 부품 대기 기록.
  regularPartUses?: PartUse[]; regularOrders?: PartOrder[]; partWaits?: PartWait[];
  // 정비 대기 묶음을 마지막 입고 사이클까지 빠른 진행 중(maintenance-batch.ts). stoppedAt: 새 즉시점검 알림으로 멈춘 사이클.
  batchRepair?: { target: number; capped: boolean; at: number; stoppedAt?: number; from: number };
};
export type ModelLookup = (source: number) => ModelFrame | undefined;
const noModel: ModelLookup = () => undefined;
const terminal = (run: MaintenanceRun) => run.status === "COMPLETED" || run.status === "STOPPED";
const cycleOf = (run: MaintenanceRun) => run.observations.length;
// 순수 운전 시간(ms): 일시정지·정비 대기 시간은 빼고 RUNNING이었던 시간만 더한다(성능 측정용).
function runtimeAt(run: MaintenanceRun, at: number) {
  return run.pureMs + (run.status === "RUNNING" && run.runningSince !== undefined
    ? Math.max(0, at - run.runningSince) : 0);
}

function recordRuntime(previous: MaintenanceRun, next: MaintenanceRun, at: number): MaintenanceRun {
  if (previous === next || previous.status !== "RUNNING") return next;
  return { ...next, pureMs: runtimeAt(previous, at), runningSince: next.status === "RUNNING" ? at : undefined };
}

const isAlert = (status: Severity | undefined): status is AlertLevel => status === "caution" || status === "risk";
const tenths = (value: number) => Math.round(value * 10) / 10;

/** 결정 D14: RUL을 단계별 고정값이 아니라, 모델이 정상을 벗어난 사이클부터 줄어드는 값으로 계산한다.
 * 점 추정 = P-F 평균 - 지난 사이클, 하한 = 점 추정 - 탐지 지연. P-F 간격이 검증된 부품(ML 산출물의 rulPfCycles:
 * 펌프·밸브)만 계산하고, 판정 보류(D12)면 계산하지 않는다. */
export function historyRul(reading: ModelReading | undefined, elapsed: number | undefined): ModelReading | undefined {
  const pf = reading?.rulPfCycles;
  if (!reading || pf === undefined || !reading.predicted || reading.held) return reading;
  const risk = reading.predicted === "risk";
  const passed = elapsed ?? 0;
  const point = risk ? 0 : Math.max(0, pf - passed);
  const lower = risk ? 0 : Math.max(0, pf - (reading.rulDetectDelayCycles ?? 0) - passed);
  const minutes = maintenanceConfig.minutesPerCycle;
  const { rulCycles: _cycles, rulMinutes: _minutes, ...rest } = reading;
  return { ...rest, rulUnit: "virtual-minutes", rulLimit: "risk-entry", rulValidated: true, continuedOperationAllowed: !risk,
    rulLowerCycles: tenths(lower), rulLowerMinutes: Math.round(lower * minutes),
    ...(reading.predicted === "normal" ? {} : { rulCycles: tenths(point), rulMinutes: Math.round(point * minutes) }) };
}

/** 부품마다 정상을 벗어난 사이클을 추적하고, 새 관측에 이력 기반 RUL을 붙인다. */
function trackAbnormal(since: MaintenanceRun["abnormalSince"], models: ModelFrame, cycle: number) {
  const next = { ...since };
  const frame: ModelFrame = {};
  for (const { id } of equipment) {
    const reading = models[id];
    if (!reading?.predicted || reading.predicted === "normal") delete next[id];
    else next[id] ??= cycle;
    if (reading) frame[id] = historyRul(reading, next[id] === undefined ? undefined : cycle - next[id]!);
  }
  return { since: next, frame };
}
const units = (value: number) => value.toLocaleString("ko-KR", { maximumFractionDigits: 3 });

/** 새 운전 시작. seed로 고장 계획을 만들고, seed가 짝수면 예비품 기본 재고·홀수면 재고 0으로 시작한다(D10 비교). */
export function createMaintenanceRun(id: string, seed: number, at: number, modelVersion?: string,
  episodes = buildMaintenancePlan(seed)): MaintenanceRun {
  return { id, seed, startedAt: at, status: "RUNNING", episodes, modelVersion, datasetVersion: maintenanceConfig.datasetVersion,
    inspectionStockScenario: seed % 2 === 0 ? defaultStockScenario : emptyStockScenario,
    policyVersion: maintenanceConfig.policyVersion, baselineVersion: maintenanceConfig.baselineVersion,
    observations: [], repairs: [], alerts: [], events: [{ kind: "start", cycle: 0, at, message: "운전 시작" }],
    timing: { totalCycles: maintenanceConfig.cycles, cyclesPerDay: maintenanceConfig.cyclesPerDay,
      minutesPerCycle: maintenanceConfig.minutesPerCycle, inspectionCycle: maintenanceConfig.inspectionInterval },
    cleared: [], manualPause: false, nextInspection: maintenanceConfig.inspectionInterval, inspectionResults: [],
    pureMs: 0, runningSince: at, waitingMs: 0, modelLookupMs: 0 };
}

/** 지금 화면에 보일 관측: 이번 사이클에 정기점검·정비 복구가 있었으면 정비 후 표본을 우선한다. */
export function currentObservation(run: MaintenanceRun) {
  const cycle = cycleOf(run);
  if (run.automaticInspection?.after?.cycle === cycle) return run.automaticInspection.after;
  for (let i = run.repairs.length - 1; i >= 0; i--) {
    const repair = run.repairs[i];
    if (repair.after?.cycle === cycle && repair.result === "confirmed") return repair.after;
  }
  return run.observations.at(-1);
}

/** 실험 라벨로 본 실제 상태(모델이 아닌 '정답'). 정기점검·복구 확인의 물리 상태 판단에 쓴다. */
function experimentState(observation: Observation | undefined, index: number) {
  const label = sourceRow(observation?.source)?.labels[index];
  return label === undefined ? undefined : maintenanceExperimentStatus(equipment[index], label);
}

/** 화면이 믿는 상태: 모델 판정 파일이 연결돼 있으면 모델 판정, 없으면 실험 라벨. */
export function observedStatus(run: MaintenanceRun, observation: Observation | undefined, index: number) {
  return run.modelVersion ? observation?.models[equipment[index].id]?.predicted : experimentState(observation, index);
}

export function activeMaintenanceAlerts(run: MaintenanceRun | undefined) {
  return !run || terminal(run) ? [] : run.alerts.filter(event => event.resolvedAt === undefined);
}

/** 지금 정비가 필요한 경보: 위험이거나, 정기점검 연계(scheduled)·보류(deferred)가 아닌 주의. */
export const requiresMaintenance = (alert: MaintenanceAlert) =>
  alert.resolvedAt === undefined && (alert.level === "risk" || (!alert.scheduled && !alert.deferred));

/** 작업자 정비 보류 가능 조건: 아직 주의 단계이고, 필수 정지 조건이 없고, 보류해도 이후 고장 계획이 이어질 수 있을 때. */
export function canDeferMaintenance(run: MaintenanceRun, alert: MaintenanceAlert) {
  const frame = currentObservation(run);
  const index = equipment.findIndex(item => item.id === alert.part);
  return ["RUNNING", "PAUSED", "MAINTENANCE_REQUIRED"].includes(run.status) && !run.issue && alert.level === "caution" &&
    alert.resolvedAt === undefined && !alert.deferred && !alert.waitingParts && !!frame &&
    observedStatus(run, frame, index) === "caution" &&
    !frame.models[alert.part]?.safetyStop &&
    !run.repairs.some(repair => repair.alertId === alert.id && repair.result !== "confirmed") &&
    supportsDeferredPath(run.episodes, cycleOf(run), run.cleared);
}

export function deferMaintenance(run: MaintenanceRun, id: string, at: number): MaintenanceRun {
  const alert = activeMaintenanceAlerts(run).find(candidate => candidate.id === id);
  const before = currentObservation(run);
  if (!alert || !before || !canDeferMaintenance(run, alert)) return run;
  const next: MaintenanceRun = { ...run,
    alerts: run.alerts.map(candidate => candidate.id === id ? { ...candidate, deferred: true } : candidate),
    deferrals: [...(run.deferrals ?? []), { runId: run.id, alertId: id, part: alert.part, episode: alert.episode,
      detectedCycle: alert.cycle, before, at, status: "caution", decision: alert.decision, cautionCycles: 0 }],
    events: [...run.events, { kind: "deferred", part: alert.part, cycle: before.cycle, at,
      message: `${equipment.find(item => item.id === alert.part)!.name} 작업자 정비 보류` }],
  };
  return resumeAfterInspection(next, at);
}

export function maintenanceStatus(run: MaintenanceRun, index: number) {
  const incident = activeMaintenanceAlerts(run).find(event => event.part === equipment[index].id);
  return incident?.level ?? observedStatus(run, currentObservation(run), index);
}

export const scheduledInspectionLabel = "정비 보류 · 정기점검 연계";

/**
 * 정비 판단(D13, 안전 여유 C안): 주의 경보를 다음 정기점검까지 미뤄도 되는지.
 * 조치 시한 = 위험 진입 RUL 하한 - 안전 여유. 안전 여유는 1일 단위로, 건강지수가 P-F 중간값보다 낮거나 근거가 부족하면 2배.
 * 조치 시한이 정기점검까지 남은 시간보다 길면 '정비 보류 · 정기점검 연계', 아니면 즉시 예방점검.
 * 위험 단계·필수 정지·검증된 RUL 하한이 없음·상세 진단이 F 경계 이하이면 미루지 않는다.
 */
export function maintenanceDecision(reading: ModelReading | undefined, remaining: number, level: AlertLevel, part?: ComponentId) {
  const blocked = { scheduled: false, deadline: undefined, margin: undefined, safetyMarginMinutes: undefined, safetyMarginReason: undefined,
    decisionRulLowerMinutes: undefined };
  if (level === "risk" || reading?.safetyStop) return { ...blocked, decision: "위험 또는 필수 정지 조건" };
  const lower = reading?.rulLowerMinutes;
  const valid = reading?.rulValidated === true && reading.rulUnit === "virtual-minutes" && reading.rulLimit === "risk-entry" &&
    lower !== undefined && Number.isFinite(lower) && lower >= 0 &&
    (reading.rulMinutes === undefined || lower <= reading.rulMinutes);
  if (!valid) return { ...blocked, decision: "검증된 위험 진입 RUL 하한이 없어 조기점검" };
  const health = reading.reference?.health ?? reading.health;
  const limits = part ? detailSpecs[part].limits : undefined;
  if (reading.reference?.predicted === "risk" || (limits && health !== undefined && health <= limits.f))
    return { ...blocked, decision: "상세 진단이 위험 상태 또는 F 경계를 나타내므로 조기점검" };
  const base = operatingMinutes(maintenanceConfig.safetyMarginCycles);
  const midpoint = limits ? (limits.p + limits.f) / 2 : undefined;
  const weakerEvidence = midpoint === undefined || health === undefined;
  const closeToFailure = !weakerEvidence && health < midpoint;
  const safetyMarginMinutes = base * (weakerEvidence || closeToFailure ? 2 : 1);
  const safetyMarginReason = weakerEvidence ? `건강지수 또는 P-F 경계 미확보 · 안전 여유 단위 2회(${units(safetyMarginMinutes / 1_440)}일)`
    : `건강지수 ${units(health)} · P-F 중간값 ${units(midpoint)} ${closeToFailure ? "미만" : "이상"} · 안전 여유 단위 ${closeToFailure ? 2 : 1}회(${units(safetyMarginMinutes / 1_440)}일)`;
  const deadline = lower - safetyMarginMinutes;
  const margin = deadline - Math.max(0, remaining);
  const scheduled = margin > 0 && reading.continuedOperationAllowed === true;
  return { scheduled, deadline, margin, safetyMarginMinutes, safetyMarginReason, decisionRulLowerMinutes: lower,
    decision: scheduled ? `${scheduledInspectionLabel}. RUL 하한이 정기점검까지 남은 시간과 안전 여유를 충족합니다.`
    : margin <= 0 ? "정기점검까지 보수적 정비 여유 부족" : "검증된 운전 유지 허용 조건 부족" };
}

/**
 * 점검 순위(D14). 긴급도 그룹 순서: 위험 → 즉시 점검 주의 → 정기점검 연계 → 작업자 보류.
 * 같은 그룹 안에서는 위험 점수(FR-04, 부품 중요도 포함) → 조치 시한 → 이상 지속 기간 → 발생 시점 순으로 비교하고,
 * 화면에 보일 순위 이유(reasons)와 바로 앞 순위와의 비교 문장(comparison)을 만든다.
 */
export function rankMaintenance(run: MaintenanceRun) {
  const active = activeMaintenanceAlerts(run);
  const frame = currentObservation(run);
  const riskScore = (event: MaintenanceAlert) => frame?.models[event.part]?.riskScore;
  const result: { event: MaintenanceAlert; rank: number; reasons: string[]; comparison?: string }[] = [];
  for (const peers of [active.filter(e => e.level === "risk"),
    active.filter(e => e.level === "caution" && requiresMaintenance(e)),
    active.filter(e => e.scheduled && !e.deferred && e.level !== "risk"), active.filter(e => e.deferred && e.level !== "risk")]) {
    const comparable = peers.every(event => event.deadline !== undefined);
    // 결정(12/7): 같은 긴급도 그룹 안에서는 FR-04 위험 점수(부품 중요도 포함)로 먼저 줄 세운다.
    const scored = peers.every(event => riskScore(event) !== undefined);
    const importance = (event: MaintenanceAlert) => maintenanceConfig.economicImportance[event.part];
    const criteria = [
      { name: "위험 점수", value: (event: MaintenanceAlert) => riskScore(event)!, unit: "점", direction: -1, enabled: scored },
      { name: "보수적 조치 시한", value: (event: MaintenanceAlert) => event.deadline! / 1_440, unit: "일", direction: 1, enabled: comparable },
      { name: "임시 경제적 중요도", value: importance, unit: "점", direction: -1, enabled: !scored },
      { name: "이상 지속 기간", value: (event: MaintenanceAlert) => event.sustained, unit: " Cycle", direction: -1, enabled: true },
      { name: "이상 발생 시점", value: (event: MaintenanceAlert) => event.cycle, unit: " Cycle", direction: 1, enabled: true },
    ];
    const difference = (a: MaintenanceAlert, b: MaintenanceAlert) =>
      criteria.find(metric => metric.enabled && metric.value(a) !== metric.value(b));
    const compare = (a: MaintenanceAlert, b: MaintenanceAlert) => {
      const metric = difference(a, b);
      return metric ? (metric.value(a) - metric.value(b)) * metric.direction : 0;
    };
    peers.sort(compare);
    let rank = result.length + 1;
    for (const [i, event] of peers.entries()) {
      if (i > 0 && compare(peers[i - 1], event)) rank = result.length + 1;
      const peer = peers[i === 0 ? 1 : i - 1];
      const metric = peer && difference(event, peer);
      const name = (part: ComponentId) => equipment.find(item => item.id === part)!.name;
      const otherGroup = result.find(entry => !peers.includes(entry.event))?.event ??
        active.find(candidate => !peers.includes(candidate));
      const comparison = peer ? metric
        ? `${metric.name} · ${name(event.part)} ${units(metric.value(event))}${metric.unit}, ${name(peer.part)} ${units(metric.value(peer))}${metric.unit}.${!comparable && metric.value === importance ? " 조치 시한은 같은 긴급도 내에서 비교할 자료가 부족합니다." : ""}`
        : `${name(peer.part)}와 비교 기준이 같아 공동 순위입니다.`
        : otherGroup ? `${name(otherGroup.part)}와의 순위에는 정비 대응 상태가 반영되었습니다.` : undefined;
      result.push({ event, rank, comparison, reasons: [
        event.waitingParts ? (event.level === "risk" ? "긴급점검 · 부품 대기" : "부품 대기") : event.level === "risk" ? "긴급점검" : event.deferred ? "작업자 정비 보류" : event.scheduled ? scheduledInspectionLabel : "즉시 예방점검",
        scored ? `위험 점수 ${units(riskScore(event)!)}점 (부품 중요도 ${importance(event)} 반영)` : "",
        comparable ? `보수적 조치 시한 ${units(event.deadline! / 1_440)}일` : "그룹 내 조치 시한 비교 근거 부족",
        scored ? "" : `동일 긴급도·시한 비교 조건에서 임시 경제적 중요도 ${importance(event)}점`,
        event.decision ?? "",
      ].filter(Boolean) });
    }
  }
  return result;
}

/** 점검·정비가 끝나 다시 운전할 수 있게 한다(사용자가 일시정지해 두었으면 일시정지 유지). 대기 시간도 여기서 더한다. */
function resumeAfterInspection(run: MaintenanceRun, at: number): MaintenanceRun {
  if (run.issue) return run;
  if (run.status === "RUNNING" || run.status === "PAUSED") return run;
  const next = { ...run, waitingSince: undefined,
    waitingMs: run.waitingMs + (run.waitingSince !== undefined ? Math.max(0, at - run.waitingSince) : 0) };
  if (cycleOf(run) === maintenanceConfig.cycles) return finishMaintenanceRun(next, at, false);
  return { ...next, status: run.manualPause ? "PAUSED" : "RUNNING", runningSince: run.manualPause ? undefined : at,
    events: [...run.events, { kind: "resume", cycle: cycleOf(run), at,
      message: activeMaintenanceAlerts(run).length
        ? "점검 알림 유지 · 운전 재개 가능" : "운전 재개 가능" }] };
}

/**
 * 화면 점검 순서 (12/12 방법 A): 대시보드 점검 순위(rankMaintenance, 경보가 있는 부품)를 먼저 두고,
 * 경보가 없는 부품은 모델 피드 순위(FR-04 rank) 순으로 뒤에 붙인다. 2주 리포트와 부품 상세의 'N위'가 이 순서를 쓴다.
 * 리포트를 만들 때 운전 기록에 실어 보내므로(screenOrder) 리포트 1순위 = 화면 1순위가 된다.
 */
export function screenOrder(run: MaintenanceRun): ComponentId[] {
  const alerted = [...new Set(rankMaintenance(run).map(({ event }) => event.part))];
  const models = currentObservation(run)?.models ?? {};
  const rank = (id: ComponentId) => models[id]?.rank ?? Number.MAX_SAFE_INTEGER;
  const rest = equipment.map(item => item.id).filter(id => !alerted.includes(id))
    .sort((a, b) => rank(a) - rank(b) || equipment.findIndex(item => item.id === a) - equipment.findIndex(item => item.id === b));
  return [...alerted, ...rest];
}

/** 서버에 보내는 운전 기록: 화면 점검 순서를 함께 싣는다 (저장·리포트 미리보기·발송·자동 발송이 같은 순서를 쓰도록). */
export const withScreenOrder = (run: MaintenanceRun) => ({ ...run, screenOrder: screenOrder(run) });

/** 정기점검이 표본을 못 찾아 실패했을 때 다시 시도. */
export function retryAutomaticInspection(run: MaintenanceRun, at: number): MaintenanceRun {
  if (run.status !== "INSPECTION_FAILED" || !run.automaticInspection) return run;
  return { ...run, status: "AUTO_INSPECTING", issue: undefined,
    automaticInspection: { ...run.automaticInspection, startedAt: at } };
}

const severityRank = { normal: 0, observe: 1, caution: 2, risk: 3 } as const;

/** 정비한 부품을 모델이 받아들이는가. 정상은 통과, '관찰'은 엔진 어디서도 경보를 내지 않으므로 메모와 함께 통과,
 * 판정 보류(D12: 냉각기 위험 예측 중 축압기)는 판정이 없으므로 실제 정비를 인정한다.
 * 이렇게 하지 않으면 다른 부품에 남은 고장 때문에 정비 확인이 끝나지 않을 수 있다. */
function repairAccepted(reading: ModelReading | undefined, diagnosis: Severity | undefined) {
  if (reading?.safetyStop) return { accepted: false };
  if (reading?.held) return { accepted: true, note: "모델 판정 보류(D12) · 실험 상태 기준 복구" };
  if (diagnosis === "normal") return { accepted: true };
  if (diagnosis === "observe") return { accepted: true, note: "모델 관찰 판정 · 추적 관찰" };
  return { accepted: false };
}

/** D10 규칙상 이 부품·단계에 필요한 예비품 (spare-parts-virtual.json). */
export function requiredParts(part: ComponentId, level: AlertLevel): PartRequirement[] {
  return (spareParts.rules as { component: string; severity: string; candidates?: PartRequirement[] }[])
    .find(rule => rule.component === part && rule.severity === level)?.candidates ?? [];
}

/** 현장 점검에서 '이상'으로 확인된 부품만(사용자 결정): 대체 부품이 이상이면 대체 부품, 아니면 이상인 기본 부품.
 * '정상'·'확인 불가' 항목의 부품은 쓰지도 발주하지도 않는다. 리포트가 없으면 규칙 부품 전체. */
export function abnormalParts(run: MaintenanceRun, alert: Pick<MaintenanceAlert, "id" | "part" | "level">): PartRequirement[] {
  const rule = (spareParts.rules as { component: string; severity: string; candidates?: PartRequirement[]; alternatives?: PartRequirement[] }[])
    .find(entry => entry.component === alert.part && entry.severity === alert.level);
  const candidates = (rule?.candidates ?? []).map(({ partId, qty }) => ({ partId, qty }));
  const report = run.inspectionReports?.find(item => item.alertId === alert.id);
  if (!report) return candidates;
  const abnormal = (id: string) => report.draft.checks?.[id]?.result === "abnormal";
  const alternatives = (rule?.alternatives ?? []).filter(item => abnormal(item.partId)).map(({ partId, qty }) => ({ partId, qty }));
  return alternatives.length ? alternatives : candidates.filter(item => abnormal(item.partId));
}

/** 운전 안에서 본 예비품 한 품목의 재고: 시나리오 재고 - 사용량(수동 리포트 + 정기점검) + 입고된 발주.
 * 아직 입고 전인 발주는 입고 예정(inbound)으로 돌려준다. */
export function partStock(run: MaintenanceRun, partId: string, scenario: StockScenario = run.inspectionStockScenario ?? defaultStockScenario,
  cycle = cycleOf(run)) {
  const input = sparePart(partId) as SparePart | undefined;
  if (!input || !Number.isFinite(input.stock?.available) || !Number.isFinite(input.stock?.reserved) ||
    !Number.isFinite(input.leadTimeDays) || !Array.isArray(input.inbound) ||
    input.inbound.some(item => !Number.isFinite(item.arrivalInDays) || !Number.isFinite(item.qty))) return undefined;
  const reports = run.inspectionReports ?? [];
  const used = reports.flatMap(report => report.submissions).flatMap(submission => submission.parts)
    .filter(entry => entry.part.partId === partId).reduce((count, entry) => count + entry.qty, 0) +
    (run.regularPartUses ?? []).filter(entry => entry.partId === partId).reduce((count, entry) => count + entry.qty, 0);
  const orders = [...reports.flatMap(report => report.orders ?? []), ...run.regularOrders ?? []]
    .filter(order => order.partId === partId);
  const received = orders.filter(order => order.arrivalCycle <= cycle).reduce((total, order) => total + order.qty, 0);
  const pending = orders.filter(order => order.arrivalCycle > cycle);
  const cyclesPerDay = run.timing?.cyclesPerDay ?? maintenanceConfig.cyclesPerDay;
  const stocked = partInScenario(input, scenario, used, received);
  return { part: { ...stocked, inbound: [...stocked.inbound, ...pending.map(order =>
    ({ qty: order.qty, arrivalInDays: (order.arrivalCycle - cycle) / cyclesPerDay }))] },
    usable: stocked.stock.available - stocked.stock.reserved, pending };
}

/** 경보가 해소된(수동 또는 정기점검에서 정비된) 부품 대기 기록을 닫는다. */
function closeWaits(waits: PartWait[] | undefined, alerts: MaintenanceAlert[], cycle: number) {
  return (waits ?? []).map(entry => entry.resolvedAt === undefined &&
    alerts.find(alert => alert.id === entry.alertId)?.resolvedAt !== undefined ? { ...entry, resolvedAt: cycle } : entry);
}

/** 운전 전체의 부품 대기 요약: 대기 건수·대기 일수, 대기 중 위험에 들어간 건수와 그 일수. */
export function partsWaitSummary(run: MaintenanceRun) {
  const now = cycleOf(run);
  const waits = run.partWaits ?? [];
  const end = (entry: PartWait) => Math.min(now, entry.arrivedAt ?? entry.resolvedAt ?? now);
  return { count: waits.length, days: waits.reduce((total, entry) => total + Math.max(0, end(entry) - entry.from), 0),
    risk: waits.filter(entry => entry.riskAt !== undefined).length,
    riskDays: waits.reduce((total, entry) => total + (entry.riskAt === undefined ? 0 : Math.max(0, end(entry) - entry.riskAt)), 0) };
}

/** 지금 열려 있는 부품 대기(발주했고 아직 입고 전) — 실시간 화면용. */
export function partsWaitingNow(run: MaintenanceRun) {
  const cycle = cycleOf(run);
  return run.alerts.flatMap(alert => alert.resolvedAt === undefined && alert.waitingParts
    ? [{ part: alert.part, level: alert.level, arrivalCycle: alert.waitingParts.arrivalCycle,
      daysLeft: Math.max(0, alert.waitingParts.arrivalCycle - cycle) }] : []);
}

const waitingText = (level: AlertLevel, arrivalCycle: number, cycle: number) =>
  `${level === "risk" ? "위험 · " : ""}부품 대기 · ${Math.max(0, arrivalCycle - cycle)}일 후 입고 예정`;

/** 정기점검이 부품마다 할 일 (12/8 결정 ①·②).
 * 점검원이 보는 것처럼 실제(실험) 상태가 작업을 정한다:
 * - 주의·위험: 규칙의 예비품이 있으면 정비, 없으면 발주하고 부품 대기로 둔다(그동안 열화와 D14 RUL 시계는 계속 간다);
 * - 관찰: 경보나 모델 판정이 작업을 요구하지 않으면 그대로 둔다(지켜보기만, 부품 불필요);
 * - 정상: 정비할 것 없음. 걸려 있던 경보·모델 판정은 오경보로 정리한다. */
function regularInspectionPlan(run: MaintenanceRun, before: Observation, cycle: number, at: number) {
  const labels = sourceRow(before.source)?.labels.slice(0, equipment.length);
  const restored: ComponentId[] = [], kept: ComponentId[] = [];
  const waiting: { part: ComponentId; level: AlertLevel; partIds: string[]; arrivalCycle: number }[] = [];
  const uses: PartUse[] = [], orders: PartOrder[] = [];
  const reserved = new Map<string, number>();
  const cyclesPerDay = run.timing?.cyclesPerDay ?? maintenanceConfig.cyclesPerDay;
  for (const [index, item] of equipment.entries()) {
    const physical = experimentState(before, index) ?? "normal";
    const diagnosis = observedStatus(run, before, index);
    const flagged = run.alerts.some(alert => alert.part === item.id && alert.resolvedAt === undefined) ||
      (diagnosis !== undefined && severityRank[diagnosis] >= severityRank.caution) || !!before.models[item.id]?.safetyStop;
    if (physical !== "caution" && physical !== "risk") {
      if (physical === "observe" && !flagged) kept.push(item.id);
      else if (physical !== "normal" || flagged || (diagnosis !== undefined && diagnosis !== "normal")) restored.push(item.id);
      continue;
    }
    // 알림이 있는 설비는 리포트 현장 점검의 이상 부품만 쓴다(알림 없는 설비는 실제 상태 규칙).
    const open = run.alerts.find(alert => alert.part === item.id && alert.resolvedAt === undefined);
    const rule = open ? abnormalParts(run, { ...open, level: severityRank[physical] > severityRank[open.level] ? physical : open.level })
      : requiredParts(item.id, physical);
    const needs = rule.map(need => ({ need, stock: partStock(run, need.partId, undefined, cycle) }));
    const short = needs.filter(({ need, stock }) => stock && stock.usable - (reserved.get(need.partId) ?? 0) < need.qty);
    if (!short.length) {
      restored.push(item.id);
      for (const { need, stock } of needs) {
        if (!stock) continue;
        reserved.set(need.partId, (reserved.get(need.partId) ?? 0) + need.qty);
        uses.push({ cycle, part: item.id, partId: need.partId, qty: need.qty });
      }
      continue;
    }
    let arrivalCycle = cycle;
    for (const { need, stock } of short) {
      const pending = [...stock!.pending, ...orders.filter(order => order.partId === need.partId)];
      const left = stock!.usable - (reserved.get(need.partId) ?? 0);
      // 수동 발주와 같은 보충 규칙: 이번 정비 필요량 + 예비 1 - 가용 재고 - 이미 오는 중인 수량.
      const qty = Math.max(0, need.qty + 1 - left - pending.reduce((total, order) => total + order.qty, 0));
      if (qty > 0) {
        const part = stock!.part;
        pending.push({ id: `${run.id}:regular-${cycle}:${need.partId}`, partId: need.partId, name: part.name, unit: part.unit, qty,
          costKrw: Number.isFinite(part.unitPriceKrw) ? qty * part.unitPriceKrw : undefined, at,
          arrivalCycle: cycle + Math.ceil(part.leadTimeDays * cyclesPerDay) });
        orders.push(pending.at(-1)!);
      }
      arrivalCycle = Math.max(arrivalCycle, Math.min(...pending.map(order => order.arrivalCycle)));
    }
    waiting.push({ part: item.id, level: physical, partIds: short.map(({ need }) => need.partId), arrivalCycle });
  }
  const target = (fix: readonly ComponentId[]) => labels?.map((label, index) => fix.includes(equipment[index].id) ? normalLabels[index] : label);
  // 계획된 상태 조합은 미리 모두 검증하므로(buildMaintenancePlan) 아래 대안은 쓰이지 않아야 한다.
  // 혹시 조합이 빠졌을 때 운전이 멈춰 버리지 않도록 정비 범위를 넓혀 가며 표본을 찾는다.
  const choices = [restored, [...restored, ...kept], equipment.map(item => item.id)];
  const fix = choices.find(choice => { const candidate = target(choice); return !!candidate && hasStableCondition(candidate); }) ?? choices[2];
  const fallback = fix !== restored;
  return { labels: target(fix), fallback,
    restored: equipment.filter(item => fix.includes(item.id) && (restored.includes(item.id) || kept.includes(item.id) || waiting.some(entry => entry.part === item.id))).map(item => item.id),
    kept: kept.filter(part => !fix.includes(part)),
    waiting: waiting.filter(entry => !fix.includes(entry.part)),
    // 마지막 대안(전체 복구)은 부품 대기분까지 정비하므로 발주하지 않는다.
    uses, orders: fallback && fix === choices[2] ? [] : orders };
}

/**
 * 정기점검 실행. regularInspectionPlan대로 정비한 상태 조합의 UCI 표본을 고르고(최대 8번 시도),
 * 정비한 경보는 해소, 부품이 없는 부품은 '부품 대기' 경보로 남기며 사용·발주 내역을 기록한다.
 * 점검에서 처음 위험이 확인되면 위험 경보처럼 자동 일시정지한다. 다음 정기점검은 14일 뒤.
 */
export function completeAutomaticInspection(run: MaintenanceRun, at: number, lookup = noModel,
  selectNormal = selectStableRow): MaintenanceRun {
  const inspection = run.automaticInspection;
  if (run.status !== "AUTO_INSPECTING" || !inspection) return run;
  const before = inspection.before;
  const attempt = (inspection.attempts ?? 0) + 1;
  const plan = regularInspectionPlan(run, before, inspection.cycle, at);
  const lookupAt = performance.now();
  const untouched = equipment.map(item => item.id).filter(part => !plan.restored.includes(part));
  const since = Object.fromEntries(Object.entries(run.abnormalSince ?? {})
    .filter(([part]) => untouched.includes(part as ComponentId))) as MaintenanceRun["abnormalSince"];
  const candidate = (k: number) => {
    const row = plan.labels && selectNormal(plan.labels, run.seed ^ Math.imul(inspection.cycle + attempt + 131 * k, 0x27d4eb2d), undefined, false);
    if (!row || row.labels[4] !== 0 || !plan.labels!.every((value, index) => row.labels[index] === value)) return undefined;
    const tracked = trackAbnormal(since, run.modelVersion ? lookup(row.id) ?? {} : {}, inspection.cycle);
    const after: Observation = { cycle: inspection.cycle, source: row.id, models: tracked.frame };
    // 모든 부품에 판정이 있어야 하고(모델 조회 실패는 이전처럼 운전을 멈춘다), 정비한 부품은 실험 상태가 정상이어야 한다.
    // 모델도 정상으로 보는지는 남아 있는 다른 고장(센서 간 간섭)에 따라 달라질 수 있어 '선호'만 한다.
    // 필수로 두면 정기점검이 끝없이 재시도할 수 있다.
    const judged = equipment.map((item, index) => observedStatus(run, after, index) !== undefined &&
      (!plan.restored.includes(item.id) || experimentState(after, index) === "normal"));
    const unconfirmed = plan.restored.filter(part => {
      const index = equipment.findIndex(item => item.id === part);
      return !repairAccepted(after.models[part], observedStatus(run, after, index)).accepted;
    });
    return { row, tracked, after, judged, unconfirmed };
  };
  let chosen = candidate(0);
  for (let k = 1; k < 8 && chosen && chosen.judged.every(Boolean) && chosen.unconfirmed.length; k++) {
    const next = candidate(k);
    if (next && next.judged.every(Boolean) && next.unconfirmed.length < chosen.unconfirmed.length) chosen = next;
  }
  const after = chosen?.after;
  const tracked = chosen?.tracked;
  const assessed = equipment.map((_, index) => !!chosen && chosen.judged[index]);
  const lookupMs = run.modelVersion && after ? performance.now() - lookupAt : 0;
  const processingMs = (inspection.processingMs ?? 0) + Math.max(0, at - inspection.startedAt);
  if (!after || !assessed.every(Boolean)) {
    const issue = after ? "구성품의 모델 판정을 확인할 수 없습니다." : "정기점검 후 상태 조합의 안정 원본 표본을 찾을 수 없습니다.";
    return { ...run, status: "INSPECTION_FAILED", issue, modelLookupMs: run.modelLookupMs + lookupMs,
      automaticInspection: { ...inspection, attempts: attempt, attemptedSource: after?.source, processingMs,
        checked: equipment.filter((_, index) => assessed[index]).map(item => item.id) },
      events: [...run.events, { kind: "retry", cycle: inspection.cycle, at, message: issue }] };
  }
  const { restored, kept, waiting } = plan;
  const cycle = inspection.cycle;
  const cleared = run.episodes.filter(event => (event.observation ?? event.caution) <= cycle &&
    restored.includes(event.part)).map(event => event.id);
  const name = (part: ComponentId) => equipment.find(item => item.id === part)!.name;
  const partName = (id: string) => sparePart(id)?.name ?? id;
  const alerts = run.alerts.map(alert => {
    if (alert.resolvedAt !== undefined) return alert;
    const wait = waiting.find(entry => entry.part === alert.part);
    if (!wait) return { ...alert, deferred: false, waitingParts: undefined, acknowledged: true, resolvedAt: at };
    const level = severityRank[wait.level] > severityRank[alert.level] ? wait.level : alert.level;
    return { ...alert, level, scheduled: false, deferred: false, acknowledged: false, escalatedAt: at,
      waitingParts: { partIds: wait.partIds, arrivalCycle: wait.arrivalCycle }, decision: waitingText(level, wait.arrivalCycle, cycle) };
  });
  // 경보 없이 점검에서 처음 발견된 부품(모델이 놓친 경우)도 경보를 만들어 부품 대기가 화면에 보이게 한다.
  for (const wait of waiting) {
    if (alerts.some(alert => alert.part === wait.part && alert.resolvedAt === undefined)) continue;
    const episode = activeEpisode(run.episodes, wait.part, cycle);
    alerts.push({ id: `${run.id}:${wait.part}:regular-${cycle}`, part: wait.part,
      episode: episode && !run.cleared.includes(episode.id) ? episode.id : undefined, level: wait.level, cycle, at,
      source: before.source, sustained: 1, origin: "regular", scheduled: false, acknowledged: false,
      waitingParts: { partIds: wait.partIds, arrivalCycle: wait.arrivalCycle }, decision: waitingText(wait.level, wait.arrivalCycle, cycle) });
  }
  let partWaits = closeWaits(run.partWaits, alerts, cycle);
  for (const wait of waiting) {
    const alert = alerts.find(item => item.part === wait.part && item.resolvedAt === undefined)!;
    const open = partWaits.find(entry => entry.alertId === alert.id && entry.resolvedAt === undefined && entry.arrivedAt === undefined);
    partWaits = open ? partWaits.map(entry => entry === open ? { ...entry, partIds: wait.partIds, arrivalCycle: wait.arrivalCycle } : entry)
      : [...partWaits, { alertId: alert.id, part: wait.part, partIds: wait.partIds, from: cycle, arrivalCycle: wait.arrivalCycle,
        ...(alert.level === "risk" ? { riskAt: cycle } : {}) }];
  }
  const summary = [`정상 복구 ${restored.length}개`, kept.length ? `관찰 유지 ${kept.length}개` : "",
    waiting.length ? `부품 대기 ${waiting.length}개` : "", plan.fallback ? "표본 조합 부족으로 범위 확대" : "",
    chosen!.unconfirmed.length ? `모델 재확인 필요 ${chosen!.unconfirmed.length}개` : ""].filter(Boolean).join(" · ");
  const events: RunEvent[] = [...run.events, { kind: "regular-complete", cycle, at, message: restored.length || kept.length || waiting.length
    ? `정기점검 완료 · ${summary}` : "정기점검 완료 · 전체 구성품 정상 · 추가 가상 정비 없음" },
    ...waiting.map(wait => ({ kind: "parts-wait" as const, part: wait.part, cycle, at,
      message: `${name(wait.part)} 부품 대기 · ${wait.partIds.map(partName).join(", ")} 재고 없음 → 발주 등록, ${Math.max(0, wait.arrivalCycle - cycle)}일 후 입고 예정` }))];
  // 점검에서 처음 위험이 확인된 부품: 다른 위험 진입과 똑같이 위험 경보를 올린다.
  const escalated = waiting.filter(wait => wait.level === "risk" &&
    !run.alerts.some(alert => alert.part === wait.part && alert.resolvedAt === undefined && alert.level === "risk"));
  for (const wait of escalated)
    events.push({ kind: "risk", part: wait.part, cycle, at, source: before.source, message: `${name(wait.part)} 정기점검에서 위험 확인 · 부품 대기` });
  const paused = run.manualPause || escalated.length > 0;
  if (escalated.length) events.push({ kind: "replay-pause", cycle, at, message: "위험 경보 · 시뮬레이터 자동 일시정지" });
  return { ...run, status: paused ? "PAUSED" : "RUNNING", runningSince: paused ? undefined : at, issue: undefined,
    manualPause: paused, riskPaused: run.riskPaused || escalated.length > 0,
    signal: escalated.length ? { cycle, urgent: true } : run.signal,
    cleared: [...new Set([...run.cleared, ...cleared])], modelLookupMs: run.modelLookupMs + lookupMs, abnormalSince: tracked!.since,
    alerts, partWaits,
    regularPartUses: [...run.regularPartUses ?? [], ...plan.uses.filter(use => restored.includes(use.part))],
    regularOrders: [...run.regularOrders ?? [], ...plan.orders],
    deferrals: run.deferrals?.map(entry => entry.recovery || !restored.includes(entry.part) ? entry : {
      ...entry, recovery: { kind: "automatic", at, frame: after },
    }),
    nextInspection: cycle + maintenanceConfig.inspectionInterval,
    automaticInspection: { ...inspection, after, attempts: attempt, attemptedSource: after.source, processingMs, completedAt: at,
      restored, kept, waiting: waiting.map(wait => wait.part), checked: equipment.map(item => item.id) },
    events };
}

/** 운전 끝내기: 마지막 사이클 도달은 '완료', 사용자가 끈 것은 '종료'(이전 상태를 기억해 다시 열 수 있다). */
export function finishMaintenanceRun(run: MaintenanceRun, at: number, stopped: boolean): MaintenanceRun {
  if (terminal(run)) return run;
  return { ...run, status: stopped ? "STOPPED" : "COMPLETED", stoppedFrom: stopped ? run.status : undefined,
    verifying: undefined, verificationNote: undefined, finishedAt: at, waitingSince: undefined,
    pureMs: stopped ? runtimeAt(run, at) : run.pureMs, runningSince: undefined,
    waitingMs: run.waitingMs + (run.waitingSince !== undefined ? Math.max(0, at - run.waitingSince) : 0),
    events: [...run.events, { kind: "end", cycle: cycleOf(run), at, message: stopped ? "사용자가 운전을 종료했습니다." : "운전 완료" }] };
}

/** 사용자가 종료한 운전을 다시 연다(종료 직전 상태로, 단 실행 중이었으면 일시정지로). */
export function reopenMaintenanceRun(run: MaintenanceRun, at: number): MaintenanceRun {
  if (run.status !== "STOPPED") return run;
  const pendingInspection = run.automaticInspection && !run.automaticInspection.after;
  const previous = run.stoppedFrom ?? (pendingInspection ? (run.issue ? "INSPECTION_FAILED" : "AUTO_INSPECTING")
    : run.issue || run.alerts.some(alert => alert.resolvedAt === undefined && requiresMaintenance(alert)) ? "MAINTENANCE_REQUIRED" : "PAUSED");
  const status = previous === "RUNNING" || previous === "IDLE" || (previous === "MAINTENANCE_REQUIRED" && !run.issue) ? "PAUSED"
    : previous === "MAINTENANCE_VERIFYING" ? "MAINTENANCE_REQUIRED" : previous;
  return { ...run, status, stoppedFrom: undefined, finishedAt: undefined, runningSince: undefined,
    manualPause: status === "PAUSED" || status === "AUTO_INSPECTING" || run.manualPause,
    waitingSince: status === "PAUSED" ? undefined : at, signal: undefined };
}

/** 같은 seed·고장 계획으로 0 사이클부터 다시(일시정지 상태). */
export function rewindMaintenanceRun(run: MaintenanceRun, at: number): MaintenanceRun {
  const fresh = createMaintenanceRun(run.id, run.seed, at, run.modelVersion, run.episodes);
  return { ...fresh, startedAt: run.startedAt, status: "PAUSED", manualPause: true, runningSince: undefined,
    inspectionStockScenario: run.inspectionStockScenario ?? defaultStockScenario,
    referenceVersion: run.referenceVersion,
    datasetVersion: run.datasetVersion, policyVersion: run.policyVersion, baselineVersion: run.baselineVersion,
    timing: run.timing ?? fresh.timing, nextInspection: run.timing?.inspectionCycle ?? fresh.nextInspection };
}

/** 일시정지·재개. 정비·점검 중이면 상태는 그대로 두고 '끝나면 재개' 여부만 기억한다. */
export function setMaintenancePaused(run: MaintenanceRun, paused: boolean, at: number): MaintenanceRun {
  if (run.status === "MAINTENANCE_REQUIRED" && !run.issue) {
    return resumeAfterInspection({ ...run, manualPause: paused, riskPaused: paused && run.riskPaused }, at);
  }
  if (terminal(run) || run.manualPause === paused) return run;
  const waiting = run.status === "MAINTENANCE_REQUIRED" || run.status === "MAINTENANCE_VERIFYING" || run.status === "AUTO_INSPECTING" || run.status === "INSPECTION_FAILED";
  return { ...run, status: waiting ? run.status : paused ? "PAUSED" : "RUNNING", manualPause: paused,
    riskPaused: paused && run.riskPaused,
    pureMs: runtimeAt(run, at), runningSince: waiting || paused ? undefined : at,
    events: [...run.events, { kind: paused ? "pause" : "resume", cycle: cycleOf(run), at,
      message: paused ? "사용자 일시정지" : waiting ? "점검 완료 후 자동 재개 예약" : run.riskPaused ? "시뮬레이터 재생 재개" : "운전 재개" }] };
}

/** 위험 경보가 뜨면 시뮬레이터를 자동으로 멈춘다(작업자가 놓치지 않도록). */
function markRiskPause(run: MaintenanceRun, at: number) {
  run.manualPause = true;
  run.riskPaused = true;
  run.events.push({ kind: "replay-pause", cycle: cycleOf(run), at, message: "위험 경보 · 시뮬레이터 자동 일시정지" });
}

/**
 * 한 사이클 진행(엔진의 중심).
 * 1) 고장 계획이 정한 상태 조합의 UCI 표본을 고르고 모델 판정·이력 RUL을 붙인다.
 * 2) 발주 부품이 입고된 경보를 '정비 가능'으로 바꾼다.
 * 3) 부품마다 판정이 주의·위험이면 경보를 새로 만들거나 단계를 올리고, 정비 판단(maintenanceDecision)을 다시 한다.
 * 4) 위험이 새로 뜨면 자동 일시정지, 정기점검 사이클이면 AUTO_INSPECTING으로 넘긴다.
 * observations는 여러 사이클을 한 번에 돌릴 때 배열 복사를 줄이려고 밖에서 넘겨받는다.
 */
function advanceCycle(run: MaintenanceRun, at: number, lookup: ModelLookup, step: boolean, observations: Observation[]): MaintenanceRun {
  if (run.status !== "RUNNING" && !(step && run.status === "PAUSED")) return run;
  const cycle = cycleOf(run) + 1;
  if (cycle > maintenanceConfig.cycles) return finishMaintenanceRun(run, at, false);
  const row = selectStableRow(conditionAt(run.episodes, cycle, run.cleared),
    run.seed ^ Math.imul(cycle, 0x45d9f3b), sourceRow(currentObservation(run)?.source));
  if (!row) return { ...run, status: "MAINTENANCE_REQUIRED", issue: "해당 상태 조합의 안정 표본이 부족해 운전을 멈췄습니다." };
  const lookupStart = run.modelVersion ? performance.now() : 0;
  const tracked = trackAbnormal(run.abnormalSince, run.modelVersion ? lookup(row.id) ?? {} : {}, cycle);
  const frame: Observation = { cycle, source: row.id, models: tracked.frame };
  const modelLookupMs = run.modelLookupMs + (run.modelVersion ? performance.now() - lookupStart : 0);
  const lastFrame = currentObservation(run);
  const regular = cycle === run.nextInspection;
  const events = [...run.events];
  const alerts = [...run.alerts];
  let partWaits = run.partWaits;
  let warning = false;
  let urgent = false;
  // 발주한 예비품 입고: 이제 수동 정비나 다음 정기점검에서 정비할 수 있다.
  for (const [i, alert] of alerts.entries()) {
    if (alert.resolvedAt !== undefined || !alert.waitingParts || cycle < alert.waitingParts.arrivalCycle) continue;
    alerts[i] = { ...alert, waitingParts: undefined, acknowledged: false, escalatedAt: at };
    partWaits = partWaits?.map(entry => entry.alertId === alert.id && entry.arrivedAt === undefined ? { ...entry, arrivedAt: cycle } : entry);
    const name = equipment.find(item => item.id === alert.part)!.name;
    events.push({ kind: "parts-arrival", part: alert.part, cycle, at, message: `${name} 부품 입고 · 정비 가능` });
    warning = true;
  }
  for (const [index, item] of equipment.entries()) {
    const reading = frame.models[item.id];
    const assessed = observedStatus(run, frame, index);
    const state = reading?.safetyStop ? "risk" : assessed;
    const ongoing = alerts.findIndex(event => event.part === item.id && event.resolvedAt === undefined);
    const prior = alerts[ongoing];
    const level = prior?.level === "risk" || state === "risk" ? "risk" : "caution";
    const previous = observedStatus(run, lastFrame, index);
    if (state === "observe" && previous !== "observe")
      events.push({ kind: "observe", part: item.id, cycle, at, message: `${item.name} 관찰 진입` });
    if (!isAlert(state) && !prior?.scheduled) continue;
    const decision = maintenanceDecision(assessed === undefined ? undefined : reading, operatingMinutes(run.nextInspection - cycle), level, item.id);
    const deferred = prior?.deferred && level !== "risk";
    if (deferred) decision.scheduled = false;
    if (prior?.waitingParts) {
      decision.scheduled = false;
      decision.decision = waitingText(level, prior.waitingParts.arrivalCycle, cycle);
      if (level === "risk") partWaits = partWaits?.map(entry => entry.alertId === prior.id && entry.riskAt === undefined &&
        entry.arrivedAt === undefined ? { ...entry, riskAt: cycle } : entry);
    }
    const episode = activeEpisode(run.episodes, item.id, cycle);
    const episodeId = episode && !run.cleared.includes(episode.id) ? episode.id : undefined;
    const changed = !prior || prior.level !== level || prior.scheduled !== decision.scheduled;
    if (prior) alerts[ongoing] = { ...prior, ...decision, level, deferred,
      ...(changed ? { acknowledged: false, escalatedAt: at } : {}) };
    else {
      let sustained = 1;
      const lastRepairCycle = run.repairs.filter(repair => repair.result === "confirmed" &&
        run.alerts.some(event => event.id === repair.alertId && event.part === item.id)).at(-1)?.before.cycle ?? 0;
      for (let i = run.observations.length - 1; i >= lastRepairCycle; i--) {
        const earlier = observedStatus(run, run.observations[i], index);
        if (earlier === undefined || earlier === "normal") break;
        sustained++;
      }
      alerts.push({ id: `${run.id}:${item.id}:${episodeId ?? `diagnosis-${cycle}`}`,
        part: item.id, episode: episodeId, level, cycle, at, source: row.id, sustained, ...decision,
        origin: run.modelVersion ? "model" : "experiment" });
    }
    if (changed) events.push({ kind: level, part: item.id, cycle, at, source: row.id,
      message: `${item.name} ${level === "risk" ? "위험 경보" : "조기경보"} · ${decision.decision}` });
    if (changed && decision.scheduled) events.push({ kind: "scheduled", part: item.id, cycle, at, message: `${item.name} ${scheduledInspectionLabel} · ${decision.safetyMarginReason}` });
    warning ||= changed;
    urgent ||= changed && level === "risk";
  }
  observations.push(frame);
  const deferrals = run.deferrals?.map(entry => {
    if (entry.recovery || entry.riskAt) return entry;
    const alert = alerts.find(candidate => candidate.id === entry.alertId);
    if (alert?.level === "risk") return { ...entry, riskAt: frame };
    const index = equipment.findIndex(item => item.id === entry.part);
    return observedStatus(run, frame, index) === "caution"
      ? { ...entry, cautionCycles: entry.cautionCycles + 1 } : entry;
  });
  const next: MaintenanceRun = { ...run, observations, alerts, events, modelLookupMs, deferrals, abnormalSince: tracked.since, partWaits };
  if (warning || regular) next.signal = regular && !warning ? { cycle, urgent, routine: true } : { cycle, urgent };
  if (urgent) {
    next.status = "PAUSED";
    markRiskPause(next, at);
  }
  if (regular) {
    next.status = "AUTO_INSPECTING";
    next.automaticInspection = { cycle, startedAt: at, before: frame, restored: [], checked: [],
      ranks: rankMaintenance(next).map(({ event, rank, reasons }) => ({ part: event.part, rank, reasons })) };
    events.push({ kind: "regular", cycle, at, message: "14일 정기점검 도래 · 자동 가상 정비 시작" });
  }
  if (warning) {
    for (const { event, rank, reasons } of rankMaintenance(next)) {
      const i = alerts.indexOf(event);
      if (event.cycle === cycle) alerts[i] = { ...event, initialRank: rank, initialReasons: reasons };
    }
  }
  if (cycle === maintenanceConfig.cycles && !urgent) return finishMaintenanceRun(next, at, false);
  return next;
}

/** 여러 사이클 진행(배속 재생). accelerated면 새 알림이 생기는 즉시 멈춰 화면이 그 사이클을 보여 주게 한다. */
export function advanceMaintenanceBatch(run: MaintenanceRun, count: number, at: number, lookup = noModel, accelerated = false): MaintenanceRun {
  if (run.status !== "RUNNING" || count < 1) return run;
  const initial = run;
  const observations = [...run.observations];
  for (let index = 0; index < count && run.status === "RUNNING"; index++) {
    run = advanceCycle(run, at, lookup, false, observations);
    if (accelerated && run.signal !== initial.signal) break;
  }
  return recordRuntime(initial, run, at);
}

/** 한 사이클 진행. step이면 일시정지 상태에서도 한 칸 넘긴다(한 사이클씩 보기). */
export function advanceMaintenance(run: MaintenanceRun, at: number, lookup = noModel, step = false): MaintenanceRun {
  return recordRuntime(run, advanceCycle(run, at, lookup, step, [...run.observations]), at);
}

/** '정비 완료 및 복구 확인'을 누를 수 있는가: 해소 전이고, 부품 대기 중이 아니며, 운전이 정비 가능한 상태. */
export function canRequestRepair(run: MaintenanceRun, alert: MaintenanceAlert) {
  return alert.resolvedAt === undefined && (requiresMaintenance(alert) || !!alert.deferred) && !alert.waitingParts &&
    ["MAINTENANCE_REQUIRED", "RUNNING", "PAUSED"].includes(run.status);
}

/** 정비 요청: 운전을 멈추고 복구 확인 단계(MAINTENANCE_VERIFYING)로 넘긴다. 실제 확인은 verifyRepair. */
export function requestRepair(run: MaintenanceRun, id: string, at = Date.now()): MaintenanceRun {
  const alert = activeMaintenanceAlerts(run).find(event => event.id === id);
  if (!alert || !canRequestRepair(run, alert)) return run;
  return { ...run, status: "MAINTENANCE_VERIFYING", verifying: id, verificationNote: undefined, issue: undefined,
    pureMs: runtimeAt(run, at), runningSince: undefined, waitingSince: run.waitingSince ?? at };
}

/**
 * 복구 확인: 정비한 부품만 정상 라벨로 바꾼 상태 조합의 UCI 표본을 골라 모델이 정상으로 보는지 확인한다.
 * 확인되면 경보 해소, 다른 부품도 정비 후 판정으로 다시 평가한다(새 위험이면 자동 일시정지).
 * 실패하면 '정비 필요'로 남기고, 그 사이 위험으로 올라갔으면 경보를 승격한다.
 */
export function verifyRepair(run: MaintenanceRun, at: number, lookup = noModel): MaintenanceRun {
  if (run.status !== "MAINTENANCE_VERIFYING") return run;
  const event = activeMaintenanceAlerts(run).find(candidate => candidate.id === run.verifying);
  const before = currentObservation(run);
  const original = sourceRow(before?.source);
  if (!event || !before || !original) return { ...run, status: "MAINTENANCE_REQUIRED", verifying: undefined, issue: "복구할 원본 표본을 확인할 수 없습니다." };
  const cycle = cycleOf(run);
  const index = equipment.findIndex(item => item.id === event.part);
  const labels = original.labels.slice(0, equipment.length);
  labels[index] = normalLabels[index];
  const repairedSince = { ...run.abnormalSince };
  delete repairedSince[event.part];
  // 다른 부품에 남은 고장이 정비한 부품의 모델 판정을 흔들 수 있어(센서 간 간섭), 같은 상태 조합의 표본을
  // 몇 개(최대 8개) 시도해 모델이 정상으로 확인하는 표본을 우선한다.
  const attempt = (k: number) => {
    const row = selectStableRow(labels, run.seed ^ Math.imul(101 + cycle + run.repairs.length + 131 * k, 0x45d9f3b), original, false);
    const tracked = row ? trackAbnormal(repairedSince, run.modelVersion ? lookup(row.id) ?? {} : {}, cycle) : undefined;
    const after = row && tracked ? { cycle, source: row.id, models: tracked.frame } : undefined;
    const diagnosis = after?.models[event.part]?.safetyStop ? "risk" : after && observedStatus(run, after, index);
    return { tracked, after, diagnosis };
  };
  const verdict = (entry: ReturnType<typeof attempt>) => repairAccepted(entry.after?.models[event.part], entry.diagnosis);
  let best = attempt(0);
  for (let k = 1; k < 8 && best.after && best.diagnosis !== undefined && best.diagnosis !== "normal"; k++) {
    const next = attempt(k);
    if (next.diagnosis === "normal" || (verdict(next).accepted && !verdict(best).accepted)) best = next;
  }
  const { tracked, after, diagnosis } = best;
  const acceptance = verdict(best);
  const result = !after ? "unavailable" : diagnosis === undefined ? "unverified" : acceptance.accepted ? "confirmed" : "abnormal";
  const priority = rankMaintenance(run).find(entry => entry.event.id === event.id);
  const repairs = [...run.repairs, { alertId: event.id, before, after, result, at,
    note: [run.verificationNote, result === "confirmed" ? acceptance.note : undefined].filter(Boolean).join(" · ") || undefined,
    rank: priority?.rank, comparison: priority?.comparison, decision: event.decision } satisfies Repair];
  const name = equipment[index].name;
  const inspection: RunEvent = { kind: "inspection", part: event.part, cycle, at, message: `${name} 점검 완료 요청` };
  if (result !== "confirmed") {
    const issue = result === "unavailable" ? "다른 구성품의 상태를 유지하는 복구 표본이 없습니다." :
      result === "abnormal" ? "복구 표본에서도 모델이 이상을 진단했습니다. 추가 점검이 필요합니다." : "모델 진단이 없어 복구 검증을 보류했습니다.";
    const escalation = diagnosis === "risk" && event.level === "caution";
    const events: RunEvent[] = [...run.events, inspection, { kind: "retry", part: event.part, cycle, at, message: `${name} · ${issue}` }];
    if (escalation) events.push({ kind: "risk", part: event.part, cycle, at, source: after?.source, message: `${name} 복구 검증 중 위험 감지 · 경보 승격` });
    const failed: MaintenanceRun = { ...run, status: "MAINTENANCE_REQUIRED", verifying: undefined, verificationNote: undefined, issue, repairs, events,
      deferrals: run.deferrals?.map(entry => entry.alertId === event.id && after
        ? { ...entry, repairedAt: at, riskAt: entry.riskAt ?? (escalation ? after : undefined) } : entry),
      signal: escalation ? { cycle, urgent: true } : run.signal,
      alerts: run.alerts.map(item => item.id === event.id
        ? { ...item, deferred: false, ...(escalation ? { level: "risk", escalatedAt: at, acknowledged: false } : {}) } : item) };
    if (escalation) markRiskPause(failed, at);
    return failed;
  }
  const alerts = run.alerts.map(item => {
    if (item.id === event.id) return { ...item, deferred: false, resolvedAt: at, acknowledged: true };
    if (!item.scheduled || item.resolvedAt) return item;
    const reading = after?.models[item.part];
    const level = reading?.predicted === "risk" || reading?.safetyStop ? "risk" : item.level;
    const decision = maintenanceDecision(reading?.predicted === undefined ? undefined : reading, operatingMinutes(run.nextInspection - cycle), level, item.part);
    return { ...item, ...decision, level, ...(decision.scheduled ? {} : { escalatedAt: at, acknowledged: false }) };
  });
  const events: RunEvent[] = [...run.events, inspection, { kind: "recovery", part: event.part, cycle, at, message: `${name} 가상 정상 복구` }];
  let signal = run.signal;
  for (const item of equipment) {
    if (item.id === event.part) continue;
    const reading = after?.models[item.id];
    const state = reading?.safetyStop ? "risk" : reading?.predicted;
    const prior = alerts.find(alert => alert.part === item.id && alert.resolvedAt === undefined);
    const previous = run.alerts.find(alert => alert.id === prior?.id);
    if (prior && previous && (prior.level !== previous.level || prior.scheduled !== previous.scheduled)) {
      signal = { cycle, urgent: prior.level === "risk" || signal?.urgent === true };
      events.push({ kind: prior.level, part: item.id, cycle, at, source: after?.source, message: `${item.name} 복구 후 재평가 · ${prior.decision}` });
    }
    if (!isAlert(state) || !after) continue;
    if (prior) {
      if (state === "risk" && prior.level !== "risk") {
        alerts[alerts.indexOf(prior)] = { ...prior, ...maintenanceDecision(reading, 0, "risk"), level: "risk", deferred: false, escalatedAt: at, acknowledged: false };
        signal = { cycle, urgent: true };
        events.push({ kind: "risk", part: item.id, cycle, at, source: after.source, message: `${item.name} 복구 후 위험 경보` });
      }
      continue;
    }
    const episode = activeEpisode(run.episodes, item.id, cycle);
    const episodeId = episode && !run.cleared.includes(episode.id) ? episode.id : undefined;
    const decision = maintenanceDecision(reading, operatingMinutes(run.nextInspection - cycle), state, item.id);
    alerts.push({ id: `${run.id}:${item.id}:recovery-${cycle}-${repairs.length}`, part: item.id, episode: episodeId,
      level: state, cycle, at, source: after.source, sustained: 1, origin: "model", ...decision });
    signal = { cycle, urgent: state === "risk" || signal?.urgent === true };
    events.push({ kind: state, part: item.id, cycle, at, message: `${item.name} 복구 후 재평가 · ${decision.decision}` });
  }
  const restored: MaintenanceRun = { ...run, status: "MAINTENANCE_REQUIRED", verifying: undefined, issue: undefined,
    deferrals: run.deferrals?.map(entry => {
      if (entry.recovery || !after) return entry;
      if (entry.alertId === event.id) return { ...entry, repairedAt: at, recovery: { kind: "manual", at, frame: after } };
      return !entry.riskAt && alerts.some(alert => alert.id === entry.alertId && alert.level === "risk")
        ? { ...entry, riskAt: after } : entry;
    }),
    alerts, repairs, events, signal, verificationNote: undefined, cleared: event.episode ? [...run.cleared, event.episode] : run.cleared,
    partWaits: run.partWaits && closeWaits(run.partWaits, alerts, cycle),
    abnormalSince: tracked?.since ?? run.abnormalSince,
  };
  if (events.slice(run.events.length).some(event => event.kind === "risk")) markRiskPause(restored, at);
  return resumeAfterInspection(restored, at);
}
