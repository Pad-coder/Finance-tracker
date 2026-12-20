import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Alert, ScrollView, StyleSheet, Text, useColorScheme, View } from "react-native";
import { promptBiometricUnlock } from "../../src/auth/biometrics";
import { authApi } from "../../src/auth/runtime";
import { AnimatedEntrance } from "../../src/components/AnimatedEntrance";
import { PrimaryButton, SuccessBanner } from "../../src/components/FormPrimitives";
import { RupeeLedgerLogo } from "../../src/components/RupeeLedgerLogo";
import { SectionCard, StatusPill } from "../../src/components/SectionCard";
import { getMobileEnv } from "../../src/config/env";
import { getLocalDatabase } from "../../src/db/client";
import { getSyncEngine, runUserSync } from "../../src/db/runtime";
import { wipeUserLocalData } from "../../src/db/wipe";
import { useAuthStore } from "../../src/store/useAuthStore";
import { useUiStore } from "../../src/store/useUiStore";
import { getTheme, spacing, typography } from "../../src/theme/tokens";

export default function SettingsScreen() {
  const theme = getTheme(useColorScheme());
  const user = useAuthStore((s) => s.user);
  const setUnauthenticated = useAuthStore((s) => s.setUnauthenticated);
  const lastSyncedAt = useUiStore((s) => s.lastSyncedAt);
  const isSyncing = useUiStore((s) => s.isSyncing);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [loggingOut, setLoggingOut] = useState(false);

  const userId = user?.id ?? "";
  const env = getMobileEnv();

  const outboxQuery = useQuery({
    queryKey: ["local", "outbox", userId],
    queryFn: async () => (await getSyncEngine()).outboxRepo.listByUser(userId),
    enabled: Boolean(userId),
  });

  const handleSyncNow = async () => {
    if (!userId) return;
    await runUserSync(userId);
    await outboxQuery.refetch();
    setStatusMsg("Synchronization completed.");
  };

  const handleBiometricTest = async () => {
    const ok = await promptBiometricUnlock();
    setStatusMsg(ok ? "Biometric unlock verified." : "Biometric unlock cancelled or unavailable.");
  };

  const handleLogout = async () => {
    if (!userId) return;
    setLoggingOut(true);
    try {
      const db = await getLocalDatabase();
      const wipeRes = await wipeUserLocalData(db, userId, {
        confirmDiscardUnsynced: (summary) =>
          new Promise<boolean>((resolve) => {
            Alert.alert(
              "Unsynced Changes",
              `You have ${summary.totalUnsynced} unsynced offline item(s). Signing out will discard them from this device.`,
              [
                { text: "Cancel", style: "cancel", onPress: () => resolve(false) },
                { text: "Discard & Sign Out", style: "destructive", onPress: () => resolve(true) },
              ],
            );
          }),
      });

      if (wipeRes.cancelled) {
        return;
      }

      await authApi.logout();
      setUnauthenticated();
    } finally {
      setLoggingOut(false);
    }
  };

  const failedItems = (outboxQuery.data ?? []).filter((o) => o.status === "FAILED_PERMANENT");
  const pendingItems = (outboxQuery.data ?? []).filter(
    (o) => o.status === "PENDING" || o.status === "IN_FLIGHT" || o.status === "RETRY_WAIT",
  );

  return (
    <ScrollView
      style={[styles.container, { backgroundColor: theme.colors.background }]}
      contentContainerStyle={styles.content}
    >
      {statusMsg ? <SuccessBanner message={statusMsg} theme={theme} /> : null}

      <AnimatedEntrance>
        <SectionCard>
          <RupeeLedgerLogo
            size={42}
            showWordmark
            subtitle={`${user?.fullName ?? ""} · ${user?.currency ?? "INR"}`}
          />
          <Text style={[styles.caption, { color: theme.colors.textMuted }]}>{user?.email}</Text>
          <View style={styles.metaRow}>
            <StatusPill label={`Build: ${env.variant}`} tone="gold" />
            <StatusPill label={env.apiBaseUrl} tone="neutral" />
          </View>
        </SectionCard>
      </AnimatedEntrance>

      <AnimatedEntrance delayMs={60}>
        <SectionCard title="Offline Sync & Outbox">
          <View style={styles.metaRow}>
            <StatusPill
              label={`${pendingItems.length} Pending`}
              tone={pendingItems.length > 0 ? "warning" : "success"}
            />
            <StatusPill
              label={`${failedItems.length} Failed`}
              tone={failedItems.length > 0 ? "danger" : "neutral"}
            />
          </View>
          <Text style={[styles.caption, { color: theme.colors.textMuted }]}>
            Last synced: {lastSyncedAt ?? "Not synced in this session"}
          </Text>
          {failedItems.map((item) => (
            <View key={item.client_mutation_id} style={styles.conflictRow}>
              <Text style={[styles.caption, { color: theme.colors.danger }]}>
                {item.mutation_type}: {item.last_error_code ?? "FAILED"} —{" "}
                {item.last_error_message ?? ""}
              </Text>
            </View>
          ))}
          <PrimaryButton
            title="Sync Now"
            icon="refresh"
            onPress={() => void handleSyncNow()}
            loading={isSyncing}
            theme={theme}
            variant="secondary"
          />
        </SectionCard>
      </AnimatedEntrance>

      <AnimatedEntrance delayMs={120}>
        <SectionCard title="Security & Session">
          <View style={styles.actions}>
            <PrimaryButton
              title="Verify Biometric Lock"
              icon="shield"
              onPress={() => void handleBiometricTest()}
              theme={theme}
              variant="secondary"
            />
            <PrimaryButton
              title="Sign Out"
              icon="logOut"
              onPress={() => void handleLogout()}
              loading={loggingOut}
              theme={theme}
              variant="danger"
            />
          </View>
        </SectionCard>
      </AnimatedEntrance>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { padding: spacing.lg, gap: spacing.xs, paddingBottom: spacing.xxl },
  caption: { ...typography.caption },
  metaRow: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm, marginTop: spacing.xs },
  conflictRow: { paddingVertical: spacing.xs },
  actions: { gap: spacing.md },
});
