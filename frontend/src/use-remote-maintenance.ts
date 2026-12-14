import { useEffect, useRef, useState } from "react";
import { apiBase, ApiError, maintenanceApiEnabled } from "./api-client";
import { createMaintenanceApi } from "./maintenance-api";
import type { RunSummary } from "./maintenance-api";
import { createMaintenanceSync } from "./maintenance-sync";
import type { SaveState } from "./maintenance-sync";
import type { MaintenanceRun } from "./maintenance-simulation";

/*
 * 서버 쪽 운전 기록 훅.
 * - 10초마다 /api/health로 연결 상태를 본다(local = 서버 미설정, online/offline/error).
 * - 기록 목록·선택한 기록 상세를 불러오고, 현재 운전 저장(maintenance-sync)과 삭제를 맡는다.
 * - 현재 운전이 없을 때 대시보드에 보일 '가장 최근 기록'(latestRun)도 여기서 찾는다.
 */
const api = maintenanceApiEnabled ? createMaintenanceApi(apiBase) : undefined;
type Connection = "local" | "connecting" | "online" | "offline" | "error";
const connectionFor = (error: unknown): Connection =>
  error instanceof ApiError && (error.kind === "network" || error.kind === "timeout") ? "offline" : "error";

// removed: 이 화면에서 지운 기록(목록을 다시 받아도 숨김), owned: 이 화면이 만든 기록(목록에 늦게 떠도 상세를 연다).
export function useRemoteMaintenance(selected: string, previewHistory: boolean, canPreview: (run: MaintenanceRun) => boolean) {
  const [connection, setConnection] = useState<Connection>(api ? "connecting" : "local");
  const [saving, setSaving] = useState<SaveState>("idle");
  const [summaries, setSummaries] = useState<RunSummary[]>([]);
  const knownSummaries = useRef(summaries);
  knownSummaries.current = summaries;
  const [detail, setDetail] = useState<MaintenanceRun>();
  const [latestRun, setLatestRun] = useState<MaintenanceRun>();
  const [historyLoading, setHistoryLoading] = useState(false);
  const [error, setError] = useState<"list" | "missing" | "detail" | "remove">();
  const [loading, setLoading] = useState(false);
  const [revision, setRevision] = useState(0);
  const [active, setActive] = useState(false);
  const [removing, setRemoving] = useState(false);
  const removed = useRef(new Set<string>());
  const owned = useRef(new Set<string>());
  const deletion = useRef(false);
  const sync = useRef<ReturnType<typeof createMaintenanceSync> | undefined>(undefined);
  if (api && !sync.current) sync.current = createMaintenanceSync(api, (state, error) => {
    setSaving(state);
    if (error) setConnection(connectionFor(error));
  }, () => setRevision(value => value + 1));

  useEffect(() => {
    if (!api) return;
    const controller = new AbortController();
    let polling = false;
    async function check() {
      if (polling) return;
      polling = true;
      try {
        await api!.health(controller.signal);
        if (!controller.signal.aborted) setConnection("online");
      } catch (error) {
        if (!controller.signal.aborted) setConnection(connectionFor(error));
      } finally { polling = false; }
    }
    // 연결 상태 점검: 처음 한 번, 이후 10초마다(앞선 점검이 끝나지 않았으면 건너뜀).
    void check();
    const timer = setInterval(check, 10000);
    return () => { clearInterval(timer); controller.abort(); };
  }, []);

  useEffect(() => {
    if (!api || (!active && !previewHistory) || connection !== "online") return;
    const controller = new AbortController();
    api.list(controller.signal).then(items => {
      if (!controller.signal.aborted) {
        setSummaries([...new Map(items.filter(item => !removed.current.has(item.id)).map(item => [item.id, item])).values()]);
        setError(previous => previous === "list" ? undefined : previous);
      }
    }).catch(() => {
      if (!controller.signal.aborted) setError("list");
    });
    return () => controller.abort();
  }, [active, previewHistory, connection, revision]);

  useEffect(() => {
    if (!api || !previewHistory || connection !== "online" || !summaries.length) return;
    const controller = new AbortController();
    setHistoryLoading(true);
    setLatestRun(undefined);
    // 최신 기록부터 하나씩 열어, 대시보드에 보일 수 있는(관측이 있는) 첫 기록을 고른다.
    async function loadLatest() {
      const newestFirst = [...summaries].sort((a, b) => b.startedAt - a.startedAt);
      for (const summary of newestFirst) {
        if (controller.signal.aborted) return;
        try {
          const run = await api!.get(summary.id, controller.signal);
          if (canPreview(run)) {
            if (!controller.signal.aborted) setLatestRun(run);
            return;
          }
        } catch (error) {
          if (!(error instanceof ApiError) || (error.kind !== "response" && error.status !== 404)) return;
        }
      }
    }
    void loadLatest().finally(() => {
      if (!controller.signal.aborted) setHistoryLoading(false);
    });
    return () => controller.abort();
  }, [previewHistory, connection, summaries, canPreview]);

  useEffect(() => {
    setDetail(undefined);
    setLoading(false);
    setError(previous => previous === "detail" || previous === "missing" ? undefined : previous);
    if (!api || !selected || removed.current.has(selected)) return;
    if (!summaries.some(item => item.id === selected) && !owned.current.has(selected)) return;
    const controller = new AbortController();
    setLoading(true);
    api.get(selected, controller.signal).then(run => {
      if (!controller.signal.aborted) setDetail(run);
    }).catch(error => {
      if (!controller.signal.aborted) setError(error instanceof ApiError && error.status === 404 ? "missing" : "detail");
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [selected, connection, revision, summaries]);

  return {
    connection, saving, summaries, detail: detail?.id === selected ? detail : undefined, error, loading, removing,
    latestRun: previewHistory && summaries.some(item => item.id === latestRun?.id) ? latestRun : undefined,
    historyLoading: previewHistory && (connection === "connecting" || (connection === "online" && historyLoading && summaries.length > 0)),
    setActive,
    refresh: () => setRevision(value => value + 1),
    save(run: MaintenanceRun, isNew = false) {
      const onServer = knownSummaries.current.some(item => item.id === run.id);
      if (api && (isNew || onServer)) owned.current.add(run.id);
      sync.current?.save(run, isNew ? "create" : onServer ? "update" : undefined);
    },
    async remove(id: string) {
      if (deletion.current) return false;
      if (!sync.current || (!owned.current.has(id) && !summaries.some(item => item.id === id))) return true;
      deletion.current = true;
      setRemoving(true);
      setError(undefined);
      try {
        await sync.current.remove(id);
        removed.current.add(id);
        owned.current.delete(id);
        setSummaries(current => current.filter(item => item.id !== id));
        return true;
      } catch {
        setError("remove");
        return false;
      } finally {
        deletion.current = false;
        setRemoving(false);
      }
    },
  };
}
