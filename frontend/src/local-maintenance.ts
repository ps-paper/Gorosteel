/*
 * 브라우저 안 운전 기록 저장 (서버가 없어도 새로고침 후 이어 보기).
 * - 평소 저장: IndexedDB(없으면 localStorage)에 세션 전체를 5초마다 쓴다(use-maintenance.ts).
 * - 페이지를 떠날 때: 마지막 저장 이후 늘어난 관측만 '복구 조각'(Recovery)으로 동기 저장한다.
 * - 다시 열 때: 저장본 + 복구 조각을 합치고, 형식·버전이 맞지 않는 운전은 기록으로만 돌린다.
 */
import { maintenanceConfig, sourceRow } from "./maintenance-dataset";
import { operatingStatus } from "./maintenance-monitoring";
import type { MaintenanceRun } from "./maintenance-simulation";

const storageKey = "gorosteel.maintenance.v3";
const recoveryKey = "gorosteel.maintenance.recovery";
export type Session = { current?: MaintenanceRun; records: MaintenanceRun[]; savedAt?: number; archiveImported?: boolean };
type RunDelta = { baseCycle: number; run: MaintenanceRun };
export type Recovery = { savedAt: number; baseCycle: number; current?: MaintenanceRun; archived?: boolean;
  records?: RunDelta[]; removed?: string[] };

/** 복구 조각 만들기: 운전마다 저장본과 같은 앞부분(baseCycle)은 빼고 그 뒤 관측만 담는다. */
export function checkpointSession(session: Session, stored: Session, savedAt: number): Recovery {
  const previous = new Map(stored.records.map(run => [run.id, run]));
  if (stored.current) previous.set(stored.current.id, stored.current);
  function delta(run: MaintenanceRun): RunDelta {
    const base = previous.get(run.id)?.observations;
    const baseCycle = base?.length && base.length <= run.observations.length &&
      base.at(-1) === run.observations[base.length - 1] ? base.length : 0;
    return { baseCycle, run: { ...run, observations: run.observations.slice(baseCycle) } };
  }
  const active = session.current && delta(session.current);
  const existing = new Map(stored.records.map(run => [run.id, run]));
  const records = new Set(session.records.map(run => run.id));
  return { savedAt, baseCycle: active?.baseCycle ?? 0, current: active?.run,
    archived: !!active && records.has(active.run.id),
    records: session.records.filter(run => existing.get(run.id) !== run).map(delta),
    removed: stored.records.filter(run => !records.has(run.id)).map(run => run.id) };
}

/** 저장본보다 새 복구 조각이 있으면 이어 붙인다. 조각이 깨졌으면 저장본을 그대로 쓴다. */
export function recoverLatest(stored: Session): Session {
  try {
    const raw = localStorage.getItem(recoveryKey);
    if (!raw) return stored;
    const recovery = JSON.parse(raw) as Recovery;
    if (recovery.savedAt <= (stored.savedAt ?? 0)) return stored;
    const previous = new Map(stored.records.map(run => [run.id, run]));
    if (stored.current) previous.set(stored.current.id, stored.current);
    function recover(run: MaintenanceRun, baseCycle: number) {
      const base = previous.get(run.id)?.observations ?? [];
      if (base.length < baseCycle) throw new Error("Missing checkpoint observations");
      return { ...run, observations: [...base.slice(0, baseCycle), ...run.observations] };
    }
    const current = recovery.current && recover(recovery.current, recovery.baseCycle);
    const updates = new Map((recovery.records ?? []).map(({ run, baseCycle }) => [run.id, recover(run, baseCycle)]));
    if (current && (current.status === "COMPLETED" || current.status === "STOPPED") && recovery.archived !== false) {
      updates.set(current.id, current);
    }
    const removed = new Set(recovery.removed);
    const records = [...updates.values(), ...stored.records.filter(record => !updates.has(record.id) && !removed.has(record.id))];
    return { ...stored, current, records, savedAt: recovery.savedAt };
  } catch { return stored; }
}

/** 불러온 세션 정리: 현재 운전이 지금 정책·데이터 버전과 맞고 관측이 온전할 때만 이어 간다.
 * 실행 중이던 운전은 일시정지 상태로 되살리고(사용자가 다시 누르면 재개), 예전 기록에는 빠진 기본값을 채운다. */
export function restoredSession(stored: Session): Session {
  const candidate = stored.current;
  const current = candidate?.id && candidate.policyVersion === maintenanceConfig.policyVersion &&
    candidate.datasetVersion === maintenanceConfig.datasetVersion && Object.hasOwn(operatingStatus, candidate.status) &&
    Array.isArray(candidate.observations) && (candidate.observations.length > 0 || candidate.status === "PAUSED") &&
    candidate.observations.length <= (candidate.timing?.totalCycles ?? maintenanceConfig.cycles) &&
    candidate.observations.every((frame, index) => frame?.cycle === index + 1 && frame.models && sourceRow(frame.source)) &&
    Array.isArray(candidate.episodes) && Array.isArray(candidate.cleared) &&
    Array.isArray(candidate.alerts) && Array.isArray(candidate.events) && Array.isArray(candidate.repairs) &&
    Array.isArray(candidate.inspectionResults) &&
    (!candidate.automaticInspection?.after || sourceRow(candidate.automaticInspection.after.source)) &&
    candidate.repairs.every(repair => !repair.after || sourceRow(repair.after.source))
    ? candidate : undefined;
  const historical = [stored.current && !current ? stored.current : undefined, ...stored.records].filter(run => !!run);
  const records = [...new Map(historical.map(run => [run.id, run])).values()].map(run => ({
    ...run, timing: run.timing ?? (run.policyVersion === "v6.0" || run.inspectionResults
      ? { totalCycles: 30_240, cyclesPerDay: 1_440, minutesPerCycle: 1, inspectionCycle: 20_160 }
      : { totalCycles: 100, cyclesPerDay: 1_440, minutesPerCycle: 1 }),
    inspectionResults: run.inspectionResults ?? [], pureMs: run.pureMs ?? 0,
    waitingMs: run.waitingMs ?? 0, modelLookupMs: run.modelLookupMs ?? 0,
  }));
  return {
    ...stored,
    records,
    current: current?.status === "AUTO_INSPECTING" ? { ...current, manualPause: true, runningSince: undefined } :
      current?.status === "RUNNING" || current?.status === "MAINTENANCE_VERIFYING"
      ? { ...current, status: current.status === "RUNNING" ? "PAUSED" : "MAINTENANCE_REQUIRED",
        manualPause: current.status === "RUNNING" || current.manualPause, verifying: undefined, runningSince: undefined } : current,
  };
}

/** localStorage 저장본 읽기(IndexedDB를 못 쓸 때의 예비). */
export function readSession(): Session {
  try {
    const raw = localStorage.getItem(storageKey);
    return raw ? JSON.parse(raw) as Session : { records: [] };
  } catch { return { records: [] }; }
}

export function openSessionDatabase() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("gorosteel-maintenance", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("session");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export function writeSession(session: Session) {
  localStorage.setItem(storageKey, JSON.stringify(session));
}

export function writeRecovery(recovery: Recovery) {
  localStorage.setItem(recoveryKey, JSON.stringify(recovery));
}
