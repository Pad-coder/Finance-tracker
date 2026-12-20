import { Link } from "expo-router";
import { useState } from "react";
import {
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  useColorScheme,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { ApiClientError } from "../../src/api/client";
import { registerFormSchema } from "../../src/auth/auth-validation";
import { authApi } from "../../src/auth/runtime";
import { AnimatedEntrance } from "../../src/components/AnimatedEntrance";
import { ErrorBanner, FormField, PrimaryButton } from "../../src/components/FormPrimitives";
import { RupeeLedgerLogo } from "../../src/components/RupeeLedgerLogo";
import { useAuthStore } from "../../src/store/useAuthStore";
import { getTheme, radii, spacing, typography } from "../../src/theme/tokens";

export default function RegisterScreen() {
  const theme = getTheme(useColorScheme());
  const setAuthenticated = useAuthStore((s) => s.setAuthenticated);

  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [fieldErrors, setFieldErrors] = useState<{
    fullName?: string;
    email?: string;
    password?: string;
  }>({});
  const [apiError, setApiError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleRegister = async () => {
    setApiError(null);
    const parsed = registerFormSchema.safeParse({ fullName, email, password });
    if (!parsed.success) {
      const nextErrors: { fullName?: string; email?: string; password?: string } = {};
      for (const issue of parsed.error.issues) {
        if (issue.path[0] === "fullName") {
          nextErrors.fullName = issue.message;
        }
        if (issue.path[0] === "email") {
          nextErrors.email = issue.message;
        }
        if (issue.path[0] === "password") {
          nextErrors.password = issue.message;
        }
      }
      setFieldErrors(nextErrors);
      return;
    }

    setFieldErrors({});
    setSubmitting(true);
    try {
      const result = await authApi.register(parsed.data);
      setAuthenticated(result.user, result.sessionId);
    } catch (err) {
      if (err instanceof ApiClientError) {
        if (err.status === 409 && err.code === "EMAIL_ALREADY_EXISTS") {
          setApiError("An account with this email already exists. Please sign in instead.");
        } else {
          setApiError(err.message);
        }
      } else {
        setApiError(
          "Account request finished, but your session could not be saved on this device.",
        );
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: theme.colors.background }]}>
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
        <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
          <AnimatedEntrance>
            <View style={styles.brandBlock}>
              <RupeeLedgerLogo size={52} showWordmark subtitle="Private INR Wealth & Ledger" />
            </View>

            <View
              style={[
                styles.card,
                theme.shadows.md,
                { backgroundColor: theme.colors.card, borderColor: theme.colors.border },
              ]}
            >
              <Text style={[styles.title, { color: theme.colors.text }]}>Create Account</Text>
              <Text style={[styles.subtitle, { color: theme.colors.textMuted }]}>
                Zero-cost double-entry INR personal finance
              </Text>

              {apiError ? <ErrorBanner message={apiError} theme={theme} /> : null}

              <FormField
                label="Full Name"
                theme={theme}
                value={fullName}
                onChangeText={setFullName}
                placeholder="Your full name"
                autoComplete="name"
                error={fieldErrors.fullName}
                editable={!submitting}
              />

              <FormField
                label="Email"
                theme={theme}
                value={email}
                onChangeText={setEmail}
                placeholder="you@example.com"
                autoCapitalize="none"
                autoComplete="email"
                keyboardType="email-address"
                error={fieldErrors.email}
                editable={!submitting}
              />

              <FormField
                label="Password"
                theme={theme}
                value={password}
                onChangeText={setPassword}
                placeholder="Min 8 chars, letter + number"
                secureTextEntry
                autoComplete="new-password"
                error={fieldErrors.password}
                editable={!submitting}
              />

              <PrimaryButton
                title="Create Account"
                onPress={() => void handleRegister()}
                loading={submitting}
                icon="shield"
                theme={theme}
              />
            </View>

            <View style={styles.footer}>
              <Text style={[styles.footerText, { color: theme.colors.textMuted }]}>
                Already have an account?{" "}
              </Text>
              <Link href="/(auth)/login" style={[styles.link, { color: theme.colors.accentText }]}>
                Sign in
              </Link>
            </View>
          </AnimatedEntrance>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  flex: { flex: 1 },
  scroll: {
    flexGrow: 1,
    justifyContent: "center",
    padding: spacing.xl,
  },
  brandBlock: {
    marginBottom: spacing.xl,
  },
  card: {
    borderWidth: 1,
    borderRadius: radii.xl,
    padding: spacing.xl,
  },
  title: {
    ...typography.title,
    marginBottom: spacing.xs,
  },
  subtitle: {
    ...typography.body,
    marginBottom: spacing.xl,
  },
  footer: {
    flexDirection: "row",
    justifyContent: "center",
    alignItems: "center",
    marginTop: spacing.xl,
  },
  footerText: {
    ...typography.body,
  },
  link: {
    ...typography.subheading,
  },
});
