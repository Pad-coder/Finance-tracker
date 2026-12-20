import * as SecureStore from "expo-secure-store";
import { z } from "zod";

export const TOKEN_STORAGE_KEY = "rupee_ledger.auth_tokens.v1";

export const storedTokenPairSchema = z.object({
  accessToken: z.string().min(1),
  refreshToken: z.string().min(16),
  expiresInSeconds: z.number().int().positive(),
  sessionId: z.string().uuid(),
  savedAt: z.string().datetime(),
});

export type StoredTokenPair = z.infer<typeof storedTokenPairSchema>;

export interface SecureKeyValueAdapter {
  getItemAsync: (key: string) => Promise<string | null>;
  setItemAsync: (key: string, value: string) => Promise<void>;
  deleteItemAsync: (key: string) => Promise<void>;
}

const memoryFallback = new Map<string, string>();

/**
 * Web-only fallback because `expo-secure-store` is unavailable in browsers.
 * Uses `sessionStorage` (cleared when tab closes) with an in-memory fallback.
 * Native iOS and Android always use hardware-backed `expo-secure-store`.
 */
const webSessionStorageAdapter: SecureKeyValueAdapter = {
  getItemAsync: (key) => {
    try {
      if (typeof window !== "undefined" && window.sessionStorage) {
        return Promise.resolve(window.sessionStorage.getItem(key));
      }
    } catch {
      // Fallback to memory if storage is blocked
    }
    return Promise.resolve(memoryFallback.get(key) ?? null);
  },
  setItemAsync: (key, value) => {
    try {
      if (typeof window !== "undefined" && window.sessionStorage) {
        window.sessionStorage.setItem(key, value);
        return Promise.resolve();
      }
    } catch {
      // Fallback to memory if storage is blocked
    }
    memoryFallback.set(key, value);
    return Promise.resolve();
  },
  deleteItemAsync: (key) => {
    try {
      if (typeof window !== "undefined" && window.sessionStorage) {
        window.sessionStorage.removeItem(key);
      }
    } catch {
      // Ignore storage errors
    }
    memoryFallback.delete(key);
    return Promise.resolve();
  },
};

const expoSecureStoreAdapter: SecureKeyValueAdapter = {
  getItemAsync: (key) => SecureStore.getItemAsync(key),
  setItemAsync: (key, value) => SecureStore.setItemAsync(key, value),
  deleteItemAsync: (key) => SecureStore.deleteItemAsync(key),
};

const defaultPlatformAdapter: SecureKeyValueAdapter =
  typeof document !== "undefined" ? webSessionStorageAdapter : expoSecureStoreAdapter;

export function createTokenStorage(adapter: SecureKeyValueAdapter = defaultPlatformAdapter) {
  return {
    async loadTokens(): Promise<StoredTokenPair | null> {
      const raw = await adapter.getItemAsync(TOKEN_STORAGE_KEY);
      if (!raw) {
        return null;
      }
      try {
        const parsedJson: unknown = JSON.parse(raw);
        const validated = storedTokenPairSchema.safeParse(parsedJson);
        if (!validated.success) {
          await adapter.deleteItemAsync(TOKEN_STORAGE_KEY);
          return null;
        }
        return validated.data;
      } catch {
        await adapter.deleteItemAsync(TOKEN_STORAGE_KEY);
        return null;
      }
    },

    async saveTokens(pair: Omit<StoredTokenPair, "savedAt">): Promise<StoredTokenPair> {
      const candidate: StoredTokenPair = {
        accessToken: pair.accessToken,
        refreshToken: pair.refreshToken,
        expiresInSeconds: pair.expiresInSeconds,
        sessionId: pair.sessionId,
        savedAt: new Date().toISOString(),
      };
      const validated = storedTokenPairSchema.parse(candidate);
      // Single atomic serialized write so access & refresh tokens never drift out of sync
      await adapter.setItemAsync(TOKEN_STORAGE_KEY, JSON.stringify(validated));
      return validated;
    },

    async clearTokens(): Promise<void> {
      await adapter.deleteItemAsync(TOKEN_STORAGE_KEY);
    },
  };
}

export type TokenStorage = ReturnType<typeof createTokenStorage>;
export const defaultTokenStorage = createTokenStorage();
