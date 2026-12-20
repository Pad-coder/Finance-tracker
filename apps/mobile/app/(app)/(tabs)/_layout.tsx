import { Tabs } from "expo-router";
import { Platform, useColorScheme } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AppIcon } from "../../../src/components/AppIcon";
import { RupeeLedgerLogo } from "../../../src/components/RupeeLedgerLogo";
import { getTheme, typography } from "../../../src/theme/tokens";

export default function TabsLayout() {
  const theme = getTheme(useColorScheme());
  const insets = useSafeAreaInsets();
  const bottomPad = Math.max(insets.bottom, Platform.OS === "android" ? 8 : 6);

  return (
    <Tabs
      screenOptions={{
        headerStyle: {
          backgroundColor: theme.colors.card,
        },
        headerShadowVisible: false,
        headerTitleStyle: {
          ...typography.heading,
          color: theme.colors.text,
        },
        headerTintColor: theme.colors.text,
        tabBarStyle: {
          backgroundColor: theme.colors.tabBarBg,
          borderTopColor: theme.colors.border,
          borderTopWidth: 1,
          height: 58 + bottomPad,
          paddingTop: 6,
          paddingBottom: bottomPad,
        },
        tabBarLabelStyle: {
          fontSize: 11,
          fontWeight: "600",
        },
        tabBarActiveTintColor: theme.colors.tabActive,
        tabBarInactiveTintColor: theme.colors.tabInactive,
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: "Overview",
          tabBarLabel: "Home",
          headerTitle: () => <RupeeLedgerLogo size={32} showWordmark />,
          tabBarIcon: ({ color, size }) => <AppIcon name="home" size={size - 2} color={color} />,
        }}
      />
      <Tabs.Screen
        name="transactions"
        options={{
          title: "Transactions",
          tabBarLabel: "Activity",
          tabBarIcon: ({ color, size }) => (
            <AppIcon name="transactions" size={size - 2} color={color} />
          ),
        }}
      />
      <Tabs.Screen
        name="accounts"
        options={{
          title: "Accounts & Cards",
          tabBarLabel: "Accounts",
          tabBarIcon: ({ color, size }) => (
            <AppIcon name="accounts" size={size - 2} color={color} />
          ),
        }}
      />
      <Tabs.Screen
        name="planning"
        options={{
          title: "Planning",
          tabBarLabel: "Plan",
          tabBarIcon: ({ color, size }) => (
            <AppIcon name="planning" size={size - 2} color={color} />
          ),
        }}
      />
      <Tabs.Screen
        name="more"
        options={{
          title: "Workspace",
          tabBarLabel: "More",
          tabBarIcon: ({ color, size }) => <AppIcon name="more" size={size - 2} color={color} />,
        }}
      />
    </Tabs>
  );
}
