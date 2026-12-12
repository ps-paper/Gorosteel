import { apiBase, maintenanceApiEnabled } from "./api-client";
import type { ComponentId, Severity } from "./monitoring";

/** 2주 점검 리포트 API (FR-26~30, 백엔드 app/routers/reports.py). */
export type ReportComponent = {
  component: ComponentId; name: string; state: Severity | null; stateText: string;
  labelSeverity: Severity | null; health: number | null; riskScore: number;
  rulCycles: number | null; rulLowerCycles: number | null; rulText: string;
  failsBeforeInspection: boolean; shortenInspection: boolean; held: boolean; lowConfidence: boolean;
  /** value = LDA 판정 단계와 차순위 단계의 점수 차이 중 그 센서 몫, share = 그 비중(%) */
  evidence: { sensor: string; value: number; share?: number }[]; link: string; reportRank: number;
};
export type ReportPreview = {
  runId: string; generatedAt: number; cycle: number; nextInspection: number; daysLeft: number;
  orderRule: string; components: ReportComponent[]; spareLine?: string; mailSubject: string;
  disclaimer: string; dayNote: string;
};
export type ReportHistoryItem = {
  id: number; sentAt: number; runId: string; cycle: number; nextInspection: number;
  trigger: "manual" | "auto" | string; recipients: string[]; success: boolean | null; detail: string;
};
export type SendResult = { id: number; success: true; detail: string; recipients: string[]; sentAt: number };

export class ReportError extends Error {
  constructor(message: string, public status?: number) { super(message); }
}

export const reportApiEnabled = maintenanceApiEnabled;

async function call<T>(path: string, init: RequestInit = {}, timeoutMs = 20000): Promise<T> {
  if (!reportApiEnabled) throw new ReportError("백엔드 주소가 설정되지 않아 리포트를 불러올 수 없습니다");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${apiBase}/api/reports${path}`, { ...init, signal: controller.signal });
    const data: unknown = await response.json().catch(() => undefined);
    if (!response.ok) {
      const detail = data && typeof data === "object" && "detail" in data && typeof data.detail === "string" ? data.detail : undefined;
      throw new ReportError(detail ?? `서버 응답 오류 (HTTP ${response.status})`, response.status);
    }
    return data as T;
  } catch (error) {
    if (error instanceof ReportError) throw error;
    if (controller.signal.aborted) throw new ReportError("서버 응답이 늦어 요청을 멈췄습니다");
    throw new ReportError("백엔드에 연결하지 못했습니다");
  } finally {
    clearTimeout(timer);
  }
}

export const reportApi = {
  preview: (runId?: string) => call<ReportPreview>(`/preview${runId ? `?run_id=${encodeURIComponent(runId)}` : ""}`),
  // SMTP 응답 대기(백엔드 15초)보다 길게 기다린다.
  send: (runId?: string) => call<SendResult>("/send", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ runId: runId ?? null }),
  }, 30000),
  history: (limit = 20) => call<ReportHistoryItem[]>(`?limit=${limit}`),
};
