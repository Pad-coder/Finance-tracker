import { useEffect, useState } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, Text, useColorScheme, View } from "react-native";
import { ApiClientError } from "../api/client";
import { ErrorBanner, FormField, PrimaryButton } from "../components/FormPrimitives";
import { MoneyText } from "../components/MoneyText";
import { SectionCard } from "../components/SectionCard";
import { getTheme, radii, spacing, typography } from "../theme/tokens";
import { importsApi, type ImportCandidateDto } from "./imports-api";

export interface ExistingTransactionOption {
  id: string;
  description: string;
  amountPaise: string;
  occurredAt: string;
}

interface LinkDuplicateModalProps {
  visible: boolean;
  candidate: ImportCandidateDto | null;
  recentTransactions: ExistingTransactionOption[];
  onClose: () => void;
  onLinked: (candidateId: string) => void;
}

export function LinkDuplicateModal({
  visible,
  candidate,
  recentTransactions,
  onClose,
  onLinked,
}: LinkDuplicateModalProps) {
  const theme = getTheme(useColorScheme());
  const [entryId, setEntryId] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (visible && candidate) {
      setEntryId(candidate.suspectedDuplicateOfId ?? "");
      setError(null);
    } else {
      setEntryId("");
      setError(null);
    }
  }, [visible, candidate]);

  const handleLink = async () => {
    if (!candidate || submitting) {
      return;
    }
    const trimmed = entryId.trim();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(trimmed)) {
      setError("Select an existing transaction or enter a valid UUID.");
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      await importsApi.linkCandidate(candidate.id, trimmed);
      onLinked(candidate.id);
      onClose();
    } catch (err) {
      setError(
        err instanceof ApiClientError
          ? err.message
          : "Unable to link duplicate. Check your connection and try again.",
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <ScrollView
        style={[styles.container, { backgroundColor: theme.colors.background }]}
        contentContainerStyle={styles.content}
      >
        <Text style={[styles.title, { color: theme.colors.text }]}>Link Duplicate Transaction</Text>
        <Text style={[styles.subtitle, { color: theme.colors.textMuted }]}>
          Marks this candidate as MERGED with an existing ledger transaction. No second transaction
          will be posted.
        </Text>

        {error ? <ErrorBanner message={error} theme={theme} /> : null}

        {candidate ? (
          <SectionCard title="Imported Candidate">
            <View style={styles.row}>
              <Text style={[styles.label, { color: theme.colors.text }]}>
                {candidate.merchant ?? candidate.referenceNumber ?? "Imported transaction"}
              </Text>
              <MoneyText
                paise={candidate.amountPaise}
                style={[styles.label, { color: theme.colors.text }]}
              />
            </View>
            <Text style={[styles.caption, { color: theme.colors.textMuted }]}>
              {candidate.occurredAt.slice(0, 10)} · {candidate.detectedKind}
            </Text>
          </SectionCard>
        ) : null}

        <FormField
          label="Existing Transaction ID (UUID)"
          placeholder="Paste UUID or tap a recent transaction below"
          value={entryId}
          onChangeText={setEntryId}
          autoCapitalize="none"
          theme={theme}
        />

        {recentTransactions.length > 0 ? (
          <SectionCard title="Recent Transactions">
            {recentTransactions.slice(0, 15).map((tx) => {
              const selected = entryId === tx.id;
              return (
                <Pressable
                  key={tx.id}
                  onPress={() => setEntryId(tx.id)}
                  style={[
                    styles.txOption,
                    {
                      borderColor: selected ? theme.colors.primary : theme.colors.border,
                      backgroundColor: selected ? theme.colors.successBg : "transparent",
                    },
                  ]}
                >
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.label, { color: theme.colors.text }]} numberOfLines={1}>
                      {tx.description}
                    </Text>
                    <Text style={[styles.caption, { color: theme.colors.textMuted }]}>
                      {tx.occurredAt.slice(0, 10)}
                    </Text>
                  </View>
                  <MoneyText
                    paise={tx.amountPaise}
                    style={[styles.caption, { color: theme.colors.text }]}
                  />
                </Pressable>
              );
            })}
          </SectionCard>
        ) : null}

        <PrimaryButton
          title="Link & Mark Merged"
          onPress={() => void handleLink()}
          loading={submitting}
          theme={theme}
        />
        <PrimaryButton title="Cancel" onPress={onClose} theme={theme} variant="secondary" />
      </ScrollView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxl },
  title: { ...typography.heading },
  subtitle: { ...typography.caption },
  label: { ...typography.label },
  caption: { ...typography.caption },
  row: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    gap: spacing.sm,
  },
  txOption: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    borderWidth: 1,
    borderRadius: radii.md,
    padding: spacing.sm,
    gap: spacing.sm,
  },
});
