export interface ApiSuccessEnvelope<T> {
  success: true;
  data: T;
  meta?: Record<string, unknown>;
}

export interface ApiErrorEnvelope {
  success: false;
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
}

export class ApiClientError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly details?: unknown;
  public readonly isNetworkError: boolean;
  public readonly isTimeoutError: boolean;
  public readonly retryAfterMs?: number;

  constructor(params: {
    status: number;
    code: string;
    message: string;
    details?: unknown;
    isNetworkError?: boolean;
    isTimeoutError?: boolean;
    retryAfterMs?: number;
  }) {
    super(params.message);
    this.name = "ApiClientError";
    this.status = params.status;
    this.code = params.code;
    this.details = params.details;
    this.isNetworkError = params.isNetworkError ?? false;
    this.isTimeoutError = params.isTimeoutError ?? false;
    this.retryAfterMs = params.retryAfterMs;
  }
}

export interface RequestOptions {
  method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  body?: unknown;
  headers?: Record<string, string>;
  timeoutMs?: number;
  accessToken?: string;
}

export interface HttpClientConfig {
  baseUrl: string;
  defaultTimeoutMs?: number;
  fetchImpl?: typeof fetch;
}

const DEFAULT_TIMEOUT_MS = 60_000;

export function createHttpClient(config: HttpClientConfig) {
  const baseUrl = config.baseUrl.replace(/\/+$/, "");
  const defaultTimeoutMs = config.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS;
  const fetchImpl = config.fetchImpl ?? fetch;

  async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
    const normalizedPath = path.startsWith("/") ? path : `/${path}`;
    const url = `${baseUrl}${normalizedPath}`;
    const timeoutMs = options.timeoutMs ?? defaultTimeoutMs;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => {
      controller.abort();
    }, timeoutMs);

    const headers: Record<string, string> = {
      Accept: "application/json",
      ...(options.body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(options.accessToken ? { Authorization: `Bearer ${options.accessToken}` } : {}),
      ...options.headers,
    };

    try {
      const response = await fetchImpl(url, {
        method: options.method ?? "GET",
        headers,
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
        signal: controller.signal,
      });

      const contentType = response.headers.get("content-type") ?? "";
      let jsonBody: unknown = null;
      if (contentType.includes("application/json")) {
        jsonBody = await response.json();
      } else {
        const text = await response.text();
        if (text) {
          try {
            jsonBody = JSON.parse(text);
          } catch {
            jsonBody = null;
          }
        }
      }

      if (!response.ok) {
        const errEnv = jsonBody as Partial<ApiErrorEnvelope> | null;
        const retryAfterHeader = response.headers.get("retry-after");
        let retryAfterMs: number | undefined;
        if (retryAfterHeader) {
          const seconds = Number(retryAfterHeader);
          if (Number.isFinite(seconds) && seconds >= 0) {
            retryAfterMs = Math.round(seconds * 1000);
          } else {
            const targetMs = Date.parse(retryAfterHeader);
            if (!Number.isNaN(targetMs)) {
              retryAfterMs = Math.max(0, targetMs - Date.now());
            }
          }
        }
        throw new ApiClientError({
          status: response.status,
          code: errEnv?.error?.code ?? `HTTP_${response.status}`,
          message: errEnv?.error?.message ?? "Request failed. Please try again.",
          details: errEnv?.error?.details,
          retryAfterMs,
        });
      }

      const okEnv = jsonBody as ApiSuccessEnvelope<T> | null;
      if (okEnv && okEnv.success === true && "data" in okEnv) {
        return okEnv.data;
      }

      throw new ApiClientError({
        status: response.status,
        code: "INVALID_RESPONSE",
        message: "Unexpected response format from server.",
      });
    } catch (err) {
      if (err instanceof ApiClientError) {
        throw err;
      }
      if (err instanceof Error && err.name === "AbortError") {
        throw new ApiClientError({
          status: 0,
          code: "REQUEST_TIMEOUT",
          message: "The server took too long to respond. It may be waking up; please retry.",
          isTimeoutError: true,
        });
      }
      throw new ApiClientError({
        status: 0,
        code: "NETWORK_ERROR",
        message: "Unable to connect to the server. Check your network and try again.",
        isNetworkError: true,
      });
    } finally {
      clearTimeout(timeoutId);
    }
  }

  return {
    baseUrl,
    request,
    get: <T>(path: string, options?: Omit<RequestOptions, "method" | "body">) =>
      request<T>(path, { ...options, method: "GET" }),
    post: <T>(path: string, body?: unknown, options?: Omit<RequestOptions, "method" | "body">) =>
      request<T>(path, { ...options, method: "POST", body }),
    patch: <T>(path: string, body?: unknown, options?: Omit<RequestOptions, "method" | "body">) =>
      request<T>(path, { ...options, method: "PATCH", body }),
    delete: <T>(path: string, options?: Omit<RequestOptions, "method" | "body">) =>
      request<T>(path, { ...options, method: "DELETE" }),
  };
}

export type HttpClient = ReturnType<typeof createHttpClient>;
