import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type TextInputProps,
} from "react-native";
import { getTheme, radii, spacing, typography } from "../theme/tokens";
import { AppIcon, type AppIconName } from "./AppIcon";

type Theme = ReturnType<typeof getTheme>;

interface FormFieldProps extends TextInputProps {
  label: string;
  error?: string;
  theme: Theme;
}

export function FormField({ label, error, theme, ...inputProps }: FormFieldProps) {
  return (
    <View style={styles.fieldGroup}>
      <Text style={[styles.label, { color: theme.colors.text }]}>{label}</Text>
      <TextInput
        {...inputProps}
        accessibilityLabel={label}
        placeholderTextColor={theme.colors.textSubtle}
        style={[
          styles.input,
          {
            backgroundColor: theme.colors.card,
            color: theme.colors.text,
            borderColor: error ? theme.colors.danger : theme.colors.border,
          },
          inputProps.multiline ? styles.inputMultiline : null,
          inputProps.style,
        ]}
      />
      {error ? (
        <Text style={[styles.errorText, { color: theme.colors.danger }]} accessibilityRole="alert">
          {error}
        </Text>
      ) : null}
    </View>
  );
}

interface PrimaryButtonProps {
  title: string;
  onPress: () => void;
  loading?: boolean;
  disabled?: boolean;
  theme: Theme;
  variant?: "primary" | "secondary" | "accent" | "danger";
  icon?: AppIconName;
  compact?: boolean;
}

export function PrimaryButton({
  title,
  onPress,
  loading = false,
  disabled = false,
  theme,
  variant = "primary",
  icon,
  compact = false,
}: PrimaryButtonProps) {
  const isDisabled = disabled || loading;

  const paletteStyle = (() => {
    switch (variant) {
      case "secondary":
        return {
          bg: theme.colors.card,
          border: theme.colors.borderStrong,
          borderWidth: 1,
          text: theme.colors.text,
        };
      case "accent":
        return {
          bg: theme.colors.accent,
          border: theme.colors.accent,
          borderWidth: 0,
          text: "#0B132B",
        };
      case "danger":
        return {
          bg: theme.colors.dangerBg,
          border: theme.colors.danger,
          borderWidth: 1,
          text: theme.colors.danger,
        };
      case "primary":
      default:
        return {
          bg: theme.colors.primary,
          border: theme.colors.primary,
          borderWidth: 0,
          text: theme.colors.primaryText,
        };
    }
  })();

  return (
    <Pressable
      onPress={onPress}
      disabled={isDisabled}
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityState={{ disabled: isDisabled, busy: loading }}
      style={({ pressed }) => [
        styles.button,
        compact ? styles.buttonCompact : null,
        {
          backgroundColor: paletteStyle.bg,
          borderColor: paletteStyle.border,
          borderWidth: paletteStyle.borderWidth,
          opacity: isDisabled ? 0.55 : pressed ? 0.88 : 1,
          transform: [{ scale: pressed && !isDisabled ? 0.985 : 1 }],
        },
      ]}
    >
      {loading ? (
        <ActivityIndicator color={paletteStyle.text} size="small" />
      ) : (
        <View style={styles.btnContent}>
          {icon ? <AppIcon name={icon} size={compact ? 16 : 18} color={paletteStyle.text} /> : null}
          <Text
            style={[
              compact ? styles.buttonTextCompact : styles.buttonText,
              { color: paletteStyle.text },
            ]}
          >
            {title}
          </Text>
        </View>
      )}
    </Pressable>
  );
}

export function ChipSelector<T extends string>({
  items,
  selected,
  onSelect,
  theme,
}: {
  items: ReadonlyArray<{ value: T; label: string }>;
  selected: T | "";
  onSelect: (value: T) => void;
  theme: Theme;
}) {
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      style={styles.chipRow}
      keyboardShouldPersistTaps="handled"
    >
      {items.map((item) => {
        const active = selected === item.value;
        return (
          <Pressable
            key={item.value}
            onPress={() => onSelect(item.value)}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
            style={({ pressed }) => [
              styles.chip,
              {
                backgroundColor: active ? theme.colors.primary : theme.colors.card,
                borderColor: active ? theme.colors.primary : theme.colors.border,
                opacity: pressed ? 0.85 : 1,
              },
            ]}
          >
            <Text
              style={[
                styles.chipText,
                { color: active ? theme.colors.primaryText : theme.colors.text },
              ]}
            >
              {item.label}
            </Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

export function SegmentedControl<T extends string>({
  items,
  selected,
  onSelect,
  theme,
}: {
  items: ReadonlyArray<{ value: T; label: string }>;
  selected: T;
  onSelect: (value: T) => void;
  theme: Theme;
}) {
  return (
    <View
      style={[
        styles.segmentTrack,
        { backgroundColor: theme.colors.cardElevated, borderColor: theme.colors.border },
      ]}
    >
      {items.map((item) => {
        const active = selected === item.value;
        return (
          <Pressable
            key={item.value}
            onPress={() => onSelect(item.value)}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
            style={[
              styles.segmentItem,
              active ? { backgroundColor: theme.colors.card, ...theme.shadows.sm } : undefined,
            ]}
          >
            <Text
              style={[
                styles.segmentLabel,
                { color: active ? theme.colors.text : theme.colors.textMuted },
              ]}
              numberOfLines={1}
            >
              {item.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export function ErrorBanner({ message, theme }: { message: string; theme: Theme }) {
  return (
    <View
      style={[
        styles.banner,
        { backgroundColor: theme.colors.dangerBg, borderColor: theme.colors.danger },
      ]}
      accessibilityRole="alert"
    >
      <AppIcon name="alertCircle" size={18} color={theme.colors.danger} />
      <Text style={[styles.bannerText, { color: theme.colors.danger }]}>{message}</Text>
    </View>
  );
}

export function SuccessBanner({ message, theme }: { message: string; theme: Theme }) {
  return (
    <View
      style={[
        styles.banner,
        { backgroundColor: theme.colors.successBg, borderColor: theme.colors.success },
      ]}
      accessibilityRole="text"
    >
      <AppIcon name="check" size={18} color={theme.colors.success} />
      <Text style={[styles.bannerText, { color: theme.colors.success }]}>{message}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  fieldGroup: {
    marginBottom: spacing.md,
  },
  label: {
    ...typography.label,
    marginBottom: spacing.xs,
  },
  input: {
    ...typography.body,
    borderWidth: 1,
    borderRadius: radii.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
    minHeight: 48,
  },
  inputMultiline: {
    minHeight: 96,
    textAlignVertical: "top",
  },
  errorText: {
    ...typography.caption,
    marginTop: spacing.xs,
  },
  button: {
    borderRadius: radii.md,
    minHeight: 48,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
  },
  buttonCompact: {
    minHeight: 40,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  btnContent: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: spacing.sm,
  },
  buttonText: {
    ...typography.subheading,
  },
  buttonTextCompact: {
    ...typography.label,
  },
  chipRow: {
    flexGrow: 0,
  },
  chip: {
    borderWidth: 1,
    borderRadius: radii.pill,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    marginRight: spacing.sm,
    minHeight: 38,
    justifyContent: "center",
  },
  chipText: {
    ...typography.label,
  },
  segmentTrack: {
    flexDirection: "row",
    padding: 4,
    borderRadius: radii.md,
    borderWidth: 1,
    gap: 4,
  },
  segmentItem: {
    flex: 1,
    minHeight: 38,
    borderRadius: radii.sm,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: spacing.sm,
  },
  segmentLabel: {
    ...typography.label,
  },
  banner: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    borderWidth: 1,
    borderRadius: radii.md,
    padding: spacing.md,
    marginBottom: spacing.md,
  },
  bannerText: {
    ...typography.caption,
    flex: 1,
  },
});
