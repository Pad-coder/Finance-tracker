import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { palette, radii, spacing, typography } from "../theme/tokens";

interface ErrorBoundaryState {
  hasError: boolean;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  public override state: ErrorBoundaryState = { hasError: false };

  public static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  public override componentDidCatch(): void {
    // Deliberately avoid logging raw error payloads that may hold sensitive values
  }

  private handleReset = (): void => {
    this.setState({ hasError: false });
  };

  public override render(): React.ReactNode {
    if (this.state.hasError) {
      return (
        <View style={styles.container} accessibilityRole="alert">
          <Text style={styles.title}>Something went wrong</Text>
          <Text style={styles.body}>
            An unexpected error occurred. Your account data on the server is safe.
          </Text>
          <Pressable
            style={styles.button}
            onPress={this.handleReset}
            accessibilityRole="button"
            accessibilityLabel="Try again"
          >
            <Text style={styles.buttonText}>Try Again</Text>
          </Pressable>
        </View>
      );
    }

    return this.props.children;
  }
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: spacing.xl,
    backgroundColor: palette.surfaceAlt,
  },
  title: {
    ...typography.heading,
    color: palette.ink,
    marginBottom: spacing.sm,
  },
  body: {
    ...typography.body,
    color: palette.inkMuted,
    textAlign: "center",
    marginBottom: spacing.xl,
  },
  button: {
    backgroundColor: palette.brand,
    paddingHorizontal: spacing.xl,
    paddingVertical: spacing.md,
    borderRadius: radii.md,
  },
  buttonText: {
    ...typography.subheading,
    color: "#FFFFFF",
  },
});
