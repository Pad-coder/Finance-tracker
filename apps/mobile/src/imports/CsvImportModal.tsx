import * as DocumentPicker from "expo-document-picker";
import { useCallback, useRef, useState } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, Text, useColorScheme, View } from "react-native";
import { ApiClientError } from "../api/client";
import { ErrorBanner, FormField, PrimaryButton } from "../components/FormPrimitives";
import { MoneyText } from "../components/MoneyText";
import { SectionCard } from "../components/SectionCard";
import { getTheme, radii, spacing, typography } from "../theme/tokens";
import { generateMutationId } from "../utils/money-ui";
import {
  importsApi,
  type CsvColumnMappingPayload,
  type CsvDateFormat,
  type CsvImportPayload,
  type CsvPresetId,
  type CsvPreviewResultDto,
} from "./imports-api";
import { getAvailableCsvPresets, validateCsvFileForImport } from "./ingestion-helpers";

interface CsvImportModalProps {
  visible: boolean;
  onClose: () => void;
  onCommitted: (summary: { stagedCount: number; duplicateCount: number }) => void;
}

const DATE_FORMATS: CsvDateFormat[] = [
  "AUTO",
  "DD/MM/YYYY",
  "DD-MM-YYYY",
  "DD/MM/YY",
  "YYYY-MM-DD",
];

export function CsvImportModal({ visible, onClose, onCommitted }: CsvImportModalProps) {
  const theme = getTheme(useColorScheme());
  const presets = getAvailableCsvPresets();

  const [fileName, setFileName] = useState<string | null>(null);
  const [csvContent, setCsvContent] = useState<string | null>(null);
  const [detectedHeaders, setDetectedHeaders] = useState<string[]>([]);
  const [sourceType, setSourceType] = useState<"CSV_BANK" | "CSV_CREDIT_CARD">("CSV_BANK");
  const [bankPreset, setBankPreset] = useState<CsvPresetId>("HDFC_BANK");
  const [dateFormat, setDateFormat] = useState<CsvDateFormat>("AUTO");

  const [dateColumn, setDateColumn] = useState("Date");
  const [descriptionColumn, setDescriptionColumn] = useState("Narration");
  const [referenceColumn, setReferenceColumn] = useState("");
  const [debitColumn, setDebitColumn] = useState("");
  const [creditColumn, setCreditColumn] = useState("");
  const [amountColumn, setAmountColumn] = useState("");
  const [directionColumn, setDirectionColumn] = useState("");

  const [preview, setPreview] = useState<CsvPreviewResultDto | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const commitKeyRef = useRef<string | null>(null);

  const resetAll = useCallback(() => {
    setFileName(null);
    setCsvContent(null);
    setDetectedHeaders([]);
    setPreview(null);
    setError(null);
    commitKeyRef.current = null;
  }, []);

  const handleClose = () => {
    resetAll();
    onClose();
  };

  const handlePickFile = async () => {
    setError(null);
    setPreview(null);
    commitKeyRef.current = null;

    try {
      const picked = await DocumentPicker.getDocumentAsync({
        type: ["text/csv", "text/comma-separated-values", "application/csv", "text/plain"],
        copyToCacheDirectory: true,
        multiple: false,
      });

      if (picked.canceled || !picked.assets || picked.assets.length === 0) {
        return;
      }

      const asset = picked.assets[0]!;
      const response = await fetch(asset.uri);
      const text = await response.text();
      const validation = validateCsvFileForImport({
        sizeBytes: asset.size,
        content: text,
      });

      if (!validation.valid) {
        setError(validation.message);
        setCsvContent(null);
        setFileName(null);
        return;
      }

      setFileName(asset.name ?? "statement.csv");
      setCsvContent(text);
      setDetectedHeaders(validation.headers);
    } catch {
      setError("Failed to read the selected CSV file. Please try another file.");
    }
  };

  const buildPayload = (): CsvImportPayload | null => {
    if (!csvContent) {
      setError("Select a CSV file first.");
      return null;
    }

    if (bankPreset === "CUSTOM") {
      if (!dateColumn.trim() || !descriptionColumn.trim()) {
        setError("Date column and Description column are required for custom mapping.");
        return null;
      }
      const mapping: CsvColumnMappingPayload = {
        dateColumn: dateColumn.trim(),
        descriptionColumn: descriptionColumn.trim(),
        ...(referenceColumn.trim() ? { referenceColumn: referenceColumn.trim() } : {}),
        ...(debitColumn.trim() ? { debitColumn: debitColumn.trim() } : {}),
        ...(creditColumn.trim() ? { creditColumn: creditColumn.trim() } : {}),
        ...(amountColumn.trim() ? { amountColumn: amountColumn.trim() } : {}),
        ...(directionColumn.trim() ? { directionColumn: directionColumn.trim() } : {}),
      };
      return {
        csvContent,
        sourceType,
        fileName: fileName ?? undefined,
        bankPreset: "CUSTOM",
        columnMapping: mapping,
        dateFormat,
      };
    }

    return {
      csvContent,
      sourceType,
      fileName: fileName ?? undefined,
      bankPreset,
      dateFormat,
    };
  };

  const handlePreview = async () => {
    const payload = buildPayload();
    if (!payload || loadingPreview) {
      return;
    }
    setLoadingPreview(true);
    setError(null);
    commitKeyRef.current = null;
    try {
      const result = await importsApi.previewCsv(payload);
      setPreview(result);
    } catch (err) {
      setError(
        err instanceof ApiClientError
          ? err.message
          : "CSV preview failed. Verify format and connection.",
      );
    } finally {
      setLoadingPreview(false);
    }
  };

  const handleCommit = async () => {
    const payload = buildPayload();
    if (!payload || !preview || committing) {
      return;
    }
    setCommitting(true);
    setError(null);
    const key = commitKeyRef.current ?? generateMutationId();
    commitKeyRef.current = key;

    try {
      const result = await importsApi.commitCsv(payload, key);
      resetAll();
      onCommitted({
        stagedCount: result.batch.stagedCount,
        duplicateCount: result.batch.duplicateCount,
      });
      onClose();
    } catch (err) {
      setError(
        err instanceof ApiClientError
          ? err.message
          : "CSV commit failed. You can safely retry without duplicating rows.",
      );
    } finally {
      setCommitting(false);
    }
  };

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={handleClose}>
      <ScrollView
        style={[styles.container, { backgroundColor: theme.colors.background }]}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
      >
        <Text style={[styles.title, { color: theme.colors.text }]}>Import CSV Statement</Text>
        <Text style={[styles.subtitle, { color: theme.colors.textMuted }]}>
          Supports bank and credit card statements up to 2 MB. Rows are staged for review — nothing
          is auto-confirmed.
        </Text>

        {error ? <ErrorBanner message={error} theme={theme} /> : null}

        <PrimaryButton
          title={fileName ? `Selected: ${fileName}` : "Choose CSV File"}
          onPress={() => void handlePickFile()}
          theme={theme}
          variant="secondary"
        />

        {detectedHeaders.length > 0 ? (
          <Text style={[styles.caption, { color: theme.colors.textMuted }]}>
            Detected headers: {detectedHeaders.join(", ")}
          </Text>
        ) : null}

        <SectionCard title="Source & Bank Preset">
          <View style={styles.chipRow}>
            {(["CSV_BANK", "CSV_CREDIT_CARD"] as const).map((type) => {
              const active = sourceType === type;
              return (
                <Pressable
                  key={type}
                  onPress={() => {
                    setSourceType(type);
                    setPreview(null);
                  }}
                  style={[
                    styles.chip,
                    {
                      backgroundColor: active ? theme.colors.primary : theme.colors.background,
                      borderColor: active ? theme.colors.primary : theme.colors.border,
                    },
                  ]}
                >
                  <Text
                    style={{
                      color: active ? theme.colors.primaryText : theme.colors.text,
                      ...typography.caption,
                    }}
                  >
                    {type === "CSV_BANK" ? "Bank Statement" : "Credit Card CSV"}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          <View style={styles.chipRow}>
            {presets.map((preset) => {
              const active = bankPreset === preset.id;
              return (
                <Pressable
                  key={preset.id}
                  onPress={() => {
                    setBankPreset(preset.id);
                    setPreview(null);
                  }}
                  style={[
                    styles.chip,
                    {
                      backgroundColor: active ? theme.colors.primary : theme.colors.background,
                      borderColor: active ? theme.colors.primary : theme.colors.border,
                    },
                  ]}
                >
                  <Text
                    style={{
                      color: active ? theme.colors.primaryText : theme.colors.text,
                      ...typography.caption,
                    }}
                  >
                    {preset.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          <Text style={[styles.label, { color: theme.colors.textMuted }]}>Date Format</Text>
          <View style={styles.chipRow}>
            {DATE_FORMATS.map((fmt) => {
              const active = dateFormat === fmt;
              return (
                <Pressable
                  key={fmt}
                  onPress={() => {
                    setDateFormat(fmt);
                    setPreview(null);
                  }}
                  style={[
                    styles.chip,
                    {
                      backgroundColor: active ? theme.colors.primary : theme.colors.background,
                      borderColor: active ? theme.colors.primary : theme.colors.border,
                    },
                  ]}
                >
                  <Text
                    style={{
                      color: active ? theme.colors.primaryText : theme.colors.text,
                      ...typography.caption,
                    }}
                  >
                    {fmt}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </SectionCard>

        {bankPreset === "CUSTOM" ? (
          <SectionCard title="Custom Column Mapping">
            <FormField
              label="Date column *"
              value={dateColumn}
              onChangeText={setDateColumn}
              theme={theme}
            />
            <FormField
              label="Description column *"
              value={descriptionColumn}
              onChangeText={setDescriptionColumn}
              theme={theme}
            />
            <FormField
              label="Reference / UTR column (optional)"
              value={referenceColumn}
              onChangeText={setReferenceColumn}
              theme={theme}
            />
            <FormField
              label="Debit column (optional)"
              value={debitColumn}
              onChangeText={setDebitColumn}
              theme={theme}
            />
            <FormField
              label="Credit column (optional)"
              value={creditColumn}
              onChangeText={setCreditColumn}
              theme={theme}
            />
            <FormField
              label="Single Amount column (optional)"
              value={amountColumn}
              onChangeText={setAmountColumn}
              theme={theme}
            />
            <FormField
              label="Direction column (optional)"
              value={directionColumn}
              onChangeText={setDirectionColumn}
              theme={theme}
            />
          </SectionCard>
        ) : null}

        <PrimaryButton
          title="Preview CSV"
          onPress={() => void handlePreview()}
          loading={loadingPreview}
          disabled={!csvContent}
          theme={theme}
        />

        {preview ? (
          <SectionCard title="Preview Summary">
            <Text style={[styles.caption, { color: theme.colors.text }]}>
              Total: {preview.totalRows} · Ready: {preview.readyCount} · Exact Dup:{" "}
              {preview.duplicateExactCount} · Possible Dup: {preview.possibleDuplicateCount} ·
              Invalid: {preview.invalidCount}
            </Text>

            {preview.errors.length > 0 ? (
              <View style={styles.listGap}>
                <Text style={[styles.label, { color: theme.colors.danger }]}>
                  Row Warnings / Errors
                </Text>
                {preview.errors.slice(0, 10).map((rowErr) => (
                  <Text
                    key={`${rowErr.rowIndex}-${rowErr.code}`}
                    style={[styles.caption, { color: theme.colors.danger }]}
                  >
                    Row {rowErr.rowIndex}: {rowErr.message}
                  </Text>
                ))}
              </View>
            ) : null}

            {preview.rows.slice(0, 8).map((row) => (
              <View
                key={row.rowIndex}
                style={[styles.previewRow, { borderColor: theme.colors.border }]}
              >
                <View style={{ flex: 1 }}>
                  <Text style={[styles.label, { color: theme.colors.text }]} numberOfLines={1}>
                    {row.description}
                  </Text>
                  <Text style={[styles.caption, { color: theme.colors.textMuted }]}>
                    {row.dateIso} · {row.direction} · {row.status}
                    {row.formulaSanitized ? " · Formula sanitized" : ""}
                  </Text>
                </View>
                <MoneyText
                  paise={row.amountPaise}
                  style={[
                    styles.label,
                    {
                      color: row.direction === "CREDIT" ? theme.colors.success : theme.colors.text,
                    },
                  ]}
                />
              </View>
            ))}

            <PrimaryButton
              title={`Commit ${preview.readyCount + preview.possibleDuplicateCount} Rows to Review`}
              onPress={() => void handleCommit()}
              loading={committing}
              disabled={preview.readyCount + preview.possibleDuplicateCount === 0}
              theme={theme}
            />
          </SectionCard>
        ) : null}

        <PrimaryButton title="Close" onPress={handleClose} theme={theme} variant="secondary" />
      </ScrollView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxl },
  title: { ...typography.heading },
  subtitle: { ...typography.caption },
  caption: { ...typography.caption },
  label: { ...typography.label },
  chipRow: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm },
  chip: {
    borderWidth: 1,
    borderRadius: radii.pill,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
  },
  listGap: { gap: spacing.xs },
  previewRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingVertical: spacing.xs,
    gap: spacing.sm,
  },
});
