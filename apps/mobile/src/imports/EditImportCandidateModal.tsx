import {
  mapStorageKindToEditableEvent,
  validateImportCandidateEdit,
  type EditableImportEventType,
} from "@rupee-ledger/shared";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, Text, useColorScheme, View } from "react-native";
import { ApiClientError } from "../api/client";
import { ChipSelector, ErrorBanner, FormField, PrimaryButton } from "../components/FormPrimitives";
import { MoneyText } from "../components/MoneyText";
import { SectionCard, StatusPill } from "../components/SectionCard";
import { getSyncEngine, refreshOutboxBadge, runUserSync } from "../db/runtime";
import { useAuthStore } from "../store/useAuthStore";
import { getTheme, radii, spacing, typography } from "../theme/tokens";
import { generateMutationId } from "../utils/money-ui";
import { importsApi, type EditCandidatePayload, type ImportCandidateDto } from "./imports-api";
import {
  formatIstDateTimeParts,
  formatPaiseForInput,
  getEffectiveCandidateView,
  queueOfflineCandidateAction,
} from "./ingestion-helpers";

const EVENT_TYPES: ReadonlyArray<{ value: EditableImportEventType; label: string }> = [
  { value: "EXPENSE", label: "Bank Expense" },
  { value: "INCOME", label: "Income" },
  { value: "CREDIT_CARD_PURCHASE", label: "Card Spend" },
  { value: "TRANSFER", label: "Transfer" },
  { value: "CC_PAYMENT", label: "Card Repay" },
  { value: "REFUND", label: "Refund" },
  { value: "REVERSAL", label: "Reversal" },
];

interface EditImportCandidateModalProps {
  visible: boolean;
  candidate: ImportCandidateDto | null;
  onClose: () => void;
  onSaved: (message: string) => void;
}

export function EditImportCandidateModal({
  visible,
  candidate,
  onClose,
  onSaved,
}: EditImportCandidateModalProps) {
  const theme = getTheme(useColorScheme());
  const userId = useAuthStore((s) => s.user?.id ?? "");

  const [eventType, setEventType] = useState<EditableImportEventType>("EXPENSE");
  const [amountInr, setAmountInr] = useState("");
  const [dateYmd, setDateYmd] = useState("");
  const [timeHm, setTimeHm] = useState("09:00");
  const [description, setDescription] = useState("");
  const [merchant, setMerchant] = useState("");
  const [notes, setNotes] = useState("");
  const [bankAccountId, setBankAccountId] = useState<string | null>(null);
  const [toBankAccountId, setToBankAccountId] = useState<string | null>(null);
  const [creditCardId, setCreditCardId] = useState<string | null>(null);
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [originalTransactionId, setOriginalTransactionId] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const confirmKeyRef = useRef<string | null>(null);

  const accountsQuery = useQuery({
    queryKey: ["local", "accounts", userId],
    queryFn: async () => (await getSyncEngine()).entitiesRepo.listAccounts(userId),
    enabled: Boolean(userId) && visible,
  });

  const cardsQuery = useQuery({
    queryKey: ["local", "creditCards", userId],
    queryFn: async () => (await getSyncEngine()).entitiesRepo.listCreditCards(userId),
    enabled: Boolean(userId) && visible,
  });

  const categoriesQuery = useQuery({
    queryKey: ["local", "categories", userId],
    queryFn: async () => (await getSyncEngine()).entitiesRepo.listCategories(userId),
    enabled: Boolean(userId) && visible,
  });

  const txQuery = useQuery({
    queryKey: ["local", "transactions", userId],
    queryFn: async () => (await getSyncEngine()).entitiesRepo.listTransactions(userId, 25),
    enabled: Boolean(userId) && visible,
  });

  useEffect(() => {
    if (visible && candidate) {
      const effective = getEffectiveCandidateView(candidate);
      const dtParts = formatIstDateTimeParts(effective.occurredAt);
      const rawKind = effective.isUnclassified
        ? candidate.matchedCreditCardId
          ? "EXPENSE"
          : "INCOME"
        : String(effective.kind);
      setEventType(
        mapStorageKindToEditableEvent(
          rawKind,
          Boolean(candidate.matchedCreditCardId && !candidate.matchedBankAccountId),
        ),
      );
      setAmountInr(formatPaiseForInput(effective.amountPaise));
      setDateYmd(dtParts.dateYmd);
      setTimeHm(dtParts.timeHm);
      setDescription(effective.description);
      setMerchant(effective.merchant ?? "");
      setNotes(effective.notes ?? "");
      setBankAccountId(candidate.matchedBankAccountId);
      setToBankAccountId(candidate.toBankAccountId);
      setCreditCardId(candidate.matchedCreditCardId);
      setCategoryId(candidate.suggestedCategoryId);
      setOriginalTransactionId(candidate.originalTransactionId ?? candidate.suspectedDuplicateOfId);
      setFieldErrors({});
      setError(null);
      confirmKeyRef.current = null;
    }
  }, [visible, candidate]);

  const accounts = accountsQuery.data ?? [];
  const cards = cardsQuery.data ?? [];
  const categories = (categoriesQuery.data ?? []).filter((c) =>
    eventType === "INCOME" ? c.kind === "INCOME" : c.kind === "EXPENSE",
  );
  const recentTxs = txQuery.data ?? [];

  const handleEventTypeChange = (next: EditableImportEventType) => {
    setEventType(next);
    setFieldErrors({});
    setError(null);
    confirmKeyRef.current = null;

    if (next === "CREDIT_CARD_PURCHASE") {
      setBankAccountId(null);
      setToBankAccountId(null);
      setOriginalTransactionId(null);
    } else if (next === "EXPENSE" || next === "INCOME") {
      setCreditCardId(null);
      setToBankAccountId(null);
      setCategoryId(null);
      setOriginalTransactionId(null);
    } else if (next === "TRANSFER") {
      setCreditCardId(null);
      setCategoryId(null);
      setOriginalTransactionId(null);
    } else if (next === "CC_PAYMENT") {
      setToBankAccountId(null);
      setCategoryId(null);
      setOriginalTransactionId(null);
    }
  };

  const buildValidatedPayload = (): EditCandidatePayload | null => {
    const selectedCat = categories.find((c) => c.id === categoryId);
    const res = validateImportCandidateEdit({
      eventType,
      amountInput: amountInr,
      amountIsPaise: false,
      description,
      merchant: merchant || null,
      dateYmd,
      timeHm,
      bankAccountId,
      toBankAccountId,
      creditCardId,
      categoryId,
      categoryKind:
        selectedCat?.kind === "EXPENSE" || selectedCat?.kind === "INCOME" ? selectedCat.kind : null,
      originalTransactionId,
      notes: notes || null,
    });

    if (!res.valid) {
      setFieldErrors(res.errors);
      setError(res.message);
      return null;
    }

    setFieldErrors({});
    setError(null);
    return {
      eventType: res.normalized.eventType,
      detectedKind: res.normalized.ledgerKind,
      amountPaise: res.normalized.amountPaise,
      occurredAt: res.normalized.occurredAtIso,
      description: res.normalized.description,
      merchant: res.normalized.merchant,
      notes: res.normalized.notes,
      bankAccountId: res.normalized.bankAccountId,
      toBankAccountId: res.normalized.toBankAccountId,
      creditCardId: res.normalized.creditCardId,
      categoryId: res.normalized.categoryId,
      originalTransactionId: res.normalized.originalTransactionId,
    };
  };

  const handleAction = async (mode: "APPROVE" | "SAVE_EDIT") => {
    if (!candidate || !userId || submitting) {
      return;
    }
    const payload = buildValidatedPayload();
    if (!payload) {
      return;
    }

    setSubmitting(true);
    setError(null);
    const idempotencyKey = confirmKeyRef.current ?? generateMutationId();
    confirmKeyRef.current = idempotencyKey;

    try {
      if (mode === "APPROVE") {
        await importsApi.confirmCandidate(candidate.id, payload, idempotencyKey);
        confirmKeyRef.current = null;
        onSaved("Candidate edited and approved into ledger.");
      } else {
        await importsApi.editCandidate(candidate.id, payload);
        confirmKeyRef.current = null;
        onSaved("Edits saved. Candidate remains pending review.");
      }
      onClose();
    } catch (err) {
      if (err instanceof ApiClientError && (err.isNetworkError || err.isTimeoutError)) {
        const engine = await getSyncEngine();
        await queueOfflineCandidateAction({
          userId,
          candidateId: candidate.id,
          action: mode === "APPROVE" ? "CONFIRM" : "EDIT",
          mutationId: idempotencyKey,
          payload,
          entitiesRepo: engine.entitiesRepo,
          outbox: engine.outbox,
        });
        await refreshOutboxBadge(userId);
        void runUserSync(userId);
        onSaved(
          mode === "APPROVE"
            ? "Queued offline approval. Will post automatically on reconnect."
            : "Saved offline edit. Will sync to server on reconnect.",
        );
        onClose();
      } else {
        setError(
          err instanceof ApiClientError
            ? err.message
            : "Could not save candidate changes. Please check fields and retry.",
        );
      }
    } finally {
      setSubmitting(false);
    }
  };

  const needsBank =
    eventType === "EXPENSE" ||
    eventType === "INCOME" ||
    eventType === "TRANSFER" ||
    eventType === "CC_PAYMENT" ||
    eventType === "REFUND";
  const needsToBank = eventType === "TRANSFER";
  const needsCard =
    eventType === "CREDIT_CARD_PURCHASE" || eventType === "CC_PAYMENT" || eventType === "REFUND";
  const needsCategory =
    eventType === "EXPENSE" ||
    eventType === "INCOME" ||
    eventType === "CREDIT_CARD_PURCHASE" ||
    eventType === "REFUND";
  const needsOriginalTx = eventType === "REFUND" || eventType === "REVERSAL";

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <ScrollView
        style={[styles.container, { backgroundColor: theme.colors.background }]}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
      >
        <Text style={[styles.title, { color: theme.colors.text }]}>Review & Edit Candidate</Text>
        <Text style={[styles.caption, { color: theme.colors.textMuted }]}>
          Original parser output and deduplication fingerprint remain preserved when you edit.
        </Text>

        {candidate ? (
          <SectionCard title="Original Parser Snapshot">
            <View style={styles.snapshotRow}>
              <StatusPill
                label={candidate.detectedEventType ?? candidate.detectedKind ?? "UNKNOWN"}
                tone="gold"
              />
              <MoneyText
                paise={candidate.amountPaise}
                style={[styles.snapshotAmt, { color: theme.colors.text }]}
              />
            </View>
            <Text style={[styles.caption, { color: theme.colors.textMuted }]}>
              Merchant: {candidate.merchant ?? "None"} · Date: {candidate.occurredAt.slice(0, 10)}
              {candidate.bankName ? ` · Bank: ${candidate.bankName}` : ""}
              {candidate.cardProductName ? ` (${candidate.cardProductName})` : ""}
            </Text>
            <Text style={[styles.caption, { color: theme.colors.textMuted }]}>
              Ref: {candidate.referenceNumber ?? "None"} · Fingerprint:{" "}
              {candidate.dedupHash.slice(0, 12)}…
            </Text>
            {candidate.reviewReason === "SOURCE_ACCOUNT_OWNERSHIP_UNKNOWN" &&
            candidate.sourceAccountLast4 ? (
              <Text style={[styles.caption, { color: theme.colors.warning, marginTop: 4 }]}>
                Credited to ••{candidate.destinationAccountLast4 ?? candidate.accountLast4} from ••
                {candidate.sourceAccountLast4}. Pick Account Transfer if ••
                {candidate.sourceAccountLast4} is yours, or Income if external.
              </Text>
            ) : null}
            {candidate.isOpaqueMerchant && candidate.merchant ? (
              <Text style={[styles.caption, { color: theme.colors.textMuted, marginTop: 4 }]}>
                Opaque VPA detected ({candidate.merchant}). Selecting a category teaches RupeeLedger
                for future transactions.
              </Text>
            ) : null}
          </SectionCard>
        ) : null}

        {error ? <ErrorBanner message={error} theme={theme} /> : null}

        <SectionCard title="Transaction Type">
          <ChipSelector
            items={EVENT_TYPES}
            selected={eventType}
            onSelect={handleEventTypeChange}
            theme={theme}
          />
        </SectionCard>

        <SectionCard title="Amount, Date & Details">
          <FormField
            label="Amount (INR)"
            value={amountInr}
            onChangeText={setAmountInr}
            keyboardType="decimal-pad"
            placeholder="0.00"
            error={fieldErrors.amount}
            theme={theme}
          />
          <View style={styles.dateRow}>
            <View style={styles.flexOne}>
              <FormField
                label="Date (YYYY-MM-DD IST)"
                value={dateYmd}
                onChangeText={setDateYmd}
                placeholder="2026-12-20"
                error={fieldErrors.date}
                theme={theme}
              />
            </View>
            <View style={styles.timeCol}>
              <FormField
                label="Time (HH:mm)"
                value={timeHm}
                onChangeText={setTimeHm}
                placeholder="09:00"
                theme={theme}
              />
            </View>
          </View>
          <FormField
            label="Description"
            value={description}
            onChangeText={setDescription}
            placeholder="Transaction description"
            error={fieldErrors.description}
            theme={theme}
          />
          <FormField
            label="Merchant / Counterparty (optional)"
            value={merchant}
            onChangeText={setMerchant}
            placeholder="Normalized merchant name"
            theme={theme}
          />
          <FormField
            label="Notes (optional)"
            value={notes}
            onChangeText={setNotes}
            placeholder="Audit or review note"
            multiline
            theme={theme}
          />
        </SectionCard>

        {needsBank ? (
          <SectionCard
            title={
              eventType === "TRANSFER"
                ? "From Bank Account"
                : eventType === "CC_PAYMENT"
                  ? "Paying Bank Account"
                  : eventType === "REFUND"
                    ? "Refunded Bank Account (or choose Card below)"
                    : "Bank Account"
            }
          >
            {fieldErrors.bankAccountId ? (
              <Text style={[styles.errText, { color: theme.colors.danger }]}>
                {fieldErrors.bankAccountId}
              </Text>
            ) : null}
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.chipScroll}>
              {accounts.map((acc) => {
                const active = bankAccountId === acc.id;
                return (
                  <Pressable
                    key={acc.id}
                    onPress={() => {
                      setBankAccountId(active ? null : acc.id);
                      if (!active && eventType === "REFUND") {
                        setCreditCardId(null);
                      }
                    }}
                    style={[
                      styles.chip,
                      {
                        backgroundColor: active ? theme.colors.primary : theme.colors.background,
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
                      {acc.nickname} ({acc.bank_name})
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          </SectionCard>
        ) : null}

        {needsToBank ? (
          <SectionCard title="Destination Bank Account">
            {fieldErrors.toBankAccountId ? (
              <Text style={[styles.errText, { color: theme.colors.danger }]}>
                {fieldErrors.toBankAccountId}
              </Text>
            ) : null}
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.chipScroll}>
              {accounts.map((acc) => {
                const active = toBankAccountId === acc.id;
                return (
                  <Pressable
                    key={acc.id}
                    onPress={() => setToBankAccountId(active ? null : acc.id)}
                    style={[
                      styles.chip,
                      {
                        backgroundColor: active ? theme.colors.primary : theme.colors.background,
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
                      {acc.nickname}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          </SectionCard>
        ) : null}

        {needsCard ? (
          <SectionCard
            title={
              eventType === "CC_PAYMENT"
                ? "Destination Credit Card"
                : eventType === "REFUND"
                  ? "Refunded Credit Card (or choose Bank above)"
                  : "Credit Card"
            }
          >
            {fieldErrors.creditCardId ? (
              <Text style={[styles.errText, { color: theme.colors.danger }]}>
                {fieldErrors.creditCardId}
              </Text>
            ) : null}
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.chipScroll}>
              {cards.map((card) => {
                const active = creditCardId === card.id;
                return (
                  <Pressable
                    key={card.id}
                    onPress={() => {
                      setCreditCardId(active ? null : card.id);
                      if (!active && eventType === "REFUND") {
                        setBankAccountId(null);
                      }
                    }}
                    style={[
                      styles.chip,
                      {
                        backgroundColor: active ? theme.colors.primary : theme.colors.background,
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
                      {card.card_name} ••{card.last4}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          </SectionCard>
        ) : null}

        {needsCategory ? (
          <SectionCard title="Category">
            {fieldErrors.categoryId ? (
              <Text style={[styles.errText, { color: theme.colors.danger }]}>
                {fieldErrors.categoryId}
              </Text>
            ) : null}
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.chipScroll}>
              {categories.map((cat) => {
                const active = categoryId === cat.id;
                return (
                  <Pressable
                    key={cat.id}
                    onPress={() => setCategoryId(active ? null : cat.id)}
                    style={[
                      styles.chip,
                      {
                        backgroundColor: active ? theme.colors.primary : theme.colors.background,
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
                      {cat.name}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          </SectionCard>
        ) : null}

        {needsOriginalTx ? (
          <SectionCard
            title={
              eventType === "REVERSAL"
                ? "Original Transaction to Reverse *"
                : "Original Expense Transaction (optional)"
            }
          >
            {fieldErrors.originalTransactionId ? (
              <Text style={[styles.errText, { color: theme.colors.danger }]}>
                {fieldErrors.originalTransactionId}
              </Text>
            ) : null}
            <FormField
              label="Original Entry UUID"
              value={originalTransactionId ?? ""}
              onChangeText={(v) => setOriginalTransactionId(v.trim() || null)}
              placeholder="Select below or paste UUID"
              theme={theme}
            />
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.chipScroll}>
              {recentTxs.slice(0, 10).map((tx) => {
                const active = originalTransactionId === tx.id;
                return (
                  <Pressable
                    key={tx.id}
                    onPress={() => setOriginalTransactionId(active ? null : tx.id)}
                    style={[
                      styles.chip,
                      {
                        backgroundColor: active ? theme.colors.primary : theme.colors.background,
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
                      {tx.description.slice(0, 20)} ({tx.posted_date_ist})
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          </SectionCard>
        ) : null}

        <View style={styles.footerBtns}>
          <PrimaryButton
            title="Edit & Approve"
            icon="check"
            onPress={() => void handleAction("APPROVE")}
            loading={submitting}
            theme={theme}
          />
          <PrimaryButton
            title="Save Edit (Keep Pending)"
            onPress={() => void handleAction("SAVE_EDIT")}
            disabled={submitting}
            theme={theme}
            variant="secondary"
          />
          <PrimaryButton
            title="Cancel"
            onPress={onClose}
            disabled={submitting}
            theme={theme}
            variant="secondary"
          />
        </View>
      </ScrollView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { padding: spacing.lg, gap: spacing.sm, paddingBottom: spacing.xxl },
  title: { ...typography.heading },
  caption: { ...typography.caption },
  errText: { ...typography.caption, marginBottom: spacing.xs },
  snapshotRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  snapshotAmt: { ...typography.subheading },
  dateRow: { flexDirection: "row", gap: spacing.sm },
  flexOne: { flex: 1 },
  timeCol: { width: 112 },
  chipScroll: { flexGrow: 0 },
  chip: {
    borderWidth: 1,
    borderRadius: radii.pill,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    marginRight: spacing.sm,
    minHeight: 36,
    justifyContent: "center",
  },
  footerBtns: { gap: spacing.sm, marginTop: spacing.sm },
});
