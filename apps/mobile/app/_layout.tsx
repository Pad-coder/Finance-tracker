import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Stack, useRouter, useSegments } from "expo-router";
import { StatusBar } from "expo-status-bar";
import React, { useEffect, useState } from "react";
import { ActivityIndicator, StyleSheet, Text, useColorScheme, View } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { authApi } from "../src/auth/runtime";
import { ErrorBoundary } from "../src/components/ErrorBoundary";
import { subscribeSyncCompleted } from "../src/db/runtime";
import { useAuthStore } from "../src/store/useAuthStore";
import { getTheme, spacing, typography } from "../src/theme/tokens";

function AuthBootstrapGate({ children }: { children: React.ReactNode }) {
  const status = useAuthStore((s) => s.status);
  const setAuthenticated = useAuthStore((s) => s.setAuthenticated);
  const setUnauthenticated = useAuthStore((s) => s.setUnauthenticated);
  const segments = useSegments();
  const router = useRouter();
  const colorScheme = useColorScheme();
  const theme = getTheme(colorScheme);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const session = await authApi.restoreSession();
        if (!active) {
          return;
        }
        if (session) {
          setAuthenticated(session.user, session.sessionId);
        } else {
          setUnauthenticated();
        }
      } catch {
        if (active) {
          setUnauthenticated();
        }
      }
    })();

    return () => {
      active = false;
    };
  }, [setAuthenticated, setUnauthenticated]);

  useEffect(() => {
    if (status === "hydrating") {
      return;
    }
    const inAuthGroup = segments[0] === "(auth)";
    if (status === "unauthenticated" && !inAuthGroup) {
      router.replace("/(auth)/login");
    } else if (status === "authenticated" && inAuthGroup) {
      router.replace("/(app)/(tabs)");
    }
  }, [status, segments, router]);

  if (status === "hydrating") {
    return (
      <View style={[styles.loadingContainer, { backgroundColor: theme.colors.background }]}>
        <ActivityIndicator size="large" color={theme.colors.primary} />
        <Text style={[styles.loadingText, { color: theme.colors.textMuted }]}>
          Restoring session…
        </Text>
      </View>
    );
  }

  return <>{children}</>;
}

export default function RootLayout() {
  const colorScheme = useColorScheme();
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            retry: 1,
            staleTime: 30_000,
          },
        },
      }),
  );

  useEffect(() => {
    return subscribeSyncCompleted((syncedUserId) => {
      void queryClient.invalidateQueries({ queryKey: ["local", "accounts", syncedUserId] });
      void queryClient.invalidateQueries({ queryKey: ["local", "categories", syncedUserId] });
      void queryClient.invalidateQueries({ queryKey: ["local", "creditCards", syncedUserId] });
      void queryClient.invalidateQueries({ queryKey: ["local", "transactions", syncedUserId] });
      void queryClient.invalidateQueries({ queryKey: ["local", "statements", syncedUserId] });
      void queryClient.invalidateQueries({ queryKey: ["local", "savingsGoals", syncedUserId] });
      void queryClient.invalidateQueries({ queryKey: ["local", "budgets", syncedUserId] });
      void queryClient.invalidateQueries({ queryKey: ["local", "emis", syncedUserId] });
      void queryClient.invalidateQueries({ queryKey: ["local", "subscriptions", syncedUserId] });
      void queryClient.invalidateQueries({ queryKey: ["local", "reminders", syncedUserId] });
      void queryClient.invalidateQueries({ queryKey: ["dashboard", syncedUserId] });
    });
  }, [queryClient]);

  return (
    <ErrorBoundary>
      <SafeAreaProvider>
        <QueryClientProvider client={queryClient}>
          <StatusBar style={colorScheme === "dark" ? "light" : "dark"} />
          <AuthBootstrapGate>
            <Stack screenOptions={{ headerShown: false }} />
          </AuthBootstrapGate>
        </QueryClientProvider>
      </SafeAreaProvider>
    </ErrorBoundary>
  );
}

const styles = StyleSheet.create({
  loadingContainer: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: spacing.md,
  },
  loadingText: {
    ...typography.body,
  },
});
