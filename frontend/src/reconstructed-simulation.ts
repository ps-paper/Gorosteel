import { detailSpecs } from "./component-detail";
import { classify, equipment } from "./monitoring";
import type { ComponentId, Severity } from "./monitoring";
import { replayCycles } from "./uci-mapping";
import type { ReplayCycle } from "./uci-mapping";
import { componentIndicators } from "./component-sensors";
import { summarize } from "./sensor-statistics";

export const scenarioLabels = {
  cooler: "냉각기 성능 저하", valve: "제어 밸브 전환 지연", pump: "유압 펌프 내부 누설",
  accumulator: "축압기 예충전 압력 저하", simultaneous: "냉각기·펌프 동시 열화",
  coolerFirst: "냉각기 선행 후 펌프 열화", pumpFirst: "펌프 선행 후 냉각기 열화", normal: "정상 운전",
  valvePump: "밸브·펌프 동시 열화", pumpAccumulator: "펌프·축압기 동시 열화",
  coolerValvePump: "냉각기·밸브·펌프 동시 열화", integrated: "4개 구성품 동시 열화",
};
export type ScenarioId = keyof typeof scenarioLabels;
const compound = {
  simultaneous: [[100, 0], [20, 1], [3, 2]],
  coolerFirst: [[100, 0], [20, 0], [3, 0], [3, 1], [3, 2]],
  pumpFirst: [[100, 0], [100, 1], [100, 2], [20, 2], [3, 2]],
};
const simultaneousTargets = {
  valvePump: ["valve", "pump"], pumpAccumulator: ["pump", "accumulator"],
  coolerValvePump: ["cooler", "valve", "pump"], integrated: ["cooler", "valve", "pump", "accumulator"],
} satisfies Record<string, ComponentId[]>;

export function scenarioComponents(id: ScenarioId): ComponentId[] {
  if (id in detailSpecs) return [id as ComponentId];
  if (id in simultaneousTargets) return simultaneousTargets[id as keyof typeof simultaneousTargets];
  return id === "normal" ? [] : ["cooler", "pump"];
}

function conditions(id: ScenarioId) {
  const normal = equipment.map(item => Number(item.baseline));
  if (id === "normal") return [normal];
  if (id in compound) return compound[id as keyof typeof compound].map(([cooler, pump]) => [cooler, 100, pump, 130]);
  if (id in simultaneousTargets) {
    const parts = scenarioComponents(id);
    const steps = Math.max(...parts.map(part => detailSpecs[part].levels.length));
    return Array.from({ length: steps }, (_, step) => equipment.map(item => {
      const levels = detailSpecs[item.id].levels;
      return parts.includes(item.id) ? levels[Math.min(step, levels.length - 1)] : item.baseline;
    }));
  }
  return detailSpecs[id as ComponentId].levels.map(level =>
    equipment.map(item => item.id === id ? level : Number(item.baseline)));
}

function representative(rows: readonly ReplayCycle[], parts: ComponentId[]) {
  const metrics = [...new Set((parts.length ? parts : equipment.map(item => item.id))
    .flatMap(part => componentIndicators[part].primary))];
  const valid = rows.filter(row => Object.values(row.values).every(Number.isFinite) &&
    metrics.every(metric => Number.isFinite(row.features[metric])));
  const scales = metrics.map(metric => summarize(valid.map(row => row.features[metric])));
  const distance = (row: ReplayCycle) => metrics.reduce((sum, metric, i) => {
    const scale = scales[i]!;
    return sum + (scale.std ? ((row.features[metric] - scale.median) / scale.std) ** 2 : 0);
  }, 0);
  return [...valid].sort((a, b) => distance(a) - distance(b) || a.id - b.id)[0];
}

function belongs(row: ReplayCycle, condition: number[]) {
  return row.labels[4] === 0 && condition.every((label, i) => row.labels[i] === label) &&
    Object.values(row.values).every(Number.isFinite);
}

export function scenarioOptions(id: ScenarioId, source: readonly ReplayCycle[] = replayCycles) {
  const risk = conditions(id).filter(condition => equipment.some((item, i) => {
    const status = classify(item, condition[i]);
    return status === "risk" || (status === "caution" && condition[i] !== item.caution);
  }));
  return source.filter(row => risk.some(condition => belongs(row, condition)));
}

export function buildScenario(id: ScenarioId, targetId?: number, source: readonly ReplayCycle[] = replayCycles) {
  const path = conditions(id);
  const candidates = scenarioOptions(id, source);
  const target = candidates.find(row => row.id === targetId);
  const last = target ? path.findIndex(condition => belongs(target, condition)) : path.length - 1;
  const groups = path.slice(0, last + 1).map(labels => ({
    labels, rows: source.filter(row => belongs(row, labels)).sort((a, b) => a.id - b.id),
  }));
  const goal = target ?? representative(groups.at(-1)?.rows ?? [], scenarioComponents(id));
  const unavailable = (targetId !== undefined && !target) || !goal || groups.some(group => !group.rows.length);
  return { id, target: goal, groups, rows: unavailable ? [] : groups.flatMap(group => group.rows) };
}

export type ModelReading = {
  score?: number; threshold?: number; health?: number; predicted?: Severity;
  confidence?: number; evidence?: string; normalizedScore?: number; normalBaseline?: number; rulCycles?: number;
  rulLowerCycles?: number; rulLimit?: "risk-entry" | "functional-failure";
  rulMinutes?: number; rulLowerMinutes?: number;
  rulUnit?: "virtual-minutes";
  rulValidated?: boolean; continuedOperationAllowed?: boolean; safetyStop?: boolean;
};
export type ModelFrame = Partial<Record<ComponentId, ModelReading>>;
// The caller supplies only the current Cycle's validated sensor-derived output.
// Scores and thresholds share a scale on which larger values are more anomalous.
export const trialPolicy = { consecutive: 5, trend: 10 };

type Inspection = "needed" | "scheduled" | "started" | "checked" | "complete";
export type RepairOutcome = "ready" | "unresolved" | "deferred";
export type InspectionAction = "ack" | "schedule" | "start" | "check" | "result" | "complete";
export type SimulationIncident = {
  origin?: "scenario-caution";
  id: string; runId: string; scenario: ScenarioId; component: ComponentId; cycle: number; source: number;
  type: "early" | "risk"; detected: number; earlyCycle?: number; riskCycle?: number; riskSource?: number;
  resolved?: number; acknowledged?: boolean; inspection: Inspection; result?: string;
  score?: number; confidence?: number; evidence?: string;
  initialHealth?: number; latest?: ModelReading; sustained?: number; initialRank?: number;
  assignedTo?: string; checks?: string[]; cause?: string; orderReason?: string; order?: number;
  interventionCycle?: number; attempts?: Pick<SimulationIncident,
    "assignedTo" | "checks" | "cause" | "outcome" | "result" | "startedAt" | "completedAt" | "order" | "orderReason" | "interventionCycle">[];
  outcome?: RepairOutcome; startedAt?: number; completedAt?: number; raisedAt?: number;
  recovery?: "waiting" | "testing" | "confirmed" | "additional" | "unverified";
};
type Event = { cycle: number; source?: number; message: string; at?: number; component?: ComponentId; incidentId?: string };
type Frame = { row: ReplayCycle; models: ModelFrame };
export type ScenarioRun = {
  id: string; scenario: ReturnType<typeof buildScenario>; status: "idle" | "running" | "paused" | "ended";
  modelVersion?: string;
  frames: Frame[]; incidents: SimulationIncident[]; events: Event[];
  path?: readonly ReplayCycle[];
  recoveries?: { start: number; end: number; ids: string[] }[];
  control?: { mode: "monitor" | "operator" | "manual"; pauseEarly: boolean; pauseRisk: boolean };
};

export function createScenarioRun(scenario: ScenarioRun["scenario"], id = ""): ScenarioRun {
  return { id, scenario, status: "idle", frames: [], incidents: [], events: [],
    control: { mode: "monitor", pauseEarly: scenarioComponents(scenario.id).length === 1, pauseRisk: false } };
}

const exceeds = (data?: ModelReading) => data?.score !== undefined && data.threshold !== undefined &&
  Number.isFinite(data.score) && Number.isFinite(data.threshold) && data.score > data.threshold;
const normalDiagnosis = (data?: ModelReading) => data?.predicted === "normal" && Number.isFinite(data.score) &&
  Number.isFinite(data.threshold) && !exceeds(data);

export function rankedIncidents(incidents: readonly SimulationIncident[]) {
  const normalized = (event: SimulationIncident) => {
    const value = event.latest?.normalizedScore;
    return value !== undefined && Number.isFinite(value) && value >= 0 && value <= 1 ? value : undefined;
  };
  const compareNormalized = incidents.filter(event => !event.resolved).every(event => normalized(event) !== undefined);
  const bucket = (event: SimulationIncident) => event.resolved ? 2 :
    event.recovery === "waiting" || event.recovery === "testing" ? 1 : 0;
  return [...incidents].sort((a, b) => bucket(a) - bucket(b) || Number(b.type === "risk") - Number(a.type === "risk") ||
    (compareNormalized ? (normalized(b) ?? 0) - (normalized(a) ?? 0) : 0) ||
    (b.sustained ?? 0) - (a.sustained ?? 0) || (a.raisedAt ?? 0) - (b.raisedAt ?? 0) ||
    a.cycle - b.cycle || a.id.localeCompare(b.id));
}

export const actionableIncidents = (incidents: readonly SimulationIncident[]) =>
  rankedIncidents(incidents).filter(event => event.resolved === undefined &&
    event.recovery !== "waiting" && event.recovery !== "testing");
export const nextInspection = (run: ScenarioRun) => actionableIncidents(run.incidents).find(event =>
  event.inspection === "needed" || event.inspection === "scheduled" ||
  event.recovery === "additional" || event.recovery === "unverified");

export const replayPath = (run: ScenarioRun) => run.path ?? run.scenario.rows;
export const nextScenarioRow = (run: ScenarioRun) => replayPath(run)[run.frames.length];
export const inspectionBlocksPlayback = (run: ScenarioRun) => run.incidents.some(event =>
  event.inspection === "started" || event.inspection === "checked" || event.recovery === "waiting");

export function recoveryRows(run: ScenarioRun, ids: readonly string[]) {
  const previous = run.frames.at(-1)?.row;
  const targets = run.incidents.filter(event => ids.includes(event.id) && event.recovery === "waiting" && !event.resolved);
  if (!previous || !ids.length || targets.length !== ids.length) return [];
  const labels = equipment.map((item, i) => targets.some(event => event.component === item.id) ? item.baseline : previous.labels[i]);
  return replayCycles.filter(row => belongs(row, labels));
}

export function startRecovery(run: ScenarioRun, ids: string[], at = Date.now()): ScenarioRun {
  if (run.status === "running" || run.incidents.some(event => event.inspection === "started" ||
    event.inspection === "checked" || event.recovery === "testing")) return run;
  const rows = recoveryRows(run, ids);
  if (!rows.length) return run;
  const start = run.frames.length + 1;
  return { ...run, status: run.control?.mode === "manual" ? "paused" : "running", path: [...run.frames.map(frame => frame.row), ...rows],
    recoveries: [...(run.recoveries ?? []), { start, end: start + rows.length - 1, ids }],
    incidents: run.incidents.map(event => ids.includes(event.id) ? { ...event, recovery: "testing" } : event),
    events: [...run.events, { cycle: start, source: rows[0].id + 1, at, incidentId: ids.length === 1 ? ids[0] : undefined,
      message: "복구 원본 표본으로 전환 · 재가동 및 4개 구성품 재진단 시작" }] };
}

export function endScenario(run: ScenarioRun): ScenarioRun {
  if (run.status === "ended" || !run.frames.length) return run;
  const cycle = run.frames.length;
  const interrupted = run.incidents.filter(event => event.recovery === "testing" &&
    run.recoveries?.some(recovery => recovery.ids.includes(event.id) && cycle < recovery.end));
  return { ...run, status: "ended",
    incidents: run.incidents.map(event => interrupted.includes(event) ? { ...event, recovery: "unverified" } : event),
    events: [...run.events, { cycle, at: Date.now(), source: run.frames[cycle - 1].row.id + 1, message: cycle === replayPath(run).length ? "시뮬레이션 완료" : "시뮬레이션 중도 종료" }] };
}

export function advanceScenario(run: ScenarioRun, models: ModelFrame = {}, step = false, at = Date.now()): ScenarioRun {
  if (run.status !== "running" && !(step && run.status === "paused")) return run;
  if (inspectionBlocksPlayback(run) && !run.recoveries?.some(item => item.ids.some(id =>
    run.incidents.some(event => event.id === id && event.recovery === "testing")))) return run;
  const row = nextScenarioRow(run);
  if (!row) return endScenario(run);
  const source = row.id + 1;
  const frames = [...run.frames, { row, models }];
  const cycle = frames.length;
  const events = [...run.events];
  const incidents = [...run.incidents];
  const record = (message: string, component?: ComponentId, incidentId?: string) =>
    events.push({ cycle, source, message, component, incidentId, at });
  if (cycle === 1) record("시뮬레이션 시작");
  const recovery = run.recoveries?.find(item => item.start <= cycle && cycle <= item.end);
  let newEarly = false;
  let newRisk = false;

  for (const [index, item] of equipment.entries()) {
    const part = item.id;
    const output = models[part];
    const series = frames.map(frame => frame.models[part]);
    const firstDetection = series.findIndex(exceeds) + 1;
    if (firstDetection === cycle) record(`${item.name} 최초 이상 감지`, part);
    const previous = run.frames.at(-1)?.row;
    const scenarioCaution = !!run.control?.pauseEarly && !run.modelVersion && !output &&
      scenarioComponents(run.scenario.id).includes(part) && classify(item, row.labels[index]) === "caution" &&
      (!previous || classify(item, previous.labels[index]) !== "caution");
    if (classify(item, row.labels[index]) === "risk" &&
        (!previous || classify(item, previous.labels[index]) !== "risk")) record(`${item.name} 실험 위험 단계 도달 · 평가용`, part);

    const existing = incidents.findIndex(event => event.component === part && event.resolved === undefined);
    const observedSegment = recovery ? series.slice(recovery.start - 1) : series;
    const recent = observedSegment.slice(-trialPolicy.consecutive);
    let sustained: number | undefined = output?.score !== undefined && Number.isFinite(output.score) && Number.isFinite(output.threshold) ? 0 : undefined;
    if (sustained !== undefined) {
      for (let i = series.length - 1; i >= 0 && exceeds(series[i]); i--) sustained++;
    }
    const trend = observedSegment.slice(-trialPolicy.trend).map(value => value?.health);
    const early = recent.length === trialPolicy.consecutive && recent.every(exceeds) &&
      trend.length === trialPolicy.trend && trend.every(value => Number.isFinite(value)) && trend.at(-1)! < trend[0]!;
    if (existing >= 0) {
      const event = { ...incidents[existing], latest: output, sustained };
      incidents[existing] = event;
      const isRepair = recovery?.ids.includes(event.id);
      const enoughNormal = recent.length === trialPolicy.consecutive && recent.every(normalDiagnosis) &&
        (!isRepair || cycle - recovery!.start + 1 >= trialPolicy.consecutive);
      if (output?.predicted === "risk" && event.type === "early") {
        incidents[existing] = { ...event, type: "risk", riskCycle: cycle, riskSource: source, acknowledged: false };
        newRisk = true;
        record(`${item.name} 위험 알림 상향`, part, event.id);
      } else if (enoughNormal && event.recovery !== "waiting" && event.recovery !== "additional" &&
        event.recovery !== "unverified" && event.inspection !== "started" && event.inspection !== "checked") {
        incidents[existing] = { ...event, resolved: cycle, recovery: "confirmed" };
        record(`${item.name} 정상 복귀 확인 · 경보 해제`, part, event.id);
      } else if (isRepair && cycle === recovery!.end && event.recovery === "testing") {
        const verified = series.slice(recovery!.start - 1).some(value => value?.predicted === "risk" ||
          value?.predicted === "caution" || exceeds(value));
        incidents[existing] = { ...event, recovery: verified ? "additional" : "unverified" };
        record(`${item.name} ${verified ? "이상 지속 · 추가 점검 필요" : "복구 미검증 · 경보 유지"}`, part, event.id);
      }
    } else if (output?.predicted === "risk" || output?.predicted === "caution" || early || scenarioCaution) {
      const risk = output?.predicted === "risk";
      incidents.push({ id: `${run.id}:${part}:${cycle}`, runId: run.id, scenario: run.scenario.id, component: part,
        cycle, source, type: risk ? "risk" : "early", detected: firstDetection || cycle,
        origin: scenarioCaution ? "scenario-caution" : undefined,
        earlyCycle: risk ? undefined : cycle, riskCycle: risk ? cycle : undefined, riskSource: risk ? source : undefined,
        inspection: "needed", raisedAt: at, latest: output, sustained,
        score: output?.score, initialHealth: output?.health, confidence: output?.confidence,
        evidence: scenarioCaution ? "원본 실험 주의 단계 진입" : output?.evidence });
      newRisk ||= risk;
      newEarly ||= !risk;
      const incidentId = incidents.at(-1)!.id;
      record(`${item.name} ${scenarioCaution ? "시나리오 주의 단계 알림" : risk ? "위험 알림" : "예방점검 조기경보"}`, part, incidentId);
      record(`${item.name} 알림센터 및 예방점검 대상 등록`, part, incidentId);
    }
  }
  const order = rankedIncidents(incidents).filter(event => !event.resolved);
  const previousOrder = rankedIncidents(run.incidents).filter(event => !event.resolved);
  order.forEach((event, i) => {
    if (!event.initialRank) incidents[incidents.findIndex(item => item.id === event.id)] = { ...event, initialRank: i + 1 };
  });
  if (order.map(event => event.id).join() !== previousOrder.map(event => event.id).join()) {
    record(`점검 우선순위 변경 · ${order.map(event => equipment.find(item => item.id === event.component)?.name).join(" → ") || "활성 경보 없음"}`);
  }
  const pause = (newEarly && run.control?.pauseEarly) || (newRisk && run.control?.pauseRisk);
  if (pause && run.status === "running" && cycle < replayPath(run).length) record("경보 기준 도달 · 자동 일시정지");
  const next: ScenarioRun = { ...run, frames, incidents, events, status: pause ? "paused" : run.status };
  return cycle === replayPath(run).length ? endScenario(next) : next;
}

const actionMessages: Record<InspectionAction, string> = {
  ack: "경보 확인", schedule: "점검 예정 등록", start: "점검 시작",
  check: "체크리스트 확인", result: "조치 결과 기록", complete: "점검 완료",
};

export type InspectionInput = { result?: string; assignedTo?: string; checks?: string[]; check?: { name: string; checked: boolean }; cause?: string; orderReason?: string; outcome?: RepairOutcome };
export function inspectionAction(run: ScenarioRun, id: string, action: InspectionAction | "checklist", input?: string | InspectionInput): ScenarioRun {
  const event = run.incidents.find(item => item.id === id);
  if (!event || (event.resolved !== undefined && action !== "ack")) return run;
  const { inspection } = event;
  const details = typeof input === "string" ? { result: input } : input;
  const at = Date.now();
  let updated: SimulationIncident;
  if (action === "ack" && !event.acknowledged) updated = { ...event, acknowledged: true };
  else if (action === "schedule" && inspection === "needed") updated = { ...event, inspection: "scheduled" };
  else if (action === "start" && (inspection === "scheduled" || event.recovery === "additional" || event.recovery === "unverified")) {
    if (run.incidents.some(item => item.id !== id && item.recovery === "testing")) return run;
    const next = nextInspection(run);
    if (next && next.id !== id && !details?.orderReason?.trim()) return run;
    if (!details?.assignedTo?.trim()) return run;
    const { assignedTo, checks, cause, outcome, result, startedAt, completedAt, order, orderReason, interventionCycle } = event;
    const attempts = startedAt === undefined ? event.attempts : [...(event.attempts ?? []),
      { assignedTo, checks, cause, outcome, result, startedAt, completedAt, order, orderReason, interventionCycle }];
    updated = { ...event, inspection: "started", startedAt: at, checks: [], attempts, cause: undefined,
      interventionCycle: run.frames.length,
      recovery: undefined, outcome: undefined, result: undefined, completedAt: undefined,
      assignedTo: details?.assignedTo?.trim(), orderReason: details?.orderReason?.trim(),
      order: run.incidents.reduce((max, item) => Math.max(max, item.order ?? 0), 0) + 1 };
  }
  else if (action === "checklist" && inspection === "started") {
    const toggle = details?.check;
    const checks = detailSpecs[event.component].checks.filter(check => {
      if (!toggle) return details?.checks?.includes(check);
      return toggle.name === check ? toggle.checked : event.checks?.includes(check);
    });
    updated = { ...event, checks };
  }
  else if (action === "check" && inspection === "started" && event.checks?.length === detailSpecs[event.component].checks.length) updated = { ...event, inspection: "checked" };
  else if (action === "result" && inspection === "checked" && details?.result?.trim() && details.outcome) updated = {
    ...event, result: details.result.trim(), cause: details.cause?.trim(), outcome: details.outcome,
  };
  else if (action === "complete" && inspection === "checked" && event.result) updated = {
    ...event, inspection: "complete", completedAt: at, recovery: event.outcome === "ready" ? "waiting" :
      event.outcome === "unresolved" ? "additional" : undefined,
  };
  else return run;
  const cycle = run.frames.length;
  const incidents = run.incidents.map(item => item === event ? updated : item);
  const oldOrder = actionableIncidents(run.incidents);
  const newOrder = actionableIncidents(incidents);
  const changedOrder = oldOrder.map(item => item.id).join() !== newOrder.map(item => item.id).join();
  const source = run.frames.at(-1)?.row.id;
  const context = { cycle, source: source === undefined ? undefined : source + 1, at };
  return { ...run, status: action === "start" && run.status === "running" ? "paused" : run.status,
    incidents,
    events: [...run.events, { ...context, component: event.component, incidentId: id,
      message: `${equipment.find(item => item.id === event.component)!.name} ${(action === "checklist" ? `체크리스트 ${updated.checks?.length}/${detailSpecs[event.component].checks.length}` : actionMessages[action])}${action === "start" && updated.orderReason ? ` · 순서 변경 ${updated.orderReason}` : ""}` },
      ...(changedOrder ? [{ ...context, message: `점검 우선순위 변경 · ${newOrder.map(item => equipment.find(part => part.id === item.component)!.name).join(" → ") || "활성 점검 대상 없음"}` }] : [])] };
}

export function recoverySummary(run: ScenarioRun) {
  const last = run.recoveries?.at(-1);
  if (!last) return undefined;
  const confirmed = run.incidents.filter(event => event.recovery === "confirmed" && (run.recoveries ?? [])
    .some(segment => segment.ids.includes(event.id)));
  const observed = run.frames.slice(last.start - 1);
  const normals = observed.slice(-trialPolicy.consecutive);
  const allNormal = normals.length === trialPolicy.consecutive && normals.every(frame =>
    equipment.every(item => normalDiagnosis(frame.models[item.id])));
  return { confirmed, allNormal: allNormal && run.incidents.every(event => event.resolved !== undefined) };
}

export function evaluateScenario(run: ScenarioRun, id: ComponentId) {
  const index = equipment.findIndex(item => item.id === id);
  const item = equipment[index];
  const observed = run.frames;
  const referenceRiskCycle = run.status === "ended" && run.recoveries?.length
    ? run.scenario.rows.findIndex(row => classify(item, row.labels[index]) === "risk") + 1 : 0;
  const incidents = run.incidents.filter(event => event.component === id && event.origin !== "scenario-caution");
  const riskCycle = observed.findIndex(({ row }) => classify(item, row.labels[index]) === "risk") + 1;
  const f = detailSpecs[id].limits?.f;
  const fCycle = f === undefined ? 0 : observed.findIndex(({ models }) => {
    const health = models[id]?.health;
    return health !== undefined && Number.isFinite(health) && health <= f;
  }) + 1;
  const scoreCount = observed.filter(({ models }) => Number.isFinite(models[id]?.score) && Number.isFinite(models[id]?.threshold)).length;
  const predictionCount = observed.filter(({ models }) => models[id]?.predicted !== undefined).length;
  const earlyEvaluated = riskCycle > 1 && observed.slice(0, riskCycle - 1).every(({ models }) =>
    Number.isFinite(models[id]?.score) && Number.isFinite(models[id]?.threshold) && Number.isFinite(models[id]?.health));
  const evaluated = scoreCount > 0 || predictionCount > 0;
  const firstEarly = incidents.find(event => event.earlyCycle !== undefined)?.earlyCycle;
  const leading = incidents.find(event => event.earlyCycle !== undefined && event.earlyCycle < riskCycle &&
    (event.resolved === undefined || event.resolved > riskCycle))?.earlyCycle;
  return { evaluated, earlyEvaluated, scoreCount, predictionCount, riskCycle, referenceRiskCycle, fCycle, firstEarly, leading, firstAlarm: incidents[0]?.cycle,
    firstDetection: observed.findIndex(({ models }) => exceeds(models[id])) + 1,
    lead: leading === undefined ? undefined : riskCycle - leading,
    falseAlerts: incidents.filter(event => classify(item, observed[event.cycle - 1].row.labels[index]) === "normal").length,
    misdiagnoses: observed.filter(({ row, models }) => models[id]?.predicted !== undefined &&
      models[id]?.predicted !== classify(item, row.labels[index])).length,
    missedAnomaly: observed.filter(({ row, models }) => classify(item, row.labels[index]) !== "normal" &&
      Number.isFinite(models[id]?.score) && Number.isFinite(models[id]?.threshold) && !exceeds(models[id])).length,
    missedRisk: observed.filter(({ row, models }) => classify(item, row.labels[index]) === "risk" &&
      models[id]?.predicted !== undefined && models[id]?.predicted !== "risk").length,
  };
}
