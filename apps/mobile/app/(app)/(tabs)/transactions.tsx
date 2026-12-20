import { useQuery } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { useState } from "react";
import { RefreshControl, ScrollView, StyleSheet, Text, useColorScheme, View } from "react-native";
import { AnimatedEntrance } from "../../../src/components/AnimatedEntrance";
import { AppIcon, type AppIconName } from "../../../src/components/AppIcon";
import { EmptyState } from "../../../src/components/EmptyState";
import { ChipSelector, PrimaryButton } from "../../../src/components/FormPrimitives";
import { MoneyText } from "../../../src/components/MoneyText";
import { SectionCard } from "../../../src/components/SectionCard";
import { SkeletonCard } from "../../../src/components/SkeletonLoader";
import { StatusBanner } from "../../../src/components/StatusBanner";
import { getSyncEngine, runUserSync } from "../../../src/db/runtime";
import { useAuthStore } from "../../../src/store/useAuthStore";
import { useUiStore } from "../../../src/store/useUiStore";
import {
  getTheme,
  radii,
  spacing,
  TABULAR_NUMS_STYLE,
  typography,
} from "../../../src/theme/tokens";

const FILTER_ITEMS = [
  { value: "ALL", label: "All" },
  { value: "EXPENSE", label: "Expense" },
  { value: "INCOME", label: "Income" },
  { value: "TRANSFER", label: "Transfer" },
  { value: "CC_PAYMENT", label: "Card Pay" },
  { value: "REFUND", label: "Refund" },
] as const;

type TxFilter = (typeof FILTER_ITEMS)[number]["value"];

interface TxLineDto {
  direction: "DEBIT" | "CREDIT";
  amountPaise: string;
}

function derivePrimaryAmount(linesJson: string): string {
  try {
    const lines = JSON.parse(linesJson) as TxLineDto[];
    return lines[0]?.amountPaise ?? "0";
  } catch {
    return "0";
  }
}

export default function TransactionsScreen() {
  const theme = getTheme(useColorScheme());
  const router = useRouter();
  const userId = useAuthStore((s) => s.user?.id ?? "");
  const isSyncing = useUiStore((s) => s.isSyncing);
  const [filter, setFilter] = useState<TxFilter>("ALL");

  const txQuery = useQuery({
    queryKey: ["local", "transactions", userId],
    queryFn: async () => (await getSyncEngine()).entitiesRepo.listTransactions(userId, 200),
    enabled: Boolean(userId),
  });

  const handleRefresh = async () => {
    if (!userId) return;
    await runUserSync(userId);
    await txQuery.refetch();
  };

  const rows = (txQuery.data ?? []).filter((t) => filter === "ALL" || t.kind === filter);

  return (
    <ScrollView
      style={[styles.container, { backgroundColor: theme.colors.background }]}
      contentContainerStyle={styles.content}
      refreshControl={
        <RefreshControl refreshing={isSyncing} onRefresh={() => void handleRefresh()} />
      }
    >
      <StatusBanner />

      <PrimaryButton
        title="Record Transaction"
        icon="plus"
        onPress={() => router.push("/(app)/add-transaction")}
        theme={theme}
      />

      <ChipSelector items={FILTER_ITEMS} selected={filter} onSelect={setFilter} theme={theme} />

      <AnimatedEntrance>
        {txQuery.isLoading ? (
          <SkeletonCard rows={5} />
        ) : (
          <SectionCard title={`Ledger Activity (${rows.length})`} noPaddingBottom={rows.length > 0}>
            {rows.length === 0 ? (
              <EmptyState
                icon="transactions"
                title={
                  filter === "ALL" ? "No transactions yet" : `No ${filter.toLowerCase()} entries`
                }
                description="Tap Record Transaction above or pull down to sync entries from your ledger."
              />
            ) : (
              rows.map((tx, idx) => {
                const isCredit = tx.kind === "INCOME" || tx.kind === "REFUND";
                const iconName: AppIconName =
                  tx.kind === "TRANSFER"
                    ? "arrowLeftRight"
                    : tx.kind === "CC_PAYMENT"
                      ? "creditCard"
                      : isCredit
                        ? "arrowDownLeft"
                        : "arrowUpRight";

                return (
                  <View
                    key={tx.id}
                    style={[
                      styles.txRow,
                      idx < rows.length - 1
                        ? {
                            borderBottomWidth: StyleSheet.hairlineWidth,
                            borderBottomColor: theme.colors.border,
                          }
                        : null,
                    ]}
                  >
                    <View
                      style={[
                        styles.iconBox,
                        {
                          backgroundColor: isCredit
                            ? theme.colors.successBg
                            : theme.colors.cardElevated,
                        },
                      ]}
                    >
                      <AppIcon
                        name={iconName}
                        size={18}
                        color={isCredit ? theme.colors.success : theme.colors.textMuted}
                      />
                    </View>
                    <View style={styles.txInfo}>
                      <Text
                        style={[styles.txTitle, { color: theme.colors.text }]}
                        numberOfLines={1}
                      >
                        {tx.description}
                      </Text>
                      <Text style={[styles.txMeta, { color: theme.colors.textMuted }]}>
                        {tx.kind} · {tx.posted_date_ist}
                      </Text>
                    </View>
                    <MoneyText
                      paise={derivePrimaryAmount(tx.lines_json)}
                      style={[
                        styles.txAmount,
                        TABULAR_NUMS_STYLE,
                        { color: isCredit ? theme.colors.success : theme.colors.text },
                      ]}
                    />
                  </View>
                );
              })
            )}
          </SectionCard>
        )}
      </AnimatedEntrance>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxl },
  txRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: spacing.md,
    gap: spacing.md,
  },
  iconBox: {
    width: 40,
    height: 40,
    borderRadius: radii.md,
    alignItems: "center",
    justifyContent: "center",
  },
  txInfo: { flex: 1, gap: 2 },
  txTitle: { ...typography.body, fontWeight: "500" },
  txMeta: { ...typography.caption },
  txAmount: { ...typography.subheading },
});
