import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, Text, useColorScheme, View } from "react-native";
import { ApiClientError } from "../api/client";
import { financeApi, type AccountTypeDto, type BankAccountDto } from "../api/finance-api";
import { getSyncEngine } from "../db/runtime";
import { useAuthStore } from "../store/useAuthStore";
import { getTheme, radii, spacing, typography } from "../theme/tokens";
import { generateMutationId, parseNonNegativeInrInputToPaiseString } from "../utils/money-ui";
import { ErrorBanner, FormField, PrimaryButton } from "./FormPrimitives";

const ACCOUNT_TYPES: ReadonlyArray<{ key: AccountTypeDto; label: string }> = [
  { key: "SAVINGS", label: "Savings" },
  { key: "SALARY", label: "Salary" },
  { key: "CURRENT", label: "Current" },
  { key: "CASH", label: "Cash" },
  { key: "WALLET", label: "Wallet" },
];

interface CreateAccountModalProps {
  visible: boolean;
  onClose: () => void;
  onCreated?: (account: BankAccountDto) => void;
}

export function CreateAccountModal({ visible, onClose, onCreated }: CreateAccountModalProps) {
  const theme = getTheme(useColorScheme());
  const queryClient = useQueryClient();
  const userId = useAuthStore((s) => s.user?.id ?? "");

  const [accountType, setAccountType] = useState<AccountTypeDto>("SAVINGS");
  const [bankName, setBankName] = useState("");
  const [nickname, setNickname] = useState("");
  const [last4, setLast4] = useState("");
  const [openingBalanceInr, setOpeningBalanceInr] = useState("0");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const idempotencyKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (!visible) {
      setAccountType("SAVINGS");
      setBankName("");
      setNickname("");
      setLast4("");
      setOpeningBalanceInr("0");
      setError(null);
      idempotencyKeyRef.current = null;
    }
  }, [visible]);

  const handleSubmit = async () => {
    if (!userId || submitting) {
      return;
    }

    setError(null);
    const trimmedBank = bankName.trim();
    const trimmedNickname = nickname.trim();
    const trimmedLast4 = last4.trim();

    if (!trimmedBank) {
      setError("Bank or provider name is required (e.g. HDFC Bank or Cash).");
      return;
    }
    if (!trimmedNickname) {
      setError("Account nickname is required (e.g. Main Savings).");
      return;
    }
    if (trimmedLast4.length > 0 && !/^\d{4}$/.test(trimmedLast4)) {
      setError("Last 4 digits must be exactly 4 numbers.");
      return;
    }

    let openingBalancePaise: string;
    try {
      openingBalancePaise = parseNonNegativeInrInputToPaiseString(openingBalanceInr);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Invalid opening balance.");
      return;
    }

    setSubmitting(true);
    const key = idempotencyKeyRef.current ?? generateMutationId();
    idempotencyKeyRef.current = key;

    try {
      const created = await financeApi.createAccount(
        {
          accountType,
          bankName: trimmedBank,
          nickname: trimmedNickname,
          ...(trimmedLast4 ? { last4: trimmedLast4 } : {}),
          openingBalancePaise,
          includeInNetWorth: true,
        },
        key,
      );

      const engine = await getSyncEngine();
      await engine.entitiesRepo.upsertAccount(
        userId,
        created as unknown as Record<string, unknown>,
      );

      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["local", "accounts", userId] }),
        queryClient.invalidateQueries({ queryKey: ["dashboard", userId] }),
      ]);

      idempotencyKeyRef.current = null;
      onCreated?.(created);
      onClose();
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(
          err.isNetworkError || err.isTimeoutError
            ? "Creating an account requires an active network connection. Check your connection and retry."
            : err.message,
        );
      } else {
        setError("Could not create account. Please try again.");
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <ScrollView
        style={[styles.container, { backgroundColor: theme.colors.background }]}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
      >
        <Text style={[styles.title, { color: theme.colors.text }]}>Create Account</Text>
        <Text style={[styles.subtitle, { color: theme.colors.textMuted }]}>
          Add a bank account, cash wallet, or digital wallet to track balances and transactions.
        </Text>

        {error ? <ErrorBanner message={error} theme={theme} /> : null}

        <View style={styles.group}>
          <Text style={[styles.label, { color: theme.colors.text }]}>Account Type</Text>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            style={styles.chipRow}
            keyboardShouldPersistTaps="handled"
          >
            {ACCOUNT_TYPES.map((item) => {
              const active = accountType === item.key;
              return (
                <Pressable
                  key={item.key}
                  onPress={() => setAccountType(item.key)}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  style={[
                    styles.chip,
                    {
                      backgroundColor: active ? theme.colors.primary : theme.colors.card,
                      borderColor: active ? theme.colors.primary : theme.colors.border,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.chipText,
                      { color: active ? theme.colors.primaryText : theme.colors.text },
                    ]}
                  >
                    {item.label}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>
        </View>

        <FormField
          label="Bank / Provider Name"
          theme={theme}
          value={bankName}
          onChangeText={setBankName}
          placeholder="e.g. HDFC Bank, SBI, Cash"
          editable={!submitting}
        />

        <FormField
          label="Account Nickname"
          theme={theme}
          value={nickname}
          onChangeText={setNickname}
          placeholder="e.g. Primary Savings, Wallet"
          editable={!submitting}
        />

        <FormField
          label="Last 4 Digits (optional)"
          theme={theme}
          value={last4}
          onChangeText={setLast4}
          placeholder="e.g. 4321"
          keyboardType="number-pad"
          maxLength={4}
          editable={!submitting}
        />

        <FormField
          label="Opening Balance (INR)"
          theme={theme}
          value={openingBalanceInr}
          onChangeText={setOpeningBalanceInr}
          placeholder="0"
          keyboardType="decimal-pad"
          editable={!submitting}
        />

        <PrimaryButton
          title="Save Account"
          onPress={() => void handleSubmit()}
          loading={submitting}
          theme={theme}
        />
        <PrimaryButton
          title="Cancel"
          onPress={onClose}
          disabled={submitting}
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
  group: { gap: spacing.xs },
  label: { ...typography.label },
  chipRow: { flexGrow: 0 },
  chip: {
    borderWidth: 1,
    borderRadius: radii.pill,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    marginRight: spacing.sm,
  },
  chipText: { ...typography.caption },
});
