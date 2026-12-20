import type { ColorValue } from "react-native";
import { Line, Path, Rect, Svg } from "react-native-svg";

export type AppIconName =
  | "home"
  | "transactions"
  | "accounts"
  | "planning"
  | "more"
  | "plus"
  | "arrowUpRight"
  | "arrowDownLeft"
  | "arrowLeftRight"
  | "creditCard"
  | "wallet"
  | "landmark"
  | "pieChart"
  | "trendingUp"
  | "bell"
  | "settings"
  | "shield"
  | "eye"
  | "eyeOff"
  | "upload"
  | "fileText"
  | "check"
  | "x"
  | "alertCircle"
  | "refresh"
  | "chevronRight"
  | "sparkles"
  | "calendar"
  | "filter"
  | "link"
  | "lock"
  | "logOut"
  | "inbox";

interface AppIconProps {
  name: AppIconName;
  size?: number;
  color?: ColorValue;
  strokeWidth?: number;
}

/**
 * Consistent Lucide-style 24x24 vector icon system powered by react-native-svg.
 */
export function AppIcon({ name, size = 20, color = "#0E1525", strokeWidth = 1.8 }: AppIconProps) {
  const common = {
    stroke: color,
    strokeWidth,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    fill: "none" as const,
  };

  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      {renderIconPaths(name, common)}
    </Svg>
  );
}

function renderIconPaths(
  name: AppIconName,
  common: {
    stroke: ColorValue;
    strokeWidth: number;
    strokeLinecap: "round";
    strokeLinejoin: "round";
    fill: "none";
  },
) {
  switch (name) {
    case "home":
      return (
        <>
          <Path
            d="M3 10.5L12 3l9 7.5V20a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 20v-9.5Z"
            {...common}
          />
          <Path d="M9.5 21.5v-7h5v7" {...common} />
        </>
      );
    case "transactions":
      return (
        <>
          <Path d="M7 16V4m0 0L3.5 7.5M7 4l3.5 3.5" {...common} />
          <Path d="M17 8v12m0 0l3.5-3.5M17 20l-3.5-3.5" {...common} />
        </>
      );
    case "accounts":
    case "landmark":
      return (
        <>
          <Path
            d="M3 10h18M5 10v8M10 10v8M14 10v8M19 10v8M2.5 21h19M12 3l9 5.5H3L12 3Z"
            {...common}
          />
        </>
      );
    case "planning":
    case "pieChart":
      return (
        <>
          <Path d="M21 12A9 9 0 1 1 12 3v9h9Z" {...common} />
          <Path d="M15.5 3.7A9 9 0 0 1 20.3 8.5H15.5V3.7Z" {...common} />
        </>
      );
    case "more":
      return (
        <>
          <Rect x="3.5" y="3.5" width="7" height="7" rx="1.5" {...common} />
          <Rect x="13.5" y="3.5" width="7" height="7" rx="1.5" {...common} />
          <Rect x="3.5" y="13.5" width="7" height="7" rx="1.5" {...common} />
          <Rect x="13.5" y="13.5" width="7" height="7" rx="1.5" {...common} />
        </>
      );
    case "plus":
      return <Path d="M12 5v14M5 12h14" {...common} />;
    case "arrowUpRight":
      return <Path d="M7 17L17 7M9 7h8v8" {...common} />;
    case "arrowDownLeft":
      return <Path d="M17 7L7 17M15 17H7V9" {...common} />;
    case "arrowLeftRight":
      return (
        <>
          <Path d="M8 7h12m0 0l-3.5-3.5M20 7l-3.5 3.5" {...common} />
          <Path d="M16 17H4m0 0l3.5 3.5M4 17l3.5-3.5" {...common} />
        </>
      );
    case "creditCard":
      return (
        <>
          <Rect x="2.5" y="5" width="19" height="14" rx="2.5" {...common} />
          <Line x1="2.5" y1="10" x2="21.5" y2="10" {...common} />
          <Line x1="6.5" y1="14.5" x2="10.5" y2="14.5" {...common} />
        </>
      );
    case "wallet":
      return (
        <>
          <Path
            d="M3.5 7A2.5 2.5 0 0 1 6 4.5h12.5A1.5 1.5 0 0 1 20 6v2H6a2.5 2.5 0 0 0-2.5 2.5V7Z"
            {...common}
          />
          <Rect x="3.5" y="8" width="17" height="11.5" rx="2" {...common} />
          <Path d="M16 13.75h2" {...common} />
        </>
      );
    case "trendingUp":
      return (
        <>
          <Path d="M3.5 16.5l5.5-5.5 4 4 7.5-7.5" {...common} />
          <Path d="M15.5 7.5h5v5" {...common} />
        </>
      );
    case "bell":
      return (
        <>
          <Path d="M6 9a6 6 0 1 1 12 0c0 5 2 6.5 2 6.5H4S6 14 6 9Z" {...common} />
          <Path d="M10 19a2 2 0 0 0 4 0" {...common} />
        </>
      );
    case "settings":
      return (
        <>
          <Path d="M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z" {...common} />
          <Path
            d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c0 .66.39 1.26 1 1.51H21a2 2 0 1 1 0 4h-.09c-.62.25-1.01.85-1.01 1.51Z"
            {...common}
          />
        </>
      );
    case "shield":
      return (
        <>
          <Path d="M12 3l7.5 3v6c0 4.5-3.2 8-7.5 9.5C7.7 20 4.5 16.5 4.5 12V6L12 3Z" {...common} />
          <Path d="M9.5 12l2 2 3.5-3.5" {...common} />
        </>
      );
    case "eye":
      return (
        <>
          <Path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6Z" {...common} />
          <Path d="M12 14.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z" {...common} />
        </>
      );
    case "eyeOff":
      return (
        <>
          <Path
            d="M3 3l18 18M10.5 6.2A9.7 9.7 0 0 1 12 6c6 0 9.5 6 9.5 6a16.7 16.7 0 0 1-3.3 4M6.5 6.5C3.9 8.4 2.5 12 2.5 12s3.5 6 9.5 6c1.5 0 2.9-.3 4-.8"
            {...common}
          />
        </>
      );
    case "upload":
      return (
        <>
          <Path d="M12 16V4m0 0L7.5 8.5M12 4l4.5 4.5" {...common} />
          <Path d="M4 15.5V18a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2.5" {...common} />
        </>
      );
    case "fileText":
      return (
        <>
          <Path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5Z" {...common} />
          <Path d="M14 3v5h5M8.5 13h7M8.5 17h4.5" {...common} />
        </>
      );
    case "check":
      return <Path d="M5 12.5l4.5 4.5L19 7.5" {...common} />;
    case "x":
      return <Path d="M6 6l12 12M18 6L6 18" {...common} />;
    case "alertCircle":
      return (
        <>
          <Path d="M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z" {...common} />
          <Path d="M12 8.5v4.5M12 16h.01" {...common} />
        </>
      );
    case "refresh":
      return (
        <>
          <Path d="M20 6v5h-5M4 18v-5h5" {...common} />
          <Path
            d="M6.3 9A7.5 7.5 0 0 1 19.3 7.5L20 11M4 13l.7 3.5A7.5 7.5 0 0 0 17.7 15"
            {...common}
          />
        </>
      );
    case "chevronRight":
      return <Path d="M9 6l6 6-6 6" {...common} />;
    case "sparkles":
      return (
        <Path
          d="M12 3l1.7 4.8L18.5 9.5l-4.8 1.7L12 16l-1.7-4.8L5.5 9.5l4.8-1.7L12 3Z"
          {...common}
        />
      );
    case "calendar":
      return (
        <>
          <Rect x="3.5" y="5" width="17" height="15.5" rx="2" {...common} />
          <Path d="M8 3v4M16 3v4M3.5 9.5h17" {...common} />
        </>
      );
    case "filter":
      return <Path d="M4 6h16l-6 7v5l-4-2v-3L4 6Z" {...common} />;
    case "link":
      return (
        <>
          <Path d="M10 13a4 4 0 0 0 5.7 0l2.8-2.8a4 4 0 0 0-5.7-5.7l-1.4 1.4" {...common} />
          <Path d="M14 11a4 4 0 0 0-5.7 0l-2.8 2.8a4 4 0 0 0 5.7 5.7l1.4-1.4" {...common} />
        </>
      );
    case "lock":
      return (
        <>
          <Rect x="4.5" y="10.5" width="15" height="9.5" rx="2" {...common} />
          <Path d="M8 10.5V7.5a4 4 0 1 1 8 0v3" {...common} />
        </>
      );
    case "logOut":
      return (
        <>
          <Path d="M14 5h4a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-4" {...common} />
          <Path d="M10 16.5L14.5 12 10 7.5M3.5 12h11" {...common} />
        </>
      );
    case "inbox":
      return (
        <>
          <Path d="M4 13V6.5A2 2 0 0 1 6 4.5h12a2 2 0 0 1 2 2V13l-2.5 6.5h-11L4 13Z" {...common} />
          <Path d="M4 13h4.5l1.5 2h4l1.5-2H20" {...common} />
        </>
      );
  }
}
