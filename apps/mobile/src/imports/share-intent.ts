import { useEffect } from "react";
import { Linking } from "react-native";
import { parseIncomingShareUri, type ParsedIncomingShare } from "./ingestion-helpers";

/**
 * Tier 1 Share Sheet / Share Intent listener (Play Store safe, iOS compatible).
 *
 * Platform notes:
 * - Zero READ_SMS or RECEIVE_SMS permissions are requested or required.
 * - Expo Go & deep links: supports `rupeeledger://import?text=...&sender=...` and
 *   `rupeeledger://import?uri=...&type=csv&name=...`.
 * - Android Dev Build (native Share Sheet): requires a custom Expo config plugin
 *   or `expo-share-intent` native target declaring `android.intent.action.SEND`
 *   for `text/plain` and `text/csv` forwarding into `rupeeledger://import`.
 * - iOS (native Share Extension): requires an Apple Developer App Group + Share
 *   Extension target built via EAS/Xcode forwarding shared text/CSV into the app.
 */
export function useIncomingShareListener(onShare: (payload: ParsedIncomingShare) => void): void {
  useEffect(() => {
    let active = true;

    void Linking.getInitialURL()
      .then((initialUrl) => {
        if (!active || !initialUrl) {
          return;
        }
        const parsed = parseIncomingShareUri(initialUrl);
        if (parsed.kind !== "NONE") {
          onShare(parsed);
        }
      })
      .catch(() => {
        // Ignore malformed initial URLs
      });

    const subscription = Linking.addEventListener("url", (event) => {
      const parsed = parseIncomingShareUri(event.url);
      if (parsed.kind !== "NONE") {
        onShare(parsed);
      }
    });

    return () => {
      active = false;
      subscription.remove();
    };
  }, [onShare]);
}
