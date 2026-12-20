import { create } from "zustand";
import type { AuthUser } from "../auth/auth-validation";

export type AuthStatus = "hydrating" | "authenticated" | "unauthenticated";

/**
 * In-memory authentication UI state ONLY.
 * Tokens are NEVER stored in Zustand or any unencrypted persisted store.
 */
export interface AuthStoreState {
  status: AuthStatus;
  user: AuthUser | null;
  sessionId: string | null;
  setAuthenticated: (user: AuthUser, sessionId: string) => void;
  setUnauthenticated: () => void;
  setHydrating: () => void;
}

export const useAuthStore = create<AuthStoreState>((set) => ({
  status: "hydrating",
  user: null,
  sessionId: null,
  setAuthenticated: (user, sessionId) =>
    set({
      status: "authenticated",
      user,
      sessionId,
    }),
  setUnauthenticated: () =>
    set({
      status: "unauthenticated",
      user: null,
      sessionId: null,
    }),
  setHydrating: () =>
    set({
      status: "hydrating",
    }),
}));
