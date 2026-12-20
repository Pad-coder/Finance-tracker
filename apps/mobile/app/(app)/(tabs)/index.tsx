import { useQuery } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { useEffect } from "react";
import {
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  useColorScheme,
  View,
} from "react-native";
import { financeApi } from "../../../src/api/finance-api";
import { AnimatedEntrance } from "../../../src/components/AnimatedEntrance";
import { AppIcon, type AppIconName } from "../../../src/components/AppIcon";
import { BarChart } from "../../../src/components/BarChart";
import { EmptyState } from "../../../src/components/EmptyState";
import { MoneyText } from "../../../src/components/MoneyText";
import { MetricRow, SectionCard, StatusPill } from "../../../src/components/SectionCard";
import { SkeletonCard } from "../../../src/components/SkeletonLoader";
import { StatusBanner } from "../../../src/components/StatusBanner";
import { getSyncEngine, runUserSync } from "../../../src/db/runtime";
import { useAuthStore } from "../../../src/store/useAuthStore";
import { useUiStore } from "../../../src/store/useUiStore";
import {
  getTheme,
  palette,
  radii,
  spacing,
  TABULAR_NUMS_STYLE,
  typography,
} from "../../../src/theme/tokens";

interface TxLineDto {
  amountPaise: string;
}

function deriveTxAmount(linesJson: string): string {
  try {
    const lines = JSON.parse(linesJson) as TxLineDto[];
    return lines[0]?.amountPaise ?? "0";
  } catch {
    return "0";
  }
}

export default function DashboardScreen() {
  const theme = getTheme(useColorScheme());
  const router = useRouter();
  const user = useAuthStore((s) => s.user);
  const selectedMonthKey = useUiStore((s) => s.selectedMonthKey);
  const privacyMask = useUiStore((s) => s.privacyMaskEnabled);
  const togglePrivacyMask = useUiStore((s) => s.togglePrivacyMask);
  const isSyncing = useUiStore((s) => s.isSyncing);

  const userId = user?.id ?? "";

  useEffect(() => {
    if (userId) {
      void runUserSync(userId);
    }
  }, [userId]);

  const dashboardQuery = useQuery({
    queryKey: ["dashboard", userId, selectedMonthKey],
    queryFn: () => financeApi.getDashboard(selectedMonthKey),
    enabled: Boolean(userId),
  });

  const localAccountsQuery = useQuery({
    queryKey: ["local", "accounts", userId],
    queryFn: async () => (await getSyncEngine()).entitiesRepo.listAccounts(userId),
    enabled: Boolean(userId),
  });

  const localCardsQuery = useQuery({
    queryKey: ["local", "creditCards", userId],
    queryFn: async () => (await getSyncEngine()).entitiesRepo.listCreditCards(userId),
    enabled: Boolean(userId),
  });

  const localTransactionsQuery = useQuery({
    queryKey: ["local", "transactions", userId],
    queryFn: async () => (await getSyncEngine()).entitiesRepo.listTransactions(userId, 5),
    enabled: Boolean(userId),
  });

  const localRemindersQuery = useQuery({
    queryKey: ["local", "reminders", userId],
    queryFn: async () => (await getSyncEngine()).entitiesRepo.listReminders(userId),
    enabled: Boolean(userId),
  });

  const handleRefresh = async () => {
    if (!userId) return;
    await runUserSync(userId);
    await Promise.all([
      dashboardQuery.refetch(),
      localAccountsQuery.refetch(),
      localCardsQuery.refetch(),
      localTransactionsQuery.refetch(),
      localRemindersQuery.refetch(),
    ]);
  };

  const cachedBankSum = (localAccountsQuery.data ?? []).reduce(
    (sum, a) => sum + BigInt(a.cached_balance_paise),
    0n,
  );
  const cachedCardOut = (localCardsQuery.data ?? []).reduce(
    (sum, c) => sum + BigInt(c.outstanding_paise),
    0n,
  );
  const netWorthPaise =
    dashboardQuery.data?.balances.userConfiguredNetWorth.netWorthPaise ??
    (cachedBankSum - cachedCardOut).toString();
  const liquidAssetsPaise =
    dashboardQuery.data?.balances.totalLiquidAssetsPaise ?? cachedBankSum.toString();
  const cardDuePaise =
    dashboardQuery.data?.balances.creditCardOutstandingPaise ?? cachedCardOut.toString();
  const activeEmiPaise = dashboardQuery.data?.balances.activeEmiPrincipalPaise ?? "0";

  const recentTxs = localTransactionsQuery.data ?? [];
  const pendingReminders = (localRemindersQuery.data ?? []).filter(
    (r) => r.status === "PENDING" || r.status === "SENT",
  );

  const quickActions: ReadonlyArray<{
    label: string;
    icon: AppIconName;
    onPress: () => void;
    highlight?: boolean;
  }> = [
    {
      label: "Record",
      icon: "plus",
      onPress: () => router.push("/(app)/add-transaction"),
      highlight: true,
    },
    {
      label: "Accounts",
      icon: "landmark",
      onPress: () => router.push("/(app)/(tabs)/accounts"),
    },
    {
      label: "Import",
      icon: "upload",
      onPress: () => router.push("/(app)/more/imports"),
    },
    {
      label: "Analytics",
      icon: "trendingUp",
      onPress: () => router.push("/(app)/analytics"),
    },
  ];

  const firstName = user?.fullName?.split(" ")[0] ?? "Ledger";

  const insightMessage = (() => {
    const dash = dashboardQuery.data;
    if (!dash) return null;
    if (dash.budgets.exceededCount > 0) {
      return `${dash.budgets.exceededCount} budget(s) exceeded for ${selectedMonthKey}. Review category limits in Planning.`;
    }
    if (dash.budgets.alertsCount > 0) {
      return `${dash.budgets.alertsCount} budget alert threshold(s) triggered this month.`;
    }
    if (BigInt(dash.savings.netSavingsPaise) > 0n) {
      return `Positive net savings this month (${dash.savings.savingsRatePercent.toFixed(1)}% savings rate).`;
    }
    if ((localAccountsQuery.data ?? []).length === 0) {
      return "Add your first bank account or cash wallet in Accounts to track balances.";
    }
    return `All balances reconcile cleanly for ${selectedMonthKey}.`;
  })();

  return (
    <ScrollView
      style={[styles.container, { backgroundColor: theme.colors.background }]}
      contentContainerStyle={styles.content}
      refreshControl={
        <RefreshControl refreshing={isSyncing} onRefresh={() => void handleRefresh()} />
      }
    >
      <StatusBanner />

      <AnimatedEntrance>
        <View
          style={[
            styles.heroCard,
            theme.shadows.hero,
            { backgroundColor: theme.colors.heroBg, borderColor: "rgba(223,191,109,0.28)" },
          ]}
        >
          <View style={styles.heroTopRow}>
            <View>
              <Text style={styles.heroOverline}>NET WORTH · {selectedMonthKey}</Text>
              <Text style={styles.heroGreeting}>Good day, {firstName}</Text>
            </View>
            <Pressable
              onPress={togglePrivacyMask}
              accessibilityRole="button"
              accessibilityLabel={privacyMask ? "Show balances" : "Hide balances"}
              style={styles.eyeButton}
              hitSlop={8}
            >
              <AppIcon
                name={privacyMask ? "eyeOff" : "eye"}
                size={18}
                color={palette.champagneGoldLight}
              />
            </Pressable>
          </View>

          <MoneyText paise={netWorthPaise} style={[styles.heroAmount, TABULAR_NUMS_STYLE]} />

          <View style={styles.heroDivider} />

          <View style={styles.heroStatsRow}>
            <View style={styles.heroStat}>
              <Text style={styles.heroStatLabel}>Liquid Assets</Text>
              <MoneyText
                paise={liquidAssetsPaise}
                style={[styles.heroStatValue, TABULAR_NUMS_STYLE]}
              />
            </View>
            <View style={styles.heroStat}>
              <Text style={styles.heroStatLabel}>Card Dues</Text>
              <MoneyText
                paise={cardDuePaise}
                style={[
                  styles.heroStatValue,
                  TABULAR_NUMS_STYLE,
                  { color: palette.champagneGoldLight },
                ]}
              />
            </View>
            <View style={styles.heroStat}>
              <Text style={styles.heroStatLabel}>Active EMI</Text>
              <MoneyText
                paise={activeEmiPaise}
                style={[styles.heroStatValue, TABULAR_NUMS_STYLE]}
              />
            </View>
          </View>
        </View>
      </AnimatedEntrance>

      <AnimatedEntrance delayMs={40}>
        <View style={styles.quickGrid}>
          {quickActions.map((act) => (
            <Pressable
              key={act.label}
              onPress={act.onPress}
              accessibilityRole="button"
              accessibilityLabel={act.label}
              style={({ pressed }) => [
                styles.quickItem,
                theme.shadows.sm,
                {
                  backgroundColor: act.highlight ? theme.colors.primary : theme.colors.card,
                  borderColor: act.highlight ? theme.colors.primary : theme.colors.border,
                  opacity: pressed ? 0.85 : 1,
                },
              ]}
            >
              <View
                style={[
                  styles.quickIconCircle,
                  {
                    backgroundColor: act.highlight
                      ? "rgba(223,191,109,0.22)"
                      : theme.colors.cardElevated,
                  },
                ]}
              >
                <AppIcon
                  name={act.icon}
                  size={18}
                  color={act.highlight ? theme.colors.primaryText : theme.colors.text}
                />
              </View>
              <Text
                style={[
                  styles.quickLabel,
                  { color: act.highlight ? theme.colors.primaryText : theme.colors.text },
                ]}
              >
                {act.label}
              </Text>
            </Pressable>
          ))}
        </View>
      </AnimatedEntrance>

      <AnimatedEntrance delayMs={80}>
        {dashboardQuery.isLoading ? (
          <SkeletonCard rows={3} />
        ) : dashboardQuery.data ? (
          <SectionCard
            title={`Cash Flow · ${selectedMonthKey}`}
            actionLabel="Details"
            onActionPress={() => router.push("/(app)/analytics")}
          >
            <View style={styles.summaryTopRow}>
              <StatusPill
                label={`Savings rate ${dashboardQuery.data.savings.savingsRatePercent.toFixed(1)}%`}
                tone={
                  BigInt(dashboardQuery.data.savings.netSavingsPaise) >= 0n ? "success" : "danger"
                }
              />
            </View>
            <BarChart
              items={[
                {
                  label: "Income",
                  valuePaise: dashboardQuery.data.income.totalIncomePaise,
                  color: theme.colors.success,
                },
                {
                  label: "Expenses",
                  valuePaise: dashboardQuery.data.expenses.totalExpensePaise,
                  color: theme.colors.danger,
                },
                {
                  label: "Net Savings",
                  valuePaise: dashboardQuery.data.savings.netSavingsPaise,
                  color: theme.colors.accent,
                },
              ]}
            />
            {insightMessage ? (
              <View style={[styles.insightBox, { backgroundColor: theme.colors.accentBg }]}>
                <AppIcon name="sparkles" size={16} color={theme.colors.accentText} />
                <Text style={[styles.insightText, { color: theme.colors.text }]}>
                  {insightMessage}
                </Text>
              </View>
            ) : null}
          </SectionCard>
        ) : null}
      </AnimatedEntrance>

      <AnimatedEntrance delayMs={120}>
        <SectionCard
          title="Recent Activity"
          actionLabel="See All"
          onActionPress={() => router.push("/(app)/(tabs)/transactions")}
        >
          {recentTxs.length === 0 ? (
            <EmptyState
              icon="transactions"
              title="No transactions yet"
              description="Record your first expense, income, or transfer — works offline too."
            />
          ) : (
            recentTxs.map((tx, idx) => {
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
                <MetricRow
                  key={tx.id}
                  label={tx.description}
                  subtext={`${tx.kind} · ${tx.posted_date_ist}`}
                  paise={deriveTxAmount(tx.lines_json)}
                  accentColor={isCredit ? theme.colors.success : theme.colors.text}
                  icon={iconName}
                  iconBg={isCredit ? theme.colors.successBg : theme.colors.cardElevated}
                  iconColor={isCredit ? theme.colors.success : theme.colors.textMuted}
                  showDivider={idx < recentTxs.length - 1}
                />
              );
            })
          )}
        </SectionCard>
      </AnimatedEntrance>

      <AnimatedEntrance delayMs={160}>
        <SectionCard
          title="Upcoming Bills & Reminders"
          actionLabel="Manage"
          onActionPress={() => router.push("/(app)/reminders")}
        >
          {pendingReminders.length === 0 ? (
            <Text style={[styles.caption, { color: theme.colors.textMuted }]}>
              All caught up — no upcoming bills or EMI reminders due right now.
            </Text>
          ) : (
            pendingReminders.slice(0, 3).map((r, idx) => (
              <View
                key={r.id}
                style={[
                  styles.reminderRow,
                  idx < Math.min(pendingReminders.length, 3) - 1
                    ? {
                        borderBottomWidth: StyleSheet.hairlineWidth,
                        borderBottomColor: theme.colors.border,
                      }
                    : null,
                ]}
              >
                <View style={[styles.remIconBox, { backgroundColor: theme.colors.accentBg }]}>
                  <AppIcon name="bell" size={16} color={theme.colors.accentText} />
                </View>
                <View style={styles.remTextCol}>
                  <Text
                    style={[styles.reminderTitle, { color: theme.colors.text }]}
                    numberOfLines={1}
                  >
                    {r.title}
                  </Text>
                  <Text style={[styles.caption, { color: theme.colors.textMuted }]}>
                    {r.type} · Due {r.due_date}
                  </Text>
                </View>
              </View>
            ))
          )}
        </SectionCard>
      </AnimatedEntrance>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { padding: spacing.lg, paddingBottom: spacing.xxl, gap: spacing.xs },
  heroCard: {
    borderWidth: 1,
    borderRadius: radii.xl,
    padding: spacing.xl,
    marginBottom: spacing.md,
  },
  heroTopRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
  },
  heroOverline: {
    ...typography.overline,
    color: palette.champagneGoldLight,
  },
  heroGreeting: {
    ...typography.caption,
    color: "#B7C1D6",
    marginTop: 2,
  },
  eyeButton: {
    width: 38,
    height: 38,
    borderRadius: radii.pill,
    backgroundColor: "rgba(255,255,255,0.08)",
    alignItems: "center",
    justifyContent: "center",
  },
  heroAmount: {
    ...typography.display,
    color: "#F7F4EE",
    marginTop: spacing.md,
  },
  heroDivider: {
    height: 1,
    backgroundColor: "rgba(255,255,255,0.12)",
    marginVertical: spacing.lg,
  },
  heroStatsRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    gap: spacing.sm,
  },
  heroStat: {
    flex: 1,
    gap: 2,
  },
  heroStatLabel: {
    ...typography.caption,
    color: "#97A3B8",
  },
  heroStatValue: {
    ...typography.label,
    color: "#F7F4EE",
  },
  quickGrid: {
    flexDirection: "row",
    gap: spacing.sm,
    marginBottom: spacing.md,
  },
  quickItem: {
    flex: 1,
    borderWidth: 1,
    borderRadius: radii.lg,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.xs,
    alignItems: "center",
    gap: spacing.xs,
  },
  quickIconCircle: {
    width: 36,
    height: 36,
    borderRadius: radii.pill,
    alignItems: "center",
    justifyContent: "center",
  },
  quickLabel: {
    ...typography.caption,
    fontWeight: "600",
  },
  summaryTopRow: {
    marginBottom: spacing.xs,
  },
  insightBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    borderRadius: radii.md,
    padding: spacing.md,
    marginTop: spacing.sm,
  },
  insightText: {
    ...typography.caption,
    flex: 1,
  },
  caption: {
    ...typography.caption,
  },
  reminderRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
    paddingVertical: spacing.sm,
  },
  remIconBox: {
    width: 36,
    height: 36,
    borderRadius: radii.md,
    alignItems: "center",
    justifyContent: "center",
  },
  remTextCol: {
    flex: 1,
    gap: 2,
  },
  reminderTitle: {
    ...typography.body,
    fontWeight: "500",
  },
});
