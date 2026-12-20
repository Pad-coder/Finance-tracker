import type { ReactNode } from "react";
import { StyleSheet, Text, useColorScheme, View } from "react-native";
import { getTheme, radii, spacing, typography } from "../theme/tokens";
import { AppIcon, type AppIconName } from "./AppIcon";

interface EmptyStateProps {
  icon: AppIconName;
  title: string;
  description: string;
  actions?: ReactNode;
}

export function EmptyState({ icon, title, description, actions }: EmptyStateProps) {
  const theme = getTheme(useColorScheme());

  return (
    <View style={styles.container}>
      <View style={[styles.iconWell, { backgroundColor: theme.colors.accentBg }]}>
        <AppIcon name={icon} size={22} color={theme.colors.accentText} />
      </View>
      <Text style={[styles.title, { color: theme.colors.text }]}>{title}</Text>
      <Text style={[styles.desc, { color: theme.colors.textMuted }]}>{description}</Text>
      {actions ? <View style={styles.actions}>{actions}</View> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    alignItems: "center",
    paddingVertical: spacing.lg,
    paddingHorizontal: spacing.md,
    gap: spacing.sm,
  },
  iconWell: {
    width: 48,
    height: 48,
    borderRadius: radii.lg,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: spacing.xs,
  },
  title: {
    ...typography.subheading,
    textAlign: "center",
  },
  desc: {
    ...typography.caption,
    textAlign: "center",
    maxWidth: 300,
  },
  actions: {
    width: "100%",
    marginTop: spacing.sm,
    gap: spacing.sm,
  },
});
