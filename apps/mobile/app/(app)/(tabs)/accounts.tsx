import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import {
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  useColorScheme,
  View,
} from "react-native";
import { AnimatedEntrance } from "../../../src/components/AnimatedEntrance";
import { AppIcon } from "../../../src/components/AppIcon";
import { CreateAccountModal } from "../../../src/components/CreateAccountModal";
import { CreateCreditCardModal } from "../../../src/components/CreateCreditCardModal";
import { EmptyState } from "../../../src/components/EmptyState";
import { PrimaryButton } from "../../../src/components/FormPrimitives";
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
import { formatPaiseSafe } from "../../../src/utils/money-ui";

export default function AccountsScreen() {
  const theme = getTheme(useColorScheme());
  const userId = useAuthStore((s) => s.user?.id ?? "");
  const isSyncing = useUiStore((s) => s.isSyncing);
  const privacyMask = useUiStore((s) => s.privacyMaskEnabled);
  const queryClient = useQueryClient();
  const [createAccountOpen, setCreateAccountOpen] = useState(false);
  const [cardModalOpen, setCardModalOpen] = useState(false);
  const [editingCard, setEditingCard] = useState<(typeof cards)[number] | null>(null);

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

  const statementsQuery = useQuery({
    queryKey: ["local", "statements", userId],
    queryFn: async () => (await getSyncEngine()).entitiesRepo.listStatements(userId),
    enabled: Boolean(userId),
  });

  const goalsQuery = useQuery({
    queryKey: ["local", "savingsGoals", userId],
    queryFn: async () => (await getSyncEngine()).entitiesRepo.listSavingsGoals(userId),
    enabled: Boolean(userId),
  });

  const handleRefresh = async () => {
    if (!userId) return;
    await runUserSync(userId);
    await Promise.all([
      accountsQuery.refetch(),
      cardsQuery.refetch(),
      statementsQuery.refetch(),
      goalsQuery.refetch(),
    ]);
  };

  const accounts = accountsQuery.data ?? [];
  const cards = cardsQuery.data ?? [];
  const statements = statementsQuery.data ?? [];
  const goals = goalsQuery.data ?? [];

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
        {accountsQuery.isLoading ? (
          <SkeletonCard rows={2} />
        ) : (
          <SectionCard
            title="Bank, Cash & Wallets"
            actionLabel="+ Add"
            onActionPress={() => setCreateAccountOpen(true)}
          >
            {accounts.length === 0 ? (
              <EmptyState
                icon="landmark"
                title="No accounts yet"
                description="Add a savings account, cash wallet, or digital wallet to track balances."
                actions={
                  <PrimaryButton
                    title="Create Account"
                    icon="plus"
                    onPress={() => setCreateAccountOpen(true)}
                    theme={theme}
                  />
                }
              />
            ) : (
              accounts.map((acc, idx) => (
                <MetricRow
                  key={acc.id}
                  label={acc.nickname}
                  subtext={`${acc.bank_name} · ${acc.account_type}`}
                  paise={acc.cached_balance_paise}
                  icon={
                    acc.account_type === "CASH" || acc.account_type === "WALLET"
                      ? "wallet"
                      : "landmark"
                  }
                  iconBg={theme.colors.accentBg}
                  iconColor={theme.colors.accentText}
                  showDivider={idx < accounts.length - 1}
                />
              ))
            )}
          </SectionCard>
        )}
      </AnimatedEntrance>

      <AnimatedEntrance delayMs={50}>
        <SectionCard
          title={`Credit Cards (${cards.length})`}
          actionLabel="+ Add"
          onActionPress={() => {
            setEditingCard(null);
            setCardModalOpen(true);
          }}
        >
          {cards.length === 0 ? (
            <EmptyState
              icon="creditCard"
              title="No credit cards linked"
              description="Add your credit cards (or approve cards discovered from SMS) to track limits, cycles, and utilization."
              actions={
                <PrimaryButton
                  title="Add Credit Card"
                  icon="plus"
                  onPress={() => {
                    setEditingCard(null);
                    setCardModalOpen(true);
                  }}
                  theme={theme}
                />
              }
            />
          ) : (
            <View style={styles.cardsStack}>
              {cards.map((card) => {
                const limit = BigInt(card.credit_limit_paise);
                const out = BigInt(card.outstanding_paise);
                const avail = (limit - out).toString();
                const utilPct =
                  limit > 0n ? Math.min(100, Math.max(0, Number((out * 100n) / limit))) : 0;

                return (
                  <Pressable
                    key={card.id}
                    accessibilityRole="button"
                    accessibilityLabel={`Edit ${card.card_name}`}
                    onPress={() => {
                      setEditingCard(card);
                      setCardModalOpen(true);
                    }}
                    style={[
                      styles.virtualCard,
                      theme.shadows.md,
                      {
                        backgroundColor: theme.colors.heroBg,
                        borderColor: "rgba(198,166,107,0.34)",
                      },
                    ]}
                  >
                    <View style={styles.vcTopRow}>
                      <View>
                        <Text style={styles.vcIssuer}>{card.issuer_bank.toUpperCase()}</Text>
                        <Text style={styles.vcName}>
                          {card.display_name
                            ? `${card.display_name} (${card.card_name})`
                            : card.card_name}
                        </Text>
                      </View>
                      <AppIcon name="creditCard" size={22} color={palette.champagneGoldLight} />
                    </View>

                    <Text style={styles.vcNumber}>•••• •••• •••• {card.last4}</Text>

                    <View style={styles.vcMeterTrack}>
                      <View
                        style={[
                          styles.vcMeterFill,
                          {
                            width: `${utilPct}%`,
                            backgroundColor:
                              utilPct > 75 ? palette.crimsonBright : palette.champagneGoldLight,
                          },
                        ]}
                      />
                    </View>

                    <View style={styles.vcFooter}>
                      <View>
                        <Text style={styles.vcMetaLabel}>OUTSTANDING</Text>
                        <MoneyText
                          paise={card.outstanding_paise}
                          style={[styles.vcAmount, TABULAR_NUMS_STYLE]}
                        />
                      </View>
                      <View style={styles.vcRightCol}>
                        <Text style={styles.vcMetaLabel}>AVAILABLE ({utilPct}% USED)</Text>
                        <Text style={[styles.vcAvail, TABULAR_NUMS_STYLE]}>
                          {formatPaiseSafe(avail, privacyMask)}
                        </Text>
                      </View>
                    </View>
                    <Text style={styles.vcCycle}>
                      Cycle day {card.statement_cycle_day} · {card.network} · Tap to edit
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          )}
        </SectionCard>
      </AnimatedEntrance>

      <AnimatedEntrance delayMs={100}>
        <SectionCard title="Recent Statements">
          {statements.length === 0 ? (
            <Text style={[styles.empty, { color: theme.colors.textMuted }]}>
              No credit card statements generated yet.
            </Text>
          ) : (
            statements.slice(0, 10).map((st, idx) => (
              <View
                key={st.id}
                style={[
                  styles.statementRow,
                  idx < Math.min(statements.length, 10) - 1
                    ? {
                        borderBottomWidth: StyleSheet.hairlineWidth,
                        borderBottomColor: theme.colors.border,
                      }
                    : null,
                ]}
              >
                <View style={styles.statementCol}>
                  <Text style={[styles.statementTitle, { color: theme.colors.text }]}>
                    {st.cycle_end_date}
                  </Text>
                  <Text style={[styles.empty, { color: theme.colors.textMuted }]}>
                    Due {st.due_date}
                  </Text>
                </View>
                <StatusPill
                  label={st.status}
                  tone={
                    st.status === "PAID" ? "success" : st.status === "OVERDUE" ? "danger" : "gold"
                  }
                />
                <MoneyText
                  paise={st.closing_balance_paise}
                  style={[styles.statementAmt, TABULAR_NUMS_STYLE, { color: theme.colors.text }]}
                />
              </View>
            ))
          )}
        </SectionCard>
      </AnimatedEntrance>

      <AnimatedEntrance delayMs={150}>
        <SectionCard title="Virtual Savings Goals">
          {goals.length === 0 ? (
            <Text style={[styles.empty, { color: theme.colors.textMuted }]}>
              No savings goals configured yet.
            </Text>
          ) : (
            goals.map((g, idx) => (
              <MetricRow
                key={g.id}
                label={g.name}
                subtext={g.target_date ? `Target: ${g.target_date}` : "No target date"}
                paise={g.allocated_amount_paise}
                accentColor={theme.colors.success}
                icon="sparkles"
                iconBg={theme.colors.successBg}
                iconColor={theme.colors.success}
                showDivider={idx < goals.length - 1}
              />
            ))
          )}
        </SectionCard>
      </AnimatedEntrance>

      <CreateAccountModal
        visible={createAccountOpen}
        onClose={() => setCreateAccountOpen(false)}
        onCreated={() => {
          void accountsQuery.refetch();
          void queryClient.invalidateQueries({ queryKey: ["local", "accounts", userId] });
        }}
      />

      <CreateCreditCardModal
        visible={cardModalOpen}
        editingCard={editingCard}
        onClose={() => {
          setCardModalOpen(false);
          setEditingCard(null);
        }}
        onSaved={() => {
          void cardsQuery.refetch();
          void queryClient.invalidateQueries({ queryKey: ["local", "creditCards", userId] });
        }}
      />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { padding: spacing.lg, paddingBottom: spacing.xxl },
  empty: { ...typography.caption },
  cardsStack: { gap: spacing.md },
  virtualCard: {
    borderWidth: 1,
    borderRadius: radii.xl,
    padding: spacing.lg,
    gap: spacing.sm,
  },
  vcTopRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
  },
  vcIssuer: {
    ...typography.overline,
    color: palette.champagneGoldLight,
  },
  vcName: {
    ...typography.subheading,
    color: "#F7F4EE",
    marginTop: 2,
  },
  vcNumber: {
    ...typography.body,
    color: "#CBD5E1",
    letterSpacing: 1.5,
    marginTop: spacing.xs,
  },
  vcMeterTrack: {
    height: 6,
    borderRadius: radii.pill,
    backgroundColor: "rgba(255,255,255,0.14)",
    overflow: "hidden",
    marginVertical: spacing.xs,
  },
  vcMeterFill: {
    height: "100%",
    borderRadius: radii.pill,
  },
  vcFooter: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-end",
  },
  vcRightCol: {
    alignItems: "flex-end",
  },
  vcMetaLabel: {
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 0.7,
    color: "#97A3B8",
  },
  vcAmount: {
    ...typography.heading,
    color: "#F7F4EE",
  },
  vcAvail: {
    ...typography.label,
    color: palette.emeraldBright,
  },
  vcCycle: {
    ...typography.caption,
    color: "#97A3B8",
  },
  statementRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: spacing.sm,
    gap: spacing.sm,
  },
  statementCol: { flex: 1 },
  statementTitle: { ...typography.body, fontWeight: "500" },
  statementAmt: { ...typography.subheading },
});
