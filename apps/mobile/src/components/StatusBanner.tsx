import { StyleSheet, Text, useColorScheme, View } from "react-native";
import { useUiStore } from "../store/useUiStore";
import { getTheme, radii, spacing, typography } from "../theme/tokens";
import { AppIcon } from "./AppIcon";

export function StatusBanner() {
  const theme = getTheme(useColorScheme());
  const isSyncing = useUiStore((s) => s.isSyncing);
  const pendingCount = useUiStore((s) => s.pendingOutboxCount);
  const failedCount = useUiStore((s) => s.failedOutboxCount);
  const message = useUiStore((s) => s.syncBannerMessage);

  const lines: string[] = [];
  if (isSyncing) {
    lines.push("Syncing with ledger…");
  } else if (message) {
    lines.push(message);
  }
  if (pendingCount > 0) {
    lines.push(`${pendingCount} queued offline`);
  }
  if (failedCount > 0) {
    lines.push(`${failedCount} need review`);
  }

  if (lines.length === 0) {
    return null;
  }

  const isAlert = failedCount > 0;
  return (
    <View
      accessibilityRole="text"
      style={[
        styles.banner,
        {
          backgroundColor: isAlert ? theme.colors.dangerBg : theme.colors.card,
          borderColor: isAlert ? theme.colors.danger : theme.colors.border,
        },
      ]}
    >
      <AppIcon
        name={isAlert ? "alertCircle" : "refresh"}
        size={15}
        color={isAlert ? theme.colors.danger : theme.colors.accentText}
      />
      <Text
        style={[styles.text, { color: isAlert ? theme.colors.danger : theme.colors.textMuted }]}
      >
        {lines.join(" · ")}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  banner: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    borderWidth: 1,
    borderRadius: radii.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    marginBottom: spacing.md,
  },
  text: {
    ...typography.caption,
    flex: 1,
  },
});
