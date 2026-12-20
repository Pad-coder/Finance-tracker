import type { CsvBankPreset, CsvPresetId } from "./types.js";

export const CSV_BANK_PRESETS: Record<Exclude<CsvPresetId, "CUSTOM">, CsvBankPreset> = {
  HDFC_BANK: {
    id: "HDFC_BANK",
    label: "HDFC Bank Savings / Current",
    dateFormat: "DD/MM/YY",
    mapping: {
      dateColumn: "Date",
      descriptionColumn: "Narration",
      referenceColumn: "Chq./Ref.No.",
      debitColumn: "Withdrawal Amt.",
      creditColumn: "Deposit Amt.",
    },
  },
  HDFC_CARD: {
    id: "HDFC_CARD",
    label: "HDFC Credit Card",
    dateFormat: "DD/MM/YYYY",
    mapping: {
      dateColumn: "Date",
      descriptionColumn: "Description",
      amountColumn: "Amount",
      directionColumn: "Dr/Cr",
    },
  },
  ICICI_BANK: {
    id: "ICICI_BANK",
    label: "ICICI Bank Savings",
    dateFormat: "DD/MM/YYYY",
    mapping: {
      dateColumn: "Transaction Date",
      descriptionColumn: "Transaction Remarks",
      referenceColumn: "Cheque Number",
      debitColumn: "Withdrawal Amount (INR )",
      creditColumn: "Deposit Amount (INR )",
    },
  },
  SBI_BANK: {
    id: "SBI_BANK",
    label: "State Bank of India (SBI)",
    dateFormat: "DD-MM-YYYY",
    mapping: {
      dateColumn: "Txn Date",
      descriptionColumn: "Description",
      referenceColumn: "Ref No./Cheque No.",
      debitColumn: "Debit",
      creditColumn: "Credit",
    },
  },
  AXIS_BANK: {
    id: "AXIS_BANK",
    label: "Axis Bank Savings",
    dateFormat: "DD-MM-YYYY",
    mapping: {
      dateColumn: "Tran Date",
      descriptionColumn: "PARTICULARS",
      referenceColumn: "CHQNO",
      debitColumn: "DR",
      creditColumn: "CR",
    },
  },
  KOTAK_BANK: {
    id: "KOTAK_BANK",
    label: "Kotak Mahindra Bank",
    dateFormat: "DD-MM-YYYY",
    mapping: {
      dateColumn: "Transaction Date",
      descriptionColumn: "Description",
      referenceColumn: "Chq / Ref No.",
      debitColumn: "Debit",
      creditColumn: "Credit",
    },
  },
};
