# RupeeLedger Mobile — Design System Specification (Phase 1)

## 1. Visual Direction
RupeeLedger is designed as a restrained private-wealth and personal-ledger application:
- **Midnight Navy** (`#0B132B`, `#131D38`) anchors primary hero cards, brand headers, and light-mode primary actions.
- **Champagne Gold** (`#C9A24D`, `#DFBF6D`) provides refined financial highlights, active navigation emphasis, and dark-mode primary accents.
- **Deep Emerald** (`#0D7A52`, `#10B981`) represents income, positive savings, and healthy cash flow.
- **Warm Ivory** (`#F7F4EE`, `#FFFFFF`, `#E4DFD4`) creates a calm editorial canvas in Light Mode, paired with **Obsidian Navy** (`#070B14`, `#0E1525`, `#1F2B47`) in Dark Mode.

---

## 2. Color Tokens (`apps/mobile/src/theme/tokens.ts`)

| Token | Light Mode | Dark Mode | Usage |
|---|---|---|---|
| `colors.background` | `#F7F4EE` | `#070B14` | Root screen canvas |
| `colors.card` | `#FFFFFF` | `#0E1525` | Cards, lists, inputs |
| `colors.cardElevated` | `#EFECE4` | `#151F36` | Subtle icon wells, chip tracks |
| `colors.heroBg` | `#0B132B` | `#131D38` | Net Worth & Credit Card hero surfaces |
| `colors.text` | `#0E1525` | `#F7F4EE` | Primary headings & figures |
| `colors.textMuted` | `#5C6475` | `#97A3B8` | Labels, metadata, helper copy |
| `colors.border` | `#E4DFD4` | `#1F2B47` | Hairline 1px card & divider borders |
| `colors.primary` | `#0B132B` | `#DFBF6D` | Primary CTA background & selected controls |
| `colors.accent` | `#C9A24D` | `#DFBF6D` | Champagne gold badges & logo accents |
| `colors.success` | `#0D7A52` | `#10B981` | Income, refunds, positive delta |
| `colors.danger` | `#B42318` | `#F87171` | Expenses, card dues, destructive actions |
| `colors.warning` | `#B45309` | `#FBBF24` | Budget alerts & review warnings |

---

## 3. Spacing, Radii & Elevation (4/8-pt Grid)
- **Spacing**: `xxs (2)`, `xs (4)`, `sm (8)`, `md (12)`, `lg (16)`, `xl (24)`, `xxl (32)`, `xxxl (40)`
- **Radii**: `xs (6)`, `sm (8)`, `md (12)`, `lg (16)`, `xl (20)`, `xxl (24)`, `pill (999)`
- **Shadows**: Soft navy-tinted shadows (`sm`, `md`, `hero`) paired with `1px` borders in Light Mode; clean hairline borders in Dark Mode to avoid muddy dark shadows.

---

## 4. Typography & Numeric Precision
- **Font Family**: Clean sans-serif (`Inter` / `Manrope` web stack, native `sans-serif` on Android, `System` on iOS).
- **Scale**: `display (32)`, `title (26)`, `heading (19)`, `subheading (16)`, `body (15)`, `label (13)`, `caption (12)`, `overline (11)`.
- **Tabular Numerals**: `MoneyText` applies `fontVariant: ["tabular-nums"]` so INR balances and transactions align vertically in lists and summaries.

---

## 5. Brand Identity & Iconography
- **Custom Logo (`RupeeLedgerLogo.tsx`)**: Vector `R` monogram with a vertical ledger-spine bar and twin Rupee (`₹`) crossbars in Warm Ivory + Champagne Gold on Midnight Navy.
- **Launcher & Splash Assets (`apps/mobile/assets/`)**: `logo.svg`, `icon.png`, `adaptive-icon.png`, `splash-icon.png`, `favicon.png` configured in `apps/mobile/app.config.ts`.
- **Lucide-Style Vector Icons (`AppIcon.tsx`)**: Uniform 1.75px rounded-cap SVG stroke icons (`home`, `transactions`, `accounts`, `planning`, `more`, `creditCard`, `wallet`, `landmark`, `pieChart`, `bell`, `settings`, `upload`, `shield`, `eye`/`eyeOff`, etc.) replacing plain text navigation glyphs.

---

## 6. Motion & Accessibility Principles
- `AnimatedEntrance` applies a subtle 220ms fade + 8px vertical slide using `useNativeDriver: true` and automatically disables motion when `AccessibilityInfo.isReduceMotionEnabled()` is active.
- Minimum `44–48px` touch targets on all buttons, inputs, tabs, and icon actions.
- High-contrast text combinations (WCAG AA compliant across both Warm Ivory and Midnight Navy surfaces) and explicit `accessibilityRole` / `accessibilityState` props on interactive controls.
