import { apiBase, maintenanceApiEnabled } from "./api-client";
import { withScreenOrder } from "./maintenance-simulation";
import type { MaintenanceRun } from "./maintenance-simulation";
import type { ComponentId, Severity } from "./monitoring";

/** 2주 점검 리포트 API (FR-26~30, 백엔드 app/routers/reports.py). */
export type ReportComponent = {
  component: ComponentId; name: string; state: Severity | null; stateText: string;
  labelSeverity: Severity | null; health: number | null; riskScore: number;
  rulCycles: number | null; rulLowerCycles: number | null; rulText: string;
  failsBeforeInspection: boolean; shortenInspection: boolean; held: boolean; lowConfidence: boolean;
  /** value = LDA 판정 단계와 차순위 단계의 점수 차이 중 그 센서 몫, share = 그 비중(%) */
  evidence: { sensor: string; label?: string; value: number; share?: number }[]; link: string; reportRank: number;
};
export type ReportPreview = {
  runId: string; generatedAt: number; cycle: number; nextInspection: number; daysLeft: number;
  orderRule: string; components: ReportComponent[]; spareLine?: string; mailSubject: string;
  /** 화면이 보낸 예비품 판단(차별화 ②). 메일에 그대로 실린다. */
  spareDecisions?: SpareDecisionNote[];
  disclaimer: string; dayNote: string;
};
export type SpareDecisionNote = { name: string; partNo: string; decision: "order" | "review" | "reserve"; action: string; detail: string };
export type ReportHistoryItem = {
  id: number; sentAt: number; runId: string; cycle: number; nextInspection: number;
  trigger: "manual" | "auto" | string; recipients: string[]; success: boolean | null; detail: string;
};
export type SendResult = { id: number; success: true; detail: string; recipients: string[]; sentAt: number };

export class ReportError extends Error {
  constructor(message: string, public status?: number) { super(message); }
}

export const reportApiEnabled = maintenanceApiEnabled;

/** /api/reports 호출 공통부: 서버가 준 오류 문구(detail)를 그대로 화면에 보이도록 ReportError로 바꾼다. */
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

// 화면이 보고 있는 운전 기록을 함께 보낸다. 서버 저장은 비동기라 늦거나 한 번 실패하면 멈추므로(maintenance-sync.ts),
// runId로만 찾으면 "가상 운전 기록을 찾을 수 없습니다"나 화면보다 뒤처진 리포트가 나왔다 (12/12).
// 예비품 판단은 화면(spare-summary.ts)에서만 계산하고, 그 결과 문장을 메일에 싣도록 함께 보낸다.
const runBody = (run?: MaintenanceRun, spares?: SpareDecisionNote[]) => ({
  method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify(run ? { runId: run.id, run: withScreenOrder(run), ...(spares ? { spares } : {}) } : {}),
});

export const reportApi = {
  preview: (run?: MaintenanceRun, spares?: SpareDecisionNote[]) => call<ReportPreview>("/preview", runBody(run, spares)),
  // SMTP 응답 대기(백엔드 15초)보다 길게 기다린다.
  send: (run?: MaintenanceRun, spares?: SpareDecisionNote[]) => call<SendResult>("/send", runBody(run, spares), 30000),
  history: (limit = 20) => call<ReportHistoryItem[]>(`?limit=${limit}`),
};
