import { useRouter } from "expo-router";
import { Pressable, ScrollView, StyleSheet, Text, useColorScheme, View } from "react-native";
import { AnimatedEntrance } from "../../../src/components/AnimatedEntrance";
import { AppIcon, type AppIconName } from "../../../src/components/AppIcon";
import { RupeeLedgerLogo } from "../../../src/components/RupeeLedgerLogo";
import { SectionCard } from "../../../src/components/SectionCard";
import { StatusBanner } from "../../../src/components/StatusBanner";
import { useAuthStore } from "../../../src/store/useAuthStore";
import { getTheme, radii, spacing, typography } from "../../../src/theme/tokens";

export default function MoreScreen() {
  const theme = getTheme(useColorScheme());
  const router = useRouter();
  const user = useAuthStore((s) => s.user);

  const navItems: ReadonlyArray<{
    title: string;
    subtitle: string;
    icon: AppIconName;
    route: "/(app)/more/imports" | "/(app)/analytics" | "/(app)/reminders" | "/(app)/settings";
    highlight?: boolean;
  }> = [
    {
      title: "Imports & SMS Review",
      subtitle: "Paste alerts, upload CSV statements & review duplicates",
      icon: "upload",
      route: "/(app)/more/imports",
      highlight: true,
    },
    {
      title: "Analytics & Net Worth",
      subtitle: "Cash flow breakdown & completed-month net worth history",
      icon: "trendingUp",
      route: "/(app)/analytics",
    },
    {
      title: "Reminders & Alerts",
      subtitle: "Upcoming EMI, credit card due & subscription alerts",
      icon: "bell",
      route: "/(app)/reminders",
    },
    {
      title: "Profile, Sync & Settings",
      subtitle: "Offline outbox inspector, biometric check & sign out",
      icon: "settings",
      route: "/(app)/settings",
    },
  ];

  return (
    <ScrollView
      style={[styles.container, { backgroundColor: theme.colors.background }]}
      contentContainerStyle={styles.content}
    >
      <StatusBanner />

      <AnimatedEntrance>
        <SectionCard>
          <RupeeLedgerLogo
            size={44}
            showWordmark
            subtitle={`${user?.fullName ?? "Member"} · ${user?.currency ?? "INR"}`}
          />
          <Text style={[styles.emailText, { color: theme.colors.textMuted }]}>
            {user?.email} · {user?.timezone ?? "Asia/Kolkata"}
          </Text>
        </SectionCard>
      </AnimatedEntrance>

      <AnimatedEntrance delayMs={60}>
        <SectionCard title="Tools & Preferences" noPaddingBottom>
          {navItems.map((item, idx) => (
            <Pressable
              key={item.route}
              onPress={() => router.push(item.route)}
              accessibilityRole="button"
              accessibilityLabel={item.title}
              style={({ pressed }) => [
                styles.navRow,
                idx < navItems.length - 1
                  ? {
                      borderBottomWidth: StyleSheet.hairlineWidth,
                      borderBottomColor: theme.colors.border,
                    }
                  : null,
                { opacity: pressed ? 0.75 : 1 },
              ]}
            >
              <View
                style={[
                  styles.iconWell,
                  {
                    backgroundColor: item.highlight
                      ? theme.colors.accentBg
                      : theme.colors.cardElevated,
                  },
                ]}
              >
                <AppIcon
                  name={item.icon}
                  size={19}
                  color={item.highlight ? theme.colors.accentText : theme.colors.text}
                />
              </View>
              <View style={styles.navText}>
                <Text style={[styles.navTitle, { color: theme.colors.text }]}>{item.title}</Text>
                <Text style={[styles.navSubtitle, { color: theme.colors.textMuted }]}>
                  {item.subtitle}
                </Text>
              </View>
              <AppIcon name="chevronRight" size={18} color={theme.colors.textSubtle} />
            </Pressable>
          ))}
        </SectionCard>
      </AnimatedEntrance>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { padding: spacing.lg, gap: spacing.xs, paddingBottom: spacing.xxl },
  emailText: { ...typography.caption, marginTop: spacing.xs },
  navRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: spacing.md,
    gap: spacing.md,
  },
  iconWell: {
    width: 40,
    height: 40,
    borderRadius: radii.md,
    alignItems: "center",
    justifyContent: "center",
  },
  navText: { flex: 1, gap: 2 },
  navTitle: { ...typography.subheading },
  navSubtitle: { ...typography.caption },
});
