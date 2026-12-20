import { useCallback, useEffect, useRef, useState } from "react";
import { Modal, ScrollView, StyleSheet, Text, useColorScheme, View } from "react-native";
import { ApiClientError } from "../api/client";
import { ErrorBanner, FormField, PrimaryButton } from "../components/FormPrimitives";
import { MoneyText } from "../components/MoneyText";
import { SectionCard } from "../components/SectionCard";
import { getTheme, radii, spacing, typography } from "../theme/tokens";
import { generateMutationId } from "../utils/money-ui";
import { importsApi } from "./imports-api";
import {
  getConfidenceBand,
  parsePastedSmsForReview,
  type PastedSmsReviewOutcome,
} from "./ingestion-helpers";

interface PasteSmsModalProps {
  visible: boolean;
  initialText?: string;
  initialSenderId?: string;
  onClose: () => void;
  onSubmitted: (summary: { stagedCount: number; duplicateCount: number }) => void;
}

export function PasteSmsModal({
  visible,
  initialText = "",
  initialSenderId = "",
  onClose,
  onSubmitted,
}: PasteSmsModalProps) {
  const theme = getTheme(useColorScheme());
  const [alertText, setAlertText] = useState("");
  const [senderId, setSenderId] = useState("");
  const [outcome, setOutcome] = useState<PastedSmsReviewOutcome | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Reuse the same Idempotency-Key across retries of the same parsed candidate
  const idempotencyKeyRef = useRef<string | null>(null);

  const clearSensitiveState = useCallback(() => {
    setAlertText("");
    setSenderId("");
    setOutcome(null);
    setError(null);
    idempotencyKeyRef.current = null;
  }, []);

  useEffect(() => {
    if (visible) {
      setAlertText(initialText);
      setSenderId(initialSenderId);
      setOutcome(null);
      setError(null);
      idempotencyKeyRef.current = null;
      if (initialText.trim().length > 0) {
        const parsed = parsePastedSmsForReview({
          body: initialText,
          senderId: initialSenderId || null,
          sourceType: "SHARE_TEXT",
        });
        setOutcome(parsed);
      }
    } else {
      clearSensitiveState();
    }
  }, [visible, initialText, initialSenderId, clearSensitiveState]);

  const handleClose = () => {
    clearSensitiveState();
    onClose();
  };

  const handleParseLocal = () => {
    setError(null);
    idempotencyKeyRef.current = null;
    const result = parsePastedSmsForReview({
      body: alertText,
      senderId: senderId || null,
      sourceType: "SHARE_TEXT",
    });
    setOutcome(result);
  };

  const handleSubmitCandidate = async () => {
    if (!outcome || !outcome.accepted || submitting) {
      return;
    }

    setSubmitting(true);
    setError(null);
    const key = idempotencyKeyRef.current ?? generateMutationId();
    idempotencyKeyRef.current = key;

    try {
      const result = await importsApi.ingestSmsBatch(
        {
          candidates: [outcome.payload],
        },
        key,
      );
      clearSensitiveState();
      onSubmitted({
        stagedCount: result.batch.stagedCount,
        duplicateCount: result.batch.duplicateCount,
      });
      onClose();
    } catch (err) {
      setError(
        err instanceof ApiClientError
          ? err.message
          : "Unable to send parsed candidate. Check your connection and retry.",
      );
    } finally {
      setSubmitting(false);
    }
  };

  const confidenceBand = outcome?.accepted ? getConfidenceBand(outcome.confidenceScore) : null;

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={handleClose}>
      <ScrollView
        style={[styles.container, { backgroundColor: theme.colors.background }]}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
      >
        <Text style={[styles.title, { color: theme.colors.text }]}>Paste SMS / Alert Text</Text>
        <Text style={[styles.subtitle, { color: theme.colors.textMuted }]}>
          Parsed strictly on-device. Raw SMS text is never sent, logged, or stored on our servers.
        </Text>

        {error ? <ErrorBanner message={error} theme={theme} /> : null}

        <FormField
          label="Sender ID (optional)"
          placeholder="e.g. VM-HDFCBK"
          value={senderId}
          onChangeText={(value) => {
            setSenderId(value);
            setOutcome(null);
            idempotencyKeyRef.current = null;
          }}
          autoCapitalize="characters"
          theme={theme}
        />

        <FormField
          label="Transaction alert text"
          placeholder="Paste bank / UPI / credit card alert message here"
          value={alertText}
          onChangeText={(value) => {
            setAlertText(value);
            setOutcome(null);
            idempotencyKeyRef.current = null;
          }}
          multiline
          numberOfLines={4}
          theme={theme}
        />

        <PrimaryButton
          title="Parse Locally"
          onPress={handleParseLocal}
          disabled={alertText.trim().length === 0}
          theme={theme}
          variant="secondary"
        />

        {outcome && !outcome.accepted ? (
          <SectionCard title={outcome.title}>
            <Text style={[styles.bodyText, { color: theme.colors.danger }]}>{outcome.detail}</Text>
            <Text style={[styles.caption, { color: theme.colors.textMuted }]}>
              No transaction was sent to the server.
            </Text>
          </SectionCard>
        ) : null}

        {outcome && outcome.accepted ? (
          <SectionCard title="Parsed Candidate Preview">
            <View style={styles.row}>
              <Text style={[styles.label, { color: theme.colors.textMuted }]}>Amount</Text>
              <MoneyText
                paise={outcome.amountPaise}
                style={[styles.amount, { color: theme.colors.text }]}
              />
            </View>
            <View style={styles.row}>
              <Text style={[styles.label, { color: theme.colors.textMuted }]}>Event / Kind</Text>
              <Text style={[styles.value, { color: theme.colors.text }]}>
                {outcome.eventType} ({outcome.detectedKind})
              </Text>
            </View>
            <View style={styles.row}>
              <Text style={[styles.label, { color: theme.colors.textMuted }]}>Bank</Text>
              <Text style={[styles.value, { color: theme.colors.text }]}>
                {outcome.bankName}
                {outcome.cardProductName ? ` · ${outcome.cardProductName}` : ""}
              </Text>
            </View>
            <View style={styles.row}>
              <Text style={[styles.label, { color: theme.colors.textMuted }]}>Merchant</Text>
              <Text style={[styles.value, { color: theme.colors.text }]}>
                {outcome.merchant ?? "Not detected"}
              </Text>
            </View>
            <View style={styles.row}>
              <Text style={[styles.label, { color: theme.colors.textMuted }]}>Account Last 4</Text>
              <Text style={[styles.value, { color: theme.colors.text }]}>
                {outcome.accountLast4 ? `•••• ${outcome.accountLast4}` : "Not detected"}
              </Text>
            </View>
            <View style={styles.row}>
              <Text style={[styles.label, { color: theme.colors.textMuted }]}>Reference / UTR</Text>
              <Text style={[styles.value, { color: theme.colors.text }]}>
                {outcome.referenceNumber ?? "Not detected"}
              </Text>
            </View>
            <View style={styles.row}>
              <Text style={[styles.label, { color: theme.colors.textMuted }]}>Date</Text>
              <Text style={[styles.value, { color: theme.colors.text }]}>
                {outcome.occurredAt.slice(0, 10)}
              </Text>
            </View>
            <View style={styles.row}>
              <Text style={[styles.label, { color: theme.colors.textMuted }]}>Confidence</Text>
              <View
                style={[
                  styles.badge,
                  {
                    backgroundColor:
                      confidenceBand === "HIGH" ? theme.colors.successBg : theme.colors.dangerBg,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.badgeText,
                    {
                      color: confidenceBand === "HIGH" ? theme.colors.success : theme.colors.danger,
                    },
                  ]}
                >
                  {outcome.confidenceScore}% ({confidenceBand})
                </Text>
              </View>
            </View>

            {outcome.warnings.length > 0 ? (
              <View style={[styles.warningBox, { borderColor: theme.colors.border }]}>
                <Text style={[styles.label, { color: theme.colors.text }]}>Review Warnings</Text>
                {outcome.warnings.map((warning) => (
                  <Text key={warning} style={[styles.caption, { color: theme.colors.textMuted }]}>
                    • {warning}
                  </Text>
                ))}
              </View>
            ) : null}

            <PrimaryButton
              title="Add to Review Queue"
              onPress={() => void handleSubmitCandidate()}
              loading={submitting}
              theme={theme}
            />
          </SectionCard>
        ) : null}

        <PrimaryButton
          title="Close & Clear"
          onPress={handleClose}
          theme={theme}
          variant="secondary"
        />
      </ScrollView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxl },
  title: { ...typography.heading },
  subtitle: { ...typography.caption },
  bodyText: { ...typography.body },
  caption: { ...typography.caption },
  label: { ...typography.label },
  value: { ...typography.body },
  amount: { ...typography.subheading },
  row: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingVertical: spacing.xs,
    gap: spacing.md,
  },
  badge: {
    paddingHorizontal: spacing.sm,
    paddingVertical: 2,
    borderRadius: radii.pill,
  },
  badgeText: { ...typography.caption, fontWeight: "600" },
  warningBox: {
    borderWidth: 1,
    borderRadius: radii.md,
    padding: spacing.sm,
    gap: spacing.xs,
    marginTop: spacing.xs,
  },
});
