/*
 * 가상 운전 기록 API 클라이언트 (백엔드 app/routers/maintenance.py, /api/maintenance-runs).
 * 서버 응답은 그대로 믿지 않고 필요한 필드를 검사한 뒤에만 화면 타입(MaintenanceRun)으로 바꾼다.
 */
import { ApiError, requestJson } from "./api-client";
import { withScreenOrder } from "./maintenance-simulation";
import type { MaintenanceRun } from "./maintenance-simulation";

export type RunSummary = Pick<MaintenanceRun, "id" | "startedAt"> & {
  status: string; finishedAt: number | null; modelVersion: string | null; updatedAt: unknown;
};
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const validSummary = (value: unknown): value is RunSummary & Record<string, unknown> => object(value) && typeof value.id === "string" &&
  !!value.id && typeof value.status === "string" && typeof value.startedAt === "number" && Number.isFinite(value.startedAt);
const invalid = () => new ApiError("response", "Invalid maintenance record response");

/** 기록 한 건 응답 검증. 서버가 payload로 감싸 보내면 풀고, 작업자 메모(notes)는 중복 없이 합친다. */
function detail(data: unknown, id: string): MaintenanceRun {
  if (!object(data)) throw invalid();
  const run = data.payload ?? data;
  if (!validSummary(run) || run.id !== id || typeof run.seed !== "number" ||
    !["observations", "events", "alerts", "repairs", "episodes", "cleared", "inspectionResults"].every(key => Array.isArray(run[key]))) throw invalid();
  if (!["IDLE", "RUNNING", "PAUSED", "MAINTENANCE_REQUIRED", "MAINTENANCE_VERIFYING", "AUTO_INSPECTING", "INSPECTION_FAILED", "COMPLETED", "STOPPED"].includes(run.status) ||
    typeof run.datasetVersion !== "string" || !Number.isFinite(run.nextInspection)) throw invalid();
  const notes = [run.operatorNotes, data.payload ? data.notes : undefined].flatMap(value => Array.isArray(value) ? value : []);
  const merged = new Map<string, NonNullable<MaintenanceRun["operatorNotes"]>[number]>();
  for (const note of notes) {
    if (typeof note?.alertId !== "string" || typeof note?.result !== "string" || !Number.isFinite(note?.at)) continue;
    merged.set(JSON.stringify([note.alertId, note.result, note.at]), note);
  }
  return { ...run, operatorNotes: merged.size ? [...merged.values()] : undefined } as unknown as MaintenanceRun;
}

/** 상태 확인·생성·목록·조회·수정·삭제·메모 추가. 저장 본문에는 화면 점검 순서(screenOrder)를 함께 싣는다. */
export function createMaintenanceApi(base: string) {
  const path = `${base}/api/maintenance-runs`;
  const record = (id: string) => `${path}/${encodeURIComponent(id)}`;
  return {
    health: (signal?: AbortSignal) => requestJson(`${base}/api/health`, { signal, parse: data => {
      if (!object(data) || data.status !== "ok") throw invalid();
    } }),
    create: (run: MaintenanceRun) => requestJson<void>(path, { method: "POST", body: withScreenOrder(run), status: 201 }),
    list: (signal?: AbortSignal) => requestJson(path, { signal, parse: data => {
      if (!Array.isArray(data) || !data.every(validSummary)) throw invalid();
      return data as RunSummary[];
    } }),
    get: (id: string, signal?: AbortSignal) => requestJson(record(id), { signal, parse: data => detail(data, id) }),
    update: (run: MaintenanceRun) => requestJson<void>(record(run.id), { method: "PUT", body: withScreenOrder(run) }),
    remove: (id: string) => requestJson<void>(record(id), { method: "DELETE", status: 204 }),
    addNote: (id: string, note: { alertId: string; result: string }) =>
      requestJson<void>(`${record(id)}/notes`, { method: "POST", body: note, status: 201 }),
  };
}
