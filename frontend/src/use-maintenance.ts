import { useEffect, useRef, useState } from "react";
import { advanceMaintenance, advanceMaintenanceBatch, completeAutomaticInspection, retryAutomaticInspection, createMaintenanceRun, deferMaintenance, finishMaintenanceRun, requestRepair, setMaintenancePaused, verifyRepair } from "./maintenance-simulation";
import type { MaintenanceRun, ModelLookup } from "./maintenance-simulation";
import { parseSimulationModelFeed } from "./simulation-model-feed";
import { readSimulationHistory, saveSimulationHistory } from "./simulation-history";
import { cycleIntervalMs, maintenanceConfig } from "./maintenance-dataset";

const storageKey = "gorosteel.maintenance.v3";
const recoveryKey = "gorosteel.maintenance.recovery";
const modelUrl = import.meta.env.VITE_SIMULATION_MODEL_ARTIFACT_URL as string | undefined;
type Session = { current?: MaintenanceRun; records: MaintenanceRun[]; savedAt?: number; archiveImported?: boolean };
type Recovery = { savedAt: number; baseCycle: number; current?: MaintenanceRun; archived?: boolean };

function recoverLatest(stored: Session): Session {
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

function restoredSession(stored: Session): Session {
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

function readSession(): Session {
  try {
    const raw = localStorage.getItem(storageKey);
    return raw ? JSON.parse(raw) as Session : { records: [] };
  } catch { return { records: [] }; }
}

function openSessionDatabase() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("gorosteel-maintenance", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("session");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export function useMaintenance() {
  const [session, setSession] = useState<Session>({ records: [] });
  const [legacy, setLegacy] = useState(readSimulationHistory);
  const [selected, select] = useState("");
  const [rate, setRate] = useState<number>(maintenanceConfig.speeds[0]);
  const [muted, setMuted] = useState(false);
  const [storageError, setStorageError] = useState(false);
  const [restoring, setRestoring] = useState(true);
  const [startError, setStartError] = useState<string>();
  const [feed, setFeed] = useState<ReturnType<typeof parseSimulationModelFeed>>();
  const [loading, setLoading] = useState(Boolean(modelUrl));
  const [feedAttempt, retryFeed] = useState(0);
  const [feedError, setFeedError] = useState(false);
  const audio = useRef<AudioContext | null>(null);
  const tone = useRef<GainNode | null>(null);
  const { current, records } = session;
  const bit = current?.signal;
  const lastSound = useRef(bit && current ? `${current.id}:${bit.cycle}:${bit.urgent}` : "");
  const modelUnavailable = Boolean(current?.modelVersion && current.modelVersion !== feed?.version);
  const model: ModelLookup = source => current?.modelVersion && current.modelVersion === feed?.version
    ? feed.frames.get(source) : undefined;

  useEffect(() => {
    if (!modelUrl) return;
    setLoading(true);
    setFeedError(false);
    const controller = new AbortController();
    const timeout = window.setTimeout(() => { controller.abort(); setLoading(false); setFeedError(true); }, 5000);
    fetch(modelUrl, { signal: controller.signal }).then(async response => {
      if (!response.ok) throw new Error("Model artifact unavailable");
      const result = parseSimulationModelFeed(await response.json());
      if (!controller.signal.aborted) { setFeed(result); setLoading(false); }
    }).catch(() => {
      if (!controller.signal.aborted) { setFeedError(true); setLoading(false); }
    }).finally(() => window.clearTimeout(timeout));
    return () => { controller.abort(); window.clearTimeout(timeout); };
  }, [feedAttempt]);

  const snapshot = useRef(session);
  const database = useRef<IDBDatabase | null>(null);
  const durable = useRef<Session>({ records: [] });
  const lastSaved = useRef<Session | undefined>(undefined);
  snapshot.current = session;
  function saveSnapshot() {
    if (lastSaved.current === snapshot.current) return;
    const value = snapshot.current;
    const persisted = { ...value, savedAt: Date.now() };
    try {
      if (database.current) {
        const transaction = database.current.transaction("session", "readwrite");
        transaction.objectStore("session").put(persisted, "current");
        transaction.onabort = () => {
          if (lastSaved.current === value) lastSaved.current = undefined;
          setStorageError(true);
        };
        transaction.oncomplete = () => {
          durable.current = persisted;
          setStorageError(false);
        };
      } else {
        localStorage.setItem(storageKey, JSON.stringify(persisted));
        durable.current = persisted;
      }
      lastSaved.current = value;
      setStorageError(false);
    } catch {
      setStorageError(true);
    }
  }
  useEffect(() => {
    let disposed = false;
    const hydrate = (stored: Session) => {
      if (disposed) return;
      durable.current = stored;
      const recovered = recoverLatest(stored);
      const fallback = readSession();
      const imported = recovered.archiveImported ? recovered : { ...recovered, archiveImported: true,
        records: [...recovered.records, ...fallback.records, ...(fallback.current?.id && fallback.current.id !== recovered.current?.id ? [fallback.current] : [])] };
      setSession(restoredSession(imported));
      setRestoring(false);
    };
    openSessionDatabase().then(db => {
      if (disposed) { db.close(); return; }
      database.current = db;
      const request = db.transaction("session").objectStore("session").get("current");
      request.onsuccess = () => hydrate(request.result as Session ?? readSession());
      request.onerror = () => hydrate(readSession());
    }).catch(() => hydrate(readSession()));
    return () => { disposed = true; database.current?.close(); database.current = null; };
  }, []);
  useEffect(() => {
    if (restoring) return;
    function checkpoint() {
      // An IndexedDB transaction started during navigation can be canceled.
      // Persist the observations added since the last committed snapshot synchronously.
      const active = snapshot.current.current;
      const stored = durable.current.current;
      const baseCycle = stored && active && stored.id === active.id ? stored.observations.length : 0;
      try {
        const recovery: Recovery = { savedAt: Date.now(), baseCycle, archived: snapshot.current.records.some(record => record.id === active?.id),
          current: active && { ...active, observations: active.observations.slice(baseCycle) } };
        localStorage.setItem(recoveryKey, JSON.stringify(recovery));
      } catch {
        saveSnapshot();
      }
    }
    const timer = window.setInterval(saveSnapshot, 5000);
    window.addEventListener("pagehide", checkpoint);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("pagehide", checkpoint);
    };
  }, [restoring]);
  useEffect(() => {
    if (!restoring && current?.status !== "RUNNING") saveSnapshot();
  }, [restoring, current?.status, current?.events, current?.alerts, records]);

  function change(id: string, apply: (run: MaintenanceRun) => MaintenanceRun) {
    setSession(previous => {
      if (!previous.current || previous.current.id !== id) return previous;
      const next = apply(previous.current);
      if (next === previous.current) return previous;
      const ended = next.status === "COMPLETED" || next.status === "STOPPED";
      return { ...previous, current: next, records: ended ? [next, ...previous.records.filter(record => record.id !== next.id)] : previous.records };
    });
  }

  const id = current?.id;
  const status = current?.status;
  useEffect(() => {
    if (!id || status !== "RUNNING" || modelUnavailable || restoring) return;
    const msPerCycle = cycleIntervalMs(rate);
    let accounted = performance.now();
    const timer = window.setInterval(() => {
      const now = performance.now();
      const count = Math.min(100, Math.floor((now - accounted) / msPerCycle));
      if (!count) return;
      accounted += count * msPerCycle;
      const at = Date.now();
      change(id, run => advanceMaintenanceBatch(run, count, at, model));
    }, 125);
    return () => window.clearInterval(timer);
  }, [id, status, rate, feed, modelUnavailable, restoring]);

  useEffect(() => {
    if (!id || status !== "MAINTENANCE_VERIFYING" || (loading && current?.modelVersion)) return;
    const timer = window.setTimeout(() => {
      const at = Date.now();
      change(id, run => verifyRepair(run, at, model));
    }, 100);
    return () => window.clearTimeout(timer);
  }, [id, status, current?.verifying, feed, loading]);

  useEffect(() => {
    if (!id || status !== "AUTO_INSPECTING" || restoring || (loading && current?.modelVersion)) return;
    const timer = window.setTimeout(() => {
      const at = Date.now();
      change(id, run => completeAutomaticInspection(run, at, model));
    }, 125);
    return () => window.clearTimeout(timer);
  }, [id, status, restoring, feed, loading, current?.modelVersion]);

  function silence() {
    if (tone.current && audio.current) {
      tone.current.gain.cancelScheduledValues(audio.current.currentTime);
      tone.current.gain.setValueAtTime(0, audio.current.currentTime);
    }
  }

  useEffect(() => {
    if (!id || !bit) return;
    const key = `${id}:${bit.cycle}:${bit.urgent}`;
    if (lastSound.current === key) return;
    lastSound.current = key;
    const context = audio.current;
    if (!context || muted || context.state !== "running") return;
    try {
      silence();
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      const at = context.currentTime;
      oscillator.frequency.value = bit.urgent ? 880 : bit.routine ? 370 : 540;
      gain.gain.setValueAtTime(0.11, at);
      gain.gain.exponentialRampToValueAtTime(0.001, at + 0.45);
      oscillator.connect(gain).connect(context.destination);
      oscillator.start(at);
      oscillator.stop(at + 0.45);
      oscillator.onended = () => { oscillator.disconnect(); gain.disconnect(); };
      tone.current = gain;
    } catch {
      // The alert remains available if the browser cannot play audio.
    }
  }, [id, bit, muted]);

  function unlockAudio() {
    try {
      audio.current ??= new AudioContext();
      void audio.current.resume().catch(() => {});
    } catch {
      // Audio is optional.
    }
  }

  function start() {
    if (restoring) return;
    unlockAudio();
    try {
      const at = Date.now();
      const seed = crypto.getRandomValues(new Uint32Array(1))[0];
      const id = crypto.randomUUID?.() ?? `run-${at}-${seed}`;
      const fresh = createMaintenanceRun(id, seed, at, feed?.version);
      const first = advanceMaintenance(fresh, at, source => feed?.frames.get(source));
      setSession(previous => previous.current ? previous : { ...previous, current: first });
      select("");
      setStartError(undefined);
    } catch {
      setStartError("안정 표본으로 운전을 시작할 수 없습니다.");
    }
  }

  function clearRecords() {
    select("");
    setSession(previous => ({ ...previous, records: [] }));
    if (legacy.simulationRun.id || Object.keys(legacy.archivedRuns).length) {
      const empty = { simulationRun: { ...legacy.simulationRun, id: "", frames: [], incidents: [], events: [], status: "idle" as const }, archivedRuns: {} };
      saveSimulationHistory(empty);
      setLegacy(empty);
    }
  }

  return {
    current, records, legacy, selected, select, rate, setRate, muted, loading, restoring, feedError, modelUnavailable, storageError, startError,
    setMuted: () => { if (!muted) silence(); else unlockAudio(); setMuted(!muted); },
    start, clearRecords, retry: () => retryFeed(attempt => attempt + 1),
    retryInspection: (id: string) => {
      const at = Date.now();
      change(id, run => retryAutomaticInspection(run, at));
    },
    reset: () => { silence(); select(""); setStartError(undefined); setSession(previous => ({ ...previous, current: undefined })); },
    pause: (paused: boolean) => { if (!paused) unlockAudio(); if (id && (paused || !modelUnavailable)) { const at = Date.now(); change(id, run => setMaintenancePaused(run, paused, at)); } },
    step: () => { if (id && !modelUnavailable) { const at = Date.now(); change(id, run => advanceMaintenance(run, at, model, true)); } },
    stop: () => { silence(); if (id) { const at = Date.now(); change(id, run => finishMaintenanceRun(run, at, true)); } },
    defer: (id: string, alertId: string) => {
      const at = Date.now();
      change(id, run => deferMaintenance(run, alertId, at));
    },
    repair: (id: string, alertId: string) => {
      const at = Date.now();
      change(id, run => requestRepair(run, alertId, at));
    },
    acknowledge: (id: string, alertId: string) => change(id, run => ({ ...run,
      alerts: run.alerts.map(alert => alert.id === alertId ? { ...alert, acknowledged: true } : alert) })),
  };
}

export type MaintenanceController = ReturnType<typeof useMaintenance>;
