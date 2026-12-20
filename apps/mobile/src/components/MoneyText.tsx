import { Text, type TextProps } from "react-native";
import { useUiStore } from "../store/useUiStore";
import { formatPaiseSafe } from "../utils/money-ui";

interface MoneyTextProps extends TextProps {
  paise: string;
  forceUnmasked?: boolean;
}

export function MoneyText({ paise, forceUnmasked = false, ...rest }: MoneyTextProps) {
  const masked = useUiStore((s) => s.privacyMaskEnabled);
  return <Text {...rest}>{formatPaiseSafe(paise, masked && !forceUnmasked)}</Text>;
}
