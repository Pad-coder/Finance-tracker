import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { useEffect, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useColorScheme,
  View,
} from "react-native";
import { CreateAccountModal } from "../../src/components/CreateAccountModal";
import { EmptyState } from "../../src/components/EmptyState";
import {
  ChipSelector,
  ErrorBanner,
  FormField,
  PrimaryButton,
} from "../../src/components/FormPrimitives";
import { SectionCard } from "../../src/components/SectionCard";
import { getSyncEngine, refreshOutboxBadge, runUserSync } from "../../src/db/runtime";
import { useAuthStore } from "../../src/store/useAuthStore";
import { useUiStore } from "../../src/store/useUiStore";
import { getTheme, radii, spacing, TABULAR_NUMS_STYLE, typography } from "../../src/theme/tokens";
import {
  buildOutboxMutationFromQuickAdd,
  generateMutationId,
  type QuickAddKind,
} from "../../src/utils/money-ui";

const KINDS: ReadonlyArray<{ value: QuickAddKind; label: string }> = [
  { value: "EXPENSE", label: "Expense" },
  { value: "INCOME", label: "Income" },
  { value: "TRANSFER", label: "Transfer" },
  { value: "CC_PURCHASE", label: "Card Spend" },
  { value: "CC_PAYMENT", label: "Card Pay" },
];

export default function AddTransactionScreen() {
  const theme = getTheme(useColorScheme());
  const router = useRouter();
  const queryClient = useQueryClient();
  const userId = useAuthStore((s) => s.user?.id ?? "");
  const isSyncing = useUiStore((s) => s.isSyncing);

  const [kind, setKind] = useState<QuickAddKind>("EXPENSE");
  const [amountInr, setAmountInr] = useState("");
  const [description, setDescription] = useState("");
  const [accountId, setAccountId] = useState<string>("");
  const [toAccountId, setToAccountId] = useState<string>("");
  const [creditCardId, setCreditCardId] = useState<string>("");
  const [categoryId, setCategoryId] = useState<string>("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [createAccountOpen, setCreateAccountOpen] = useState(false);

  const accountsQuery = useQuery({
    queryKey: ["local", "accounts", userId],
    queryFn: async () => (await getSyncEngine()).entitiesRepo.listAccounts(userId),
    enabled: Boolean(userId),
  });
  const cardsQuery = useQuery({
    queryKey: ["local", "creditCards", userId],
    queryFn: async () => (await getSyncEngine()).entitiesRepo.listCreditCards(userId),
    enabled: Boolean(userId),
  });
  const categoriesQuery = useQuery({
    queryKey: ["local", "categories", userId],
    queryFn: async () => (await getSyncEngine()).entitiesRepo.listCategories(userId),
    enabled: Boolean(userId),
  });

  useEffect(() => {
    if (userId) {
      void runUserSync(userId);
    }
  }, [userId]);

  const accounts = accountsQuery.data ?? [];
  const cards = cardsQuery.data ?? [];
  const matchingCategories = (categoriesQuery.data ?? []).filter((c) =>
    kind === "INCOME" ? c.kind === "INCOME" : c.kind === "EXPENSE",
  );

  const selectedAccount = accounts.some((a) => a.id === accountId) ? accountId : "";
  const selectedToAccount = accounts.some((a) => a.id === toAccountId) ? toAccountId : "";
  const selectedCard = cards.some((c) => c.id === creditCardId) ? creditCardId : "";
  const selectedCategory = matchingCategories.some((c) => c.id === categoryId) ? categoryId : "";

  const handleManualSync = async () => {
    if (!userId) return;
    setError(null);
    await runUserSync(userId);
    await Promise.all([accountsQuery.refetch(), cardsQuery.refetch(), categoriesQuery.refetch()]);
  };

  const handleSave = async () => {
    if (!userId || saving) return;
    setError(null);
    setSaving(true);

    try {
      const built = buildOutboxMutationFromQuickAdd({
        kind,
        amountInr,
        description: description || `${kind} entry`,
        accountId: selectedAccount || undefined,
        toAccountId: selectedToAccount || undefined,
        creditCardId: selectedCard || undefined,
        categoryId: selectedCategory || undefined,
      });

      const engine = await getSyncEngine();
      // Durable offline-first enqueue: never drops transactions when offline
      await engine.outbox.enqueue({
        clientMutationId: generateMutationId(),
        userId,
        mutationType: built.mutationType,
        entityType: built.entityType,
        httpMethod: built.httpMethod,
        endpoint: built.endpoint,
        payload: built.payload,
      });
      await refreshOutboxBadge(userId);
      void runUserSync(userId);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["local", "transactions", userId] }),
        queryClient.invalidateQueries({ queryKey: ["local", "accounts", userId] }),
        queryClient.invalidateQueries({ queryKey: ["dashboard", userId] }),
      ]);
      router.back();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save transaction.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <ScrollView
      style={[styles.container, { backgroundColor: theme.colors.background }]}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
    >
      {error ? <ErrorBanner message={error} theme={theme} /> : null}

      <ChipSelector
        items={KINDS}
        selected={kind}
        onSelect={(next) => {
          setKind(next);
          setCategoryId("");
          setError(null);
        }}
        theme={theme}
      />

      <SectionCard>
        <FormField
          label="Amount (INR)"
          theme={theme}
          value={amountInr}
          onChangeText={setAmountInr}
          placeholder="0.00"
          keyboardType="decimal-pad"
          style={[styles.amountInput, TABULAR_NUMS_STYLE]}
        />

        <FormField
          label="Description"
          theme={theme}
          value={description}
          onChangeText={setDescription}
          placeholder="Merchant, note, or purpose"
        />
      </SectionCard>

      {kind !== "CC_PURCHASE" ? (
        <SectionCard
          title={kind === "TRANSFER" ? "From Account" : "Account"}
          actionLabel={accounts.length > 0 ? "+ New" : undefined}
          onActionPress={accounts.length > 0 ? () => setCreateAccountOpen(true) : undefined}
        >
          {accountsQuery.isLoading ? (
            <View style={styles.loadingRow}>
              <ActivityIndicator size="small" color={theme.colors.primary} />
              <Text style={[styles.caption, { color: theme.colors.textMuted }]}>
                Loading accounts…
              </Text>
            </View>
          ) : accounts.length === 0 ? (
            <EmptyState
              icon="landmark"
              title="No accounts available"
              description="Create a bank account, cash wallet, or digital wallet before saving this entry."
              actions={
                <View style={styles.emptyActions}>
                  <View style={styles.flexOne}>
                    <PrimaryButton
                      title="Create Account"
                      icon="plus"
                      onPress={() => setCreateAccountOpen(true)}
                      theme={theme}
                      compact
                    />
                  </View>
                  <View style={styles.flexOne}>
                    <PrimaryButton
                      title={isSyncing ? "Syncing…" : "Sync"}
                      icon="refresh"
                      onPress={() => void handleManualSync()}
                      loading={isSyncing}
                      theme={theme}
                      variant="secondary"
                      compact
                    />
                  </View>
                </View>
              }
            />
          ) : (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              style={styles.chipRow}
              keyboardShouldPersistTaps="handled"
            >
              {accounts.map((acc) => {
                const active = selectedAccount === acc.id;
                return (
                  <Pressable
                    key={acc.id}
                    onPress={() => {
                      setAccountId(acc.id);
                      setError(null);
                    }}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                    style={[
                      styles.chip,
                      {
                        backgroundColor: active ? theme.colors.primary : theme.colors.background,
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
                      {acc.nickname} ({acc.bank_name})
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          )}
        </SectionCard>
      ) : null}

      {kind === "TRANSFER" ? (
        <SectionCard title="To Account">
          {accounts.length < 2 ? (
            <Text style={[styles.caption, { color: theme.colors.textMuted }]}>
              Transfers require at least 2 accounts.
            </Text>
          ) : (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              style={styles.chipRow}
              keyboardShouldPersistTaps="handled"
            >
              {accounts.map((acc) => {
                const active = selectedToAccount === acc.id;
                return (
                  <Pressable
                    key={acc.id}
                    onPress={() => {
                      setToAccountId(acc.id);
                      setError(null);
                    }}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                    style={[
                      styles.chip,
                      {
                        backgroundColor: active ? theme.colors.primary : theme.colors.background,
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
                      {acc.nickname}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          )}
        </SectionCard>
      ) : null}

      {kind === "CC_PURCHASE" || kind === "CC_PAYMENT" ? (
        <SectionCard title="Credit Card">
          {cardsQuery.isLoading ? (
            <Text style={[styles.caption, { color: theme.colors.textMuted }]}>
              Loading credit cards…
            </Text>
          ) : cards.length === 0 ? (
            <Text style={[styles.caption, { color: theme.colors.textMuted }]}>
              No credit cards synced yet. Pull down on the Accounts tab to refresh.
            </Text>
          ) : (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              style={styles.chipRow}
              keyboardShouldPersistTaps="handled"
            >
              {cards.map((card) => {
                const active = selectedCard === card.id;
                return (
                  <Pressable
                    key={card.id}
                    onPress={() => {
                      setCreditCardId(card.id);
                      setError(null);
                    }}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                    style={[
                      styles.chip,
                      {
                        backgroundColor: active ? theme.colors.primary : theme.colors.background,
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
                      {card.card_name} ••{card.last4}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          )}
        </SectionCard>
      ) : null}

      {kind === "EXPENSE" || kind === "INCOME" || kind === "CC_PURCHASE" ? (
        <SectionCard title="Category">
          {categoriesQuery.isLoading ? (
            <View style={styles.loadingRow}>
              <ActivityIndicator size="small" color={theme.colors.primary} />
              <Text style={[styles.caption, { color: theme.colors.textMuted }]}>
                Loading categories…
              </Text>
            </View>
          ) : matchingCategories.length === 0 ? (
            <Text style={[styles.caption, { color: theme.colors.textMuted }]}>
              No {kind === "INCOME" ? "income" : "expense"} categories synced yet. Tap Sync to
              refresh.
            </Text>
          ) : (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              style={styles.chipRow}
              keyboardShouldPersistTaps="handled"
            >
              {matchingCategories.map((cat) => {
                const active = selectedCategory === cat.id;
                return (
                  <Pressable
                    key={cat.id}
                    onPress={() => {
                      setCategoryId(cat.id);
                      setError(null);
                    }}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                    style={[
                      styles.chip,
                      {
                        backgroundColor: active ? theme.colors.primary : theme.colors.background,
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
                      {cat.name}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          )}
        </SectionCard>
      ) : null}

      <PrimaryButton
        title="Save Transaction"
        icon="check"
        onPress={() => void handleSave()}
        loading={saving}
        theme={theme}
      />
      <Text style={[styles.note, { color: theme.colors.textMuted }]}>
        Queued durably in SQLite and synchronized automatically with Idempotency-Key.
      </Text>

      <CreateAccountModal
        visible={createAccountOpen}
        onClose={() => setCreateAccountOpen(false)}
        onCreated={(created) => {
          setAccountId(created.id);
          setError(null);
        }}
      />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxl },
  amountInput: {
    ...typography.title,
    minHeight: 56,
  },
  chipRow: { flexGrow: 0 },
  loadingRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    paddingVertical: spacing.xs,
  },
  emptyActions: { flexDirection: "row", gap: spacing.sm },
  flexOne: { flex: 1 },
  caption: { ...typography.caption },
  chip: {
    borderWidth: 1,
    borderRadius: radii.pill,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    marginRight: spacing.sm,
    minHeight: 38,
    justifyContent: "center",
  },
  chipText: { ...typography.label },
  note: { ...typography.caption, textAlign: "center" },
});
