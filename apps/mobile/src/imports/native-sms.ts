import { buildDedupCanonicalString, paiseToString } from "@rupee-ledger/shared";
import * as Notifications from "expo-notifications";
import { useEffect, useRef } from "react";
import { AppState, DeviceEventEmitter, NativeModules, Platform } from "react-native";
import { getMobileEnv } from "../config/env";
import { getSyncEngine } from "../db/runtime";
import { generateMutationId } from "../utils/money-ui";
import { importsApi, type SmsCandidateItemPayload } from "./imports-api";
import { parsePastedSmsForReview } from "./ingestion-helpers";

export interface RawNativeSmsPayload {
  senderId: string;
  body: string;
  receivedAtMs: number;
}

export interface SmsPermissionState {
  supported: boolean;
  granted: boolean;
  receiveSms: boolean;
  readSms: boolean;
  variant: "sideload" | "playstore";
}

interface NativeSmsModuleShape {
  getVariantEnabled(): Promise<boolean>;
  checkPermissions(): Promise<{ receiveSms: boolean; readSms: boolean; granted: boolean }>;
  requestSmsPermissions(): Promise<{ receiveSms: boolean; readSms: boolean; granted: boolean }>;
  readRecentInboxSms(sinceMs: number, limit: number): Promise<RawNativeSmsPayload[]>;
}

function getNativeSmsModule(): NativeSmsModuleShape | null {
  if (Platform.OS !== "android") return null;
  const mod = NativeModules.RupeeLedgerSmsModule as NativeSmsModuleShape | undefined;
  return mod ?? null;
}

export function isSideloadSmsSupported(): boolean {
  const env = getMobileEnv();
  return Platform.OS === "android" && env.variant === "sideload" && getNativeSmsModule() !== null;
}

export async function checkSmsPermissions(): Promise<SmsPermissionState> {
  const env = getMobileEnv();
  const nativeMod = getNativeSmsModule();
  if (Platform.OS !== "android" || env.variant !== "sideload" || !nativeMod) {
    return {
      supported: false,
      granted: false,
      receiveSms: false,
      readSms: false,
      variant: env.variant,
    };
  }
  const status = await nativeMod.checkPermissions();
  return {
    supported: true,
    granted: status.granted,
    receiveSms: status.receiveSms,
    readSms: status.readSms,
    variant: env.variant,
  };
}

export async function requestSmsPermissions(): Promise<SmsPermissionState> {
  const env = getMobileEnv();
  const nativeMod = getNativeSmsModule();
  if (Platform.OS !== "android" || env.variant !== "sideload" || !nativeMod) {
    return {
      supported: false,
      granted: false,
      receiveSms: false,
      readSms: false,
      variant: env.variant,
    };
  }
  const status = await nativeMod.requestSmsPermissions();
  return {
    supported: true,
    granted: status.granted,
    receiveSms: status.receiveSms,
    readSms: status.readSms,
    variant: env.variant,
  };
}

/**
 * Processes an in-memory batch of native Android SMS alerts on-device using the single shared
 * `@rupee-ledger/shared` parser, never persists or uploads raw SMS strings, and stages
 * structured candidates for explicit user review.
 */
export async function processNativeSmsBatch(params: {
  userId: string;
  messages: readonly RawNativeSmsPayload[];
  seenCanonicalKeys?: Set<string>;
  notifyOnStaged?: boolean;
}): Promise<{
  scanned: number;
  stagedCount: number;
  duplicateCount: number;
  ignoredCount: number;
}> {
  const seenKeys = params.seenCanonicalKeys ?? new Set<string>();
  const acceptedPayloads: SmsCandidateItemPayload[] = [];
  let ignoredCount = 0;

  for (const msg of params.messages) {
    const outcome = parsePastedSmsForReview({
      body: msg.body,
      senderId: msg.senderId || null,
      occurredAt: new Date(msg.receivedAtMs || Date.now()),
      sourceType: "ANDROID_SMS",
      requireDltSender: true,
    });

    if (!outcome.accepted) {
      ignoredCount += 1;
      continue;
    }

    const canonical = buildDedupCanonicalString({
      userId: params.userId,
      sourceType: "ANDROID_SMS",
      amountPaise: BigInt(outcome.amountPaise),
      accountLast4: outcome.accountLast4,
      detectedKind: outcome.detectedKind === "REVERSAL" ? "REFUND" : outcome.detectedKind,
      referenceNumber: outcome.referenceNumber,
      occurredAt: new Date(outcome.occurredAt),
      merchant: outcome.merchant,
    });

    if (seenKeys.has(canonical)) {
      continue;
    }
    seenKeys.add(canonical);
    acceptedPayloads.push(outcome.payload);
  }

  if (acceptedPayloads.length === 0) {
    return {
      scanned: params.messages.length,
      stagedCount: 0,
      duplicateCount: 0,
      ignoredCount,
    };
  }

  let stagedCount = 0;
  let duplicateCount = 0;

  try {
    const batchRes = await importsApi.ingestSmsBatch(
      { candidates: acceptedPayloads.slice(0, 50) },
      generateMutationId(),
    );
    stagedCount = batchRes.batch.stagedCount;
    duplicateCount = batchRes.batch.duplicateCount;

    const engine = await getSyncEngine();
    if (batchRes.candidates.length > 0) {
      await engine.entitiesRepo.upsertImportCandidates(
        params.userId,
        batchRes.candidates as unknown as Record<string, unknown>[],
      );
    }
    if (batchRes.discoveredCards && batchRes.discoveredCards.length > 0) {
      await engine.entitiesRepo.upsertDiscoveredCards(
        params.userId,
        batchRes.discoveredCards as unknown as Record<string, unknown>[],
      );
    }
  } catch {
    // Offline fallback: stage structured candidate locally into SQLite without raw SMS body
    const engine = await getSyncEngine();
    const nowIso = new Date().toISOString();
    const localRows = acceptedPayloads.map((p) => {
      const localId = generateMutationId();
      return {
        id: localId,
        batchId: "offline-sms-batch",
        sourceType: "ANDROID_SMS",
        status: p.needsReview ? "NEEDS_REVIEW" : "PENDING",
        detectedKind: p.detectedKind,
        detectedEventType: p.eventType ?? p.detectedKind,
        possibleEventTypes: p.possibleEventTypes ?? [p.eventType ?? p.detectedKind],
        amountPaise: p.amountPaise,
        accountLast4: p.accountLast4 ?? null,
        sourceAccountLast4: p.sourceAccountLast4 ?? null,
        destinationAccountLast4: p.destinationAccountLast4 ?? null,
        bankCode: p.bankCode ?? null,
        bankName: p.bankName ?? null,
        cardProductName: p.cardProductName ?? null,
        senderId: p.senderId ?? null,
        merchant: p.merchant ?? null,
        normalizedMerchant: p.normalizedMerchant ?? null,
        merchantKind: p.merchantKind ?? null,
        isOpaqueMerchant: p.isOpaqueMerchant ?? false,
        referenceNumber: p.referenceNumber ?? null,
        occurredAt: p.occurredAt,
        confidenceScore: p.confidenceScore,
        reviewReason: p.reviewReason ?? null,
        dedupHash: `offline-${localId}`,
        userCorrected: false,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
    });
    await engine.entitiesRepo.upsertImportCandidates(params.userId, localRows);
    stagedCount = localRows.length;
  }

  if (params.notifyOnStaged !== false && stagedCount > 0) {
    const first = acceptedPayloads[0]!;
    const rupees = (BigInt(first.amountPaise) / 100n).toString();
    const label = first.bankName ?? "Bank Alert";
    await Notifications.scheduleNotificationAsync({
      content: {
        title: `${stagedCount} bank transaction${stagedCount > 1 ? "s" : ""} ready for review`,
        body:
          stagedCount === 1
            ? `${label}: ₹${rupees} (${first.merchant ?? first.eventType ?? first.detectedKind}). Tap Imports to approve.`
            : `${stagedCount} detected alerts are waiting in your Review Queue.`,
        data: { route: "/(app)/more/imports" },
      },
      trigger: null,
    }).catch(() => {});
  }

  return {
    scanned: params.messages.length,
    stagedCount,
    duplicateCount,
    ignoredCount,
  };
}

export async function scanRecentBankSms(
  userId: string,
  options?: { hoursBack?: number; notifyOnStaged?: boolean },
) {
  const nativeMod = getNativeSmsModule();
  if (!nativeMod || !isSideloadSmsSupported()) {
    return { scanned: 0, stagedCount: 0, duplicateCount: 0, ignoredCount: 0 };
  }

  const perms = await nativeMod.checkPermissions();
  if (!perms.readSms) {
    throw new Error("SMS permission has not been granted.");
  }

  const engine = await getSyncEngine();
  const prefs = await engine.entitiesRepo.getSmsPreferences(userId);
  const hoursBackMs = (options?.hoursBack ?? 48) * 60 * 60 * 1000;
  const sinceMs = prefs?.last_scan_ms ? Number(prefs.last_scan_ms) : Date.now() - hoursBackMs;

  const messages = await nativeMod.readRecentInboxSms(sinceMs, 100);
  const result = await processNativeSmsBatch({
    userId,
    messages,
    notifyOnStaged: options?.notifyOnStaged ?? false,
  });

  const maxTs = messages.reduce(
    (max, item) => (item.receivedAtMs > max ? item.receivedAtMs : max),
    sinceMs,
  );
  await engine.entitiesRepo.setSmsPreferences(userId, {
    lastScanMs: String(Math.trunc(maxTs)),
    permissionStatus: perms.granted ? "GRANTED" : "PARTIAL",
    nowIso: new Date().toISOString(),
  });

  return result;
}

/**
 * Mounts inside authenticated AppLayout: listens for live SMS alerts & foreground resumes
 * ONLY when running sideload build AND user explicitly opted into Auto Bank SMS Detection.
 */
export function useAutoSmsIngestion(userId: string | null, onNewCandidates?: () => void) {
  const seenKeysRef = useRef(new Set<string>());

  useEffect(() => {
    if (!userId || !isSideloadSmsSupported()) {
      return;
    }

    let cancelled = false;

    const runCatchup = async () => {
      if (cancelled) return;
      try {
        const engine = await getSyncEngine();
        const prefs = await engine.entitiesRepo.getSmsPreferences(userId);
        if (!prefs || prefs.enabled !== 1) return;
        const perms = await checkSmsPermissions();
        if (!perms.granted) {
          await engine.entitiesRepo.setSmsPreferences(userId, {
            permissionStatus: "REVOKED",
            nowIso: new Date().toISOString(),
          });
          return;
        }
        const res = await scanRecentBankSms(userId, { notifyOnStaged: true });
        if (res.stagedCount > 0) {
          onNewCandidates?.();
        }
      } catch {
        // Non-fatal background scan failure
      }
    };

    void runCatchup();

    const sub = DeviceEventEmitter.addListener(
      "RupeeLedgerSmsReceived",
      (payload: RawNativeSmsPayload) => {
        void (async () => {
          try {
            const engine = await getSyncEngine();
            const prefs = await engine.entitiesRepo.getSmsPreferences(userId);
            if (!prefs || prefs.enabled !== 1) return;
            const res = await processNativeSmsBatch({
              userId,
              messages: [payload],
              seenCanonicalKeys: seenKeysRef.current,
              notifyOnStaged: true,
            });
            await engine.entitiesRepo.setSmsPreferences(userId, {
              lastScanMs: String(Math.trunc(payload.receivedAtMs || Date.now())),
              nowIso: new Date().toISOString(),
            });
            if (res.stagedCount > 0) {
              onNewCandidates?.();
            }
          } catch {
            // Do not crash app on incoming SMS parsing
          }
        })();
      },
    );

    const appSub = AppState.addEventListener("change", (nextState) => {
      if (nextState === "active") {
        void runCatchup();
      }
    });

    return () => {
      cancelled = true;
      sub.remove();
      appSub.remove();
    };
  }, [userId, onNewCandidates]);
}

export { paiseToString };
