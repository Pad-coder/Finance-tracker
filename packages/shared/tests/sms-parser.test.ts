import { describe, expect, it } from "vitest";
import {
  analyzeMerchantIdentifier,
  buildDedupCanonicalString,
  floorTo5MinBucketIst,
  parseBankSms,
  resolveAccountMovementEvent,
  SMS_PARSER_VERSION,
  type BankCode,
  type DetectedTransactionKind,
  type SmsFilterReason,
} from "../src/index.js";

const SAMPLE_TIME = new Date("2026-12-20T05:32:45.000Z"); // 2026-12-20 11:02:45 IST

interface ParsedFixture {
  id: number;
  senderId: string | null;
  body: string;
  requireDltSender?: boolean;
  expectedKind: DetectedTransactionKind;
  expectedAmountPaise: bigint;
  expectedBank: BankCode;
  expectedLast4?: string | null;
  expectedRef?: string | null;
  expectedIsCard?: boolean;
}

interface IgnoredFixture {
  id: number;
  senderId: string | null;
  body: string;
  requireDltSender?: boolean;
  expectedReason: SmsFilterReason;
}

const PARSED_FIXTURES: ParsedFixture[] = [
  // HDFC (8)
  {
    id: 1,
    senderId: "AD-HDFCBK",
    body: "Rs.1,250.75 debited from A/c **4521 on 20-12-26 to VPA coffee@okaxis. UPI Ref No 432198765432. Avl Bal Rs.45,000.00",
    expectedKind: "EXPENSE",
    expectedAmountPaise: 125075n,
    expectedBank: "HDFC",
    expectedLast4: "4521",
    expectedRef: "432198765432",
  },
  {
    id: 2,
    senderId: "VM-HDFCBK",
    body: "INR 85,000.00 credited to A/c xx4521 on 01-12-26 by NEFT Salary. Ref No NEFT261201001. Avl Bal INR 1,30,000.00",
    expectedKind: "INCOME",
    expectedAmountPaise: 8500000n,
    expectedBank: "HDFC",
    expectedLast4: "4521",
    expectedRef: "NEFT261201001",
  },
  {
    id: 3,
    senderId: "AD-HDFCCC",
    body: "Rs 3,499.00 spent on HDFC Bank Credit Card xx9876 at AMAZON INDIA on 20-12-26. Avl limit Rs 1,46,501.00",
    expectedKind: "EXPENSE",
    expectedAmountPaise: 349900n,
    expectedBank: "HDFC",
    expectedLast4: "9876",
    expectedIsCard: true,
  },
  {
    id: 4,
    senderId: "AD-HDFCCC",
    body: "Thank you for your payment of Rs.12,450.50 towards your HDFC Bank Credit Card xx9876. Ref# PAY12345678",
    expectedKind: "CC_PAYMENT",
    expectedAmountPaise: 1245050n,
    expectedBank: "HDFC",
    expectedLast4: "9876",
    expectedRef: "PAY12345678",
    expectedIsCard: true,
  },
  {
    id: 5,
    senderId: "VK-HDFCBK",
    body: "Refund of Rs.899.00 credited back to HDFC Bank Card xx9876 from SWIGGY on 19-12-26.",
    expectedKind: "REFUND",
    expectedAmountPaise: 89900n,
    expectedBank: "HDFC",
    expectedLast4: "9876",
    expectedIsCard: true,
  },
  {
    id: 6,
    senderId: "AD-HDFCBK",
    body: "Sent Rs.250.00 from HDFC Bank A/c *4521 to chai@ybl via UPI Ref 654321098765.",
    expectedKind: "EXPENSE",
    expectedAmountPaise: 25000n,
    expectedBank: "HDFC",
    expectedLast4: "4521",
    expectedRef: "654321098765",
  },
  {
    id: 7,
    senderId: "AD-HDFCCC",
    body: "HDFC Bank Credit Card xx9876 Statement generated. Total Due: Rs.15,200.00. Min Due: Rs.760.00.",
    expectedKind: "STATEMENT_ALERT",
    expectedAmountPaise: 1520000n,
    expectedBank: "HDFC",
    expectedLast4: "9876",
    expectedIsCard: true,
  },
  {
    id: 8,
    senderId: "AD-HDFCBK",
    body: "INR 0.01 deposited in HDFC Bank A/c xx4521 for bank verification. Ref No IMPS99887766.",
    expectedKind: "INCOME",
    expectedAmountPaise: 1n,
    expectedBank: "HDFC",
    expectedLast4: "4521",
    expectedRef: "IMPS99887766",
  },
  // ICICI (6)
  {
    id: 9,
    senderId: "VK-ICICIB",
    body: "ICICI Bank Acct XX1122 debited for Rs 1,24,500.50 on 20-Dec-26; Info: RENT LANDLORD. Avl Bal Rs 50,000.00",
    expectedKind: "EXPENSE",
    expectedAmountPaise: 12450050n,
    expectedBank: "ICICI",
    expectedLast4: "1122",
  },
  {
    id: 10,
    senderId: "AX-ICICIB",
    body: "INR 2,199.00 spent on ICICI Bank Card XX3344 at FLIPKART on 18-Dec-26. Avl Lmt INR 97,801.00",
    expectedKind: "EXPENSE",
    expectedAmountPaise: 219900n,
    expectedBank: "ICICI",
    expectedLast4: "3344",
    expectedIsCard: true,
  },
  {
    id: 11,
    senderId: "VM-ICICIB",
    body: "ICICI Bank Acct XX1122 credited with Rs 15,000.00 from FREELANCE CLIENT. UTR N2026122001.",
    expectedKind: "INCOME",
    expectedAmountPaise: 1500000n,
    expectedBank: "ICICI",
    expectedLast4: "1122",
    expectedRef: "N2026122001",
  },
  {
    id: 12,
    senderId: "VK-ICICIB",
    body: "Payment of Rs 8,500.00 received towards your ICICI Bank Credit Card XX3344 on 15-Dec-26.",
    expectedKind: "CC_PAYMENT",
    expectedAmountPaise: 850000n,
    expectedBank: "ICICI",
    expectedLast4: "3344",
    expectedIsCard: true,
  },
  {
    id: 13,
    senderId: "VK-ICICIC",
    body: "Rs 450.00 reversed to your ICICI Bank Card XX3344 at UBER INDIA. RRN 123456789012.",
    expectedKind: "REFUND",
    expectedAmountPaise: 45000n,
    expectedBank: "ICICI",
    expectedLast4: "3344",
    expectedRef: "123456789012",
    expectedIsCard: true,
  },
  {
    id: 14,
    senderId: "VK-ICICIB",
    body: "Rs 500.00 debited from ICICI Bank Acct XX1122 and credited to merchant@icici. UPI Ref 111222333444.",
    expectedKind: "EXPENSE",
    expectedAmountPaise: 50000n,
    expectedBank: "ICICI",
    expectedLast4: "1122",
    expectedRef: "111222333444",
  },
  // SBI (5)
  {
    id: 15,
    senderId: "JX-SBIUPI",
    body: "Dear UPI user A/C xx7788 debited by ₹999 on 20Dec26 transfer to ZOMATO Ref No 987654321012.",
    expectedKind: "EXPENSE",
    expectedAmountPaise: 99900n,
    expectedBank: "SBI",
    expectedLast4: "7788",
    expectedRef: "987654321012",
  },
  {
    id: 16,
    senderId: "AD-SBIINB",
    body: "Your A/c XX7788 has been credited with Rs.42,000.00 on 10/12/26. Avl Bal Rs.92,000.00.",
    expectedKind: "INCOME",
    expectedAmountPaise: 4200000n,
    expectedBank: "SBI",
    expectedLast4: "7788",
  },
  {
    id: 17,
    senderId: "BZ-SBICRD",
    body: "Rs.6,499.00 spent on your SBI Credit Card ending 5566 at CROMA on 19/12/26.",
    expectedKind: "EXPENSE",
    expectedAmountPaise: 649900n,
    expectedBank: "SBI",
    expectedLast4: "5566",
    expectedIsCard: true,
  },
  {
    id: 18,
    senderId: "BZ-SBICRD",
    body: "We have received your payment of Rs.10,000.00 towards SBI Card ending 5566.",
    expectedKind: "CC_PAYMENT",
    expectedAmountPaise: 1000000n,
    expectedBank: "SBI",
    expectedLast4: "5566",
    expectedIsCard: true,
  },
  {
    id: 19,
    senderId: "AD-SBIINB",
    body: "Refund of INR 1,299.50 credited to SBI A/c xx7788 from MYNTRA.",
    expectedKind: "REFUND",
    expectedAmountPaise: 129950n,
    expectedBank: "SBI",
    expectedLast4: "7788",
  },
  // Axis (4)
  {
    id: 20,
    senderId: "AX-AXISBK",
    body: "INR 1,850.00 spent on Axis Bank Card no. XX6060 at BIGBASKET on 20-12-26.",
    expectedKind: "EXPENSE",
    expectedAmountPaise: 185000n,
    expectedBank: "AXIS",
    expectedLast4: "6060",
    expectedIsCard: true,
  },
  {
    id: 21,
    senderId: "AX-AXISBK",
    body: "Rs.25,000.00 credited to Axis Bank A/c no. XX2020 on 05-12-26. Ref No IMPS44556677.",
    expectedKind: "INCOME",
    expectedAmountPaise: 2500000n,
    expectedBank: "AXIS",
    expectedLast4: "2020",
    expectedRef: "IMPS44556677",
  },
  {
    id: 22,
    senderId: "AX-AXISBK",
    body: "Payment of INR 4,200.00 received towards your Axis Bank Credit Card ending 6060.",
    expectedKind: "CC_PAYMENT",
    expectedAmountPaise: 420000n,
    expectedBank: "AXIS",
    expectedLast4: "6060",
    expectedIsCard: true,
  },
  {
    id: 23,
    senderId: "AX-AXISBK",
    body: "INR 399.00 cashback credited to your Axis Bank Card XX6060.",
    expectedKind: "REFUND",
    expectedAmountPaise: 39900n,
    expectedBank: "AXIS",
    expectedLast4: "6060",
    expectedIsCard: true,
  },
  // Kotak (4)
  {
    id: 24,
    senderId: "JD-KOTAKB",
    body: "Sent Rs.750.00 from Kotak Bank AC X8899 to grocery@okhdfcbank. UPI Ref 222333444555.",
    expectedKind: "EXPENSE",
    expectedAmountPaise: 75000n,
    expectedBank: "KOTAK",
    expectedLast4: null,
    expectedRef: "222333444555",
  },
  {
    id: 25,
    senderId: "JD-KMBLBK",
    body: "Rs.12,000.00 received in Kotak Mahindra Bank A/c xx8899 from EMPLOYER.",
    expectedKind: "INCOME",
    expectedAmountPaise: 1200000n,
    expectedBank: "KOTAK",
    expectedLast4: "8899",
  },
  {
    id: 26,
    senderId: "JD-KOTAKB",
    body: "Rs.2,500.00 EMI installment alert for your Kotak Bank loan due on 05-Jan-27.",
    expectedKind: "EMI_INFO",
    expectedAmountPaise: 250000n,
    expectedBank: "KOTAK",
  },
  {
    id: 27,
    senderId: "JD-KOTAKB",
    body: "Refund of Rs.199.00 processed to Kotak Bank A/c xx8899.",
    expectedKind: "REFUND",
    expectedAmountPaise: 19900n,
    expectedBank: "KOTAK",
    expectedLast4: "8899",
  },
  // Amex (4)
  {
    id: 28,
    senderId: "VM-AMEXIN",
    body: "Alert: You've spent INR 5,600.25 on your Amex card ending 1004 at APPLE STORE on 20 Dec 2026.",
    expectedKind: "EXPENSE",
    expectedAmountPaise: 560025n,
    expectedBank: "AMEX",
    expectedLast4: "1004",
    expectedIsCard: true,
  },
  {
    id: 29,
    senderId: "VM-AMEXIN",
    body: "Thank you for your payment of INR 18,000.00 for your American Express Card ending 1004.",
    expectedKind: "CC_PAYMENT",
    expectedAmountPaise: 1800000n,
    expectedBank: "AMEX",
    expectedLast4: "1004",
    expectedIsCard: true,
  },
  {
    id: 30,
    senderId: "VM-AMEXIN",
    body: "A refund of INR 1,450.00 has been credited to your Amex card ending 1004.",
    expectedKind: "REFUND",
    expectedAmountPaise: 145000n,
    expectedBank: "AMEX",
    expectedLast4: "1004",
    expectedIsCard: true,
  },
  {
    id: 31,
    senderId: "VM-AMEXIN",
    body: "INR 999.00 charged on American Express card ending 1004 at NETFLIX.",
    expectedKind: "EXPENSE",
    expectedAmountPaise: 99900n,
    expectedBank: "AMEX",
    expectedLast4: "1004",
    expectedIsCard: true,
  },
  // Generic UPI & pasted share text (4)
  {
    id: 32,
    senderId: null,
    requireDltSender: false,
    body: "Paid ₹340.50 to Metro Card via UPI. UPI Ref: 555666777888.",
    expectedKind: "EXPENSE",
    expectedAmountPaise: 34050n,
    expectedBank: "GENERIC_UPI",
    expectedRef: "555666777888",
  },
  {
    id: 33,
    senderId: null,
    requireDltSender: false,
    body: "Received Rs 2,500 from Rahul via UPI Ref 777888999000.",
    expectedKind: "INCOME",
    expectedAmountPaise: 250000n,
    expectedBank: "GENERIC_UPI",
    expectedRef: "777888999000",
  },
  {
    id: 34,
    senderId: null,
    requireDltSender: false,
    body: "Withdrawn Rs. 4,000.00 from ATM A/c xx1234.",
    expectedKind: "EXPENSE",
    expectedAmountPaise: 400000n,
    expectedBank: "UNKNOWN",
    expectedLast4: "1234",
  },
  {
    id: 35,
    senderId: null,
    requireDltSender: false,
    body: "Rs. 99,99,999.99 deposited in A/c xx4321.",
    expectedKind: "INCOME",
    expectedAmountPaise: 999999999n,
    expectedBank: "UNKNOWN",
    expectedLast4: "4321",
  },
];

const IGNORED_FIXTURES: IgnoredFixture[] = [
  // OTP & Security (10)
  {
    id: 36,
    senderId: "AD-HDFCBK",
    body: "123456 is your OTP for Rs.5,000.00 transaction. Do not share OTP with anyone.",
    expectedReason: "OTP_OR_SECURITY",
  },
  {
    id: 37,
    senderId: "VK-ICICIB",
    body: "Your One Time Password for INR 1,200 purchase is 987654. Valid for 5 mins.",
    expectedReason: "OTP_OR_SECURITY",
  },
  {
    id: 38,
    senderId: "AD-SBIINB",
    body: "Verification code 456789 to authorize debit of Rs.2,000. Never share.",
    expectedReason: "OTP_OR_SECURITY",
  },
  {
    id: 39,
    senderId: "AX-AXISBK",
    body: "Do not share your MPIN or UPI PIN for Rs 500 request.",
    expectedReason: "OTP_OR_SECURITY",
  },
  {
    id: 40,
    senderId: "VM-AMEXIN",
    body: "Security code 321456 for online login. Valid for 10 minutes.",
    expectedReason: "OTP_OR_SECURITY",
  },
  {
    id: 41,
    senderId: "JD-KOTAKB",
    body: "Alert: Logged in from new Android device.",
    expectedReason: "OTP_OR_SECURITY",
  },
  {
    id: 42,
    senderId: "AD-HDFCBK",
    body: "Enter CVV and passcode 9911 to complete card verification.",
    expectedReason: "OTP_OR_SECURITY",
  },
  {
    id: 43,
    senderId: "VK-ICICIB",
    body: "2FA secret code 884422 for netbanking.",
    expectedReason: "OTP_OR_SECURITY",
  },
  {
    id: 44,
    senderId: "AD-HDFCBK",
    body: "Login alert on HDFC NetBanking for your account.",
    expectedReason: "OTP_OR_SECURITY",
  },
  {
    id: 45,
    senderId: "BZ-SBICRD",
    body: "Your card OTP is 771122 for Rs 14,999.00 at Flipkart.",
    expectedReason: "OTP_OR_SECURITY",
  },
  // Declined / Failed (5)
  {
    id: 46,
    senderId: "AD-HDFCCC",
    body: "Rs 15,000.00 transaction declined on card xx9876 at AMAZON.",
    expectedReason: "DECLINED_OR_FAILED",
  },
  {
    id: 47,
    senderId: "VK-ICICIB",
    body: "UPI payment of Rs 500.00 failed due to insufficient funds.",
    expectedReason: "DECLINED_OR_FAILED",
  },
  {
    id: 48,
    senderId: "JX-SBIUPI",
    body: "Transaction of Rs 1,200 unsuccessful. Wrong PIN entered.",
    expectedReason: "DECLINED_OR_FAILED",
  },
  {
    id: 49,
    senderId: "AX-AXISBK",
    body: "Spend of INR 8,000 not completed; exceeds your card limit.",
    expectedReason: "DECLINED_OR_FAILED",
  },
  {
    id: 50,
    senderId: "JD-KOTAKB",
    body: "Payment of Rs 999 could not be processed. Please retry.",
    expectedReason: "DECLINED_OR_FAILED",
  },
  // Pending (3)
  {
    id: 51,
    senderId: "AD-HDFCBK",
    body: "UPI payment of Rs 2,000.00 to shop@ybl is pending confirmation.",
    expectedReason: "PENDING_TRANSACTION",
  },
  {
    id: 52,
    senderId: "VK-ICICIB",
    body: "Rs 5,000.00 NEFT is under process and will be credited shortly.",
    expectedReason: "PENDING_TRANSACTION",
  },
  {
    id: 53,
    senderId: "AX-AXISBK",
    body: "Payment status: pending for INR 750.00 at Swiggy.",
    expectedReason: "PENDING_TRANSACTION",
  },
  // Promotional / Non-DLT / Ambiguous / Precision (6)
  {
    id: 54,
    senderId: "AD-HDFCBK",
    body: "Congratulations! Pre-approved instant loan up to Rs 5,00,000. Apply now!",
    expectedReason: "PROMOTIONAL",
  },
  {
    id: 55,
    senderId: "+919876543210",
    requireDltSender: true,
    body: "Rs 500 debited from A/c xx1234",
    expectedReason: "NON_DLT_SENDER",
  },
  {
    id: 56,
    senderId: "AD-HDFCBK",
    body: "Debited Rs 500.00 or Rs 600.00 from A/c xx4521.",
    expectedReason: "AMBIGUOUS_AMOUNT",
  },
  {
    id: 57,
    senderId: "AD-HDFCBK",
    body: "Rs 10.123 debited from A/c xx4521.",
    expectedReason: "INVALID_AMOUNT_PRECISION",
  },
  {
    id: 58,
    senderId: "AD-HDFCBK",
    body: "Reminder about Rs 1,200.00 on A/c xx4521.",
    expectedReason: "AMBIGUOUS_DIRECTION",
  },
  { id: 59, senderId: "AD-HDFCBK", body: "   ", expectedReason: "EMPTY_MESSAGE" },
];

describe("Phase 5.1: Shared SMS Parser (59 Realistic Indian Fixtures)", () => {
  it("parses all 35 valid bank/UPI/card SMS fixtures deterministically", () => {
    for (const fx of PARSED_FIXTURES) {
      const res1 = parseBankSms({
        body: fx.body,
        senderId: fx.senderId,
        occurredAt: SAMPLE_TIME,
        requireDltSender: fx.requireDltSender ?? true,
      });
      const res2 = parseBankSms({
        body: fx.body,
        senderId: fx.senderId,
        occurredAt: SAMPLE_TIME,
        requireDltSender: fx.requireDltSender ?? true,
      });

      expect(res1, `Fixture #${fx.id}`).toEqual(res2);
      expect(res1.status, `Fixture #${fx.id}`).toBe("PARSED");
      expect(res1.parserVersion).toBe(SMS_PARSER_VERSION);
      if (res1.status !== "PARSED") continue;

      expect(res1.candidate.detectedKind, `Fixture #${fx.id}`).toBe(fx.expectedKind);
      expect(res1.candidate.amountPaise, `Fixture #${fx.id}`).toBe(fx.expectedAmountPaise);
      expect(res1.candidate.bankCode, `Fixture #${fx.id}`).toBe(fx.expectedBank);
      if (fx.expectedLast4 !== undefined) {
        expect(res1.candidate.accountLast4, `Fixture #${fx.id}`).toBe(fx.expectedLast4);
      }
      if (fx.expectedRef !== undefined) {
        expect(res1.candidate.referenceNumber, `Fixture #${fx.id}`).toBe(fx.expectedRef);
      }
      if (fx.expectedIsCard !== undefined) {
        expect(res1.candidate.isCardInstrument, `Fixture #${fx.id}`).toBe(fx.expectedIsCard);
      }
      expect(res1.candidate.confidenceScore).toBeGreaterThanOrEqual(0);
      expect(res1.candidate.confidenceScore).toBeLessThanOrEqual(100);
      expect(res1.candidate.confidenceReasons.length).toBeGreaterThan(0);
      // Raw SMS body must NEVER leak into parsed candidate object
      expect("body" in res1.candidate).toBe(false);
    }
  });

  it("rejects all 24 OTP, declined, pending, promotional, non-DLT, and ambiguous fixtures", () => {
    for (const fx of IGNORED_FIXTURES) {
      const res = parseBankSms({
        body: fx.body,
        senderId: fx.senderId,
        occurredAt: SAMPLE_TIME,
        requireDltSender: fx.requireDltSender ?? true,
      });
      expect(res.status, `Ignored fixture #${fx.id}`).toBe("IGNORED");
      if (res.status === "IGNORED") {
        expect(res.reason, `Ignored fixture #${fx.id}`).toBe(fx.expectedReason);
      }
    }
  });

  it("builds deterministic canonical deduplication strings using IST 5-minute buckets or UTR", () => {
    expect(floorTo5MinBucketIst(new Date("2026-12-20T05:32:45.000Z"))).toBe(
      "2026-12-20T11:00+05:30",
    );
    expect(floorTo5MinBucketIst(new Date("2026-12-20T05:34:59.000Z"))).toBe(
      "2026-12-20T11:00+05:30",
    );

    const k1 = buildDedupCanonicalString({
      userId: "user-1",
      sourceType: "ANDROID_SMS",
      amountPaise: 125075n,
      accountLast4: "4521",
      detectedKind: "EXPENSE",
      occurredAt: new Date("2026-12-20T05:31:00.000Z"),
      merchant: "  Amazon India! ",
    });
    const k2 = buildDedupCanonicalString({
      userId: "user-1",
      sourceType: "ANDROID_SMS",
      amountPaise: 125075n,
      accountLast4: "4521",
      detectedKind: "EXPENSE",
      occurredAt: new Date("2026-12-20T05:34:30.000Z"),
      merchant: "amazon india",
    });
    expect(k1).toBe(k2);

    const withRef = buildDedupCanonicalString({
      userId: "user-1",
      sourceType: "ANDROID_SMS",
      amountPaise: 125075n,
      accountLast4: "4521",
      detectedKind: "EXPENSE",
      referenceNumber: "432198765432",
      occurredAt: new Date("2026-12-20T09:00:00.000Z"),
      merchant: "Amazon India",
    });
    expect(withRef).toContain("|432198765432|");
  });
});

describe("Phase 2: Advanced Bank SMS & Credit Card Intelligence", () => {
  const DEFAULT_TIME = new Date("2026-12-20T06:00:00.000Z"); // 2026-12-20 11:30 IST

  describe("Authoritative 5 Reference SMS Fixtures", () => {
    it("1. stages CUB bank account incoming credit for review without assuming income or full confidence", () => {
      const res = parseBankSms({
        body: "Your a/c no. XXXXXXXX6432 is credited for Rs.1.00 on 20-12-2026 and debited from a/c no. XXXXXXXX6149 (UPI Ref no 635404658701) -CUB",
        senderId: null,
        occurredAt: DEFAULT_TIME,
        requireDltSender: false,
      });

      expect(res.status).toBe("PARSED");
      if (res.status !== "PARSED") return;

      expect(res.parserVersion).toBe(SMS_PARSER_VERSION);
      expect(res.candidate.bankCode).toBe("CUB");
      expect(res.candidate.bankName).toBe("City Union Bank");
      expect(res.candidate.eventType).toBe("UNKNOWN");
      expect(res.candidate.detectedKind).toBe("UNKNOWN");
      expect(res.candidate.possibleEventTypes).toEqual(["ACCOUNT_TRANSFER", "INCOME"]);
      expect(res.candidate.reviewReason).toBe("SOURCE_ACCOUNT_OWNERSHIP_UNKNOWN");
      expect(res.candidate.amountPaise).toBe(100n);
      expect(res.candidate.accountLast4).toBe("6432");
      expect(res.candidate.destinationAccountLast4).toBe("6432");
      expect(res.candidate.sourceAccountLast4).toBe("6149");
      expect(res.candidate.referenceNumber).toBe("635404658701");
      expect(res.candidate.cardProductName).toBeNull();
      expect(res.candidate.isCardInstrument).toBe(false);
      expect(res.candidate.transactionDateIst).toBe("2026-12-20");
      expect(res.candidate.transactionTimeIst).toBeNull();
      expect(res.candidate.suggestedCategoryName).toBeNull();
      expect(res.candidate.suggestedCategoryReason).toBeNull();
      expect(res.candidate.needsReview).toBe(true);
      expect(res.candidate.confidenceScore).toBeLessThan(70);

      // Integration helper resolves to ACCOUNT_TRANSFER when source account is owned by the user,
      // or INCOME when source account ownership is external
      expect(resolveAccountMovementEvent(res.candidate, ["6432", "6149"])).toEqual({
        eventType: "ACCOUNT_TRANSFER",
        detectedKind: "TRANSFER",
        suggestedCategoryName: null,
      });
      expect(resolveAccountMovementEvent(res.candidate, ["6432"])).toEqual({
        eventType: "INCOME",
        detectedKind: "INCOME",
        suggestedCategoryName: null,
      });
    });

    it("2. parses CUB outgoing account transfer as ACCOUNT_TRANSFER / TRANSFER (never expense)", () => {
      const body =
        "Your a/c no. XXXXXXXX6432 is debited for Rs.19000.00 on 19-12-2026 and credited to a/c no. XXXXXXXX7853 (UPI Ref no 671909365625)";

      const resWithSender = parseBankSms({
        body,
        senderId: "AD-CUBBNK",
        occurredAt: DEFAULT_TIME,
        requireDltSender: true,
      });
      expect(resWithSender.status).toBe("PARSED");
      if (resWithSender.status !== "PARSED") return;

      expect(resWithSender.candidate.bankCode).toBe("CUB");
      expect(resWithSender.candidate.bankName).toBe("City Union Bank");
      expect(resWithSender.candidate.eventType).toBe("ACCOUNT_TRANSFER");
      expect(resWithSender.candidate.detectedKind).toBe("TRANSFER");
      expect(resWithSender.candidate.detectedKind).not.toBe("EXPENSE");
      expect(resWithSender.candidate.amountPaise).toBe(1900000n);
      expect(resWithSender.candidate.accountLast4).toBe("6432");
      expect(resWithSender.candidate.sourceAccountLast4).toBe("6432");
      expect(resWithSender.candidate.destinationAccountLast4).toBe("7853");
      expect(resWithSender.candidate.referenceNumber).toBe("671909365625");
      expect(resWithSender.candidate.transactionDateIst).toBe("2026-12-19");
      expect(resWithSender.candidate.transactionTimeIst).toBeNull();
      expect(resWithSender.candidate.occurredAt.toISOString()).toBe(
        new Date("2026-12-19T00:00:00+05:30").toISOString(),
      );
      expect(resWithSender.candidate.suggestedCategoryName).toBeNull();
      expect(resWithSender.candidate.isCardInstrument).toBe(false);

      // Without sender header, still classifies transfer accurately under GENERIC_UPI without guessing bank
      const resNoSender = parseBankSms({
        body,
        senderId: null,
        occurredAt: DEFAULT_TIME,
        requireDltSender: false,
      });
      expect(resNoSender.status).toBe("PARSED");
      if (resNoSender.status !== "PARSED") return;
      expect(resNoSender.candidate.bankCode).toBe("GENERIC_UPI");
      expect(resNoSender.candidate.eventType).toBe("ACCOUNT_TRANSFER");
      expect(resNoSender.candidate.detectedKind).toBe("TRANSFER");
      expect(resNoSender.candidate.sourceAccountLast4).toBe("6432");
      expect(resNoSender.candidate.destinationAccountLast4).toBe("7853");
    });

    it("3. parses ICICI Credit Card purchase with UPI reference and JJ Store merchant", () => {
      const res = parseBankSms({
        body: "ICICI Bank Credit Card XX8002 debited for INR 81.00 on 20-Dec-26 for UPI-672059972229-JJ Store. To dispute call 18001080/SMS BLOCK 8002 to 9215676766",
        senderId: "VK-ICICIC",
        occurredAt: DEFAULT_TIME,
        requireDltSender: true,
      });

      expect(res.status).toBe("PARSED");
      if (res.status !== "PARSED") return;

      expect(res.candidate.bankCode).toBe("ICICI");
      expect(res.candidate.bankName).toBe("ICICI Bank");
      expect(res.candidate.eventType).toBe("CREDIT_CARD_PURCHASE");
      expect(res.candidate.detectedKind).toBe("EXPENSE");
      expect(res.candidate.amountPaise).toBe(8100n);
      expect(res.candidate.accountLast4).toBe("8002");
      expect(res.candidate.cardProductName).toBeNull();
      expect(res.candidate.isCardInstrument).toBe(true);
      expect(res.candidate.merchant).toBe("JJ Store");
      expect(res.candidate.normalizedMerchant).toBe("JJ STORE");
      expect(res.candidate.referenceNumber).toBe("672059972229");
      expect(res.candidate.transactionDateIst).toBe("2026-12-20");
      expect(res.candidate.transactionTimeIst).toBeNull();
      expect(res.candidate.suggestedCategoryName).toBe("Shopping");
      expect(res.candidate.confidenceScore).toBe(100);
    });

    it("4. parses HDFC Pixel Go Credit Card UPI purchase #1 (Rs. 46.00, 28/10/26 at 06:18, suffix 9859)", () => {
      const res = parseBankSms({
        body: "A transaction of Rs. 46.00 was made using your HDFC Bank Pixel Go Credit Card at vyapar.175693334206@hdfcbank via UPI 131962075396 on 28/10/26 at 06:18. Not you? Block your Card: https://1.hdfc.bank.in/HDFCBK/s/gnaW7JdY or SMS BLOCKPCC 9859 to 8433642286",
        senderId: "AD-HDFCCC",
        occurredAt: DEFAULT_TIME,
        requireDltSender: true,
      });

      expect(res.status).toBe("PARSED");
      if (res.status !== "PARSED") return;

      expect(res.candidate.bankCode).toBe("HDFC");
      expect(res.candidate.bankName).toBe("HDFC Bank");
      expect(res.candidate.eventType).toBe("CREDIT_CARD_PURCHASE");
      expect(res.candidate.detectedKind).toBe("EXPENSE");
      expect(res.candidate.amountPaise).toBe(4600n);
      expect(res.candidate.cardProductName).toBe("Pixel Go");
      expect(res.candidate.accountLast4).toBe("9859");
      expect(res.candidate.isCardInstrument).toBe(true);
      expect(res.candidate.merchant).toBe("vyapar.175693334206@hdfcbank");
      expect(res.candidate.merchantKind).toBe("OPAQUE_VPA");
      expect(res.candidate.isOpaqueMerchant).toBe(true);
      expect(res.candidate.normalizedMerchant).toBe("vpa:vyapar.175693334206@hdfcbank");
      expect(res.candidate.confidenceReasons.some((r) => r.code === "MERCHANT_EXTRACTED")).toBe(
        false,
      );
      expect(res.candidate.referenceNumber).toBe("131962075396");
      expect(res.candidate.transactionDateIst).toBe("2026-10-28");
      expect(res.candidate.transactionTimeIst).toBe("06:18");
      expect(res.candidate.occurredAt.toISOString()).toBe(
        new Date("2026-10-28T06:18:00+05:30").toISOString(),
      );
      expect(res.candidate.suggestedCategoryName).toBe("Other Expenses");
      expect(res.candidate.confidenceScore).toBe(100);
      expect(res.candidate.needsReview).toBe(false);
    });

    it("5. parses HDFC Pixel Go Credit Card UPI purchase #2 (Rs. 20000.00, 19/10/26 at 13:12, suffix 9859)", () => {
      const res = parseBankSms({
        body: "A transaction of Rs. 20000.00 was made using your HDFC Bank Pixel Go Credit Card at 9843094793m@pnb via UPI 131536002542 on 19/10/26 at 13:12. Not you? Block your Card: https://1.hdfc.bank.in/HDFCBK/s/bZv2Eq3A or SMS BLOCKPCC 9859 to 8433642286",
        senderId: "AD-HDFCCC",
        occurredAt: DEFAULT_TIME,
        requireDltSender: true,
      });

      expect(res.status).toBe("PARSED");
      if (res.status !== "PARSED") return;

      expect(res.candidate.bankCode).toBe("HDFC");
      expect(res.candidate.bankName).toBe("HDFC Bank");
      expect(res.candidate.eventType).toBe("CREDIT_CARD_PURCHASE");
      expect(res.candidate.detectedKind).toBe("EXPENSE");
      expect(res.candidate.amountPaise).toBe(2000000n);
      expect(res.candidate.cardProductName).toBe("Pixel Go");
      expect(res.candidate.accountLast4).toBe("9859");
      expect(res.candidate.isCardInstrument).toBe(true);
      expect(res.candidate.merchant).toBe("9843094793m@pnb");
      expect(res.candidate.merchantKind).toBe("OPAQUE_VPA");
      expect(res.candidate.isOpaqueMerchant).toBe(true);
      expect(res.candidate.normalizedMerchant).toBe("vpa:9843094793m@pnb");
      expect(res.candidate.confidenceReasons.some((r) => r.code === "MERCHANT_EXTRACTED")).toBe(
        false,
      );
      expect(res.candidate.referenceNumber).toBe("131536002542");
      expect(res.candidate.transactionDateIst).toBe("2026-10-19");
      expect(res.candidate.transactionTimeIst).toBe("13:12");
      expect(res.candidate.occurredAt.toISOString()).toBe(
        new Date("2026-10-19T13:12:00+05:30").toISOString(),
      );
      expect(res.candidate.suggestedCategoryName).toBe("Other Expenses");
      expect(res.candidate.confidenceScore).toBe(100);
    });
  });

  describe("Additional Edge Cases & Intelligence Rules", () => {
    it("produces identical dedup canonical keys for repeated SMS delivery and duplicate UTR references", () => {
      const first = parseBankSms({
        body: "ICICI Bank Credit Card XX8002 debited for INR 81.00 on 20-Dec-26 for UPI-672059972229-JJ Store. To dispute call 18001080/SMS BLOCK 8002 to 9215676766",
        senderId: "VK-ICICIC",
        occurredAt: new Date("2026-12-20T06:00:00.000Z"),
      });
      const redeliveredLater = parseBankSms({
        body: "ICICI Bank Credit Card XX8002 debited for INR 81.00 on 20-Dec-26 for UPI-672059972229-JJ Store. To dispute call 18001080/SMS BLOCK 8002 to 9215676766",
        senderId: "VK-ICICIC",
        occurredAt: new Date("2026-12-20T14:22:00.000Z"),
      });

      expect(first.status).toBe("PARSED");
      expect(redeliveredLater.status).toBe("PARSED");
      if (first.status !== "PARSED" || redeliveredLater.status !== "PARSED") return;

      const key1 = buildDedupCanonicalString({
        userId: "user-1",
        sourceType: "ANDROID_SMS",
        amountPaise: first.candidate.amountPaise,
        accountLast4: first.candidate.accountLast4,
        detectedKind: first.candidate.detectedKind,
        referenceNumber: first.candidate.referenceNumber,
        occurredAt: first.candidate.occurredAt,
        merchant: first.candidate.merchant,
      });
      const key2 = buildDedupCanonicalString({
        userId: "user-1",
        sourceType: "ANDROID_SMS",
        amountPaise: redeliveredLater.candidate.amountPaise,
        accountLast4: redeliveredLater.candidate.accountLast4,
        detectedKind: redeliveredLater.candidate.detectedKind,
        referenceNumber: redeliveredLater.candidate.referenceNumber,
        occurredAt: redeliveredLater.candidate.occurredAt,
        merchant: redeliveredLater.candidate.merchant,
      });

      expect(key1).toBe(key2);
      expect(key1).toContain("|672059972229|");
    });

    it("handles missing masked card numbers gracefully without inventing digits", () => {
      const res = parseBankSms({
        body: "Rs. 450.00 spent on your HDFC Bank Millennia Credit Card at ZOMATO via UPI 445566778899.",
        senderId: "AD-HDFCCC",
        occurredAt: DEFAULT_TIME,
      });

      expect(res.status).toBe("PARSED");
      if (res.status !== "PARSED") return;

      expect(res.candidate.accountLast4).toBeNull();
      expect(res.candidate.cardProductName).toBe("Millennia");
      expect(res.candidate.isCardInstrument).toBe(true);
      expect(res.candidate.eventType).toBe("CREDIT_CARD_PURCHASE");
      expect(res.candidate.suggestedCategoryName).toBe("Food");
    });

    it("distinguishes multiple credit cards from the same bank using cardProductName and suffix", () => {
      const cardA = parseBankSms({
        body: "A transaction of Rs. 500.00 was made using your HDFC Bank Pixel Go Credit Card at SWIGGY via UPI 111122223333 on 20/12/26 at 10:00. SMS BLOCKPCC 9859 to 8433642286",
        senderId: "AD-HDFCCC",
        occurredAt: DEFAULT_TIME,
      });
      const cardB = parseBankSms({
        body: "Rs 1,299.00 spent on HDFC Bank Regalia Credit Card xx4321 at AMAZON INDIA on 20-12-26.",
        senderId: "AD-HDFCCC",
        occurredAt: DEFAULT_TIME,
      });

      expect(cardA.status).toBe("PARSED");
      expect(cardB.status).toBe("PARSED");
      if (cardA.status !== "PARSED" || cardB.status !== "PARSED") return;

      expect(cardA.candidate.cardProductName).toBe("Pixel Go");
      expect(cardA.candidate.accountLast4).toBe("9859");
      expect(cardB.candidate.cardProductName).toBe("Regalia");
      expect(cardB.candidate.accountLast4).toBe("4321");
    });

    it("classifies credit-card repayments without expense categorization and distinguishes refunds from reversals", () => {
      const repayment = parseBankSms({
        body: "Payment of Rs.15,000.00 received towards your HDFC Bank Credit Card xx9859 on 20-12-26.",
        senderId: "AD-HDFCCC",
        occurredAt: DEFAULT_TIME,
      });
      const refund = parseBankSms({
        body: "Refund of Rs.899.00 credited back to ICICI Bank Card xx8002 from AMAZON on 20-12-26.",
        senderId: "VK-ICICIC",
        occurredAt: DEFAULT_TIME,
      });
      const reversal = parseBankSms({
        body: "Rs 450.00 auto-reversal credited to your ICICI Bank Card XX8002 for UBER trip. RRN 123456789012.",
        senderId: "VK-ICICIC",
        occurredAt: DEFAULT_TIME,
      });

      expect(repayment.status).toBe("PARSED");
      expect(refund.status).toBe("PARSED");
      expect(reversal.status).toBe("PARSED");
      if (
        repayment.status !== "PARSED" ||
        refund.status !== "PARSED" ||
        reversal.status !== "PARSED"
      ) {
        return;
      }

      expect(repayment.candidate.eventType).toBe("CREDIT_CARD_REPAYMENT");
      expect(repayment.candidate.detectedKind).toBe("CC_PAYMENT");
      expect(repayment.candidate.suggestedCategoryName).toBeNull();

      expect(refund.candidate.eventType).toBe("REFUND");
      expect(refund.candidate.detectedKind).toBe("REFUND");
      expect(refund.candidate.suggestedCategoryName).toBe("Shopping");

      expect(reversal.candidate.eventType).toBe("REVERSAL");
      expect(reversal.candidate.detectedKind).toBe("REFUND");
      expect(reversal.candidate.suggestedCategoryName).toBe("Transportation");
    });

    it("routes unfamiliar ambiguous financial transactions to UNKNOWN review candidates instead of dropping them", () => {
      const ambiguousTxn = parseBankSms({
        body: "Transaction alert: Rs. 2,500.00 processed on CUB A/c XXXXXXXX6432 on 20-12-2026 (Ref 635404659999).",
        senderId: "AD-CUBBNK",
        occurredAt: DEFAULT_TIME,
      });

      expect(ambiguousTxn.status).toBe("PARSED");
      if (ambiguousTxn.status !== "PARSED") return;

      expect(ambiguousTxn.candidate.bankCode).toBe("CUB");
      expect(ambiguousTxn.candidate.eventType).toBe("UNKNOWN");
      expect(ambiguousTxn.candidate.detectedKind).toBe("UNKNOWN");
      expect(ambiguousTxn.candidate.amountPaise).toBe(250000n);
      expect(ambiguousTxn.candidate.needsReview).toBe(true);
      expect(ambiguousTxn.candidate.confidenceScore).toBeLessThanOrEqual(55);
      expect(
        ambiguousTxn.candidate.confidenceReasons.some((r) => r.code === "AMBIGUOUS_PENALTY"),
      ).toBe(true);
    });

    it("never classifies OTP, promotional, declined, pending, or invalid-amount messages as transactions", () => {
      const blockedSamples = [
        {
          body: "Your OTP for HDFC Bank Pixel Go Credit Card txn of Rs. 46.00 at SWIGGY is 445566. Do not share.",
          reason: "OTP_OR_SECURITY",
        },
        {
          body: "Congratulations! Upgrade your HDFC Pixel Go Credit Card for instant loan up to Rs. 5,00,000. Apply now!",
          reason: "PROMOTIONAL",
        },
        {
          body: "Your ICICI Bank Credit Card XX8002 txn of Rs. 81.00 at JJ Store was declined due to incorrect PIN.",
          reason: "DECLINED_OR_FAILED",
        },
        {
          body: "Payment of Rs. 19,000.00 from CUB A/c XX6432 is pending confirmation.",
          reason: "PENDING_TRANSACTION",
        },
        {
          body: "Your a/c XX6432 debited for Rs. 10.125 at store.",
          reason: "INVALID_AMOUNT_PRECISION",
        },
      ] as const;

      for (const sample of blockedSamples) {
        const res = parseBankSms({
          body: sample.body,
          senderId: "AD-HDFCCC",
          occurredAt: DEFAULT_TIME,
        });
        expect(res.status).toBe("IGNORED");
        if (res.status === "IGNORED") {
          expect(res.reason).toBe(sample.reason);
        }
      }
    });

    it("preserves original VPA values and avoids inventing names for opaque HDFC VPA examples", () => {
      const vpa1 = analyzeMerchantIdentifier("vyapar.175693334206@hdfcbank");
      const vpa1Upper = analyzeMerchantIdentifier("Vyapar.175693334206@HDFCBANK");
      const vpa2 = analyzeMerchantIdentifier("9843094793m@pnb");
      const namedVpa = analyzeMerchantIdentifier("coffee@okaxis");
      const namedMerchant = analyzeMerchantIdentifier("  JJ Store  ");

      expect(vpa1).toEqual({
        originalMerchant: "vyapar.175693334206@hdfcbank",
        merchantKind: "OPAQUE_VPA",
        isOpaqueMerchant: true,
        normalizedIdentifier: "vpa:vyapar.175693334206@hdfcbank",
      });
      expect(vpa1Upper.normalizedIdentifier).toBe(vpa1.normalizedIdentifier);
      expect(vpa2).toEqual({
        originalMerchant: "9843094793m@pnb",
        merchantKind: "OPAQUE_VPA",
        isOpaqueMerchant: true,
        normalizedIdentifier: "vpa:9843094793m@pnb",
      });
      expect(namedVpa.merchantKind).toBe("NAMED_VPA");
      expect(namedVpa.isOpaqueMerchant).toBe(false);
      expect(namedMerchant).toEqual({
        originalMerchant: "JJ Store",
        merchantKind: "NAMED_MERCHANT",
        isOpaqueMerchant: false,
        normalizedIdentifier: "JJ STORE",
      });
    });

    it("ignores unrelated 4-digit numbers in dispute/block/year text and requires review on conflicting card suffixes", () => {
      // Unrelated 4-digit numbers (2026, MCC 5812, helpline ext 4455, SMS STOP 9999) must not interfere
      const cleanWithNoise = parseBankSms({
        body: "ICICI Bank Credit Card XX8002 debited for INR 500.00 on 20-12-2026 at Store 5812. To dispute call 1800 419 5959 ext 4455 or SMS STOP 9999.",
        senderId: "VK-ICICIC",
        occurredAt: DEFAULT_TIME,
      });
      expect(cleanWithNoise.status).toBe("PARSED");
      if (cleanWithNoise.status === "PARSED") {
        expect(cleanWithNoise.candidate.accountLast4).toBe("8002");
        expect(cleanWithNoise.candidate.ambiguousCardSuffixes).toEqual([]);
        expect(cleanWithNoise.candidate.needsReview).toBe(false);
      }

      // Dispute/helpline numbers alone without a card suffix must remain null
      const noSuffixWithNoise = parseBankSms({
        body: "Rs. 650.00 spent on Axis Bank Credit Card at AMAZON. To dispute call 1800 419 5959 ext 4455 or SMS STOP 9999.",
        senderId: "AX-AXISBK",
        occurredAt: DEFAULT_TIME,
      });
      expect(noSuffixWithNoise.status).toBe("PARSED");
      if (noSuffixWithNoise.status === "PARSED") {
        expect(noSuffixWithNoise.candidate.accountLast4).toBeNull();
      }

      // Multiple conflicting card identifiers must null out accountLast4 and flag review
      const multiCardConflict = parseBankSms({
        body: "Rs. 1,200.00 spent on HDFC Bank Credit Card xx4321 linked to Credit Card xx9859 at SWIGGY.",
        senderId: "AD-HDFCCC",
        occurredAt: DEFAULT_TIME,
      });
      expect(multiCardConflict.status).toBe("PARSED");
      if (multiCardConflict.status === "PARSED") {
        expect(multiCardConflict.candidate.accountLast4).toBeNull();
        expect(multiCardConflict.candidate.ambiguousCardSuffixes).toEqual(["4321", "9859"]);
        expect(multiCardConflict.candidate.needsReview).toBe(true);
        expect(multiCardConflict.candidate.reviewReason).toBe("AMBIGUOUS_CARD_SUFFIX");
        expect(multiCardConflict.candidate.confidenceScore).toBeLessThan(70);
      }

      // Conflicting card body suffix vs SMS BLOCK suffix must also flag review instead of picking one
      const blockMismatch = parseBankSms({
        body: "ICICI Bank Credit Card XX8002 debited for INR 81.00 on 20-Dec-26 at JJ Store. To dispute call 18001080/SMS BLOCK 9999 to 9215676766",
        senderId: "VK-ICICIC",
        occurredAt: DEFAULT_TIME,
      });
      expect(blockMismatch.status).toBe("PARSED");
      if (blockMismatch.status === "PARSED") {
        expect(blockMismatch.candidate.accountLast4).toBeNull();
        expect(blockMismatch.candidate.ambiguousCardSuffixes).toEqual(["8002", "9999"]);
        expect(blockMismatch.candidate.needsReview).toBe(true);
        expect(blockMismatch.candidate.reviewReason).toBe("AMBIGUOUS_CARD_SUFFIX");
      }
    });
  });
});
