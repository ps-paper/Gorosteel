import { equipment } from "./monitoring";
import type { ComponentId, Severity } from "./monitoring";
import { activeEpisode, buildMaintenancePlan, conditionAt, maintenanceConfig, maintenanceExperimentStatus, normalLabels, operatingMinutes, selectStableRow, sourceRow, supportsDeferredPath } from "./maintenance-dataset";
import type { Episode } from "./maintenance-dataset";
import type { ModelFrame, ModelReading } from "./simulation-model-feed";
import type { InspectionReport } from "./inspection-report";
import { defaultStockScenario, emptyStockScenario, type StockScenario } from "./spare-parts";
import { detailSpecs } from "./component-detail";

export type RunStatus = "IDLE" | "RUNNING" | "PAUSED" | "MAINTENANCE_REQUIRED" | "MAINTENANCE_VERIFYING" | "AUTO_INSPECTING" | "INSPECTION_FAILED" | "COMPLETED" | "STOPPED";
type AlertLevel = "caution" | "risk";
export type Observation = { cycle: number; source: number; models: ModelFrame };
export type MaintenanceAlert = {
  id: string; part: ComponentId; episode?: string; level: AlertLevel; cycle: number; at: number;
  source: number; sustained: number; acknowledged?: boolean; resolvedAt?: number; escalatedAt?: number;
  scheduled?: boolean; deadline?: number; margin?: number; decision?: string;
  safetyMarginMinutes?: number; safetyMarginReason?: string; decisionRulLowerMinutes?: number;
  deferred?: boolean;
  origin?: "model" | "experiment" | "regular";
  initialRank?: number; initialReasons?: string[];
};
type EventKind = "regular" | "regular-complete" | "scheduled" | "deferred" | "start" | "observe" | "caution" | "risk" | "pause" | "replay-pause" | "inspection" | "recovery" | "retry" | "resume" | "end";
type RunEvent = { kind: EventKind; cycle: number; at: number; part?: ComponentId; source?: number; message: string };
export type Repair = { alertId: string; before: Observation; after?: Observation; result: "confirmed" | "abnormal" | "unverified" | "unavailable"; at: number; note?: string; rank?: number; comparison?: string; decision?: string };
export type AutomaticInspection = {
  cycle: number; startedAt: number; before: Observation; after?: Observation;
  attemptedSource?: number; attempts?: number; completedAt?: number; processingMs?: number;
  restored: ComponentId[]; checked: ComponentId[]; ranks: { part: ComponentId; rank: number; reasons: string[] }[];
};
type Deferral = {
  runId: string; alertId: string; part: ComponentId; episode?: string; detectedCycle: number;
  at: number; before: Observation; status: "caution"; decision?: string;
  cautionCycles: number; riskAt?: Observation; repairedAt?: number;
  recovery?: { kind: "manual" | "automatic"; at: number; frame: Observation };
};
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
  // Decision D14: first cycle each part's model judgment left normal, used for history-based RUL.
  abnormalSince?: Partial<Record<ComponentId, number>>;
};
export type ModelLookup = (source: number) => ModelFrame | undefined;
const noModel: ModelLookup = () => undefined;
const terminal = (run: MaintenanceRun) => run.status === "COMPLETED" || run.status === "STOPPED";
const cycleOf = (run: MaintenanceRun) => run.observations.length;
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

/** Decision D14: RUL counts down from the cycle the model first left normal instead of staying fixed per stage.
 * point = P-F mean - elapsed cycles, lower = point - detection delay. Only parts with a validated P-F interval
 * (rulPfCycles from the ML artifact: pump, valve) get it; a held judgment gets none. */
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

/** Track when each part left normal and attach history-based RUL to a new frame. */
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

export function currentObservation(run: MaintenanceRun) {
  const cycle = cycleOf(run);
  if (run.automaticInspection?.after?.cycle === cycle) return run.automaticInspection.after;
  for (let i = run.repairs.length - 1; i >= 0; i--) {
    const repair = run.repairs[i];
    if (repair.after?.cycle === cycle && repair.result === "confirmed") return repair.after;
  }
  return run.observations.at(-1);
}

function experimentState(observation: Observation | undefined, index: number) {
  const label = sourceRow(observation?.source)?.labels[index];
  return label === undefined ? undefined : maintenanceExperimentStatus(equipment[index], label);
}

export function observedStatus(run: MaintenanceRun, observation: Observation | undefined, index: number) {
  return run.modelVersion ? observation?.models[equipment[index].id]?.predicted : experimentState(observation, index);
}

export function activeMaintenanceAlerts(run: MaintenanceRun | undefined) {
  return !run || terminal(run) ? [] : run.alerts.filter(event => event.resolvedAt === undefined);
}

export const requiresMaintenance = (alert: MaintenanceAlert) =>
  alert.resolvedAt === undefined && (alert.level === "risk" || (!alert.scheduled && !alert.deferred));

export function canDeferMaintenance(run: MaintenanceRun, alert: MaintenanceAlert) {
  const frame = currentObservation(run);
  const index = equipment.findIndex(item => item.id === alert.part);
  return ["RUNNING", "PAUSED", "MAINTENANCE_REQUIRED"].includes(run.status) && !run.issue && alert.level === "caution" &&
    alert.resolvedAt === undefined && !alert.deferred && !!frame &&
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
      message: `${equipment.find(item => item.id === alert.part)!.name} 작업자 점검 보류` }],
  };
  return resumeAfterInspection(next, at);
}

export function maintenanceStatus(run: MaintenanceRun, index: number) {
  const incident = activeMaintenanceAlerts(run).find(event => event.part === equipment[index].id);
  return incident?.level ?? observedStatus(run, currentObservation(run), index);
}

export const scheduledInspectionLabel = "점검 보류 · 정기점검 연계";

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

export function rankMaintenance(run: MaintenanceRun) {
  const active = activeMaintenanceAlerts(run);
  const frame = currentObservation(run);
  const riskScore = (event: MaintenanceAlert) => frame?.models[event.part]?.riskScore;
  const result: { event: MaintenanceAlert; rank: number; reasons: string[]; comparison?: string }[] = [];
  for (const peers of [active.filter(e => e.level === "risk"),
    active.filter(e => e.level === "caution" && requiresMaintenance(e)),
    active.filter(e => e.scheduled && !e.deferred && e.level !== "risk"), active.filter(e => e.deferred && e.level !== "risk")]) {
    const comparable = peers.every(event => event.deadline !== undefined);
    // Decision (12/7): within an urgency group, order by the FR-04 risk score, which already includes part importance.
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
        event.level === "risk" ? "긴급점검" : event.deferred ? "작업자 점검 보류" : event.scheduled ? scheduledInspectionLabel : "즉시 예방점검",
        scored ? `위험 점수 ${units(riskScore(event)!)}점 (부품 중요도 ${importance(event)} 반영)` : "",
        comparable ? `보수적 조치 시한 ${units(event.deadline! / 1_440)}일` : "그룹 내 조치 시한 비교 근거 부족",
        scored ? "" : `동일 긴급도·시한 비교 조건에서 임시 경제적 중요도 ${importance(event)}점`,
        event.decision ?? "",
      ].filter(Boolean) });
    }
  }
  return result;
}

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

export function retryAutomaticInspection(run: MaintenanceRun, at: number): MaintenanceRun {
  if (run.status !== "INSPECTION_FAILED" || !run.automaticInspection) return run;
  return { ...run, status: "AUTO_INSPECTING", issue: undefined,
    automaticInspection: { ...run.automaticInspection, startedAt: at } };
}

export function completeAutomaticInspection(run: MaintenanceRun, at: number, lookup = noModel,
  selectNormal = selectStableRow): MaintenanceRun {
  const inspection = run.automaticInspection;
  if (run.status !== "AUTO_INSPECTING" || !inspection) return run;
  const before = inspection.before;
  const attempt = (inspection.attempts ?? 0) + 1;
  const row = selectNormal(normalLabels, run.seed ^ Math.imul(inspection.cycle + attempt, 0x27d4eb2d), undefined, false);
  const lookupAt = performance.now();
  const after = row?.labels[4] === 0 && normalLabels.every((value, index) => row.labels[index] === value)
    ? { cycle: inspection.cycle, source: row.id,
      models: trackAbnormal({}, run.modelVersion ? lookup(row.id) ?? {} : {}, inspection.cycle).frame } : undefined;
  const lookupMs = run.modelVersion && after ? performance.now() - lookupAt : 0;
  const processingMs = (inspection.processingMs ?? 0) + Math.max(0, at - inspection.startedAt);
  const assessed = equipment.map((item, index) => !!after && experimentState(after, index) === "normal" &&
    observedStatus(run, after, index) === "normal" && !after.models[item.id]?.safetyStop);
  if (!after || !assessed.every(Boolean)) {
    const issue = after ? "전체 구성품의 모델 정상 복구를 확인할 수 없습니다." : "전체 정상 조건의 안정 원본 표본을 찾을 수 없습니다.";
    return { ...run, status: "INSPECTION_FAILED", issue, modelLookupMs: run.modelLookupMs + lookupMs,
      automaticInspection: { ...inspection, attempts: attempt, attemptedSource: after?.source, processingMs,
        checked: equipment.filter((_, index) => assessed[index]).map(item => item.id) },
      events: [...run.events, { kind: "retry", cycle: inspection.cycle, at, message: issue }] };
  }
  const restored = equipment.filter((item, index) => {
    const diagnosis = observedStatus(run, before, index);
    return experimentState(before, index) !== "normal" || (diagnosis !== undefined && diagnosis !== "normal") ||
      before.models[item.id]?.safetyStop || run.alerts.some(alert => alert.part === item.id && alert.resolvedAt === undefined);
  }).map(item => item.id);
  const cleared = run.episodes.filter(event => (event.observation ?? event.caution) <= inspection.cycle &&
    restored.includes(event.part)).map(event => event.id);
  return { ...run, status: run.manualPause ? "PAUSED" : "RUNNING", runningSince: run.manualPause ? undefined : at, issue: undefined,
    cleared: [...new Set([...run.cleared, ...cleared])], modelLookupMs: run.modelLookupMs + lookupMs, abnormalSince: {},
    alerts: run.alerts.map(alert => alert.resolvedAt === undefined ? { ...alert, deferred: false, acknowledged: true, resolvedAt: at } : alert),
    deferrals: run.deferrals?.map(entry => entry.recovery ? entry : {
      ...entry, recovery: { kind: "automatic", at, frame: after },
    }),
    nextInspection: inspection.cycle + maintenanceConfig.inspectionInterval,
    automaticInspection: { ...inspection, after, attempts: attempt, attemptedSource: after.source, processingMs, completedAt: at,
      restored, checked: equipment.map(item => item.id) },
    events: [...run.events, { kind: "regular-complete", cycle: inspection.cycle, at, message: restored.length
      ? `정기점검 완료 · ${restored.length}개 구성품 자동 정상 복구` : "정기점검 완료 · 전체 구성품 정상 · 추가 가상 정비 없음" }] };
}

export function finishMaintenanceRun(run: MaintenanceRun, at: number, stopped: boolean): MaintenanceRun {
  if (terminal(run)) return run;
  return { ...run, status: stopped ? "STOPPED" : "COMPLETED", stoppedFrom: stopped ? run.status : undefined,
    verifying: undefined, verificationNote: undefined, finishedAt: at, waitingSince: undefined,
    pureMs: stopped ? runtimeAt(run, at) : run.pureMs, runningSince: undefined,
    waitingMs: run.waitingMs + (run.waitingSince !== undefined ? Math.max(0, at - run.waitingSince) : 0),
    events: [...run.events, { kind: "end", cycle: cycleOf(run), at, message: stopped ? "사용자가 운전을 종료했습니다." : "운전 완료" }] };
}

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

export function rewindMaintenanceRun(run: MaintenanceRun, at: number): MaintenanceRun {
  const fresh = createMaintenanceRun(run.id, run.seed, at, run.modelVersion, run.episodes);
  return { ...fresh, startedAt: run.startedAt, status: "PAUSED", manualPause: true, runningSince: undefined,
    inspectionStockScenario: run.inspectionStockScenario ?? defaultStockScenario,
    referenceVersion: run.referenceVersion,
    datasetVersion: run.datasetVersion, policyVersion: run.policyVersion, baselineVersion: run.baselineVersion,
    timing: run.timing ?? fresh.timing, nextInspection: run.timing?.inspectionCycle ?? fresh.nextInspection };
}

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

function markRiskPause(run: MaintenanceRun, at: number) {
  run.manualPause = true;
  run.riskPaused = true;
  run.events.push({ kind: "replay-pause", cycle: cycleOf(run), at, message: "위험 경보 · 시뮬레이터 자동 일시정지" });
}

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
  let warning = false;
  let urgent = false;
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
  const next: MaintenanceRun = { ...run, observations, alerts, events, modelLookupMs, deferrals, abnormalSince: tracked.since };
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

export function advanceMaintenance(run: MaintenanceRun, at: number, lookup = noModel, step = false): MaintenanceRun {
  return recordRuntime(run, advanceCycle(run, at, lookup, step, [...run.observations]), at);
}

export function canRequestRepair(run: MaintenanceRun, alert: MaintenanceAlert) {
  return alert.resolvedAt === undefined && (requiresMaintenance(alert) || !!alert.deferred) &&
    ["MAINTENANCE_REQUIRED", "RUNNING", "PAUSED"].includes(run.status);
}

export function requestRepair(run: MaintenanceRun, id: string, at = Date.now()): MaintenanceRun {
  const alert = activeMaintenanceAlerts(run).find(event => event.id === id);
  if (!alert || !canRequestRepair(run, alert)) return run;
  return { ...run, status: "MAINTENANCE_VERIFYING", verifying: id, verificationNote: undefined, issue: undefined,
    pureMs: runtimeAt(run, at), runningSince: undefined, waitingSince: run.waitingSince ?? at };
}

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
  const row = selectStableRow(labels, run.seed ^ Math.imul(101 + cycle + run.repairs.length, 0x45d9f3b), original, false);
  const repairedSince = { ...run.abnormalSince };
  delete repairedSince[event.part];
  const tracked = row ? trackAbnormal(repairedSince, run.modelVersion ? lookup(row.id) ?? {} : {}, cycle) : undefined;
  const after = row && tracked ? { cycle, source: row.id, models: tracked.frame } : undefined;
  const diagnosis = after?.models[event.part]?.safetyStop ? "risk" : after && observedStatus(run, after, index);
  const result = !after ? "unavailable" : diagnosis === "normal" ? "confirmed" : diagnosis ? "abnormal" : "unverified";
  const priority = rankMaintenance(run).find(entry => entry.event.id === event.id);
  const repairs = [...run.repairs, { alertId: event.id, before, after, result, at, note: run.verificationNote,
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
    abnormalSince: tracked?.since ?? run.abnormalSince,
  };
  if (events.slice(run.events.length).some(event => event.kind === "risk")) markRiskPause(restored, at);
  return resumeAfterInspection(restored, at);
}
