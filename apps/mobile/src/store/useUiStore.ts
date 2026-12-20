import { formatIstDateString } from "@rupee-ledger/shared";
import { create } from "zustand";

export interface UiStoreState {
  privacyMaskEnabled: boolean;
  selectedMonthKey: string;
  isSyncing: boolean;
  lastSyncedAt: string | null;
  pendingOutboxCount: number;
  failedOutboxCount: number;
  syncBannerMessage: string | null;
  togglePrivacyMask: () => void;
  setSelectedMonthKey: (monthKey: string) => void;
  setSyncState: (patch: {
    isSyncing?: boolean;
    lastSyncedAt?: string | null;
    pendingOutboxCount?: number;
    failedOutboxCount?: number;
    syncBannerMessage?: string | null;
  }) => void;
}

export function getCurrentIstMonthKey(now = new Date()): string {
  return formatIstDateString(now).slice(0, 7);
}

export const useUiStore = create<UiStoreState>((set) => ({
  privacyMaskEnabled: false,
  selectedMonthKey: getCurrentIstMonthKey(),
  isSyncing: false,
  lastSyncedAt: null,
  pendingOutboxCount: 0,
  failedOutboxCount: 0,
  syncBannerMessage: null,
  togglePrivacyMask: () => set((s) => ({ privacyMaskEnabled: !s.privacyMaskEnabled })),
  setSelectedMonthKey: (monthKey) => set({ selectedMonthKey: monthKey }),
  setSyncState: (patch) => set((s) => ({ ...s, ...patch })),
}));
