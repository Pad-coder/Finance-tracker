const { getDefaultConfig } = require("expo/metro-config");

/** @type {import('expo/metro-config').MetroConfig} */
const config = getDefaultConfig(__dirname);

// Expo SDK 52+ natively resolves pnpm workspace symlinks and monorepo packages
// including @rupee-ledger/shared without manual watchFolders hacks.
config.resolver.unstable_enablePackageExports = true;

// Allow Metro to bundle expo-sqlite's wa-sqlite.wasm asset on web builds.
if (!config.resolver.assetExts.includes("wasm")) {
  config.resolver.assetExts.push("wasm");
}

module.exports = config;
