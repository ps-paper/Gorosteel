import { ApiError } from "./api-client";
import type { createMaintenanceApi } from "./maintenance-api";
import type { MaintenanceRun } from "./maintenance-simulation";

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
      // An ambiguous write or a conflict requires reconciliation before another write.
      entry.blocked = true;
      report(error instanceof ApiError && error.kind === "http" && [400, 422].includes(error.status ?? 0) ? "error" : "pending", error);
    }).finally(() => { entry.task = undefined; });
  }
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
