import { Platform } from "react-native";

export interface MobileEnvConfig {
  apiBaseUrl: string;
  requestTimeoutMs: number;
  variant: "playstore" | "sideload";
}

function normalizeUrl(url: string): string {
  return url.trim().replace(/\/+$/, "");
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
  if (Platform.OS === "android") {
    return "http://10.0.2.2:4000";
  }
  return "http://localhost:4000";
}

export function getMobileEnv(): MobileEnvConfig {
  return {
    apiBaseUrl: resolveApiBaseUrl(),
    requestTimeoutMs: 60_000,
    variant: process.env.APP_VARIANT === "sideload" ? "sideload" : "playstore",
  };
}
