import Constants from "expo-constants";
import { Platform } from "react-native";

export interface MobileEnvConfig {
  apiBaseUrl: string;
  requestTimeoutMs: number;
  variant: "playstore" | "sideload";
}

function normalizeUrl(url: string): string {
  return url.trim().replace(/\/+$/, "");
}

function readExpoExtra(): { apiUrl?: unknown; variant?: unknown } {
  return (Constants.expoConfig?.extra as { apiUrl?: unknown; variant?: unknown } | undefined) ?? {};
}

export function resolveApiBaseUrl(explicitUrl?: string): string {
  const fromArg = explicitUrl?.trim();
  if (fromArg) {
    return normalizeUrl(fromArg);
  }
  const fromEnv = process.env.EXPO_PUBLIC_API_URL?.trim();
  if (fromEnv) {
    return normalizeUrl(fromEnv);
  }
  const extraApiUrl = readExpoExtra().apiUrl;
  if (typeof extraApiUrl === "string" && extraApiUrl.trim().length > 0) {
    return normalizeUrl(extraApiUrl);
  }
  if (Platform.OS === "android") {
    return "http://10.0.2.2:4000";
  }
  return "http://localhost:4000";
}

export function getMobileEnv(): MobileEnvConfig {
  const extraVariant = readExpoExtra().variant;
  const resolvedVariant =
    process.env.APP_VARIANT === "sideload" || extraVariant === "sideload"
      ? "sideload"
      : "playstore";

  return {
    apiBaseUrl: resolveApiBaseUrl(),
    requestTimeoutMs: 60_000,
    variant: resolvedVariant,
  };
}
