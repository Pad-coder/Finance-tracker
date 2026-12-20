import { refreshResponseSchema, type RefreshResponse } from "../auth/auth-validation";
import type { StoredTokenPair, TokenStorage } from "../auth/token-storage";
import { ApiClientError, type HttpClient, type RequestOptions } from "./client";

export interface AuthenticatedClientOptions {
  http: HttpClient;
  tokenStorage: TokenStorage;
  onAuthFailure: () => void | Promise<void>;
  onTokensRefreshed?: (tokens: StoredTokenPair) => void;
}

export function createAuthenticatedClient(options: AuthenticatedClientOptions) {
  const { http, tokenStorage, onAuthFailure, onTokensRefreshed } = options;

  let currentTokens: StoredTokenPair | null = null;
  let refreshInFlight: Promise<StoredTokenPair | null> | null = null;
  let generation = 0;

  async function ensureTokensLoaded(): Promise<StoredTokenPair | null> {
    if (currentTokens) {
      return currentTokens;
    }
    const loaded = await tokenStorage.loadTokens();
    currentTokens = loaded;
    return loaded;
  }

  function setTokens(tokens: StoredTokenPair | null): void {
    generation += 1;
    currentTokens = tokens;
  }

  async function clearSessionState(): Promise<void> {
    generation += 1;
    currentTokens = null;
    refreshInFlight = null;
    await tokenStorage.clearTokens();
  }

  async function performSingleFlightRefresh(): Promise<StoredTokenPair | null> {
    if (refreshInFlight) {
      return refreshInFlight;
    }

    const startGeneration = generation;

    refreshInFlight = (async () => {
      try {
        const latest = await ensureTokensLoaded();
        if (!latest?.refreshToken) {
          return null;
        }

        const raw = await http.post<RefreshResponse>("/api/v1/auth/refresh", {
          refreshToken: latest.refreshToken,
        });
        const validated = refreshResponseSchema.parse(raw);

        // Guard against a logout/reset or newer session replacing state mid-refresh
        if (generation !== startGeneration) {
          return null;
        }

        const saved = await tokenStorage.saveTokens({
          accessToken: validated.accessToken,
          refreshToken: validated.refreshToken,
          expiresInSeconds: validated.expiresInSeconds,
          sessionId: validated.sessionId,
        });

        if (generation !== startGeneration) {
          await tokenStorage.clearTokens();
          return null;
        }

        currentTokens = saved;
        onTokensRefreshed?.(saved);
        return saved;
      } catch {
        if (generation === startGeneration) {
          await clearSessionState();
          await onAuthFailure();
        }
        return null;
      } finally {
        refreshInFlight = null;
      }
    })();

    return refreshInFlight;
  }

  async function request<T>(
    path: string,
    reqOptions: Omit<RequestOptions, "accessToken"> = {},
  ): Promise<T> {
    const tokens = await ensureTokensLoaded();

    try {
      return await http.request<T>(path, {
        ...reqOptions,
        accessToken: tokens?.accessToken,
      });
    } catch (err) {
      const isUnauthorized = err instanceof ApiClientError && err.status === 401;
      if (!isUnauthorized) {
        throw err;
      }

      // Single retry only — prevents infinite refresh/retry loops
      const refreshed = await performSingleFlightRefresh();
      if (!refreshed) {
        throw err;
      }

      return http.request<T>(path, {
        ...reqOptions,
        accessToken: refreshed.accessToken,
      });
    }
  }

  return {
    request,
    setTokens,
    clearSessionState,
    ensureTokensLoaded,
    get: <T>(path: string, opts?: Omit<RequestOptions, "method" | "body" | "accessToken">) =>
      request<T>(path, { ...opts, method: "GET" }),
    post: <T>(
      path: string,
      body?: unknown,
      opts?: Omit<RequestOptions, "method" | "body" | "accessToken">,
    ) => request<T>(path, { ...opts, method: "POST", body }),
    patch: <T>(
      path: string,
      body?: unknown,
      opts?: Omit<RequestOptions, "method" | "body" | "accessToken">,
    ) => request<T>(path, { ...opts, method: "PATCH", body }),
    delete: <T>(path: string, opts?: Omit<RequestOptions, "method" | "body" | "accessToken">) =>
      request<T>(path, { ...opts, method: "DELETE" }),
  };
}

export type AuthenticatedClient = ReturnType<typeof createAuthenticatedClient>;
