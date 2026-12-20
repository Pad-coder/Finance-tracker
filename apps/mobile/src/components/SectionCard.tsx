import type { ReactNode } from "react";
import { Pressable, StyleSheet, Text, useColorScheme, View } from "react-native";
import { getTheme, radii, spacing, TABULAR_NUMS_STYLE, typography } from "../theme/tokens";
import { AppIcon, type AppIconName } from "./AppIcon";
import { MoneyText } from "./MoneyText";

export function SectionCard({
  title,
  actionLabel,
  onActionPress,
  children,
  noPaddingBottom = false,
}: {
  title?: string;
  actionLabel?: string;
  onActionPress?: () => void;
  children: ReactNode;
  noPaddingBottom?: boolean;
}) {
  const theme = getTheme(useColorScheme());
  return (
    <View
      style={[
        styles.card,
        theme.shadows.sm,
        {
          backgroundColor: theme.colors.card,
          borderColor: theme.colors.border,
          paddingBottom: noPaddingBottom ? spacing.sm : spacing.lg,
        },
      ]}
    >
      {title ? (
        <View style={styles.cardHeader}>
          <Text style={[styles.title, { color: theme.colors.text }]}>{title}</Text>
          {actionLabel && onActionPress ? (
            <Pressable onPress={onActionPress} accessibilityRole="button" hitSlop={8}>
              <Text style={[styles.actionLink, { color: theme.colors.accentText }]}>
                {actionLabel}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
      {children}
    </View>
  );
}

export function MetricRow({
  label,
  paise,
  subtext,
  accentColor,
  icon,
  iconBg,
  iconColor,
  showDivider = false,
}: {
  label: string;
  paise: string;
  subtext?: string;
  accentColor?: string;
  icon?: AppIconName;
  iconBg?: string;
  iconColor?: string;
  showDivider?: boolean;
}) {
  const theme = getTheme(useColorScheme());
  return (
    <View
      style={[
        styles.row,
        showDivider
          ? { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.colors.border }
          : null,
      ]}
    >
      {icon ? (
        <View style={[styles.iconBox, { backgroundColor: iconBg ?? theme.colors.cardElevated }]}>
          <AppIcon name={icon} size={18} color={iconColor ?? theme.colors.primary} />
        </View>
      ) : null}
      <View style={styles.labelCol}>
        <Text style={[styles.label, { color: theme.colors.text }]} numberOfLines={1}>
          {label}
        </Text>
        {subtext ? (
          <Text style={[styles.subtext, { color: theme.colors.textMuted }]} numberOfLines={1}>
            {subtext}
          </Text>
        ) : null}
      </View>
      <MoneyText
        paise={paise}
        style={[styles.value, TABULAR_NUMS_STYLE, { color: accentColor ?? theme.colors.text }]}
      />
    </View>
  );
}

export function StatusPill({
  label,
  tone = "neutral",
}: {
  label: string;
  tone?: "neutral" | "success" | "danger" | "warning" | "gold";
}) {
  const theme = getTheme(useColorScheme());
  const map = {
    neutral: { bg: theme.colors.cardElevated, text: theme.colors.textMuted },
    success: { bg: theme.colors.successBg, text: theme.colors.success },
    danger: { bg: theme.colors.dangerBg, text: theme.colors.danger },
    warning: { bg: theme.colors.warningBg, text: theme.colors.warning },
    gold: { bg: theme.colors.accentBg, text: theme.colors.accentText },
  }[tone];

  return (
    <View style={[styles.pill, { backgroundColor: map.bg }]}>
      <Text style={[styles.pillText, { color: map.text }]}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderWidth: 1,
    borderRadius: radii.lg,
    padding: spacing.lg,
    marginBottom: spacing.md,
    gap: spacing.sm,
  },
  cardHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: spacing.xs,
  },
  title: {
    ...typography.subheading,
  },
  actionLink: {
    ...typography.label,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: spacing.sm,
    gap: spacing.md,
  },
  iconBox: {
    width: 38,
    height: 38,
    borderRadius: radii.md,
    alignItems: "center",
    justifyContent: "center",
  },
  labelCol: {
    flex: 1,
    gap: 2,
  },
  label: {
    ...typography.body,
    fontWeight: "500",
  },
  subtext: {
    ...typography.caption,
  },
  value: {
    ...typography.subheading,
  },
  pill: {
    paddingHorizontal: spacing.sm,
    paddingVertical: 3,
    borderRadius: radii.pill,
    alignSelf: "flex-start",
  },
  pillText: {
    ...typography.caption,
    fontWeight: "600",
  },
});
