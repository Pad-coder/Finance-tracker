import { parseInrStringToPaise, paiseToString } from "@rupee-ledger/shared";
import { useEffect, useRef, useState } from "react";
import { Alert, Modal, ScrollView, StyleSheet, Text, useColorScheme, View } from "react-native";
import { ApiClientError } from "../api/client";
import { financeApi, type CardNetworkDto, type CreditCardDto } from "../api/finance-api";
import { getSyncEngine, runUserSync } from "../db/runtime";
import { importsApi, type DiscoveredCardDto } from "../imports/imports-api";
import { useAuthStore } from "../store/useAuthStore";
import { getTheme, spacing, typography } from "../theme/tokens";
import { generateMutationId } from "../utils/money-ui";
import { ChipSelector, ErrorBanner, FormField, PrimaryButton } from "./FormPrimitives";

const NETWORK_OPTIONS: ReadonlyArray<{ value: CardNetworkDto; label: string }> = [
  { value: "VISA", label: "Visa" },
  { value: "MASTERCARD", label: "Mastercard" },
  { value: "RUPAY", label: "RuPay" },
  { value: "AMEX", label: "Amex" },
  { value: "OTHER", label: "Other" },
];

export interface CreateCreditCardModalProps {
  visible: boolean;
  editingCard?: {
    id: string;
    issuer_bank: string;
    card_name: string;
    display_name?: string | null;
    last4: string;
    network: string;
    credit_limit_paise: string;
    statement_cycle_day: number;
    grace_period_days: number;
  } | null;
  discoveredCard?: DiscoveredCardDto | null;
  onClose: () => void;
  onSaved: (card?: CreditCardDto) => void;
}

export function CreateCreditCardModal({
  visible,
  editingCard = null,
  discoveredCard = null,
  onClose,
  onSaved,
}: CreateCreditCardModalProps) {
  const theme = getTheme(useColorScheme());
  const userId = useAuthStore((s) => s.user?.id ?? "");

  const [issuerBank, setIssuerBank] = useState("");
  const [cardName, setCardName] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [last4, setLast4] = useState("");
  const [network, setNetwork] = useState<CardNetworkDto>("VISA");
  const [creditLimitInr, setCreditLimitInr] = useState("");
  const [statementCycleDay, setStatementCycleDay] = useState("15");
  const [gracePeriodDays, setGracePeriodDays] = useState("20");
  const [openingBalanceInr, setOpeningBalanceInr] = useState("0");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const idemRef = useRef<string | null>(null);

  useEffect(() => {
    if (!visible) return;
    setError(null);
    idemRef.current = null;
    if (editingCard) {
      setIssuerBank(editingCard.issuer_bank);
      setCardName(editingCard.card_name);
      setDisplayName(editingCard.display_name ?? "");
      setLast4(editingCard.last4);
      setNetwork((editingCard.network as CardNetworkDto) || "VISA");
      const limitVal = BigInt(editingCard.credit_limit_paise);
      setCreditLimitInr(`${limitVal / 100n}.${(limitVal % 100n).toString().padStart(2, "0")}`);
      setStatementCycleDay(String(editingCard.statement_cycle_day));
      setGracePeriodDays(String(editingCard.grace_period_days || 20));
      setOpeningBalanceInr("0");
    } else if (discoveredCard) {
      setIssuerBank(discoveredCard.issuerBank);
      setCardName(discoveredCard.cardProductName ?? `${discoveredCard.issuerBank} Card`);
      setDisplayName("");
      setLast4(discoveredCard.last4);
      setNetwork("VISA");
      setCreditLimitInr("100000");
      setStatementCycleDay("15");
      setGracePeriodDays("20");
      setOpeningBalanceInr("0");
    } else {
      setIssuerBank("");
      setCardName("");
      setDisplayName("");
      setLast4("");
      setNetwork("VISA");
      setCreditLimitInr("");
      setStatementCycleDay("15");
      setGracePeriodDays("20");
      setOpeningBalanceInr("0");
    }
  }, [visible, editingCard, discoveredCard]);

  const handleSave = async () => {
    if (!issuerBank.trim() || !cardName.trim()) {
      setError("Issuer bank and card product name are required.");
      return;
    }
    if (!/^\d{4}$/.test(last4.trim())) {
      setError("Card suffix (last4) must be exactly 4 digits.");
      return;
    }
    const cycleDayNum = Number(statementCycleDay.trim());
    if (
      !Number.isInteger(cycleDayNum) ||
      ((cycleDayNum < 1 || cycleDayNum > 31) && cycleDayNum !== 99)
    ) {
      setError("Statement day must be 1-31 (or 99 for last day of month).");
      return;
    }
    const graceNum = Number(gracePeriodDays.trim() || "20");
    if (!Number.isInteger(graceNum) || graceNum < 1 || graceNum > 60) {
      setError("Grace period must be between 1 and 60 days.");
      return;
    }

    let creditLimitPaise: string;
    let openingBalancePaise = "0";
    try {
      const limit = parseInrStringToPaise(creditLimitInr.trim());
      if (limit <= 0n) {
        setError("Credit limit must be greater than zero.");
        return;
      }
      creditLimitPaise = paiseToString(limit);

      if (!editingCard && openingBalanceInr.trim().length > 0 && openingBalanceInr.trim() !== "0") {
        openingBalancePaise = paiseToString(parseInrStringToPaise(openingBalanceInr.trim()));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Enter valid INR amounts.");
      return;
    }

    if (!idemRef.current) {
      idemRef.current = generateMutationId();
    }

    setSubmitting(true);
    setError(null);
    try {
      let savedCard: CreditCardDto;
      if (editingCard) {
        savedCard = await financeApi.updateCreditCard(editingCard.id, {
          issuerBank: issuerBank.trim(),
          cardName: cardName.trim(),
          displayName: displayName.trim() || null,
          last4: last4.trim(),
          network,
          creditLimitPaise,
          statementCycleDay: cycleDayNum,
          gracePeriodDays: graceNum,
        });
      } else if (discoveredCard) {
        const res = await importsApi.approveDiscoveredCard(
          discoveredCard.id,
          {
            issuerBank: issuerBank.trim(),
            cardName: cardName.trim(),
            displayName: displayName.trim() || null,
            last4: last4.trim(),
            network,
            creditLimitPaise,
            statementCycleDay: cycleDayNum,
            gracePeriodDays: graceNum,
            openingBalancePaise,
          },
          idemRef.current,
        );
        savedCard = res.creditCard;
      } else {
        savedCard = await financeApi.createCreditCard(
          {
            issuerBank: issuerBank.trim(),
            cardName: cardName.trim(),
            displayName: displayName.trim() || null,
            last4: last4.trim(),
            network,
            creditLimitPaise,
            statementCycleDay: cycleDayNum,
            gracePeriodDays: graceNum,
            openingBalancePaise,
          },
          idemRef.current,
        );
      }

      if (userId) {
        const engine = await getSyncEngine();
        await engine.entitiesRepo.upsertCreditCard(
          userId,
          savedCard as unknown as Record<string, unknown>,
        );
        await runUserSync(userId).catch(() => {});
      }

      onSaved(savedCard);
      onClose();
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message);
      } else {
        setError(err instanceof Error ? err.message : "Could not save credit card.");
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleArchive = () => {
    if (!editingCard) return;
    Alert.alert(
      "Archive Credit Card",
      `Archive ${editingCard.card_name} (••${editingCard.last4})? Historical statements and ledger transactions remain intact.`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Archive",
          style: "destructive",
          onPress: () => {
            void (async () => {
              setSubmitting(true);
              try {
                await financeApi.archiveCreditCard(editingCard.id);
                if (userId) {
                  await runUserSync(userId).catch(() => {});
                }
                onSaved();
                onClose();
              } catch (err) {
                setError(err instanceof Error ? err.message : "Could not archive card.");
              } finally {
                setSubmitting(false);
              }
            })();
          },
        },
      ],
    );
  };

  const title = editingCard
    ? "Edit Credit Card"
    : discoveredCard
      ? "Confirm Discovered Card"
      : "Add Credit Card";

  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={onClose}
    >
      <View style={[styles.root, { backgroundColor: theme.colors.background }]}>
        <View style={[styles.header, { borderBottomColor: theme.colors.border }]}>
          <Text style={[styles.title, { color: theme.colors.text }]}>{title}</Text>
          <PrimaryButton
            title="Close"
            onPress={onClose}
            theme={theme}
            variant="secondary"
            compact
          />
        </View>
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          {error ? <ErrorBanner message={error} theme={theme} /> : null}

          <FormField
            label="Issuer Bank"
            value={issuerBank}
            onChangeText={setIssuerBank}
            placeholder="e.g. HDFC Bank, ICICI Bank"
            theme={theme}
          />
          <FormField
            label="Card Product Name"
            value={cardName}
            onChangeText={setCardName}
            placeholder="e.g. Pixel Go, Millennia, Coral"
            theme={theme}
          />
          <FormField
            label="Display Nickname (Optional)"
            value={displayName}
            onChangeText={setDisplayName}
            placeholder="e.g. Personal UPI Card"
            theme={theme}
          />
          <FormField
            label="Last 4 Digits"
            value={last4}
            onChangeText={(t) => setLast4(t.replace(/\D/g, "").slice(0, 4))}
            keyboardType="number-pad"
            maxLength={4}
            placeholder="e.g. 9859"
            theme={theme}
          />

          <Text style={[styles.sectionLabel, { color: theme.colors.text }]}>Card Network</Text>
          <ChipSelector
            items={NETWORK_OPTIONS}
            selected={network}
            onSelect={setNetwork}
            theme={theme}
          />

          <FormField
            label="Credit Limit (INR)"
            value={creditLimitInr}
            onChangeText={setCreditLimitInr}
            keyboardType="decimal-pad"
            placeholder="e.g. 100000"
            theme={theme}
          />

          <View style={styles.row}>
            <View style={styles.half}>
              <FormField
                label="Statement Day (1-31)"
                value={statementCycleDay}
                onChangeText={setStatementCycleDay}
                keyboardType="number-pad"
                placeholder="15"
                theme={theme}
              />
            </View>
            <View style={styles.half}>
              <FormField
                label="Grace Days"
                value={gracePeriodDays}
                onChangeText={setGracePeriodDays}
                keyboardType="number-pad"
                placeholder="20"
                theme={theme}
              />
            </View>
          </View>

          {!editingCard ? (
            <FormField
              label="Current Outstanding Balance (INR)"
              value={openingBalanceInr}
              onChangeText={setOpeningBalanceInr}
              keyboardType="decimal-pad"
              placeholder="0"
              theme={theme}
            />
          ) : null}

          <View style={styles.actions}>
            <PrimaryButton
              title={
                editingCard
                  ? "Save Changes"
                  : discoveredCard
                    ? "Confirm & Add Card"
                    : "Save Credit Card"
              }
              onPress={() => void handleSave()}
              loading={submitting}
              theme={theme}
            />
            {editingCard ? (
              <PrimaryButton
                title="Archive Card"
                onPress={handleArchive}
                disabled={submitting}
                theme={theme}
                variant="danger"
              />
            ) : null}
          </View>
        </ScrollView>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  header: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderBottomWidth: 1,
  },
  title: { ...typography.heading },
  content: { padding: spacing.lg, gap: spacing.xs, paddingBottom: spacing.xxl },
  sectionLabel: { ...typography.label, marginTop: spacing.xs, marginBottom: spacing.xs },
  row: { flexDirection: "row", gap: spacing.md },
  half: { flex: 1 },
  actions: { marginTop: spacing.md, gap: spacing.sm },
});
