export class ApiError extends Error {
  constructor(public kind: "network" | "timeout" | "cancelled" | "http" | "response", message: string,
    public status?: number) {
    super(message);
  }
}

const configuredApiBase = ((import.meta.env?.VITE_API_BASE_URL as string | undefined) ?? "").trim();
export const apiBase = configuredApiBase.replace(/\/+$/, "").replace(/\/api$/, "");
export const maintenanceApiEnabled = Boolean(apiBase) || /^\/api\/?$/.test(configuredApiBase);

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
