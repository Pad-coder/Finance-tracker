import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("expo-secure-store", () => ({
  getItemAsync: vi.fn(),
  setItemAsync: vi.fn(),
  deleteItemAsync: vi.fn(),
}));

import { createAuthenticatedClient } from "../src/api/auth-interceptor.js";
import { ApiClientError, createHttpClient } from "../src/api/client.js";
import { createAuthApi } from "../src/auth/auth-api.js";
import { loginFormSchema, registerFormSchema } from "../src/auth/auth-validation.js";
import {
  createTokenStorage,
  TOKEN_STORAGE_KEY,
  type SecureKeyValueAdapter,
} from "../src/auth/token-storage.js";

function toUrlString(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === "string") {
    return input;
  }
  if (input instanceof URL) {
    return input.toString();
  }
  return input.url;
}

function createMemorySecureStore(): SecureKeyValueAdapter & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    getItemAsync: (key) => Promise.resolve(store.get(key) ?? null),
    setItemAsync: (key, value) => {
      store.set(key, value);
      return Promise.resolve();
    },
    deleteItemAsync: (key) => {
      store.delete(key);
      return Promise.resolve();
    },
  };
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const SAMPLE_USER = {
  id: "11111111-1111-4111-8111-111111111111",
  fullName: "Aarav Sharma",
  email: "aarav@example.com",
  currency: "INR",
  timezone: "Asia/Kolkata",
  createdAt: "2026-12-20T00:00:00.000Z",
};

const SESSION_ID = "22222222-2222-4222-8222-222222222222";

describe("Phase 4.2: Mobile Auth, SecureStore & Single-Flight Refresh", () => {
  let memoryStore: ReturnType<typeof createMemorySecureStore>;
  let tokenStorage: ReturnType<typeof createTokenStorage>;

  beforeEach(() => {
    memoryStore = createMemorySecureStore();
    tokenStorage = createTokenStorage(memoryStore);
  });

  it("handles login success, atomic SecureStore persistence, and session restoration after restart", async () => {
    const fetchMock = vi.fn<typeof fetch>((url) => {
      const target = toUrlString(url);
      if (target.endsWith("/api/v1/auth/login")) {
        return Promise.resolve(
          jsonResponse(200, {
            success: true,
            data: {
              user: SAMPLE_USER,
              accessToken: "access-token-initial",
              refreshToken: "refresh-token-initial-123456",
              expiresInSeconds: 900,
              sessionId: SESSION_ID,
            },
          }),
        );
      }
      if (target.endsWith("/api/v1/auth/me")) {
        return Promise.resolve(
          jsonResponse(200, {
            success: true,
            data: { user: SAMPLE_USER, sessionId: SESSION_ID },
          }),
        );
      }
      return Promise.resolve(
        jsonResponse(404, { success: false, error: { code: "NOT_FOUND", message: "No" } }),
      );
    });

    const http = createHttpClient({ baseUrl: "http://10.0.2.2:4000", fetchImpl: fetchMock });
    const onAuthFailure = vi.fn();
    const authClient = createAuthenticatedClient({ http, tokenStorage, onAuthFailure });
    const authApi = createAuthApi({ http, authClient, tokenStorage });

    const loginRes = await authApi.login({
      email: "  AARAV@EXAMPLE.COM ",
      password: "Password1",
    });
    expect(loginRes.user.email).toBe("aarav@example.com");

    // Stored as ONE single serialized JSON value
    expect(memoryStore.store.size).toBe(1);
    const raw = memoryStore.store.get(TOKEN_STORAGE_KEY);
    expect(raw).toBeTruthy();
    const parsed = JSON.parse(raw!) as Record<string, unknown>;
    expect(parsed.accessToken).toBe("access-token-initial");
    expect(parsed.refreshToken).toBe("refresh-token-initial-123456");

    // Simulate app restart with brand-new instances sharing only SecureStore
    const restartedAuthClient = createAuthenticatedClient({ http, tokenStorage, onAuthFailure });
    const restartedApi = createAuthApi({ http, authClient: restartedAuthClient, tokenStorage });
    const restored = await restartedApi.restoreSession();
    expect(restored?.user.id).toBe(SAMPLE_USER.id);
    expect(restored?.sessionId).toBe(SESSION_ID);
    expect(onAuthFailure).not.toHaveBeenCalled();
  });

  it("validates login & registration forms and surfaces invalid credentials", async () => {
    expect(loginFormSchema.safeParse({ email: "not-an-email", password: "" }).success).toBe(false);
    expect(
      registerFormSchema.safeParse({ fullName: "A", email: "a@b.com", password: "short" }).success,
    ).toBe(false);
    expect(
      registerFormSchema.safeParse({
        fullName: "Aarav",
        email: "aarav@example.com",
        password: "Password1",
      }).success,
    ).toBe(true);

    const fetchMock = vi.fn<typeof fetch>((url) => {
      if (toUrlString(url).endsWith("/api/v1/auth/login")) {
        return Promise.resolve(
          jsonResponse(401, {
            success: false,
            error: { code: "INVALID_CREDENTIALS", message: "Invalid email or password." },
          }),
        );
      }
      return Promise.resolve(
        jsonResponse(201, {
          success: true,
          data: {
            user: SAMPLE_USER,
            accessToken: "reg-access-token",
            refreshToken: "reg-refresh-token-123456",
            expiresInSeconds: 900,
            sessionId: SESSION_ID,
          },
        }),
      );
    });

    const http = createHttpClient({ baseUrl: "http://localhost:4000", fetchImpl: fetchMock });
    const authClient = createAuthenticatedClient({
      http,
      tokenStorage,
      onAuthFailure: vi.fn(),
    });
    const authApi = createAuthApi({ http, authClient, tokenStorage });

    await expect(
      authApi.login({ email: "aarav@example.com", password: "WrongPassword1" }),
    ).rejects.toMatchObject({
      status: 401,
      code: "INVALID_CREDENTIALS",
    });

    const reg = await authApi.register({
      fullName: "Aarav Sharma",
      email: "aarav@example.com",
      password: "Password1",
    });
    expect(reg.accessToken).toBe("reg-access-token");
    expect((await tokenStorage.loadTokens())?.refreshToken).toBe("reg-refresh-token-123456");
  });

  it("executes exactly one refresh for 5 concurrent 401 responses, retries all 5, and persists rotated tokens", async () => {
    await tokenStorage.saveTokens({
      accessToken: "expired-access",
      refreshToken: "old-refresh-token-123456",
      expiresInSeconds: 900,
      sessionId: SESSION_ID,
    });

    let refreshCalls = 0;
    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      const target = toUrlString(url);
      const authHeader = new Headers(init?.headers).get("Authorization");

      if (target.endsWith("/api/v1/auth/refresh")) {
        refreshCalls += 1;
        const bodyText = typeof init?.body === "string" ? init.body : "{}";
        const body = JSON.parse(bodyText) as { refreshToken: string };
        expect(body.refreshToken).toBe("old-refresh-token-123456");
        await new Promise((r) => setTimeout(r, 25));
        return jsonResponse(200, {
          success: true,
          data: {
            accessToken: "new-access-token",
            refreshToken: "rotated-refresh-token-654321",
            expiresInSeconds: 900,
            sessionId: SESSION_ID,
          },
        });
      }

      if (authHeader === "Bearer new-access-token") {
        return jsonResponse(200, { success: true, data: { path: target } });
      }

      return jsonResponse(401, {
        success: false,
        error: { code: "TOKEN_EXPIRED", message: "Access token expired." },
      });
    });

    const http = createHttpClient({ baseUrl: "http://localhost:4000", fetchImpl: fetchMock });
    const onAuthFailure = vi.fn();
    const authClient = createAuthenticatedClient({ http, tokenStorage, onAuthFailure });

    const results = await Promise.all([
      authClient.get<{ path: string }>("/api/v1/accounts"),
      authClient.get<{ path: string }>("/api/v1/credit-cards"),
      authClient.get<{ path: string }>("/api/v1/budgets"),
      authClient.get<{ path: string }>("/api/v1/emis"),
      authClient.get<{ path: string }>("/api/v1/subscriptions"),
    ]);

    expect(refreshCalls).toBe(1);
    expect(results).toHaveLength(5);
    expect(onAuthFailure).not.toHaveBeenCalled();

    const stored = await tokenStorage.loadTokens();
    expect(stored?.accessToken).toBe("new-access-token");
    expect(stored?.refreshToken).toBe("rotated-refresh-token-654321");
  });

  it("clears tokens on failed refresh, prevents infinite retry loops, and wipes local state on logout", async () => {
    await tokenStorage.saveTokens({
      accessToken: "expired-access",
      refreshToken: "revoked-refresh-token-12345",
      expiresInSeconds: 900,
      sessionId: SESSION_ID,
    });

    let refreshCount = 0;
    const fetchMock = vi.fn<typeof fetch>((url) => {
      if (toUrlString(url).endsWith("/api/v1/auth/refresh")) {
        refreshCount += 1;
        return Promise.resolve(
          jsonResponse(401, {
            success: false,
            error: { code: "SESSION_REVOKED", message: "Session revoked." },
          }),
        );
      }
      return Promise.resolve(
        jsonResponse(401, {
          success: false,
          error: { code: "TOKEN_EXPIRED", message: "Expired." },
        }),
      );
    });

    const http = createHttpClient({ baseUrl: "http://localhost:4000", fetchImpl: fetchMock });
    const onAuthFailure = vi.fn();
    const authClient = createAuthenticatedClient({ http, tokenStorage, onAuthFailure });

    await expect(authClient.get("/api/v1/accounts")).rejects.toBeInstanceOf(ApiClientError);
    expect(refreshCount).toBe(1);
    expect(onAuthFailure).toHaveBeenCalledTimes(1);
    expect(await tokenStorage.loadTokens()).toBeNull();

    // Even if refresh succeeds, a persistent 401 on retry must NOT loop forever
    await tokenStorage.saveTokens({
      accessToken: "expired-access-2",
      refreshToken: "valid-refresh-token-999999",
      expiresInSeconds: 900,
      sessionId: SESSION_ID,
    });
    let loopRefreshCalls = 0;
    const loopFetch = vi.fn<typeof fetch>((url) => {
      if (toUrlString(url).endsWith("/api/v1/auth/refresh")) {
        loopRefreshCalls += 1;
        return Promise.resolve(
          jsonResponse(200, {
            success: true,
            data: {
              accessToken: "still-bad-access",
              refreshToken: "rotated-refresh-token-999999",
              expiresInSeconds: 900,
              sessionId: SESSION_ID,
            },
          }),
        );
      }
      return Promise.resolve(
        jsonResponse(401, {
          success: false,
          error: { code: "UNAUTHORIZED", message: "Still denied." },
        }),
      );
    });

    const loopHttp = createHttpClient({ baseUrl: "http://localhost:4000", fetchImpl: loopFetch });
    const loopClient = createAuthenticatedClient({
      http: loopHttp,
      tokenStorage,
      onAuthFailure: vi.fn(),
    });
    await expect(loopClient.get("/api/v1/accounts")).rejects.toMatchObject({ status: 401 });
    expect(loopRefreshCalls).toBe(1);

    // Logout clears local SecureStore even when server throws network error
    const failingLogoutHttp = createHttpClient({
      baseUrl: "http://localhost:4000",
      fetchImpl: vi.fn<typeof fetch>(() => Promise.reject(new Error("Offline"))),
    });
    const logoutClient = createAuthenticatedClient({
      http: failingLogoutHttp,
      tokenStorage,
      onAuthFailure: vi.fn(),
    });
    const logoutApi = createAuthApi({
      http: failingLogoutHttp,
      authClient: logoutClient,
      tokenStorage,
    });
    await logoutApi.logout();
    expect(await tokenStorage.loadTokens()).toBeNull();
  });

  it("routes login and register to their exact endpoints and preserves 409 EMAIL_ALREADY_EXISTS", async () => {
    const calls: string[] = [];
    const fetchImpl = vi.fn<typeof fetch>((input) => {
      const url = toUrlString(input);
      calls.push(url);
      if (url.endsWith("/api/v1/auth/register")) {
        return Promise.resolve(
          jsonResponse(409, {
            success: false,
            error: {
              code: "EMAIL_ALREADY_EXISTS",
              message: "An account with this email already exists.",
            },
          }),
        );
      }
      return Promise.resolve(
        jsonResponse(200, {
          success: true,
          data: {
            user: {
              id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
              fullName: "Test User",
              email: "existing@example.com",
              currency: "INR",
              timezone: "Asia/Kolkata",
              createdAt: new Date().toISOString(),
            },
            accessToken: "access-token-123",
            refreshToken: "refresh-token-1234567890",
            expiresInSeconds: 900,
            sessionId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
          },
        }),
      );
    });

    const http = createHttpClient({ baseUrl: "http://localhost:4000", fetchImpl });
    const tokenStorage = createTokenStorage(createMemorySecureStore());
    const authClient = createAuthenticatedClient({
      http,
      tokenStorage,
      onAuthFailure: vi.fn(),
    });
    const api = createAuthApi({ http, authClient, tokenStorage });

    await expect(
      api.register({
        fullName: "Test User",
        email: "existing@example.com",
        password: "Password123",
      }),
    ).rejects.toMatchObject({
      status: 409,
      code: "EMAIL_ALREADY_EXISTS",
      message: "An account with this email already exists.",
    });

    const loginRes = await api.login({
      email: "existing@example.com",
      password: "Password123",
    });
    expect(loginRes.user.email).toBe("existing@example.com");
    expect(calls).toEqual([
      "http://localhost:4000/api/v1/auth/register",
      "http://localhost:4000/api/v1/auth/login",
    ]);
  });
});
