import { describe, expect, it } from "vitest";
import {
  buildDedupCanonicalString,
  floorTo5MinBucketIst,
  parseBankSms,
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
