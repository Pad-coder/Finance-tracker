import { Platform } from "react-native";
import { createAuthenticatedClient } from "../api/auth-interceptor";
import { createHttpClient } from "../api/client";
import { getMobileEnv } from "../config/env";
import { useAuthStore } from "../store/useAuthStore";
import { createAuthApi } from "./auth-api";
import { defaultTokenStorage } from "./token-storage";

const env = getMobileEnv();

export const httpClient = createHttpClient({
  baseUrl: env.apiBaseUrl,
  defaultTimeoutMs: env.requestTimeoutMs,
});

export const authClient = createAuthenticatedClient({
  http: httpClient,
  tokenStorage: defaultTokenStorage,
  onAuthFailure: () => {
    useAuthStore.getState().setUnauthenticated();
  },
});

export const authApi = createAuthApi({
  http: httpClient,
  authClient,
  tokenStorage: defaultTokenStorage,
  devicePlatform: Platform.OS,
});
