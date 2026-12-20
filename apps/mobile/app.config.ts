import type { ExpoConfig, ConfigContext } from "expo/config";

export default ({ config }: ConfigContext): ExpoConfig => {
  const variant = process.env.APP_VARIANT === "sideload" ? "sideload" : "playstore";

  return {
    ...config,
    name: "RupeeLedger",
    slug: "rupee-ledger",
    scheme: "rupeeledger",
    version: "0.1.0",
    orientation: "portrait",
    userInterfaceStyle: "automatic",
    backgroundColor: "#101C2C",
    icon: "./assets/icon.png",
    ios: {
      supportsTablet: true,
      bundleIdentifier: "com.rupeeledger.app",
      backgroundColor: "#101C2C",
    },
    android: {
      package: variant === "sideload" ? "com.rupeeledger.app.sideload" : "com.rupeeledger.app",
      backgroundColor: "#101C2C",
      adaptiveIcon: {
        foregroundImage: "./assets/adaptive-icon.png",
        backgroundColor: "#101C2C",
      },
    },
    web: {
      favicon: "./assets/favicon.png",
      splash: {
        image: "./assets/splash-icon.png",
        resizeMode: "contain",
        backgroundColor: "#101C2C",
      },
    },
    plugins: [
      "expo-router",
      "expo-secure-store",
      "expo-local-authentication",
      "expo-sqlite",
      "expo-notifications",
      "./plugins/withAndroidCmakeVersion",
      ...(variant === "sideload" ? ["./plugins/withAndroidSmsListener"] : []),
    ],
    experiments: {
      typedRoutes: true,
    },
    extra: {
      variant,
      apiUrl: process.env.EXPO_PUBLIC_API_URL ?? "",
    },
  };
};
