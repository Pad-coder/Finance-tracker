import { useQueryClient } from "@tanstack/react-query";
import { Stack } from "expo-router";
import { useCallback } from "react";
import { useColorScheme } from "react-native";
import { useAutoSmsIngestion } from "../../src/imports/native-sms";
import { useAuthStore } from "../../src/store/useAuthStore";
import { getTheme, typography } from "../../src/theme/tokens";

export default function AppLayout() {
  const theme = getTheme(useColorScheme());
  const queryClient = useQueryClient();
  const userId = useAuthStore((s) => s.user?.id ?? null);

  const handleNewSms = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ["imports-candidates"] });
    void queryClient.invalidateQueries({ queryKey: ["imports-discovered-cards"] });
  }, [queryClient]);

  useAutoSmsIngestion(userId, handleNewSms);

  return (
    <Stack
      screenOptions={{
        headerStyle: { backgroundColor: theme.colors.card },
        headerShadowVisible: false,
        headerTintColor: theme.colors.text,
        headerTitleStyle: { ...typography.heading, color: theme.colors.text },
        contentStyle: { backgroundColor: theme.colors.background },
        animation: "slide_from_right",
      }}
    >
      <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
      <Stack.Screen
        name="add-transaction"
        options={{
          title: "Record Transaction",
          presentation: "modal",
          animation: "slide_from_bottom",
        }}
      />
      <Stack.Screen name="analytics" options={{ title: "Analytics & Net Worth" }} />
      <Stack.Screen name="reminders" options={{ title: "Reminders & Alerts" }} />
      <Stack.Screen name="more/imports" options={{ title: "Imports & SMS Review" }} />
      <Stack.Screen name="settings" options={{ title: "Profile & Settings" }} />
    </Stack>
  );
}
