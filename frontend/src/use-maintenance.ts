import { advanceBatch, afterCycle, completeRegularInspection, holdRepair, releaseHold, startBatchRepair, stopBatchRepair } from "./maintenance-batch";
import { useEffect, useRef, useState } from "react";
import { advanceMaintenance, advanceMaintenanceBatch, completeAutomaticInspection, currentObservation, retryAutomaticInspection, createMaintenanceRun, deferMaintenance, finishMaintenanceRun, reopenMaintenanceRun, rewindMaintenanceRun, setMaintenancePaused, verifyRepair } from "./maintenance-simulation";
import type { MaintenanceRun, ModelLookup } from "./maintenance-simulation";
import { useModelFeed } from "./model-feed-service";
import { frameForRun } from "./simulation-model-feed";
import type { ReferenceReading } from "./simulation-model-feed";
import type { ComponentId } from "./monitoring";
import { useRemoteMaintenance } from "./use-remote-maintenance";
import { checkpointSession, openSessionDatabase, readSession, recoverLatest, restoredSession, writeRecovery, writeSession } from "./local-maintenance";
import type { Session } from "./local-maintenance";
import { cycleIntervalMs, maintenanceConfig, sourceRow } from "./maintenance-dataset";
import { automaticInspection, newInspectionReport, orderInspectionParts, storeInspectionReport, submitInspection } from "./inspection-report";
import type { InspectionDraft } from "./inspection-report";

/*
 * 정비 운전 컨트롤러 훅 (화면 전체가 이 하나를 공유한다, App.tsx Workspace).
 * - 시간: 125ms마다 지난 실제 시간을 배속(rate)으로 사이클 수로 바꿔 엔진(maintenance-simulation)을 진행한다.
 *   탭이 숨겨졌거나 1초 넘게 멈췄던 구간은 건너뛴다(돌아왔을 때 한꺼번에 몰아서 돌지 않도록).
 * - 단계 처리: 복구 확인(MAINTENANCE_VERIFYING)·정기점검(AUTO_INSPECTING)·정비 대기 빠른 진행을 각각 타이머로 넘긴다.
 * - 저장: 브라우저(local-maintenance) 5초마다 + 떠날 때 복구 조각, 서버(use-remote-maintenance)에도 같이 저장.
 * - 경보음: 새 경보 신호(signal)가 생기면 짧은 소리를 낸다(음소거 가능).
 */

/** 대시보드에 보일 수 있는 기록인가(지금 데이터 버전이고 마지막 관측에 판정이 있음). */
function hasDashboardObservation(run: MaintenanceRun) {
  if (run.datasetVersion !== maintenanceConfig.datasetVersion || !run.observations?.length ||
      !Array.isArray(run.repairs) || !Array.isArray(run.events) || !Array.isArray(run.alerts) ||
      !Array.isArray(run.episodes) || !Array.isArray(run.cleared)) return false;
  const frame = currentObservation(run);
  return Boolean(frame?.models && sourceRow(frame.source));
}

export function useMaintenance(dashboardOpen: boolean) {
  const [session, setSession] = useState<Session>({ records: [] });
  const [selected, select] = useState("");
  const baseRate = maintenanceConfig.speeds[0].rate;
  const [rate, setRate] = useState<number>(maintenanceConfig.defaultPlaybackRate);
  const [muted, setMuted] = useState(false);
  const [storageError, setStorageError] = useState(false);
  const [restoring, setRestoring] = useState(true);
  const [startError, setStartError] = useState<string>();
  // 저장(종료)·삭제 직후에는 지난 기록 대신 0 Cycle(시작 전) 상태를 보인다. 새로 시작하거나 기록을 고르면 해제.
  const [cleared, setCleared] = useState(false);
  const { feed, status: feedStatus, retry } = useModelFeed();
  const loading = feedStatus === "loading";
  const feedError = feedStatus === "error";
  const { current, records } = session;
  const localHistory = dashboardOpen && !current ? records.reduce<MaintenanceRun | undefined>(
    (latest, run) => (!latest || run.startedAt > latest.startedAt) && hasDashboardObservation(run) ? run : latest,
    undefined,
  ) : undefined;
  const remote = useRemoteMaintenance(selected, dashboardOpen && !restoring && !current && !localHistory, hasDashboardObservation);
  const audio = useRef<AudioContext | null>(null);
  const tone = useRef<GainNode | null>(null);
  const bit = current?.signal;
  const lastSound = useRef(bit && current ? `${current.id}:${bit.cycle}:${bit.urgent}` : "");
  const modelUnavailable = Boolean(current?.modelVersion && current.modelVersion !== feed?.version);
  const model: ModelLookup = source => frameForRun(feed, source, current?.modelVersion, current?.referenceVersion);
  // 저장된 LDA 기준 판정에 설명(기여도)이 없으면 같은 버전의 판정 파일에서 채워 넣는다.
  function referenceFor(run: MaintenanceRun, source: number, part: ComponentId, stored?: ReferenceReading) {
    if (stored?.explanation || run.datasetVersion !== maintenanceConfig.datasetVersion) return stored;
    const available = feed?.frames.get(source)?.[part]?.reference;
    if (stored) {
      return available?.version === stored.version && available.predicted === stored.predicted && available.health === stored.health
        ? available : stored;
    }
    return run.referenceVersion ? undefined : available;
  }

  const snapshot = useRef(session);
  const database = useRef<IDBDatabase | null>(null);
  const durable = useRef<Session>({ records: [] });
  const lastSaved = useRef<Session | undefined>(undefined);
  snapshot.current = session;
  // 현재 세션 저장: 서버에도 보내고, IndexedDB에 쓰되 실패하면 localStorage로 대신한다.
  function saveSnapshot() {
    if (snapshot.current.current) remote.save(snapshot.current.current);
    if (lastSaved.current === snapshot.current) return;
    const value = snapshot.current;
    const persisted = { ...value, savedAt: Date.now() };
    try {
      if (database.current) {
        const transaction = database.current.transaction("session", "readwrite");
        transaction.objectStore("session").put(persisted, "current");
        transaction.onabort = () => {
          try { writeSession(persisted); durable.current = persisted; setStorageError(false); }
          catch { if (lastSaved.current === value) lastSaved.current = undefined; setStorageError(true); }
        };
        transaction.oncomplete = () => {
          durable.current = persisted;
          setStorageError(false);
        };
      } else {
        writeSession(persisted);
        durable.current = persisted;
      }
      lastSaved.current = value;
      setStorageError(false);
    } catch {
      try { writeSession(persisted); durable.current = persisted; lastSaved.current = value; setStorageError(false); }
      catch { setStorageError(true); }
    }
  }
  useEffect(() => {
    let disposed = false;
    // 처음 열 때: IndexedDB와 localStorage 중 더 최근 저장본 + 복구 조각으로 세션을 되살린다.
    const hydrate = (stored: Session) => {
      if (disposed) return;
      const fallback = readSession();
      const latest = (fallback.savedAt ?? 0) > (stored.savedAt ?? 0) ? fallback : stored;
      durable.current = latest;
      const recovered = recoverLatest(latest);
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
      // 페이지를 떠나는 중에 시작한 IndexedDB 저장은 취소될 수 있어,
      // 마지막 저장 이후 바뀐 부분만 localStorage에 동기로 남긴다.
      try {
        writeRecovery(checkpointSession(snapshot.current, durable.current, Date.now()));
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
    if (!restoring) saveSnapshot();
  }, [restoring, current?.id, current?.status, current?.events.length, current?.repairs.length, current?.inspectionReports, records]);

  // 현재 운전에 엔진 함수를 적용한다. 완료·종료되면 기록 목록 맨 앞으로 옮긴다.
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
  const batching = Boolean(current?.batchRepair && current.batchRepair.stoppedAt === undefined);
  useEffect(() => {
    if (!id || status !== "RUNNING" || modelUnavailable || restoring || batching) return;
    // 실시간 재생 루프: 지난 시간만큼의 사이클을 한 번에 돌리고, 사이클 뒤 자동 발주·기한 정비(afterCycle)를 붙인다.
    const msPerCycle = cycleIntervalMs(rate);
    let accounted = performance.now();
    let lastTick = accounted;
    const timer = window.setInterval(() => {
      const now = performance.now();
      const stalled = now - lastTick > 1000;
      lastTick = now;
      if (document.hidden || stalled) {
        accounted = now;
        return;
      }
      const count = Math.floor((now - accounted) / msPerCycle);
      if (!count) return;
      accounted += count * msPerCycle;
      const at = Date.now();
      change(id, run => afterCycle(advanceMaintenanceBatch(run, count, at, model, rate > baseRate), at, model));
    }, 125);
    return () => window.clearInterval(timer);
  }, [id, status, rate, baseRate, feed, modelUnavailable, restoring, batching]);

  // 정비 대기 묶음 빠른 진행: 중간 사이클도 모두 계산하되 화면이 멈추지 않게 조금씩 나눠 진행한다.
  useEffect(() => {
    if (!id || !batching || modelUnavailable || restoring) return;
    const timer = window.setInterval(() => {
      const at = Date.now();
      change(id, run => advanceBatch(run, 12, at, model));
    }, 40);
    return () => window.clearInterval(timer);
  }, [id, batching, feed, modelUnavailable, restoring]);

  useEffect(() => {
    if (!id || status !== "MAINTENANCE_VERIFYING" || modelUnavailable || (loading && current?.modelVersion)) return;
    const timer = window.setTimeout(() => {
      const at = Date.now();
      change(id, run => verifyRepair(run, at, model));
    }, 100);
    return () => window.clearTimeout(timer);
  }, [id, status, current?.verifying, feed, loading, modelUnavailable]);

  useEffect(() => {
    if (!id || status !== "AUTO_INSPECTING" || restoring || modelUnavailable || (loading && current?.modelVersion)) return;
    const timer = window.setTimeout(() => {
      const at = Date.now();
      change(id, run => completeRegularInspection(run, at, model));
    }, 125);
    return () => window.clearTimeout(timer);
  }, [id, status, restoring, feed, loading, modelUnavailable, current?.modelVersion]);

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
    if (!bit.routine) setRate(baseRate);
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
      // 브라우저가 소리를 못 내도 경보 표시는 그대로 남는다.
    }
  }, [id, bit, muted, baseRate]);

  function unlockAudio() {
    try {
      audio.current ??= new AudioContext();
      void audio.current.resume().catch(() => {});
    } catch {
      // 소리는 선택 사항이다.
    }
  }

  function start() {
    if (restoring || snapshot.current.current) return;
    setCleared(false);
    unlockAudio();
    try {
      const at = Date.now();
      const seed = crypto.getRandomValues(new Uint32Array(1))[0];
      const id = crypto.randomUUID?.() ?? `run-${at}-${seed}`;
      const fresh = { ...createMaintenanceRun(id, seed, at, feed?.version), referenceVersion: feed?.referenceVersion };
      const first = advanceMaintenance(fresh, at, source => frameForRun(feed, source, fresh.modelVersion, fresh.referenceVersion));
      snapshot.current = { ...snapshot.current, current: first };
      setSession(previous => previous.current ? previous : { ...previous, current: first });
      remote.save(first, true);
      select("");
      setStartError(undefined);
    } catch {
      setStartError("안정 표본으로 운전을 시작할 수 없습니다.");
    }
  }

  async function removeRecord(id: string) {
    if (snapshot.current.current?.id === id) return false;
    if (!(await remote.remove(id))) return false;
    setSession(previous => ({ ...previous, current: previous.current?.id === id ? undefined : previous.current,
      records: previous.records.filter(record => record.id !== id) }));
    select(previous => previous === id ? "" : previous);
    return true;
  }

  function activateRecord(record: MaintenanceRun) {
    if (restoring || record.status === "COMPLETED") return;
    setCleared(false);
    const before = snapshot.current;
    const at = Date.now();
    const restored = restoredSession({ records: [], current: reopenMaintenanceRun(record, at) }).current;
    if (!restored || restored.status === "STOPPED") {
      setStartError("이 실행 기록은 현재 데이터 버전에서 재개할 수 없습니다.");
      return;
    }
    const modelReady = !restored.modelVersion || restored.modelVersion === feed?.version;
    silence();
    if (modelReady) unlockAudio();
    const next = modelReady && restored.status === "PAUSED" ? setMaintenancePaused(restored, false, at) : restored;
    const other = before.current?.id !== record.id ? before.current : undefined;
    const parked = other && setMaintenancePaused(other, true, at);
    const records = before.records.filter(run => run.id !== next.id && run.id !== parked?.id);
    if (parked) {
      records.unshift(parked);
      remote.save(parked);
    }
    snapshot.current = { ...before, current: next, records };
    setSession(snapshot.current);
    remote.save(next);
    select("");
    setStartError(undefined);
  }

  // 저장된 기록(운전 완료 포함)을 0 Cycle로 되돌려 현재 운전으로 다시 연다. 진행 중이던 다른 운전은 일시정지해 기록으로 보낸다.
  function restartRecord(record: MaintenanceRun) {
    if (restoring) return;
    setCleared(false);
    const before = snapshot.current;
    const at = Date.now();
    const next = rewindMaintenanceRun(record, at);
    silence();
    lastSound.current = "";
    const other = before.current?.id !== record.id ? before.current : undefined;
    const parked = other && setMaintenancePaused(other, true, at);
    const records = before.records.filter(run => run.id !== next.id && run.id !== parked?.id);
    if (parked) { records.unshift(parked); remote.save(parked); }
    snapshot.current = { ...before, current: next, records };
    setSession(snapshot.current);
    setRate(maintenanceConfig.defaultPlaybackRate);
    remote.save(next);
    select("");
    setStartError(undefined);
  }

  function reset() {
    const before = snapshot.current;
    if (!before.current) return;
    const next = rewindMaintenanceRun(before.current, Date.now());
    silence();
    lastSound.current = "";
    snapshot.current = { ...before, current: next, records: before.records.filter(run => run.id !== next.id) };
    setSession(snapshot.current);
    setRate(maintenanceConfig.defaultPlaybackRate);
    remote.save(next);
    select("");
    setStartError(undefined);
  }

  function stop() {
    const before = snapshot.current;
    if (!before.current) return;
    setCleared(true);
    const ended = finishMaintenanceRun(before.current, Date.now(), true);
    silence();
    snapshot.current = { ...before, current: undefined, records: [ended, ...before.records.filter(run => run.id !== ended.id)] };
    setSession(snapshot.current);
    remote.save(ended);
    setRate(maintenanceConfig.defaultPlaybackRate);
    select("");
    setStartError(undefined);
  }

  // 현재 운전을 기록으로 남기지 않고 버린다(로컬 세션에서 빼고, 서버에 이미 올라간 사본도 삭제).
  function discard() {
    const before = snapshot.current;
    const run = before.current;
    if (!run) return;
    setCleared(true);
    silence();
    lastSound.current = "";
    snapshot.current = { ...before, current: undefined, records: before.records.filter(record => record.id !== run.id) };
    setSession(snapshot.current);
    setRate(maintenanceConfig.defaultPlaybackRate);
    select("");
    setStartError(undefined);
    void remote.remove(run.id).catch(() => undefined);
  }

  return {
    remote, removeRecord, activateRecord, referenceFor, feedVersion: feed?.version,
    dashboardRun: selected ? records.find(record => record.id === selected) ??
      (current?.id === selected ? current : remote.detail) : current ?? (cleared ? undefined : localHistory ?? remote.latestRun),
    historyLoading: remote.historyLoading || (Boolean(selected) && remote.loading),
    current, records, selected, select, rate, setRate, muted, loading, restoring, feedError, modelUnavailable, storageError, startError,
    setMuted: () => { if (!muted) silence(); else unlockAudio(); setMuted(!muted); },
    start, retry,
    retryInspection: (id: string) => {
      const at = Date.now();
      change(id, run => retryAutomaticInspection(run, at));
    },
    reset, restartRecord, stop, discard,
    pause: (paused: boolean) => { if (!paused) unlockAudio(); if (id && (paused || !modelUnavailable)) { const at = Date.now(); change(id, run => setMaintenancePaused(run, paused, at)); } },
    step: () => { if (id && !modelUnavailable) { const at = Date.now(); change(id, run => afterCycle(advanceMaintenance(run, at, model, true), at, model)); } },
    defer: (id: string, alertId: string) => {
      const at = Date.now();
      change(id, run => deferMaintenance(run, alertId, at));
    },
    openInspection: (id: string, alertId: string, rank: number) => {
      const at = Date.now();
      change(id, run => {
        const alert = run.alerts.find(item => item.id === alertId);
        if (!alert || alert.resolvedAt !== undefined || run.verifying === alertId) return run;
        const report = run.inspectionReports?.find(item => item.id === alertId);
        if (report) return storeInspectionReport(run, { ...report, updatedAt: at,
          draft: { ...report.draft, ...automaticInspection(run, alert) } });
        return storeInspectionReport(run, newInspectionReport(run, alert, rank, at));
      });
    },
    updateInspection: (id: string, reportId: string, patch: Partial<InspectionDraft>) => {
      const at = Date.now();
      change(id, run => {
        const report = run.inspectionReports?.find(item => item.id === reportId);
        const alert = run.alerts.find(item => item.id === report?.alertId);
        if (!report || !alert || alert.resolvedAt !== undefined || run.verifying === alert.id ||
          run.status === "COMPLETED" || run.status === "STOPPED") return run;
        return storeInspectionReport(run, { ...report, updatedAt: at,
          draft: { ...report.draft, ...patch, ...automaticInspection(run, alert) } });
      });
    },
    orderInspection: (id: string, reportId: string) => {
      const at = Date.now();
      change(id, run => orderInspectionParts(run, reportId, at));
    },
    holdRepair: (id: string, reportId: string) => { const at = Date.now(); change(id, run => holdRepair(run, reportId, at)); },
    releaseHold: (id: string, reportId: string) => { const at = Date.now(); change(id, run => releaseHold(run, reportId, at)); },
    startBatchRepair: (id: string, reportId?: string) => {
      if (modelUnavailable) return;
      const at = Date.now();
      change(id, run => startBatchRepair(run, reportId, at, model));
    },
    stopBatchRepair: (id: string) => { const at = Date.now(); change(id, run => stopBatchRepair(run, at)); },
    confirmInspection: (id: string, reportId: string, retry = false) => {
      if (modelUnavailable) return;
      const at = Date.now();
      change(id, run => submitInspection(run, reportId, at, retry));
    },
  };
}

export type MaintenanceController = ReturnType<typeof useMaintenance>;
