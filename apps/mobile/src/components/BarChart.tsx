import { useEffect, useRef } from "react";
import { Animated, StyleSheet, Text, useColorScheme, View } from "react-native";
import { getTheme, radii, spacing, TABULAR_NUMS_STYLE, typography } from "../theme/tokens";
import { buildBigIntBarData } from "../utils/money-ui";
import { MoneyText } from "./MoneyText";

export function BarChart({
  items,
  barColor,
}: {
  items: ReadonlyArray<{ label: string; valuePaise: string; color?: string }>;
  barColor?: string;
}) {
  const theme = getTheme(useColorScheme());
  const data = buildBigIntBarData(items);
  const progress = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    progress.setValue(0);
    Animated.timing(progress, {
      toValue: 1,
      duration: 420,
      useNativeDriver: false,
    }).start();
  }, [items, progress]);

  if (data.length === 0) {
    return (
      <Text style={[styles.empty, { color: theme.colors.textMuted }]}>
        No chart data available yet.
      </Text>
    );
  }

  return (
    <View style={styles.container}>
      {data.map((datum, idx) => {
        const fillColor = items[idx]?.color ?? barColor ?? theme.colors.primary;
        const animatedWidth = progress.interpolate({
          inputRange: [0, 1],
          outputRange: ["0%", `${datum.widthPercent}%`],
        });

        return (
          <View key={datum.label} style={styles.row}>
            <View style={styles.headerRow}>
              <Text style={[styles.label, { color: theme.colors.text }]}>{datum.label}</Text>
              <MoneyText
                paise={datum.valuePaise}
                style={[styles.value, TABULAR_NUMS_STYLE, { color: theme.colors.text }]}
              />
            </View>
            <View style={[styles.track, { backgroundColor: theme.colors.cardElevated }]}>
              <Animated.View
                style={[
                  styles.fill,
                  {
                    width: animatedWidth,
                    backgroundColor: fillColor,
                  },
                ]}
              />
            </View>
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    gap: spacing.md,
  },
  row: {
    gap: spacing.xs,
  },
  headerRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  label: {
    ...typography.caption,
    fontWeight: "500",
  },
  value: {
    ...typography.caption,
    fontWeight: "600",
  },
  track: {
    height: 10,
    borderRadius: radii.pill,
    overflow: "hidden",
  },
  fill: {
    height: "100%",
    borderRadius: radii.pill,
  },
  empty: {
    ...typography.caption,
    paddingVertical: spacing.sm,
  },
});
