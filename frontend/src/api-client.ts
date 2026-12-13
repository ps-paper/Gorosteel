/*
 * 백엔드 HTTP 호출 공통부.
 * - VITE_API_BASE_URL(빌드 시 환경 변수)로 백엔드 주소를 정한다. 비어 있으면 서버 없이 브라우저 저장소만 쓴다.
 * - requestJson: 시간 초과(기본 5초)·취소·네트워크 오류·HTTP 오류를 ApiError 한 종류로 바꿔 던진다.
 */

/** kind로 실패 원인을 나눈다: network·timeout이면 '오프라인', 그 밖은 '오류'로 화면에 보인다. */
export class ApiError extends Error {
  constructor(public kind: "network" | "timeout" | "cancelled" | "http" | "response", message: string,
    public status?: number) {
    super(message);
  }
}

// 끝의 '/'와 '/api'를 떼어 기준 주소로 맞춘다. '/api'만 준 경우(같은 출처 프록시)도 사용으로 본다.
const configuredApiBase = ((import.meta.env?.VITE_API_BASE_URL as string | undefined) ?? "").trim();
export const apiBase = configuredApiBase.replace(/\/+$/, "").replace(/\/api$/, "");
export const maintenanceApiEnabled = Boolean(apiBase) || /^\/api\/?$/.test(configuredApiBase);

/** JSON 요청 한 번. status를 주면 그 성공 코드만 받아들이고, parse로 응답 모양을 검증해 타입을 돌려준다. */
export async function requestJson<T>(url: string, options: {
  method?: "GET" | "POST" | "PUT" | "DELETE";
  body?: unknown;
  signal?: AbortSignal;
  status?: number;
  parse?: (data: unknown) => T;
  timeoutMs?: number;
} = {}): Promise<T> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  options.signal?.addEventListener("abort", abort, { once: true });
  if (options.signal?.aborted) abort();
  const timer = setTimeout(abort, options.timeoutMs ?? 5000);
  try {
    if (controller.signal.aborted) throw new ApiError("cancelled", "Request cancelled");
    const response = await fetch(url, {
      method: options.method ?? "GET", signal: controller.signal,
      headers: options.body === undefined ? undefined : { "Content-Type": "application/json" },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
    if (!response.ok) throw new ApiError("http", `HTTP ${response.status}`, response.status);
    if (options.status !== undefined && response.status !== options.status)
      throw new ApiError("response", "Unexpected success status", response.status);
    if (!options.parse || response.status === 204) return undefined as T;
    const data: unknown = await response.json();
    return options.parse(data);
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (options.signal?.aborted) throw new ApiError("cancelled", "Request cancelled");
    if (controller.signal.aborted) throw new ApiError("timeout", "Request timed out");
    if (error instanceof TypeError) throw new ApiError("network", "Network request failed");
    throw new ApiError("response", "Invalid API response");
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", abort);
  }
}
