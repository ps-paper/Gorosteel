import { maintenanceConfig } from "./maintenance-dataset";
import type { MaintenanceRun } from "./maintenance-simulation";

const storageKey = "gorosteel.maintenance.v3";
const recoveryKey = "gorosteel.maintenance.recovery";
export type Session = { current?: MaintenanceRun; records: MaintenanceRun[]; savedAt?: number; archiveImported?: boolean };
export type Recovery = { savedAt: number; baseCycle: number; current?: MaintenanceRun; archived?: boolean };

export function recoverLatest(stored: Session): Session {
  try {
    const raw = localStorage.getItem(recoveryKey);
    if (!raw) return stored;
    const recovery = JSON.parse(raw) as Recovery;
    if (recovery.savedAt <= (stored.savedAt ?? 0)) return stored;
    if (!recovery.current) return { ...stored, current: undefined, savedAt: recovery.savedAt };
    const base = stored.current?.id === recovery.current.id ? stored.current.observations : [];
    if (base.length < recovery.baseCycle) return stored;
    const current = { ...recovery.current,
      observations: [...base.slice(0, recovery.baseCycle), ...recovery.current.observations] };
    const ended = current.status === "COMPLETED" || current.status === "STOPPED";
    const records = ended && recovery.archived !== false
      ? [current, ...stored.records.filter(record => record.id !== current.id)] : stored.records;
    return { ...stored, current, records, savedAt: recovery.savedAt };
  } catch { return stored; }
}

export function restoredSession(stored: Session): Session {
  const current = stored.current?.policyVersion === maintenanceConfig.policyVersion ? stored.current : undefined;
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
    current: current?.status === "RUNNING" || current?.status === "MAINTENANCE_VERIFYING"
      ? { ...current, status: current.status === "RUNNING" ? "PAUSED" : "MAINTENANCE_REQUIRED",
        manualPause: current.status === "RUNNING" || current.manualPause, verifying: undefined, runningSince: undefined } : current,
  };
}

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
