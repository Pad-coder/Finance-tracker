import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Alert,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  useColorScheme,
  View,
} from "react-native";
import { ApiClientError } from "../../../src/api/client";
import { AnimatedEntrance } from "../../../src/components/AnimatedEntrance";
import { CreateCreditCardModal } from "../../../src/components/CreateCreditCardModal";
import { EmptyState } from "../../../src/components/EmptyState";
import {
  ErrorBanner,
  PrimaryButton,
  SegmentedControl,
  SuccessBanner,
} from "../../../src/components/FormPrimitives";
import { MoneyText } from "../../../src/components/MoneyText";
import { SectionCard, StatusPill } from "../../../src/components/SectionCard";
import { SkeletonCard } from "../../../src/components/SkeletonLoader";
import { StatusBanner } from "../../../src/components/StatusBanner";
import { getLocalDatabase } from "../../../src/db/client";
import { LocalEntitiesRepository } from "../../../src/db/repositories/entities.repo";
import { CsvImportModal } from "../../../src/imports/CsvImportModal";
import { EditImportCandidateModal } from "../../../src/imports/EditImportCandidateModal";
import {
  importsApi,
  type DiscoveredCardDto,
  type ImportCandidateDto,
  type ImportCandidateStatus,
  type ImportSourceType,
} from "../../../src/imports/imports-api";
import {
  checkSmsPermissions,
  isSideloadSmsSupported,
  requestSmsPermissions,
  scanRecentBankSms,
} from "../../../src/imports/native-sms";
import {
  getConfidenceBand,
  getEffectiveCandidateView,
  getImportStatusLabel,
  getSourceLabel,
  IMPORT_CANDIDATE_CONFIRMABLE_STATUSES,
  mapCachedCandidateRowToDto,
  queueOfflineCandidateAction,
  runBulkCandidateAction,
  type BulkActionSummary,
  type ParsedIncomingShare,
} from "../../../src/imports/ingestion-helpers";
import { getSyncEngine, refreshOutboxBadge, runUserSync } from "../../../src/db/runtime";
import {
  LinkDuplicateModal,
  type ExistingTransactionOption,
} from "../../../src/imports/LinkDuplicateModal";
import { PasteSmsModal } from "../../../src/imports/PasteSmsModal";
import { useIncomingShareListener } from "../../../src/imports/share-intent";
import { useAuthStore } from "../../../src/store/useAuthStore";
import {
  getTheme,
  radii,
  spacing,
  TABULAR_NUMS_STYLE,
  typography,
} from "../../../src/theme/tokens";
import { generateMutationId } from "../../../src/utils/money-ui";

const STATUS_FILTERS: Array<ImportCandidateStatus | "ALL"> = [
  "ALL",
  "PENDING",
  "NEEDS_REVIEW",
  "POSSIBLE_DUPLICATE",
  "DUPLICATE_EXACT",
  "POSTED",
  "MERGED",
  "REJECTED",
];

const SOURCE_FILTERS: Array<ImportSourceType | "ALL"> = [
  "ALL",
  "SHARE_TEXT",
  "ANDROID_SMS",
  "CSV_BANK",
  "CSV_CREDIT_CARD",
];

export default function ImportsReviewScreen() {
  const theme = getTheme(useColorScheme());
  const queryClient = useQueryClient();
  const userId = useAuthStore((s) => s.user?.id ?? null);

  const [activeTab, setActiveTab] = useState<"queue" | "batches">("queue");
  const [statusFilter, setStatusFilter] = useState<ImportCandidateStatus | "ALL">("ALL");
  const [sourceFilter, setSourceFilter] = useState<ImportSourceType | "ALL">("ALL");

  const [pasteVisible, setPasteVisible] = useState(false);
  const [sharedSmsText, setSharedSmsText] = useState("");
  const [sharedSenderId, setSharedSenderId] = useState("");
  const [csvVisible, setCsvVisible] = useState(false);
  const [editingCandidate, setEditingCandidate] = useState<ImportCandidateDto | null>(null);
  const [linkingCandidate, setLinkingCandidate] = useState<ImportCandidateDto | null>(null);
  const [approvingDiscoveredCard, setApprovingDiscoveredCard] = useState<DiscoveredCardDto | null>(
    null,
  );
  const [recentTransactions, setRecentTransactions] = useState<ExistingTransactionOption[]>([]);

  const [autoSmsEnabled, setAutoSmsEnabled] = useState(false);
  const [smsPermissionGranted, setSmsPermissionGranted] = useState(false);
  const [scanningSms, setScanningSms] = useState(false);
  const [purgingPending, setPurgingPending] = useState(false);
  const sideloadSmsSupported = isSideloadSmsSupported();

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [busyCandidateId, setBusyCandidateId] = useState<string | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [bulkSummary, setBulkSummary] = useState<BulkActionSummary | null>(null);

  const confirmKeysRef = useRef<Map<string, string>>(new Map());

  const handleIncomingShare = useCallback((payload: ParsedIncomingShare) => {
    if (payload.kind === "SMS_TEXT") {
      setSharedSmsText(payload.text);
      setSharedSenderId(payload.senderId ?? "");
      setPasteVisible(true);
    } else if (payload.kind === "CSV_FILE") {
      setCsvVisible(true);
      setFeedback(
        "Shared CSV detected. Please select the file in the CSV Importer to verify size and preview.",
      );
    }
  }, []);

  useIncomingShareListener(handleIncomingShare);

  useEffect(() => {
    if (!userId || !linkingCandidate) {
      return;
    }
    let active = true;
    void (async () => {
      try {
        const db = await getLocalDatabase();
        const repo = new LocalEntitiesRepository(db);
        const rows = await repo.listTransactions(userId, 20);
        if (!active) {
          return;
        }
        setRecentTransactions(
          rows.map((r) => {
            let debitTotal = 0n;
            try {
              const lines = JSON.parse(r.lines_json) as Array<{
                direction?: string;
                amountPaise?: string;
              }>;
              if (Array.isArray(lines)) {
                for (const line of lines) {
                  if (
                    line.direction === "DEBIT" &&
                    typeof line.amountPaise === "string" &&
                    /^\d+$/.test(line.amountPaise)
                  ) {
                    debitTotal += BigInt(line.amountPaise);
                  }
                }
              }
            } catch {
              debitTotal = 0n;
            }
            return {
              id: r.id,
              description: r.description,
              amountPaise: debitTotal.toString(),
              occurredAt: r.posted_date_ist,
            };
          }),
        );
      } catch {
        // Leave manual UUID entry available if local cache is empty
      }
    })();
    return () => {
      active = false;
    };
  }, [userId, linkingCandidate]);

  const candidatesQuery = useQuery({
    queryKey: ["imports-candidates", userId, statusFilter, sourceFilter],
    queryFn: async () => {
      try {
        const items = await importsApi.listCandidates({
          status: statusFilter === "ALL" ? undefined : statusFilter,
          sourceType: sourceFilter === "ALL" ? undefined : sourceFilter,
          page: 1,
          limit: 50,
        });
        if (userId) {
          const engine = await getSyncEngine();
          await engine.entitiesRepo.upsertImportCandidates(
            userId,
            items as unknown as Array<Record<string, unknown>>,
          );
        }
        return items;
      } catch (err) {
        if (err instanceof ApiClientError && (err.isNetworkError || err.isTimeoutError) && userId) {
          const engine = await getSyncEngine();
          const cached = await engine.entitiesRepo.listImportCandidates(userId, {
            status: statusFilter === "ALL" ? undefined : statusFilter,
            sourceType: sourceFilter === "ALL" ? undefined : sourceFilter,
          });
          return cached.map(mapCachedCandidateRowToDto);
        }
        throw err;
      }
    },
  });

  const batchesQuery = useQuery({
    queryKey: ["imports-batches"],
    queryFn: () => importsApi.listBatches(1, 30),
  });

  const discoveredCardsQuery = useQuery({
    queryKey: ["imports-discovered-cards", userId],
    queryFn: () => importsApi.listDiscoveredCards("PENDING"),
    enabled: Boolean(userId),
  });

  useEffect(() => {
    if (!userId || !sideloadSmsSupported) return;
    let active = true;
    void (async () => {
      try {
        const [engine, perms] = await Promise.all([getSyncEngine(), checkSmsPermissions()]);
        const prefs = await engine.entitiesRepo.getSmsPreferences(userId);
        if (!active) return;
        setSmsPermissionGranted(perms.granted);
        setAutoSmsEnabled(prefs?.enabled === 1 && perms.granted);
      } catch {
        // Non-fatal
      }
    })();
    return () => {
      active = false;
    };
  }, [userId, sideloadSmsSupported]);

  const invalidateImportsAndFinance = useCallback(async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["imports-candidates"] }),
      queryClient.invalidateQueries({ queryKey: ["imports-batches"] }),
      queryClient.invalidateQueries({ queryKey: ["imports-discovered-cards"] }),
      queryClient.invalidateQueries({ queryKey: ["dashboard"] }),
      queryClient.invalidateQueries({ queryKey: ["local"] }),
    ]);
    if (userId) {
      void runUserSync(userId).catch(() => {});
    }
  }, [queryClient, userId]);

  const handleToggleAutoSms = async (nextValue: boolean) => {
    if (!userId || !sideloadSmsSupported) return;
    setActionError(null);
    if (nextValue) {
      Alert.alert(
        "Enable On-Device Bank SMS Detection",
        "RupeeLedger reads bank SMS locally on your phone to stage pending transactions for your approval. Raw SMS bodies are never uploaded or stored, and OTPs, promo, declined, and pending alerts are ignored.",
        [
          { text: "Cancel", style: "cancel" },
          {
            text: "Allow & Enable",
            onPress: () => {
              void (async () => {
                try {
                  const perms = await requestSmsPermissions();
                  const engine = await getSyncEngine();
                  if (!perms.granted) {
                    await engine.entitiesRepo.setSmsPreferences(userId, {
                      enabled: false,
                      permissionStatus: "DENIED",
                      nowIso: new Date().toISOString(),
                    });
                    setSmsPermissionGranted(false);
                    setAutoSmsEnabled(false);
                    setActionError(
                      "SMS permissions denied. Manual Paste SMS and CSV import remain fully available.",
                    );
                    return;
                  }
                  await engine.entitiesRepo.setSmsPreferences(userId, {
                    enabled: true,
                    permissionStatus: "GRANTED",
                    nowIso: new Date().toISOString(),
                  });
                  setSmsPermissionGranted(true);
                  setAutoSmsEnabled(true);
                  const scan = await scanRecentBankSms(userId, { hoursBack: 72 });
                  setFeedback(
                    `Auto SMS enabled. Scanned ${scan.scanned} recent SMS; staged ${scan.stagedCount} pending transaction(s).`,
                  );
                  await invalidateImportsAndFinance();
                } catch (err) {
                  setActionError(
                    err instanceof Error ? err.message : "Failed to enable SMS permissions.",
                  );
                }
              })();
            },
          },
        ],
      );
      return;
    }

    const engine = await getSyncEngine();
    await engine.entitiesRepo.setSmsPreferences(userId, {
      enabled: false,
      nowIso: new Date().toISOString(),
    });
    setAutoSmsEnabled(false);
    setFeedback("Automatic SMS detection disabled.");
  };

  const handleScanRecentSms = async () => {
    if (!userId || scanningSms) return;
    setScanningSms(true);
    setActionError(null);
    setFeedback(null);
    try {
      const scan = await scanRecentBankSms(userId, { hoursBack: 168 });
      setFeedback(
        `Scanned ${scan.scanned} SMS: ${scan.stagedCount} staged for review, ${scan.duplicateCount} duplicate(s), ${scan.ignoredCount} OTP/non-txn ignored.`,
      );
      await invalidateImportsAndFinance();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "SMS scan failed.");
    } finally {
      setScanningSms(false);
    }
  };

  const handlePurgePending = () => {
    if (!userId || purgingPending) return;
    Alert.alert(
      "Clear Pending Imports",
      "Delete all unposted pending, rejected, and duplicate candidates? Already posted ledger transactions are never deleted.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Clear Pending",
          style: "destructive",
          onPress: () => {
            void (async () => {
              setPurgingPending(true);
              setActionError(null);
              try {
                const res = await importsApi.purgePending({});
                const engine = await getSyncEngine();
                await engine.entitiesRepo.purgeLocalUnpostedCandidates(userId);
                setFeedback(`Cleared ${res.deletedCount} unposted import candidate(s).`);
                await invalidateImportsAndFinance();
              } catch (err) {
                setActionError(
                  err instanceof ApiClientError ? err.message : "Failed to clear pending imports.",
                );
              } finally {
                setPurgingPending(false);
              }
            })();
          },
        },
      ],
    );
  };

  const handleIgnoreDiscoveredCard = async (cardId: string) => {
    try {
      await importsApi.ignoreDiscoveredCard(cardId);
      setFeedback("Discovered card dismissed.");
      await invalidateImportsAndFinance();
    } catch (err) {
      setActionError(err instanceof ApiClientError ? err.message : "Failed to dismiss card.");
    }
  };

  const handleRefresh = async () => {
    setActionError(null);
    await Promise.all([
      candidatesQuery.refetch(),
      batchesQuery.refetch(),
      discoveredCardsQuery.refetch(),
    ]);
  };

  const toggleSelected = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const getOrCreateConfirmKey = (candidateId: string): string => {
    const existing = confirmKeysRef.current.get(candidateId);
    if (existing) {
      return existing;
    }
    const created = generateMutationId();
    confirmKeysRef.current.set(candidateId, created);
    return created;
  };

  const confirmSingle = async (candidate: ImportCandidateDto) => {
    const effective = getEffectiveCandidateView(candidate);
    if (effective.isUnclassified) {
      setEditingCandidate(candidate);
      throw new ApiClientError({
        status: 400,
        code: "UNCLASSIFIED_CANDIDATE",
        message:
          "Unclassified transaction — please choose transaction type, account/card & category in Edit & Approve.",
      });
    }
    const key = getOrCreateConfirmKey(candidate.id);
    const mappedEventType = (() => {
      const ev = candidate.editedEventType;
      if (ev === "ACCOUNT_TRANSFER") return "TRANSFER" as const;
      if (ev === "CREDIT_CARD_REPAYMENT") return "CC_PAYMENT" as const;
      if (
        ev === "EXPENSE" ||
        ev === "INCOME" ||
        ev === "CREDIT_CARD_PURCHASE" ||
        ev === "REFUND" ||
        ev === "REVERSAL"
      ) {
        return ev;
      }
      if (effective.kind === "EXPENSE" && candidate.matchedCreditCardId) {
        return "CREDIT_CARD_PURCHASE" as const;
      }
      return undefined;
    })();
    await importsApi.confirmCandidate(
      candidate.id,
      {
        eventType: mappedEventType,
        detectedKind: effective.kind,
        amountPaise: effective.amountPaise,
        occurredAt: effective.occurredAt,
        description: effective.description,
        merchant: effective.merchant,
        notes: effective.notes,
        bankAccountId: candidate.matchedBankAccountId,
        toBankAccountId: candidate.toBankAccountId,
        creditCardId: candidate.matchedCreditCardId,
        categoryId: candidate.suggestedCategoryId,
        originalTransactionId: candidate.originalTransactionId,
      },
      key,
    );
    confirmKeysRef.current.delete(candidate.id);
  };

  const handleConfirmCandidate = async (candidate: ImportCandidateDto) => {
    if (busyCandidateId || bulkBusy) {
      return;
    }
    setBusyCandidateId(candidate.id);
    setActionError(null);
    setFeedback(null);
    try {
      await confirmSingle(candidate);
      setSelectedIds((prev) => {
        const next = new Set(prev);
        next.delete(candidate.id);
        return next;
      });
      setFeedback("Transaction confirmed and posted to your ledger.");
      await invalidateImportsAndFinance();
    } catch (err) {
      setActionError(
        err instanceof ApiClientError
          ? err.message
          : "Confirmation failed. Candidate remains unconfirmed; you can safely retry.",
      );
    } finally {
      setBusyCandidateId(null);
    }
  };

  const handleRejectCandidate = async (candidateId: string) => {
    if (busyCandidateId || bulkBusy) {
      return;
    }
    setBusyCandidateId(candidateId);
    setActionError(null);
    setFeedback(null);
    try {
      await importsApi.rejectCandidate(candidateId, "Ignored during review");
      confirmKeysRef.current.delete(candidateId);
      setSelectedIds((prev) => {
        const next = new Set(prev);
        next.delete(candidateId);
        return next;
      });
      setFeedback("Candidate ignored.");
      await invalidateImportsAndFinance();
    } catch (err) {
      if (err instanceof ApiClientError && (err.isNetworkError || err.isTimeoutError) && userId) {
        const engine = await getSyncEngine();
        await queueOfflineCandidateAction({
          userId,
          candidateId,
          action: "REJECT",
          mutationId: generateMutationId(),
          payload: { reason: "Ignored offline during review" },
          entitiesRepo: engine.entitiesRepo,
          outbox: engine.outbox,
        });
        await refreshOutboxBadge(userId);
        void runUserSync(userId);
        setFeedback("Candidate ignored offline. Will sync on reconnect.");
        await invalidateImportsAndFinance();
      } else {
        setActionError(err instanceof ApiClientError ? err.message : "Failed to ignore candidate.");
      }
    } finally {
      setBusyCandidateId(null);
    }
  };

  const handleBulkAction = async (mode: "confirm" | "reject") => {
    const candidates = candidatesQuery.data ?? [];
    const targetCandidates = candidates.filter(
      (c) => selectedIds.has(c.id) && IMPORT_CANDIDATE_CONFIRMABLE_STATUSES.has(c.status),
    );
    if (targetCandidates.length === 0 || bulkBusy) {
      return;
    }

    setBulkBusy(true);
    setActionError(null);
    setFeedback(null);
    setBulkSummary(null);

    try {
      const summary = await runBulkCandidateAction(
        targetCandidates.map((c) => c.id),
        async (id) => {
          if (mode === "confirm") {
            const found = targetCandidates.find((c) => c.id === id)!;
            await confirmSingle(found);
          } else {
            await importsApi.rejectCandidate(id, "Bulk rejected during review");
            confirmKeysRef.current.delete(id);
          }
        },
      );

      setBulkSummary(summary);
      setSelectedIds((prev) => {
        const next = new Set(prev);
        for (const id of summary.succeededIds) {
          next.delete(id);
        }
        return next;
      });
      await invalidateImportsAndFinance();
    } finally {
      setBulkBusy(false);
    }
  };

  const isLoading = activeTab === "queue" ? candidatesQuery.isLoading : batchesQuery.isLoading;
  const activeError = activeTab === "queue" ? candidatesQuery.error : batchesQuery.error;
  const candidates = candidatesQuery.data ?? [];
  const batches = batchesQuery.data ?? [];
  const refreshing = candidatesQuery.isFetching || batchesQuery.isFetching;

  return (
    <ScrollView
      style={[styles.container, { backgroundColor: theme.colors.background }]}
      contentContainerStyle={styles.content}
      refreshControl={
        <RefreshControl refreshing={refreshing} onRefresh={() => void handleRefresh()} />
      }
    >
      <StatusBanner />

      <AnimatedEntrance>
        <SectionCard title="Automatic Bank SMS Detection (Sideload APK)">
          {sideloadSmsSupported ? (
            <>
              <View style={styles.headerRow}>
                <View style={styles.flexOne}>
                  <Text style={[styles.label, { color: theme.colors.text }]}>
                    On-device bank SMS listener
                  </Text>
                  <Text style={[styles.caption, { color: theme.colors.textMuted }]}>
                    {smsPermissionGranted
                      ? "SMS permission granted. Detected alerts require approval before ledger posting."
                      : "Enable to detect CUB, ICICI & HDFC alerts automatically. Raw SMS text never leaves your phone."}
                  </Text>
                </View>
                <Switch
                  value={autoSmsEnabled}
                  onValueChange={(v) => void handleToggleAutoSms(v)}
                  accessibilityLabel="Toggle Automatic Bank SMS Detection"
                />
              </View>
              {autoSmsEnabled && smsPermissionGranted ? (
                <PrimaryButton
                  title={scanningSms ? "Scanning Inbox…" : "Scan Recent Bank SMS"}
                  icon="refresh"
                  onPress={() => void handleScanRecentSms()}
                  loading={scanningSms}
                  theme={theme}
                  variant="secondary"
                  compact
                />
              ) : null}
            </>
          ) : (
            <Text style={[styles.caption, { color: theme.colors.textMuted }]}>
              Automatic RECEIVE_SMS / READ_SMS detection is disabled in this Play Store / web
              runtime variant. Use Paste SMS or CSV Import below.
            </Text>
          )}
        </SectionCard>
      </AnimatedEntrance>

      <AnimatedEntrance delayMs={30}>
        <SectionCard
          title="Manual Import & Queue Cleanup"
          actionLabel={purgingPending ? "Clearing…" : "Clear Pending"}
          onActionPress={handlePurgePending}
        >
          <Text style={[styles.caption, { color: theme.colors.textMuted }]}>
            Paste or share bank alert text, or import a bank/card CSV statement (max 2 MB). Nothing
            posts until you confirm it.
          </Text>
          <View style={styles.actionRow}>
            <View style={styles.flexOne}>
              <PrimaryButton
                title="Paste SMS"
                icon="fileText"
                onPress={() => {
                  setSharedSmsText("");
                  setSharedSenderId("");
                  setPasteVisible(true);
                }}
                theme={theme}
                compact
              />
            </View>
            <View style={styles.flexOne}>
              <PrimaryButton
                title="Import CSV"
                icon="upload"
                onPress={() => setCsvVisible(true)}
                theme={theme}
                variant="secondary"
                compact
              />
            </View>
          </View>
        </SectionCard>
      </AnimatedEntrance>

      {(discoveredCardsQuery.data ?? []).length > 0 ? (
        <AnimatedEntrance delayMs={45}>
          <SectionCard title={`Discovered Credit Cards (${discoveredCardsQuery.data!.length})`}>
            {discoveredCardsQuery.data!.map((dc) => (
              <View key={dc.id} style={styles.discoveredRow}>
                <View style={styles.flexOne}>
                  <Text style={[styles.label, { color: theme.colors.text }]}>
                    {dc.issuerBank} {dc.cardProductName ?? "Credit Card"} (•••• {dc.last4})
                  </Text>
                  <Text style={[styles.caption, { color: theme.colors.textMuted }]}>
                    Seen {dc.detectionCount} time(s) · Approve to track limits & statements
                  </Text>
                </View>
                <View style={styles.discoveredActions}>
                  <Pressable
                    onPress={() => setApprovingDiscoveredCard(dc)}
                    style={[
                      styles.smallBtn,
                      {
                        borderColor: theme.colors.primary,
                        backgroundColor: theme.colors.primary,
                      },
                    ]}
                  >
                    <Text
                      style={{
                        color: theme.colors.primaryText,
                        ...typography.caption,
                        fontWeight: "600",
                      }}
                    >
                      Add Card
                    </Text>
                  </Pressable>
                  <Pressable
                    onPress={() => void handleIgnoreDiscoveredCard(dc.id)}
                    style={[styles.smallBtn, { borderColor: theme.colors.border }]}
                  >
                    <Text style={{ color: theme.colors.textMuted, ...typography.caption }}>
                      Ignore
                    </Text>
                  </Pressable>
                </View>
              </View>
            ))}
          </SectionCard>
        </AnimatedEntrance>
      ) : null}

      {feedback ? <SuccessBanner message={feedback} theme={theme} /> : null}
      {actionError ? <ErrorBanner message={actionError} theme={theme} /> : null}

      {bulkSummary ? (
        <SectionCard title="Bulk Action Summary">
          <Text style={[styles.caption, { color: theme.colors.text }]}>
            Succeeded: {bulkSummary.succeededIds.length} / {bulkSummary.total} · Failed:{" "}
            {bulkSummary.failed.length}
          </Text>
          {bulkSummary.failed.map((item) => (
            <Text key={item.id} style={[styles.caption, { color: theme.colors.danger }]}>
              • {item.id.slice(0, 8)}…: {item.message}
            </Text>
          ))}
        </SectionCard>
      ) : null}

      <SegmentedControl
        items={[
          { value: "queue", label: `Review Queue (${candidates.length})` },
          { value: "batches", label: `Batches (${batches.length})` },
        ]}
        selected={activeTab}
        onSelect={setActiveTab}
        theme={theme}
      />

      {activeTab === "queue" ? (
        <>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            style={styles.chipScroll}
            contentContainerStyle={styles.chipRow}
          >
            {STATUS_FILTERS.map((status) => {
              const active = statusFilter === status;
              return (
                <Pressable
                  key={status}
                  onPress={() => setStatusFilter(status)}
                  style={[
                    styles.chip,
                    {
                      backgroundColor: active ? theme.colors.primary : theme.colors.card,
                      borderColor: active ? theme.colors.primary : theme.colors.border,
                    },
                  ]}
                >
                  <Text
                    style={{
                      color: active ? theme.colors.primaryText : theme.colors.text,
                      ...typography.caption,
                      fontWeight: "600",
                    }}
                  >
                    {status === "ALL" ? "All Statuses" : getImportStatusLabel(status)}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>

          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            style={styles.chipScroll}
            contentContainerStyle={styles.chipRow}
          >
            {SOURCE_FILTERS.map((source) => {
              const active = sourceFilter === source;
              return (
                <Pressable
                  key={source}
                  onPress={() => setSourceFilter(source)}
                  style={[
                    styles.chip,
                    {
                      backgroundColor: active ? theme.colors.primary : theme.colors.card,
                      borderColor: active ? theme.colors.primary : theme.colors.border,
                    },
                  ]}
                >
                  <Text
                    style={{
                      color: active ? theme.colors.primaryText : theme.colors.text,
                      ...typography.caption,
                      fontWeight: "600",
                    }}
                  >
                    {source === "ALL" ? "All Sources" : getSourceLabel(source)}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>

          {selectedIds.size > 0 ? (
            <SectionCard title={`${selectedIds.size} Selected`}>
              <View style={styles.actionRow}>
                <View style={styles.flexOne}>
                  <PrimaryButton
                    title="Bulk Confirm"
                    icon="check"
                    onPress={() => void handleBulkAction("confirm")}
                    loading={bulkBusy}
                    theme={theme}
                    compact
                  />
                </View>
                <View style={styles.flexOne}>
                  <PrimaryButton
                    title="Bulk Reject"
                    icon="x"
                    onPress={() => void handleBulkAction("reject")}
                    loading={bulkBusy}
                    theme={theme}
                    variant="danger"
                    compact
                  />
                </View>
              </View>
            </SectionCard>
          ) : null}
        </>
      ) : null}

      {isLoading ? (
        <SkeletonCard rows={4} />
      ) : activeError ? (
        <SectionCard title="Unable to Load Imports">
          <ErrorBanner
            message={
              activeError instanceof ApiClientError
                ? activeError.message
                : "Network error while loading import records."
            }
            theme={theme}
          />
          <PrimaryButton
            title="Retry"
            icon="refresh"
            onPress={() => void handleRefresh()}
            theme={theme}
          />
        </SectionCard>
      ) : activeTab === "queue" ? (
        candidates.length === 0 ? (
          <SectionCard>
            <EmptyState
              icon="inbox"
              title="No candidates found"
              description="Paste an SMS alert or import a CSV statement to stage transactions for review."
            />
          </SectionCard>
        ) : (
          candidates.map((candidate) => {
            const confirmable = IMPORT_CANDIDATE_CONFIRMABLE_STATUSES.has(candidate.status);
            const selected = selectedIds.has(candidate.id);
            const band = getConfidenceBand(candidate.confidenceScore);
            const busy = busyCandidateId === candidate.id;
            const effective = getEffectiveCandidateView(candidate);

            return (
              <SectionCard key={candidate.id}>
                <View style={styles.headerRow}>
                  <View style={styles.flexOne}>
                    <Text style={[styles.label, { color: theme.colors.text }]}>
                      {effective.description}
                    </Text>
                    <Text style={[styles.caption, { color: theme.colors.textMuted }]}>
                      {effective.occurredAt.slice(0, 10)} · {getSourceLabel(candidate.sourceType)} ·{" "}
                      {effective.kind}
                    </Text>
                  </View>
                  <MoneyText
                    paise={effective.amountPaise}
                    style={[styles.amount, TABULAR_NUMS_STYLE, { color: theme.colors.text }]}
                  />
                </View>

                <View style={styles.badgeRow}>
                  <StatusPill
                    label={getImportStatusLabel(candidate.status)}
                    tone={
                      candidate.status === "POSTED" || candidate.status === "MERGED"
                        ? "success"
                        : candidate.status === "POSSIBLE_DUPLICATE"
                          ? "warning"
                          : "neutral"
                    }
                  />
                  <StatusPill
                    label={`${candidate.confidenceScore}% (${band})`}
                    tone={band === "HIGH" ? "success" : "warning"}
                  />
                  {candidate.bankName ? (
                    <StatusPill label={candidate.bankName} tone="neutral" />
                  ) : null}
                  {candidate.cardProductName ? (
                    <StatusPill label={candidate.cardProductName} tone="gold" />
                  ) : null}
                  {candidate.userCorrected ? <StatusPill label="Edited" tone="gold" /> : null}
                  {candidate.pendingSyncAction ? (
                    <StatusPill label={`Queued (${candidate.pendingSyncAction})`} tone="warning" />
                  ) : null}
                  {candidate.sourceAccountLast4 && candidate.destinationAccountLast4 ? (
                    <Text style={[styles.caption, { color: theme.colors.textMuted }]}>
                      ••{candidate.sourceAccountLast4} → ••{candidate.destinationAccountLast4}
                    </Text>
                  ) : candidate.accountLast4 ? (
                    <Text style={[styles.caption, { color: theme.colors.textMuted }]}>
                      •••• {candidate.accountLast4}
                    </Text>
                  ) : null}
                </View>

                {candidate.reviewReason === "SOURCE_ACCOUNT_OWNERSHIP_UNKNOWN" ? (
                  <Text style={[styles.caption, { color: theme.colors.warning }]}>
                    Source account ••{candidate.sourceAccountLast4} ownership unknown — tap Edit &
                    Approve to choose Transfer or Income.
                  </Text>
                ) : null}

                {candidate.userCorrected ? (
                  <Text style={[styles.caption, { color: theme.colors.textMuted }]}>
                    Original parser:{" "}
                    {candidate.detectedEventType ?? candidate.detectedKind ?? "UNKNOWN"} ·{" "}
                    {candidate.occurredAt.slice(0, 10)}
                    {candidate.merchant ? ` · ${candidate.merchant}` : ""}
                  </Text>
                ) : null}

                {candidate.referenceNumber ? (
                  <Text style={[styles.caption, { color: theme.colors.textMuted }]}>
                    Ref: {candidate.referenceNumber}
                  </Text>
                ) : null}

                {candidate.status === "POSSIBLE_DUPLICATE" ? (
                  <Text style={[styles.caption, { color: theme.colors.danger }]}>
                    Possible duplicate detected. Mark duplicate to merge or edit/approve if
                    distinct.
                  </Text>
                ) : null}

                {confirmable && !candidate.pendingSyncAction ? (
                  <View style={styles.candidateActions}>
                    <Pressable
                      onPress={() => toggleSelected(candidate.id)}
                      style={[
                        styles.smallBtn,
                        {
                          borderColor: selected ? theme.colors.primary : theme.colors.border,
                          backgroundColor: selected ? theme.colors.primary : "transparent",
                        },
                      ]}
                    >
                      <Text
                        style={{
                          color: selected ? theme.colors.primaryText : theme.colors.text,
                          ...typography.caption,
                          fontWeight: "600",
                        }}
                      >
                        {selected ? "Selected" : "Select"}
                      </Text>
                    </Pressable>

                    <Pressable
                      disabled={busy || bulkBusy}
                      onPress={() => void handleConfirmCandidate(candidate)}
                      style={[
                        styles.smallBtn,
                        {
                          borderColor: theme.colors.primary,
                          backgroundColor: theme.colors.primary,
                        },
                      ]}
                    >
                      <Text
                        style={{
                          color: theme.colors.primaryText,
                          ...typography.caption,
                          fontWeight: "600",
                        }}
                      >
                        {busy ? "Posting…" : "Approve"}
                      </Text>
                    </Pressable>

                    <Pressable
                      disabled={busy || bulkBusy}
                      onPress={() => setEditingCandidate(candidate)}
                      style={[styles.smallBtn, { borderColor: theme.colors.accent }]}
                    >
                      <Text
                        style={{
                          color: theme.colors.accentText,
                          ...typography.caption,
                          fontWeight: "600",
                        }}
                      >
                        Edit & Approve
                      </Text>
                    </Pressable>

                    <Pressable
                      disabled={busy || bulkBusy}
                      onPress={() => setLinkingCandidate(candidate)}
                      style={[styles.smallBtn, { borderColor: theme.colors.border }]}
                    >
                      <Text
                        style={{
                          color: theme.colors.text,
                          ...typography.caption,
                          fontWeight: "600",
                        }}
                      >
                        Mark Duplicate
                      </Text>
                    </Pressable>

                    <Pressable
                      disabled={busy || bulkBusy}
                      onPress={() => void handleRejectCandidate(candidate.id)}
                      style={[styles.smallBtn, { borderColor: theme.colors.danger }]}
                    >
                      <Text
                        style={{
                          color: theme.colors.danger,
                          ...typography.caption,
                          fontWeight: "600",
                        }}
                      >
                        Ignore
                      </Text>
                    </Pressable>
                  </View>
                ) : null}
              </SectionCard>
            );
          })
        )
      ) : batches.length === 0 ? (
        <SectionCard>
          <EmptyState
            icon="fileText"
            title="No import batches yet"
            description="Your pasted SMS and CSV import batch history will appear here."
          />
        </SectionCard>
      ) : (
        batches.map((batch) => (
          <SectionCard
            key={batch.id}
            title={batch.fileName ?? `${getSourceLabel(batch.sourceType)} Batch`}
          >
            <View style={styles.badgeRow}>
              <StatusPill
                label={batch.status}
                tone={batch.status === "COMPLETED" ? "success" : "gold"}
              />
              <StatusPill label={getSourceLabel(batch.sourceType)} tone="neutral" />
              {batch.bankPreset ? <StatusPill label={batch.bankPreset} tone="neutral" /> : null}
            </View>
            <Text style={[styles.caption, { color: theme.colors.textMuted }]}>
              Total: {batch.totalRows} · Staged: {batch.stagedCount} · Duplicates:{" "}
              {batch.duplicateCount} · Failed: {batch.failedCount}
            </Text>
            <Text style={[styles.caption, { color: theme.colors.textMuted }]}>
              {batch.createdAt.slice(0, 19).replace("T", " ")} UTC
            </Text>
          </SectionCard>
        ))
      )}

      <PasteSmsModal
        visible={pasteVisible}
        initialText={sharedSmsText}
        initialSenderId={sharedSenderId}
        onClose={() => {
          setPasteVisible(false);
          setSharedSmsText("");
          setSharedSenderId("");
        }}
        onSubmitted={({ stagedCount, duplicateCount }) => {
          setFeedback(
            `Staged ${stagedCount} candidate(s) for review (${duplicateCount} duplicate(s) skipped/flagged).`,
          );
          void invalidateImportsAndFinance();
        }}
      />

      <CsvImportModal
        visible={csvVisible}
        onClose={() => setCsvVisible(false)}
        onCommitted={({ stagedCount, duplicateCount }) => {
          setFeedback(
            `CSV committed: ${stagedCount} staged for review, ${duplicateCount} duplicate(s) detected.`,
          );
          setActiveTab("queue");
          void invalidateImportsAndFinance();
        }}
      />

      <EditImportCandidateModal
        visible={editingCandidate !== null}
        candidate={editingCandidate}
        onClose={() => setEditingCandidate(null)}
        onSaved={(msg) => {
          setFeedback(msg);
          void invalidateImportsAndFinance();
        }}
      />

      <LinkDuplicateModal
        visible={linkingCandidate !== null}
        candidate={linkingCandidate}
        recentTransactions={recentTransactions}
        onClose={() => setLinkingCandidate(null)}
        onLinked={() => {
          setFeedback("Candidate linked and marked as MERGED.");
          void invalidateImportsAndFinance();
        }}
      />

      <CreateCreditCardModal
        visible={approvingDiscoveredCard !== null}
        discoveredCard={approvingDiscoveredCard}
        onClose={() => setApprovingDiscoveredCard(null)}
        onSaved={() => {
          setFeedback("Discovered card added and linked to matching pending imports.");
          void invalidateImportsAndFinance();
        }}
      />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxl },
  actionRow: { flexDirection: "row", gap: spacing.sm },
  flexOne: { flex: 1 },
  chipScroll: { flexGrow: 0 },
  chipRow: { flexDirection: "row", gap: spacing.sm, paddingVertical: 2 },
  chip: {
    borderWidth: 1,
    borderRadius: radii.pill,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    minHeight: 34,
    justifyContent: "center",
  },
  headerRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
    gap: spacing.sm,
  },
  badgeRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: spacing.xs },
  candidateActions: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: spacing.sm,
    marginTop: spacing.xs,
  },
  smallBtn: {
    borderWidth: 1,
    borderRadius: radii.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    minHeight: 36,
    justifyContent: "center",
  },
  label: { ...typography.label },
  amount: { ...typography.subheading },
  caption: { ...typography.caption },
  discoveredRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    paddingVertical: spacing.xs,
  },
  discoveredActions: {
    flexDirection: "row",
    gap: spacing.xs,
  },
});
