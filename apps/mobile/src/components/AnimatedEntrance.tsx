import { useEffect, useRef, type ReactNode } from "react";
import { AccessibilityInfo, Animated, Platform } from "react-native";

interface AnimatedEntranceProps {
  children: ReactNode;
  delayMs?: number;
}

/**
 * Subtle 220ms fade + 8px vertical entrance that honors OS Reduce Motion.
 */
export function AnimatedEntrance({ children, delayMs = 0 }: AnimatedEntranceProps) {
  const opacity = useRef(new Animated.Value(0)).current;
  const translateY = useRef(new Animated.Value(8)).current;

  useEffect(() => {
    let active = true;
    void AccessibilityInfo.isReduceMotionEnabled()
      .then((reduced) => {
        if (!active) return;
        if (reduced) {
          opacity.setValue(1);
          translateY.setValue(0);
          return;
        }
        Animated.parallel([
          Animated.timing(opacity, {
            toValue: 1,
            duration: 220,
            delay: delayMs,
            useNativeDriver: Platform.OS !== "web",
          }),
          Animated.timing(translateY, {
            toValue: 0,
            duration: 220,
            delay: delayMs,
            useNativeDriver: Platform.OS !== "web",
          }),
        ]).start();
      })
      .catch(() => {
        opacity.setValue(1);
        translateY.setValue(0);
      });

    return () => {
      active = false;
    };
  }, [delayMs, opacity, translateY]);

  return <Animated.View style={{ opacity, transform: [{ translateY }] }}>{children}</Animated.View>;
}
