import type { AuthenticatedClient } from "../api/auth-interceptor";
import type { HttpClient } from "../api/client";
import {
  authTokensResponseSchema,
  loginFormSchema,
  meResponseSchema,
  registerFormSchema,
  type AuthTokensResponse,
  type LoginFormInput,
  type MeResponse,
  type RegisterFormInput,
} from "./auth-validation";
import type { StoredTokenPair, TokenStorage } from "./token-storage";

export interface AuthApiOptions {
  http: HttpClient;
  authClient: AuthenticatedClient;
  tokenStorage: TokenStorage;
  devicePlatform?: string;
}

export function createAuthApi(options: AuthApiOptions) {
  const { http, authClient, tokenStorage, devicePlatform = "android" } = options;

  async function persistTokens(data: AuthTokensResponse): Promise<StoredTokenPair> {
    const saved = await tokenStorage.saveTokens({
      accessToken: data.accessToken,
      refreshToken: data.refreshToken,
      expiresInSeconds: data.expiresInSeconds,
      sessionId: data.sessionId,
    });
    authClient.setTokens(saved);
    return saved;
  }

  return {
    async login(input: LoginFormInput, deviceName?: string): Promise<AuthTokensResponse> {
      const validatedInput = loginFormSchema.parse(input);
      const raw = await http.post<AuthTokensResponse>("/api/v1/auth/login", {
        ...validatedInput,
        devicePlatform,
        ...(deviceName ? { deviceName } : {}),
      });
      const validated = authTokensResponseSchema.parse(raw);
      await persistTokens(validated);
      return validated;
    },

    async register(input: RegisterFormInput, deviceName?: string): Promise<AuthTokensResponse> {
      const validatedInput = registerFormSchema.parse(input);
      const raw = await http.post<AuthTokensResponse>("/api/v1/auth/register", {
        ...validatedInput,
        devicePlatform,
        ...(deviceName ? { deviceName } : {}),
      });
      const validated = authTokensResponseSchema.parse(raw);
      await persistTokens(validated);
      return validated;
    },

    async me(): Promise<MeResponse> {
      const raw = await authClient.get<MeResponse>("/api/v1/auth/me");
      return meResponseSchema.parse(raw);
    },

    async logout(): Promise<void> {
      try {
        const tokens = await authClient.ensureTokensLoaded();
        if (tokens?.accessToken) {
          await authClient.post("/api/v1/auth/logout");
        }
      } catch {
        // Always complete local logout even when offline or session already revoked
      } finally {
        await authClient.clearSessionState();
      }
    },

    async restoreSession(): Promise<MeResponse | null> {
      const tokens = await tokenStorage.loadTokens();
      if (!tokens) {
        authClient.setTokens(null);
        return null;
      }
      authClient.setTokens(tokens);
      const raw = await authClient.get<MeResponse>("/api/v1/auth/me");
      return meResponseSchema.parse(raw);
    },
  };
}

export type AuthApi = ReturnType<typeof createAuthApi>;
