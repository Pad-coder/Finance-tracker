import { Stack } from "expo-router";
import { useColorScheme } from "react-native";
import { getTheme, typography } from "../../src/theme/tokens";

export default function AppLayout() {
  const theme = getTheme(useColorScheme());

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
