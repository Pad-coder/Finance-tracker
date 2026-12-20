import { useEffect, useRef } from "react";
import { Animated, Platform, StyleSheet, useColorScheme, View } from "react-native";
import { getTheme, radii, spacing } from "../theme/tokens";

export function SkeletonBox({
  width = "100%",
  height = 16,
  borderRadius = radii.sm,
}: {
  width?: number | `${number}%`;
  height?: number;
  borderRadius?: number;
}) {
  const theme = getTheme(useColorScheme());
  const pulse = useRef(new Animated.Value(0.45)).current;

  useEffect(() => {
    const anim = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, {
          toValue: 0.9,
          duration: 750,
          useNativeDriver: Platform.OS !== "web",
        }),
        Animated.timing(pulse, {
          toValue: 0.45,
          duration: 750,
          useNativeDriver: Platform.OS !== "web",
        }),
      ]),
    );
    anim.start();
    return () => {
      anim.stop();
    };
  }, [pulse]);

  return (
    <Animated.View
      style={{
        width,
        height,
        borderRadius,
        backgroundColor: theme.colors.cardElevated,
        opacity: pulse,
      }}
    />
  );
}

export function SkeletonCard({ rows = 3 }: { rows?: number }) {
  const theme = getTheme(useColorScheme());
  return (
    <View
      style={[
        styles.card,
        { backgroundColor: theme.colors.card, borderColor: theme.colors.border },
      ]}
    >
      <SkeletonBox width="42%" height={18} />
      {Array.from({ length: rows }).map((_, idx) => (
        <View key={idx} style={styles.row}>
          <SkeletonBox width="55%" height={14} />
          <SkeletonBox width="24%" height={14} />
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderWidth: 1,
    borderRadius: radii.lg,
    padding: spacing.lg,
    gap: spacing.md,
    marginBottom: spacing.md,
  },
  row: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
});
