import type { CategorySuggestion, SmsFinancialEventType } from "./types.js";

interface CategoryKeywordRule {
  categoryName: string;
  kind: "INCOME" | "EXPENSE";
  keywords: readonly string[];
}

const EXPENSE_RULES: readonly CategoryKeywordRule[] = [
  {
    categoryName: "Food",
    kind: "EXPENSE",
    keywords: [
      "SWIGGY",
      "ZOMATO",
      "RESTAURANT",
      "CAFE",
      "COFFEE",
      "CHAI",
      "STARBUCKS",
      "DOMINOS",
      "PIZZA",
      "BURGER",
      "KFC",
      "MCDONALD",
      "BAKERY",
      "FOOD",
      "BIRYANI",
      "DINING",
    ],
  },
  {
    categoryName: "Groceries",
    kind: "EXPENSE",
    keywords: [
      "BIGBASKET",
      "BLINKIT",
      "ZEPTO",
      "INSTAMART",
      "DMART",
      "KIRANA",
      "GROCERY",
      "SUPERMARKET",
      "RELIANCE FRESH",
      "MORE RETAIL",
      "NATURE BASKET",
    ],
  },
  {
    categoryName: "Transportation",
    kind: "EXPENSE",
    keywords: [
      "UBER",
      "OLA",
      "RAPIDO",
      "METRO",
      "FASTAG",
      "PETROL",
      "DIESEL",
      "FUEL",
      "IOCL",
      "BPCL",
      "HPCL",
      "SHELL",
      "PARKING",
      "CAB",
      "AUTO",
    ],
  },
  {
    categoryName: "Travel",
    kind: "EXPENSE",
    keywords: [
      "IRCTC",
      "INDIGO",
      "AIR INDIA",
      "VISTARA",
      "MAKEMYTRIP",
      "GOIBIBO",
      "CLEARTRIP",
      "REDBUS",
      "HOTEL",
      "AIRLINE",
      "FLIGHT",
    ],
  },
  {
    categoryName: "Shopping",
    kind: "EXPENSE",
    keywords: [
      "AMAZON",
      "FLIPKART",
      "MYNTRA",
      "AJIO",
      "NYKAA",
      "CROMA",
      "APPLE",
      "DECATHLON",
      "RELIANCE DIGITAL",
      "MEESHO",
      "STORE",
      "MART",
      "RETAIL",
    ],
  },
  {
    categoryName: "Bills",
    kind: "EXPENSE",
    keywords: [
      "ELECTRICITY",
      "BESCOM",
      "TNEB",
      "TATA POWER",
      "AIRTEL",
      "JIO",
      "VODAFONE",
      "BROADBAND",
      "ACT FIBERNET",
      "GAS",
      "WATER BILL",
      "RECHARGE",
      "POSTPAID",
      "PREPAID",
      "DTH",
    ],
  },
  {
    categoryName: "Entertainment",
    kind: "EXPENSE",
    keywords: [
      "NETFLIX",
      "HOTSTAR",
      "PRIME VIDEO",
      "SPOTIFY",
      "YOUTUBE",
      "BOOKMYSHOW",
      "PVR",
      "INOX",
      "STEAM",
      "PLAYSTATION",
    ],
  },
  {
    categoryName: "Healthcare",
    kind: "EXPENSE",
    keywords: [
      "APOLLO",
      "MEDPLUS",
      "PHARMEASY",
      "1MG",
      "PRACTO",
      "HOSPITAL",
      "CLINIC",
      "PHARMACY",
      "DIAGNOSTIC",
      "MEDICAL",
    ],
  },
  {
    categoryName: "Rent",
    kind: "EXPENSE",
    keywords: ["RENT", "LANDLORD", "NOBROKER", "HOUSING"],
  },
  {
    categoryName: "Education",
    kind: "EXPENSE",
    keywords: ["COURSERA", "UDEMY", "SCHOOL", "COLLEGE", "TUITION", "UNIVERSITY", "EXAM"],
  },
  {
    categoryName: "Personal Care",
    kind: "EXPENSE",
    keywords: ["SALON", "URBAN COMPANY", "SPA", "GROOMING"],
  },
  {
    categoryName: "Bank Charges",
    kind: "EXPENSE",
    keywords: ["BANK CHARGE", "SMS CHARGE", "ANNUAL FEE", "PENALTY", "LATE FEE"],
  },
];

const INCOME_RULES: readonly CategoryKeywordRule[] = [
  {
    categoryName: "Salary",
    kind: "INCOME",
    keywords: ["SALARY", "PAYROLL", "STIPEND"],
  },
  {
    categoryName: "Freelance",
    kind: "INCOME",
    keywords: ["FREELANCE", "CONSULTING", "UPWORK", "FIVERR"],
  },
  {
    categoryName: "Cashback",
    kind: "INCOME",
    keywords: ["CASHBACK", "REWARD"],
  },
  {
    categoryName: "Interest",
    kind: "INCOME",
    keywords: ["INTEREST CREDIT", "INT.PD", "SB INT"],
  },
];

/**
 * Deterministic keyword-based category suggestion matching RupeeLedger default system categories.
 * Returns null for internal movements (ACCOUNT_TRANSFER, CREDIT_CARD_REPAYMENT) or UNKNOWN events.
 */
export function suggestCategoryForSms(params: {
  eventType: SmsFinancialEventType;
  merchant: string | null;
  body: string;
}): CategorySuggestion | null {
  const { eventType, merchant, body } = params;

  if (
    eventType === "ACCOUNT_TRANSFER" ||
    eventType === "CREDIT_CARD_REPAYMENT" ||
    eventType === "UNKNOWN"
  ) {
    return null;
  }

  const haystack = `${merchant ?? ""} ${body}`.toUpperCase();

  if (eventType === "INCOME") {
    for (const rule of INCOME_RULES) {
      for (const kw of rule.keywords) {
        if (haystack.includes(kw)) {
          return {
            categoryName: rule.categoryName,
            kind: "INCOME",
            confidence: "HIGH",
            matchedKeyword: kw,
          };
        }
      }
    }
    return {
      categoryName: "Other Income",
      kind: "INCOME",
      confidence: "LOW",
      matchedKeyword: null,
    };
  }

  // EXPENSE, CREDIT_CARD_PURCHASE, REFUND, REVERSAL map to expense categories
  for (const rule of EXPENSE_RULES) {
    for (const kw of rule.keywords) {
      if (haystack.includes(kw)) {
        return {
          categoryName: rule.categoryName,
          kind: "EXPENSE",
          confidence: merchant && merchant.toUpperCase().includes(kw) ? "HIGH" : "MEDIUM",
          matchedKeyword: kw,
        };
      }
    }
  }

  return {
    categoryName: "Other Expenses",
    kind: "EXPENSE",
    confidence: "LOW",
    matchedKeyword: null,
  };
}
