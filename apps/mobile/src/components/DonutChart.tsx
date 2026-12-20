import { StyleSheet, Text, useColorScheme, View } from "react-native";
import { Circle, G, Svg } from "react-native-svg";
import { getTheme, spacing, TABULAR_NUMS_STYLE, typography } from "../theme/tokens";
import { MoneyText } from "./MoneyText";

export interface DonutSlice {
  label: string;
  valuePaise: string;
  color: string;
}

/**
 * Pure BigInt-proportional segmented SVG donut chart with crisp legend rows.
 */
export function DonutChart({
  slices,
  centerLabel,
  centerPaise,
  size = 168,
}: {
  slices: ReadonlyArray<DonutSlice>;
  centerLabel: string;
  centerPaise: string;
  size?: number;
}) {
  const theme = getTheme(useColorScheme());
  const strokeWidth = 18;
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;

  const nonZero = slices
    .map((s) => ({
      ...s,
      abs: (() => {
        if (!/^-?\d+$/.test(s.valuePaise)) return 0n;
        const v = BigInt(s.valuePaise);
        return v < 0n ? -v : v;
      })(),
    }))
    .filter((s) => s.abs > 0n);

  const total = nonZero.reduce((sum, s) => sum + s.abs, 0n);

  if (total === 0n) {
    return (
      <Text style={[styles.empty, { color: theme.colors.textMuted }]}>
        No distribution data for this period yet.
      </Text>
    );
  }

  let accumulatedBps = 0;
  const segments = nonZero.map((item) => {
    const shareBps = Number((item.abs * 10_000n) / total);
    const shareRatio = shareBps / 10_000;
    const dashLength = Math.max(2, circumference * shareRatio - 3);
    const offset = circumference * (1 - accumulatedBps / 10_000);
    accumulatedBps += shareBps;
    return {
      ...item,
      percent: Math.round(shareBps / 100),
      dashArray: `${dashLength} ${circumference}`,
      dashOffset: offset,
    };
  });

  return (
    <View style={styles.wrapper}>
      <View style={styles.ringBox}>
        <Svg width={size} height={size}>
          <G rotation="-90" origin={`${size / 2}, ${size / 2}`}>
            <Circle
              cx={size / 2}
              cy={size / 2}
              r={radius}
              stroke={theme.colors.cardElevated}
              strokeWidth={strokeWidth}
              fill="none"
            />
            {segments.map((seg) => (
              <Circle
                key={seg.label}
                cx={size / 2}
                cy={size / 2}
                r={radius}
                stroke={seg.color}
                strokeWidth={strokeWidth}
                strokeDasharray={seg.dashArray}
                strokeDashoffset={seg.dashOffset}
                strokeLinecap="butt"
                fill="none"
              />
            ))}
          </G>
        </Svg>
        <View style={styles.centerOverlay}>
          <Text style={[styles.centerOverline, { color: theme.colors.textMuted }]}>
            {centerLabel}
          </Text>
          <MoneyText
            paise={centerPaise}
            style={[styles.centerValue, TABULAR_NUMS_STYLE, { color: theme.colors.text }]}
          />
        </View>
      </View>

      <View style={styles.legend}>
        {segments.map((seg) => (
          <View key={seg.label} style={styles.legendRow}>
            <View style={styles.legendLeft}>
              <View style={[styles.dot, { backgroundColor: seg.color }]} />
              <Text style={[styles.legendLabel, { color: theme.colors.text }]}>{seg.label}</Text>
              <Text style={[styles.legendPct, { color: theme.colors.textMuted }]}>
                {seg.percent}%
              </Text>
            </View>
            <MoneyText
              paise={seg.valuePaise}
              style={[styles.legendAmt, TABULAR_NUMS_STYLE, { color: theme.colors.text }]}
            />
          </View>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    alignItems: "center",
    gap: spacing.lg,
    paddingTop: spacing.xs,
  },
  ringBox: {
    position: "relative",
    alignItems: "center",
    justifyContent: "center",
  },
  centerOverlay: {
    position: "absolute",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: spacing.sm,
  },
  centerOverline: {
    ...typography.caption,
  },
  centerValue: {
    ...typography.subheading,
    fontWeight: "700",
  },
  legend: {
    width: "100%",
    gap: spacing.sm,
  },
  legendRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  legendLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
  },
  dot: {
    width: 10,
    height: 10,
    borderRadius: 5,
  },
  legendLabel: {
    ...typography.body,
    fontWeight: "500",
  },
  legendPct: {
    ...typography.caption,
  },
  legendAmt: {
    ...typography.label,
  },
  empty: {
    ...typography.caption,
    paddingVertical: spacing.sm,
  },
});
