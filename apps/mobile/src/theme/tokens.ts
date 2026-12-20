import { Platform } from "react-native";

/**
 * RupeeLedger Design System — Palette Tokens
 * Midnight Navy · Champagne Gold · Deep Emerald · Warm Ivory
 */
export const palette = {
  // Brand Core
  midnightNavy: "#0B132B",
  midnightNavyElevated: "#131D38",
  midnightNavySoft: "#1B284A",
  champagneGold: "#C9A24D",
  champagneGoldLight: "#DFBF6D",
  champagneGoldSoftLight: "#F6EED9",
  champagneGoldSoftDark: "#2A2312",

  // Semantic Financial Accents
  emerald: "#0D7A52",
  emeraldBright: "#10B981",
  emeraldSoftLight: "#E4F5EE",
  emeraldSoftDark: "#082F22",

  crimson: "#B42318",
  crimsonBright: "#F87171",
  crimsonSoftLight: "#FEE4E2",
  crimsonSoftDark: "#3B1114",

  amber: "#B45309",
  amberBright: "#FBBF24",
  amberSoftLight: "#FEF3C7",
  amberSoftDark: "#38280B",

  // Neutrals — Warm Ivory (Light) & Obsidian Navy (Dark)
  ivoryBg: "#F7F4EE",
  ivorySurface: "#FFFFFF",
  ivoryElevated: "#EFECE4",
  ivoryBorder: "#E4DFD4",
  ivoryBorderStrong: "#CFC8B8",
  ivoryInk: "#0E1525",
  ivoryInkMuted: "#5C6475",
  ivoryInkSubtle: "#7A8294",

  obsidianBg: "#070B14",
  obsidianSurface: "#0E1525",
  obsidianElevated: "#151F36",
  obsidianBorder: "#1F2B47",
  obsidianBorderStrong: "#2E3F66",
  obsidianInk: "#F7F4EE",
  obsidianInkMuted: "#97A3B8",
  obsidianInkSubtle: "#6E7B94",

  // Legacy aliases preserved for backward compatibility
  brand: "#0B132B",
  brandDark: "#131D38",
  brandSoft: "#F6EED9",
  ink: "#0E1525",
  inkMuted: "#5C6475",
  inkSubtle: "#7A8294",
  surface: "#FFFFFF",
  surfaceAlt: "#F7F4EE",
  border: "#E4DFD4",
  borderStrong: "#CFC8B8",
  danger: "#B42318",
  dangerSoft: "#FEE4E2",
  success: "#0D7A52",
  successSoft: "#E4F5EE",
  warning: "#B45309",
  warningSoft: "#FEF3C7",
  darkBg: "#070B14",
  darkSurface: "#0E1525",
  darkBorder: "#1F2B47",
  darkInk: "#F7F4EE",
  darkInkMuted: "#97A3B8",
} as const;

/**
 * Strict 4 / 8-point spacing scale
 */
export const spacing = {
  xxs: 2,
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
  xxl: 32,
  xxxl: 40,
} as const;

export const radii = {
  xs: 6,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  xxl: 24,
  pill: 999,
} as const;

const FONT_FAMILY = Platform.select({
  ios: "System",
  android: "sans-serif",
  web: '"Inter", "Manrope", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
  default: "sans-serif",
});

export const typography = {
  display: {
    fontFamily: FONT_FAMILY,
    fontSize: 32,
    fontWeight: "700" as const,
    lineHeight: 38,
    letterSpacing: -0.6,
  },
  title: {
    fontFamily: FONT_FAMILY,
    fontSize: 26,
    fontWeight: "700" as const,
    lineHeight: 32,
    letterSpacing: -0.4,
  },
  heading: {
    fontFamily: FONT_FAMILY,
    fontSize: 19,
    fontWeight: "700" as const,
    lineHeight: 25,
    letterSpacing: -0.2,
  },
  subheading: {
    fontFamily: FONT_FAMILY,
    fontSize: 16,
    fontWeight: "600" as const,
    lineHeight: 22,
    letterSpacing: -0.1,
  },
  body: {
    fontFamily: FONT_FAMILY,
    fontSize: 15,
    fontWeight: "400" as const,
    lineHeight: 22,
  },
  label: {
    fontFamily: FONT_FAMILY,
    fontSize: 13,
    fontWeight: "600" as const,
    lineHeight: 18,
  },
  caption: {
    fontFamily: FONT_FAMILY,
    fontSize: 12,
    fontWeight: "400" as const,
    lineHeight: 16,
  },
  overline: {
    fontFamily: FONT_FAMILY,
    fontSize: 11,
    fontWeight: "700" as const,
    lineHeight: 14,
    letterSpacing: 0.9,
  },
} as const;

export const shadows = {
  none: {
    shadowColor: "#000000",
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0,
    shadowRadius: 0,
    elevation: 0,
  },
  sm: {
    shadowColor: "#0B132B",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.05,
    shadowRadius: 6,
    elevation: 2,
  },
  md: {
    shadowColor: "#0B132B",
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.08,
    shadowRadius: 14,
    elevation: 4,
  },
  hero: {
    shadowColor: "#0B132B",
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.16,
    shadowRadius: 20,
    elevation: 7,
  },
} as const;

export const TABULAR_NUMS_STYLE = {
  fontVariant: ["tabular-nums"] as Array<"tabular-nums">,
};

export function getTheme(colorScheme: "light" | "dark" | null | undefined) {
  const isDark = colorScheme === "dark";
  return {
    isDark,
    colors: {
      // Backgrounds & surfaces
      background: isDark ? palette.obsidianBg : palette.ivoryBg,
      card: isDark ? palette.obsidianSurface : palette.ivorySurface,
      cardElevated: isDark ? palette.obsidianElevated : palette.ivoryElevated,
      heroBg: isDark ? palette.midnightNavyElevated : palette.midnightNavy,
      heroText: "#F7F4EE",
      heroMuted: "#B7C1D6",

      // Text
      text: isDark ? palette.obsidianInk : palette.ivoryInk,
      textMuted: isDark ? palette.obsidianInkMuted : palette.ivoryInkMuted,
      textSubtle: isDark ? palette.obsidianInkSubtle : palette.ivoryInkSubtle,

      // Borders
      border: isDark ? palette.obsidianBorder : palette.ivoryBorder,
      borderStrong: isDark ? palette.obsidianBorderStrong : palette.ivoryBorderStrong,

      // Primary & Champagne Gold accent
      primary: isDark ? palette.champagneGoldLight : palette.midnightNavy,
      primaryText: isDark ? palette.midnightNavy : "#FFFFFF",
      accent: isDark ? palette.champagneGoldLight : palette.champagneGold,
      accentBg: isDark ? palette.champagneGoldSoftDark : palette.champagneGoldSoftLight,
      accentText: isDark ? palette.champagneGoldLight : "#8B6B22",

      // Semantic Financial
      success: isDark ? palette.emeraldBright : palette.emerald,
      successBg: isDark ? palette.emeraldSoftDark : palette.emeraldSoftLight,
      danger: isDark ? palette.crimsonBright : palette.crimson,
      dangerBg: isDark ? palette.crimsonSoftDark : palette.crimsonSoftLight,
      warning: isDark ? palette.amberBright : palette.amber,
      warningBg: isDark ? palette.amberSoftDark : palette.amberSoftLight,

      // Navigation
      tabBarBg: isDark ? palette.obsidianSurface : palette.ivorySurface,
      tabActive: isDark ? palette.champagneGoldLight : palette.midnightNavy,
      tabInactive: isDark ? palette.obsidianInkSubtle : palette.ivoryInkSubtle,
    },
    spacing,
    radii,
    typography,
    shadows: isDark
      ? {
          none: shadows.none,
          sm: shadows.none,
          md: shadows.sm,
          hero: shadows.md,
        }
      : shadows,
  };
}

export type AppTheme = ReturnType<typeof getTheme>;
