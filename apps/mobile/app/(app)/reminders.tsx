import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { RefreshControl, ScrollView, StyleSheet, Text, useColorScheme, View } from "react-native";
import { financeApi } from "../../src/api/finance-api";
import { AnimatedEntrance } from "../../src/components/AnimatedEntrance";
import { AppIcon } from "../../src/components/AppIcon";
import { EmptyState } from "../../src/components/EmptyState";
import { PrimaryButton, SuccessBanner } from "../../src/components/FormPrimitives";
import { SectionCard, StatusPill } from "../../src/components/SectionCard";
import { SkeletonCard } from "../../src/components/SkeletonLoader";
import { StatusBanner } from "../../src/components/StatusBanner";
import { getSyncEngine, runUserSync } from "../../src/db/runtime";
import { requestLocalNotificationPermission } from "../../src/notifications/scheduler";
import { useAuthStore } from "../../src/store/useAuthStore";
import { useUiStore } from "../../src/store/useUiStore";
import { getTheme, radii, spacing, typography } from "../../src/theme/tokens";

export default function RemindersScreen() {
  const theme = getTheme(useColorScheme());
  const userId = useAuthStore((s) => s.user?.id ?? "");
  const isSyncing = useUiStore((s) => s.isSyncing);
  const [permMsg, setPermMsg] = useState<string | null>(null);

  const remindersQuery = useQuery({
    queryKey: ["local", "reminders", userId],
    queryFn: async () => (await getSyncEngine()).entitiesRepo.listReminders(userId),
    enabled: Boolean(userId),
  });

  const handleRefresh = async () => {
    if (!userId) return;
    await runUserSync(userId);
    await remindersQuery.refetch();
  };

  const handleAction = async (id: string, action: "complete" | "dismiss" | "snooze") => {
    if (action === "complete") {
      await financeApi.completeReminder(id);
    } else if (action === "dismiss") {
      await financeApi.dismissReminder(id);
    } else {
      await financeApi.snoozeReminderDays(id, 1);
    }
    await handleRefresh();
  };

  const handleRequestPerms = async () => {
    const granted = await requestLocalNotificationPermission();
    setPermMsg(
      granted
        ? "Local notifications enabled on this device."
        : "Notification permission not granted or requires a development build on Android.",
    );
  };

  const active = (remindersQuery.data ?? []).filter(
    (r) => r.status === "PENDING" || r.status === "SENT",
  );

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
        title="Enable Device Notifications"
        icon="bell"
        onPress={() => void handleRequestPerms()}
        theme={theme}
        variant="secondary"
      />
      {permMsg ? <SuccessBanner message={permMsg} theme={theme} /> : null}

      <AnimatedEntrance>
        {remindersQuery.isLoading ? (
          <SkeletonCard rows={3} />
        ) : (
          <SectionCard
            title={`Upcoming & Due (${active.length})`}
            noPaddingBottom={active.length > 0}
          >
            {active.length === 0 ? (
              <EmptyState
                icon="bell"
                title="All caught up"
                description="No pending EMI, credit card statement, or subscription reminders."
              />
            ) : (
              active.map((r, idx) => (
                <View
                  key={r.id}
                  style={[
                    styles.remItem,
                    idx < active.length - 1
                      ? {
                          borderBottomWidth: StyleSheet.hairlineWidth,
                          borderBottomColor: theme.colors.border,
                        }
                      : null,
                  ]}
                >
                  <View style={styles.remHeader}>
                    <View style={[styles.iconBox, { backgroundColor: theme.colors.accentBg }]}>
                      <AppIcon name="bell" size={18} color={theme.colors.accentText} />
                    </View>
                    <View style={styles.remInfo}>
                      <Text style={[styles.remTitle, { color: theme.colors.text }]}>{r.title}</Text>
                      <Text style={[styles.caption, { color: theme.colors.textMuted }]}>
                        {r.type} · Due {r.due_date}
                      </Text>
                    </View>
                    <StatusPill label={r.status} tone="gold" />
                  </View>

                  <View style={styles.btnRow}>
                    <View style={styles.btnCell}>
                      <PrimaryButton
                        title="Complete"
                        icon="check"
                        onPress={() => void handleAction(r.id, "complete")}
                        theme={theme}
                        compact
                      />
                    </View>
                    <View style={styles.btnCell}>
                      <PrimaryButton
                        title="Snooze 1d"
                        onPress={() => void handleAction(r.id, "snooze")}
                        theme={theme}
                        variant="secondary"
                        compact
                      />
                    </View>
                    <View style={styles.btnCell}>
                      <PrimaryButton
                        title="Dismiss"
                        onPress={() => void handleAction(r.id, "dismiss")}
                        theme={theme}
                        variant="secondary"
                        compact
                      />
                    </View>
                  </View>
                </View>
              ))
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
  caption: { ...typography.caption },
  remItem: {
    gap: spacing.md,
    paddingVertical: spacing.md,
  },
  remHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
  },
  iconBox: {
    width: 38,
    height: 38,
    borderRadius: radii.md,
    alignItems: "center",
    justifyContent: "center",
  },
  remInfo: { flex: 1, gap: 2 },
  remTitle: { ...typography.subheading },
  btnRow: {
    flexDirection: "row",
    gap: spacing.sm,
  },
  btnCell: { flex: 1 },
});
