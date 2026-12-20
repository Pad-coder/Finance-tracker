import { useQuery } from "@tanstack/react-query";
import { RefreshControl, ScrollView, StyleSheet, Text, useColorScheme } from "react-native";
import { financeApi } from "../../src/api/finance-api";
import { AnimatedEntrance } from "../../src/components/AnimatedEntrance";
import { BarChart } from "../../src/components/BarChart";
import { DonutChart } from "../../src/components/DonutChart";
import { EmptyState } from "../../src/components/EmptyState";
import { MetricRow, SectionCard } from "../../src/components/SectionCard";
import { SkeletonCard } from "../../src/components/SkeletonLoader";
import { StatusBanner } from "../../src/components/StatusBanner";
import { useAuthStore } from "../../src/store/useAuthStore";
import { useUiStore } from "../../src/store/useUiStore";
import { getTheme, palette, spacing, typography } from "../../src/theme/tokens";

export default function AnalyticsScreen() {
  const theme = getTheme(useColorScheme());
  const userId = useAuthStore((s) => s.user?.id ?? "");
  const monthKey = useUiStore((s) => s.selectedMonthKey);

  const dashQuery = useQuery({
    queryKey: ["dashboard", userId, monthKey],
    queryFn: () => financeApi.getDashboard(monthKey),
    enabled: Boolean(userId),
  });

  const historyQuery = useQuery({
    queryKey: ["netWorthHistory", userId, "monthly"],
    queryFn: () => financeApi.getNetWorthHistory("monthly"),
    enabled: Boolean(userId),
  });

  const refreshing = dashQuery.isRefetching || historyQuery.isRefetching;

  return (
    <ScrollView
      style={[styles.container, { backgroundColor: theme.colors.background }]}
      contentContainerStyle={styles.content}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={() => {
            void dashQuery.refetch();
            void historyQuery.refetch();
          }}
        />
      }
    >
      <StatusBanner />

      <AnimatedEntrance>
        {dashQuery.isLoading ? (
          <SkeletonCard rows={4} />
        ) : dashQuery.data ? (
          <>
            <SectionCard title={`Cash Flow · ${monthKey}`}>
              <MetricRow
                label="Money Received"
                paise={dashQuery.data.cashFlow.totalMoneyReceivedPaise}
                accentColor={theme.colors.success}
                icon="arrowDownLeft"
                iconBg={theme.colors.successBg}
                iconColor={theme.colors.success}
                showDivider
              />
              <MetricRow
                label="Money Spent"
                paise={dashQuery.data.cashFlow.totalMoneySpentPaise}
                accentColor={theme.colors.danger}
                icon="arrowUpRight"
                iconBg={theme.colors.dangerBg}
                iconColor={theme.colors.danger}
                showDivider
              />
              <MetricRow
                label="Net Cash Flow"
                paise={dashQuery.data.cashFlow.netCashFlowPaise}
                icon="trendingUp"
                iconBg={theme.colors.accentBg}
                iconColor={theme.colors.accentText}
              />
            </SectionCard>

            <SectionCard title="Income vs Expenses">
              <DonutChart
                centerLabel="Net Flow"
                centerPaise={dashQuery.data.cashFlow.netCashFlowPaise}
                slices={[
                  {
                    label: "Salary Income",
                    valuePaise: dashQuery.data.income.salaryIncomePaise,
                    color: theme.colors.success,
                  },
                  {
                    label: "Other Income",
                    valuePaise: dashQuery.data.income.otherIncomePaise,
                    color: palette.champagneGold,
                  },
                  {
                    label: "Expenses",
                    valuePaise: dashQuery.data.expenses.totalExpensePaise,
                    color: theme.colors.danger,
                  },
                ]}
              />
            </SectionCard>
          </>
        ) : (
          <SectionCard title="Cash Flow">
            <EmptyState
              icon="trendingUp"
              title="Analytics unavailable offline"
              description="Connect to the RupeeLedger server and pull down to refresh live cash flow."
            />
          </SectionCard>
        )}
      </AnimatedEntrance>

      <AnimatedEntrance delayMs={80}>
        <SectionCard title="Net Worth History (Completed Months)">
          {historyQuery.isLoading ? (
            <SkeletonCard rows={3} />
          ) : historyQuery.data && historyQuery.data.points.length > 0 ? (
            <BarChart
              items={historyQuery.data.points.map((pt) => ({
                label: pt.snapshotDate.slice(0, 7),
                valuePaise: pt.netWorthPaise,
                color: theme.colors.accent,
              }))}
            />
          ) : (
            <Text style={[styles.caption, { color: theme.colors.textMuted }]}>
              Completed month-end net worth snapshots will appear here once generated.
            </Text>
          )}
        </SectionCard>
      </AnimatedEntrance>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { padding: spacing.lg, paddingBottom: spacing.xxl },
  caption: { ...typography.caption },
});
