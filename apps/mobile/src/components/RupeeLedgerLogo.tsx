import { StyleSheet, Text, useColorScheme, View } from "react-native";
import { Line, Path, Rect, Svg } from "react-native-svg";
import { palette, spacing, typography } from "../theme/tokens";

interface RupeeLedgerLogoProps {
  size?: number;
  variant?: "auto" | "light" | "dark";
  showWordmark?: boolean;
  subtitle?: string;
}

/**
 * Custom RupeeLedger scalable vector emblem:
 * Vertical ledger spine + geometric R monogram + twin Rupee crossbars.
 */
export function RupeeLedgerLogo({
  size = 44,
  variant = "auto",
  showWordmark = false,
  subtitle,
}: RupeeLedgerLogoProps) {
  const scheme = useColorScheme();
  const isDark = variant === "dark" || (variant === "auto" && scheme === "dark");

  const tileBg = isDark ? palette.midnightNavyElevated : palette.midnightNavy;
  const ringStroke = palette.champagneGold;
  const wordmarkColor = isDark ? palette.obsidianInk : palette.ivoryInk;
  const subColor = isDark ? palette.obsidianInkMuted : palette.ivoryInkMuted;

  return (
    <View style={styles.row} accessibilityLabel="RupeeLedger">
      <Svg width={size} height={size} viewBox="0 0 64 64">
        <Rect width="64" height="64" rx="16" fill={tileBg} />
        <Rect
          x="2.5"
          y="2.5"
          width="59"
          height="59"
          rx="14"
          fill="none"
          stroke={ringStroke}
          strokeOpacity="0.4"
          strokeWidth="1.25"
        />
        <Rect x="13" y="13" width="3.5" height="38" rx="1.75" fill={palette.champagneGoldLight} />
        <Line
          x1="19"
          y1="47"
          x2="50"
          y2="47"
          stroke={palette.champagneGoldLight}
          strokeOpacity="0.38"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
        <Path
          d="M21 15H36.8C43.6 15 48 19 48 25.1C48 30 44.8 33.4 39.5 34.5L48.2 44.5H41L32.8 34.8H26V44.5H21V15ZM26 19.7V30.3H36C40.2 30.3 42.8 28.2 42.8 25.1C42.8 21.9 40.2 19.7 36 19.7H26Z"
          fill="#F7F4EE"
        />
        <Line
          x1="19.5"
          y1="22.8"
          x2="40.5"
          y2="22.8"
          stroke={palette.champagneGoldLight}
          strokeWidth="2.1"
          strokeLinecap="round"
        />
        <Line
          x1="19.5"
          y1="26.8"
          x2="39"
          y2="26.8"
          stroke={palette.champagneGoldLight}
          strokeWidth="2.1"
          strokeLinecap="round"
        />
      </Svg>

      {showWordmark ? (
        <View style={styles.wordmarkCol}>
          <View style={styles.titleRow}>
            <Text style={[styles.wordmark, { color: wordmarkColor }]}>Rupee</Text>
            <Text style={[styles.wordmarkGold, { color: palette.champagneGold }]}>Ledger</Text>
          </View>
          {subtitle ? (
            <Text style={[styles.subtitle, { color: subColor }]} numberOfLines={1}>
              {subtitle}
            </Text>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
  },
  wordmarkCol: {
    gap: 1,
  },
  titleRow: {
    flexDirection: "row",
    alignItems: "baseline",
  },
  wordmark: {
    ...typography.heading,
    letterSpacing: -0.4,
  },
  wordmarkGold: {
    ...typography.heading,
    letterSpacing: -0.4,
  },
  subtitle: {
    ...typography.caption,
  },
});
