import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { RefreshControl, ScrollView, StyleSheet, Text, useColorScheme, View } from "react-native";
import { financeApi } from "../../../src/api/finance-api";
import { AnimatedEntrance } from "../../../src/components/AnimatedEntrance";
import { EmptyState } from "../../../src/components/EmptyState";
import { SegmentedControl } from "../../../src/components/FormPrimitives";
import { MoneyText } from "../../../src/components/MoneyText";
import { MetricRow, SectionCard, StatusPill } from "../../../src/components/SectionCard";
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

type PlanTab = "BUDGETS" | "EMIS" | "SUBSCRIPTIONS";

const PLAN_TABS: ReadonlyArray<{ value: PlanTab; label: string }> = [
  { value: "BUDGETS", label: "Budgets" },
  { value: "EMIS", label: "EMIs" },
  { value: "SUBSCRIPTIONS", label: "Subscriptions" },
];

export default function PlanningScreen() {
  const theme = getTheme(useColorScheme());
  const userId = useAuthStore((s) => s.user?.id ?? "");
  const monthKey = useUiStore((s) => s.selectedMonthKey);
  const isSyncing = useUiStore((s) => s.isSyncing);
  const [tab, setTab] = useState<PlanTab>("BUDGETS");

  const budgetsQuery = useQuery({
    queryKey: ["budgets", userId, monthKey],
    queryFn: () => financeApi.getBudgetsSummary(monthKey),
    enabled: Boolean(userId) && tab === "BUDGETS",
  });

  const localBudgetsQuery = useQuery({
    queryKey: ["local", "budgets", userId, monthKey],
    queryFn: async () => (await getSyncEngine()).entitiesRepo.listBudgets(userId, monthKey),
    enabled: Boolean(userId),
  });

  const emisQuery = useQuery({
    queryKey: ["local", "emis", userId],
    queryFn: async () => (await getSyncEngine()).entitiesRepo.listEmiPlans(userId),
    enabled: Boolean(userId),
  });

  const subsQuery = useQuery({
    queryKey: ["local", "subscriptions", userId],
    queryFn: async () => (await getSyncEngine()).entitiesRepo.listSubscriptions(userId),
    enabled: Boolean(userId),
  });

  const handleRefresh = async () => {
    if (!userId) return;
    await runUserSync(userId);
    await Promise.all([
      budgetsQuery.refetch(),
      localBudgetsQuery.refetch(),
      emisQuery.refetch(),
      subsQuery.refetch(),
    ]);
  };

  return (
    <ScrollView
      style={[styles.container, { backgroundColor: theme.colors.background }]}
      contentContainerStyle={styles.content}
      refreshControl={
        <RefreshControl refreshing={isSyncing} onRefresh={() => void handleRefresh()} />
      }
    >
      <StatusBanner />

      <SegmentedControl items={PLAN_TABS} selected={tab} onSelect={setTab} theme={theme} />

      <AnimatedEntrance key={tab}>
        {tab === "BUDGETS" ? (
          budgetsQuery.isLoading && (localBudgetsQuery.data ?? []).length === 0 ? (
            <SkeletonCard rows={3} />
          ) : (
            <SectionCard title={`Budgets · ${monthKey}`}>
              {budgetsQuery.data?.overallBudget ? (
                <View style={[styles.budgetBlock, { borderBottomColor: theme.colors.border }]}>
                  <View style={styles.budgetHeader}>
                    <Text style={[styles.budgetName, { color: theme.colors.text }]}>
                      Overall Monthly Budget
                    </Text>
                    <StatusPill
                      label={`${budgetsQuery.data.overallBudget.utilizationPercent}%`}
                      tone={
                        budgetsQuery.data.overallBudget.isExceeded
                          ? "danger"
                          : budgetsQuery.data.overallBudget.isAlertTriggered
                            ? "warning"
                            : "success"
                      }
                    />
                  </View>
                  <View style={[styles.track, { backgroundColor: theme.colors.cardElevated }]}>
                    <View
                      style={[
                        styles.fill,
                        {
                          width: `${Math.min(100, budgetsQuery.data.overallBudget.utilizationPercent)}%`,
                          backgroundColor: budgetsQuery.data.overallBudget.isExceeded
                            ? theme.colors.danger
                            : budgetsQuery.data.overallBudget.isAlertTriggered
                              ? theme.colors.warning
                              : theme.colors.success,
                        },
                      ]}
                    />
                  </View>
                  <View style={styles.budgetAmounts}>
                    <MoneyText
                      paise={budgetsQuery.data.overallBudget.spentPaise}
                      style={[styles.caption, TABULAR_NUMS_STYLE, { color: theme.colors.text }]}
                    />
                    <MoneyText
                      paise={budgetsQuery.data.overallBudget.effectiveLimitPaise}
                      style={[
                        styles.caption,
                        TABULAR_NUMS_STYLE,
                        { color: theme.colors.textMuted },
                      ]}
                    />
                  </View>
                </View>
              ) : null}

              {budgetsQuery.data?.categoryBudgets.length ? (
                budgetsQuery.data.categoryBudgets.map((b) => (
                  <View
                    key={b.budgetId}
                    style={[styles.budgetBlock, { borderBottomColor: theme.colors.border }]}
                  >
                    <View style={styles.budgetHeader}>
                      <Text style={[styles.budgetName, { color: theme.colors.text }]}>
                        {b.categoryName ?? "Category"}
                      </Text>
                      <StatusPill
                        label={
                          b.isExceeded
                            ? `${b.utilizationPercent}% · Exceeded`
                            : b.isAlertTriggered
                              ? `${b.utilizationPercent}% · Alert`
                              : `${b.utilizationPercent}%`
                        }
                        tone={b.isExceeded ? "danger" : b.isAlertTriggered ? "warning" : "success"}
                      />
                    </View>
                    <View style={[styles.track, { backgroundColor: theme.colors.cardElevated }]}>
                      <View
                        style={[
                          styles.fill,
                          {
                            width: `${Math.min(100, b.utilizationPercent)}%`,
                            backgroundColor: b.isExceeded
                              ? theme.colors.danger
                              : b.isAlertTriggered
                                ? theme.colors.warning
                                : theme.colors.success,
                          },
                        ]}
                      />
                    </View>
                    <View style={styles.budgetAmounts}>
                      <MoneyText
                        paise={b.spentPaise}
                        style={[styles.caption, TABULAR_NUMS_STYLE, { color: theme.colors.text }]}
                      />
                      <MoneyText
                        paise={b.effectiveLimitPaise}
                        style={[
                          styles.caption,
                          TABULAR_NUMS_STYLE,
                          { color: theme.colors.textMuted },
                        ]}
                      />
                    </View>
                  </View>
                ))
              ) : (localBudgetsQuery.data ?? []).length === 0 ? (
                <EmptyState
                  icon="pieChart"
                  title={`No budgets for ${monthKey}`}
                  description="Set category or overall spending limits to track real-time ledger consumption."
                />
              ) : (
                (localBudgetsQuery.data ?? []).map((b) => (
                  <MetricRow
                    key={b.id}
                    label={b.category_id ? "Category Budget" : "Overall Budget"}
                    subtext={`Alert at ${b.alert_at_percent}%`}
                    paise={b.limit_paise}
                    icon="pieChart"
                  />
                ))
              )}
            </SectionCard>
          )
        ) : null}

        {tab === "EMIS" ? (
          <SectionCard title="Active & Scheduled EMIs">
            {(emisQuery.data ?? []).length === 0 ? (
              <EmptyState
                icon="calendar"
                title="No EMI plans synced"
                description="Bank loan and credit card EMI amortization plans appear here once added."
              />
            ) : (
              (emisQuery.data ?? []).map((emi, idx) => (
                <MetricRow
                  key={emi.id}
                  label={emi.title}
                  subtext={`${emi.source_type} · ${emi.tenure_months}m · ${emi.status}`}
                  paise={emi.remaining_principal_paise}
                  icon="calendar"
                  iconBg={theme.colors.accentBg}
                  iconColor={theme.colors.accentText}
                  showDivider={idx < (emisQuery.data ?? []).length - 1}
                />
              ))
            )}
          </SectionCard>
        ) : null}

        {tab === "SUBSCRIPTIONS" ? (
          <SectionCard title="Recurring Subscriptions">
            {(subsQuery.data ?? []).length === 0 ? (
              <EmptyState
                icon="refresh"
                title="No subscriptions yet"
                description="Recurring bills, SaaS plans, and utilities appear here with upcoming renewal dates."
              />
            ) : (
              (subsQuery.data ?? []).map((sub, idx) => (
                <MetricRow
                  key={sub.id}
                  label={sub.name}
                  subtext={`${sub.cadence} · Next ${sub.next_due_date} · ${sub.status}`}
                  paise={sub.amount_paise}
                  icon="refresh"
                  iconBg={theme.colors.cardElevated}
                  iconColor={theme.colors.text}
                  showDivider={idx < (subsQuery.data ?? []).length - 1}
                />
              ))
            )}
          </SectionCard>
        ) : null}
      </AnimatedEntrance>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxl },
  budgetBlock: {
    gap: spacing.xs,
    paddingVertical: spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  budgetHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    gap: spacing.sm,
  },
  budgetName: {
    ...typography.body,
    fontWeight: "600",
    flex: 1,
  },
  track: {
    height: 8,
    borderRadius: radii.pill,
    overflow: "hidden",
    marginVertical: 2,
  },
  fill: {
    height: "100%",
    borderRadius: radii.pill,
  },
  budgetAmounts: {
    flexDirection: "row",
    justifyContent: "space-between",
  },
  caption: { ...typography.caption },
});
