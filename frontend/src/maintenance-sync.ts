import { ApiError } from "./api-client";
import type { createMaintenanceApi } from "./maintenance-api";
import type { MaintenanceRun } from "./maintenance-simulation";

/*
 * 운전 기록 서버 동기화 큐.
 * 기록마다 '가장 최신 상태'만 기억해 두고, 앞선 저장이 끝나면 그 사이 바뀐 최신본만 다시 보낸다(저장 요청이 쌓이지 않음).
 * 처음 한 번은 POST(생성), 그 뒤로는 PUT(수정). 저장 상태는 report로 화면에 알린다.
 */
export type SaveState = "idle" | "saving" | "saved" | "pending" | "error";
type Api = Pick<ReturnType<typeof createMaintenanceApi>, "create" | "update" | "remove">;
export function createMaintenanceSync(api: Api, report: (state: SaveState, error?: unknown) => void, onCreate?: () => void) {
  const runs = new Map<string, { created: boolean; latest: MaintenanceRun; sent?: MaintenanceRun; task?: Promise<void>; blocked: boolean; deleting: boolean }>();
  function save(run: MaintenanceRun, mode?: "create" | "update") {
    if (mode && !runs.has(run.id)) runs.set(run.id, { created: mode === "update", latest: run, blocked: false, deleting: false });
    const entry = runs.get(run.id);
    if (!entry || entry.blocked || entry.deleting) return;
    entry.latest = run;
    if (entry.task || entry.sent === run) return;
    entry.task = Promise.resolve().then(async () => {
      report("saving");
      while (!entry.deleting && entry.sent !== entry.latest) {
        const next = entry.latest;
        if (entry.created) await api.update(next);
        else {
          await api.create(next);
          entry.created = true;
          onCreate?.();
        }
        entry.sent = next;
      }
      if (!entry.deleting) report("saved");
    }).catch(error => {
      // 결과가 불분명한 쓰기나 충돌이 나면, 서버와 맞춰 보기 전까지 이 기록은 더 보내지 않는다(blocked).
      entry.blocked = true;
      report(error instanceof ApiError && error.kind === "http" && [400, 422].includes(error.status ?? 0) ? "error" : "pending", error);
    }).finally(() => { entry.task = undefined; });
  }
  // 삭제: 진행 중인 저장을 먼저 끝까지 기다린 뒤 지운다. 서버에 없으면(404) 이미 지워진 것으로 본다.
  async function remove(id: string) {
    const entry = runs.get(id);
    if (entry) {
      entry.deleting = true;
      await entry.task;
    }
    try {
      await api.remove(id);
    } catch (error) {
      if (!(error instanceof ApiError && error.kind === "http" && error.status === 404)) {
        if (entry) entry.deleting = false;
        throw error;
      }
    }
    runs.delete(id);
  }
  return { save, remove };
}
