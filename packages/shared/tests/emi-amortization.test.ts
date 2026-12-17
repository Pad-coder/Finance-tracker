import { describe, expect, it } from "vitest";
import {
  ceilDiv,
  computeInstallmentDueDate,
  EmiScheduleValidationError,
  FP_SCALE,
  fpMul,
  fpPow,
  MAX_EMI_PRINCIPAL_PAISE,
  parseCalendarDateString,
  roundHalfUpDiv,
  simulateAndValidateEmiSchedule,
} from "../src/index.js";

// ==========================================
// Independent Exact-Rational Mathematical Reference (zero FP_SCALE helpers)
// ==========================================
interface Rational {
  n: bigint;
  d: bigint;
}

function gcdBigInt(a: bigint, b: bigint): bigint {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x;
}

function rat(n: bigint, d = 1n): Rational {
  const g = gcdBigInt(n, d);
  return d < 0n ? { n: -n / g, d: -d / g } : { n: n / g, d: d / g };
}

function rMul(x: Rational, y: Rational): Rational {
  return rat(x.n * y.n, x.d * y.d);
}

function rSub(x: Rational, y: Rational): Rational {
  return rat(x.n * y.d - y.n * x.d, x.d * y.d);
}

function rDiv(x: Rational, y: Rational): Rational {
  return rat(x.n * y.d, x.d * y.n);
}

function rPow(x: Rational, exp: number): Rational {
  let res = rat(1n);
  let base = x;
  let k = exp;
  while (k > 0) {
    if ((k & 1) === 1) res = rMul(res, base);
    k >>= 1;
    if (k > 0) base = rMul(base, base);
  }
  return res;
}

function rRoundHalfUp(x: Rational): bigint {
  return (x.n + x.d / 2n) / x.d;
}

function computeExactRationalBaseEmi(
  principalPaise: bigint,
  annualInterestBps: number,
  tenureMonths: number,
): bigint {
  const r = rat(BigInt(annualInterestBps), 120_000n);
  const onePlusR = rat(120_000n + BigInt(annualInterestBps), 120_000n);
  if (tenureMonths === 1) {
    return rRoundHalfUp(rMul(rat(principalPaise), onePlusR));
  }
  const factor = rPow(onePlusR, tenureMonths);
  const numerator = rMul(rMul(rat(principalPaise), r), factor);
  const denominator = rSub(factor, rat(1n));
  return rRoundHalfUp(rDiv(numerator, denominator));
}

describe("EMI amortization fixed-point math and validation", () => {
  const startDate = parseCalendarDateString("2026-12-15");

  it("verifies FP_SCALE, roundHalfUpDiv ties, ceilDiv, fpMul, and binary fpPow", () => {
    expect(FP_SCALE).toBe(1_000_000_000_000_000_000_000_000n);

    // Exact half-up ties (both odd and even denominators)
    expect(roundHalfUpDiv(1n, 2n)).toBe(1n); // 0.5 -> 1
    expect(roundHalfUpDiv(3n, 2n)).toBe(2n); // 1.5 -> 2
    expect(roundHalfUpDiv(5n, 2n)).toBe(3n); // 2.5 -> 3
    expect(roundHalfUpDiv(15n, 10n)).toBe(2n); // 1.5 -> 2
    expect(roundHalfUpDiv(14n, 10n)).toBe(1n); // 1.4 -> 1
    expect(roundHalfUpDiv(1n, 3n)).toBe(0n); // 0.333 -> 0
    expect(roundHalfUpDiv(2n, 3n)).toBe(1n); // 0.667 -> 1
    expect(roundHalfUpDiv(0n, 7n)).toBe(0n);

    // Integer ceiling division
    expect(ceilDiv(0n, 5n)).toBe(0n);
    expect(ceilDiv(1n, 5n)).toBe(1n);
    expect(ceilDiv(5n, 5n)).toBe(1n);
    expect(ceilDiv(6n, 5n)).toBe(2n);

    // fpMul & fpPow
    const onePointFive = FP_SCALE + FP_SCALE / 2n;
    expect(fpMul(onePointFive, onePointFive)).toBe(2_250_000_000_000_000_000_000_000n);
    expect(fpPow(onePointFive, 0)).toBe(FP_SCALE);
    expect(fpPow(onePointFive, 1)).toBe(onePointFive);
    expect(fpPow(onePointFive, 4)).toBe(5_062_500_000_000_000_000_000_000n);

    // Reject negative dividends/multiplicands and non-positive divisors
    expect(() => roundHalfUpDiv(-1n, 2n)).toThrow(EmiScheduleValidationError);
    expect(() => roundHalfUpDiv(1n, 0n)).toThrow(EmiScheduleValidationError);
    expect(() => roundHalfUpDiv(1n, -5n)).toThrow(EmiScheduleValidationError);
    expect(() => ceilDiv(-1n, 2n)).toThrow(EmiScheduleValidationError);
    expect(() => ceilDiv(1n, 0n)).toThrow(EmiScheduleValidationError);
    expect(() => fpMul(-1n, FP_SCALE)).toThrow(EmiScheduleValidationError);
    expect(() => fpPow(FP_SCALE, -1)).toThrow(EmiScheduleValidationError);
  });

  it("splits zero-interest EMI equally with zero interest and zero GST", () => {
    const schedule = simulateAndValidateEmiSchedule({
      principalPaise: 10_000_000n, // ₹1,00,000.00
      annualInterestBps: 0,
      gstRateBps: 1800, // Even with 18% GST setting, 0 interest yields 0 GST
      tenureMonths: 12,
      startDate,
      emiDayOfMonth: 15,
    });

    expect(schedule.baseEmiPaise).toBe(833_333n);
    expect(schedule.totalPrincipalPaise).toBe(10_000_000n);
    expect(schedule.totalInterestPaise).toBe(0n);
    expect(schedule.totalGstPaise).toBe(0n);
    expect(schedule.totalPayablePaise).toBe(10_000_000n);
    expect(schedule.mProofPaise).toBeNull();
    expect(schedule.mRelPaise).toBeNull();
    expect(schedule.finalResiduePaise).toBe(0n);
    expect(schedule.installments).toHaveLength(12);
    expect(schedule.installments.slice(0, 4).every((i) => i.principalPaise === 833_334n)).toBe(
      true,
    );
    expect(schedule.installments.slice(4).every((i) => i.principalPaise === 833_333n)).toBe(true);
    expect(schedule.installments.every((i) => i.interestPaise === 0n && i.gstPaise === 0n)).toBe(
      true,
    );

    // Tiny zero-interest principal (12 paise across 12 months)
    const tinyZero = simulateAndValidateEmiSchedule({
      principalPaise: 12n,
      annualInterestBps: 0,
      gstRateBps: 0,
      tenureMonths: 12,
      startDate,
      emiDayOfMonth: 1,
    });
    expect(tinyZero.totalPrincipalPaise).toBe(12n);
    expect(tinyZero.installments.every((i) => i.principalPaise === 1n && i.totalPaise === 1n)).toBe(
      true,
    );
  });

  it("matches independent exact-rational EMI across realistic Indian loans and long tenures", () => {
    const cases: Array<{
      label: string;
      principalPaise: bigint;
      annualInterestBps: number;
      gstRateBps: number;
      tenureMonths: number;
      expectedBaseEmi: bigint;
      expectedFinalPrincipal: bigint;
      expectedResidue: bigint;
    }> = [
      {
        label: "₹50L @ 8.5% 360M",
        principalPaise: 500_000_000n,
        annualInterestBps: 850,
        gstRateBps: 0,
        tenureMonths: 360,
        expectedBaseEmi: 3_844_567n,
        expectedFinalPrincipal: 3_818_239n,
        expectedResidue: 718n,
      },
      {
        label: "₹5L @ 12% 360M",
        principalPaise: 50_000_000n,
        annualInterestBps: 1200,
        gstRateBps: 0,
        tenureMonths: 360,
        expectedBaseEmi: 514_306n,
        expectedFinalPrincipal: 510_270n,
        expectedResidue: 1_067n,
      },
      {
        label: "₹1L @ 15% 360M",
        principalPaise: 10_000_000n,
        annualInterestBps: 1500,
        gstRateBps: 0,
        tenureMonths: 360,
        expectedBaseEmi: 126_444n,
        expectedFinalPrincipal: 127_679n,
        expectedResidue: 2_831n,
      },
      {
        label: "₹10L @ 10% 240M",
        principalPaise: 100_000_000n,
        annualInterestBps: 1000,
        gstRateBps: 0,
        tenureMonths: 240,
        expectedBaseEmi: 965_022n,
        expectedFinalPrincipal: 956_772n,
        expectedResidue: 277n,
      },
      {
        label: "₹24,000 @ 15% 6M with 18% GST",
        principalPaise: 2_400_000n,
        annualInterestBps: 1500,
        gstRateBps: 1800,
        tenureMonths: 6,
        expectedBaseEmi: 417_681n,
        expectedFinalPrincipal: 412_524n,
        expectedResidue: 0n,
      },
    ];

    for (const c of cases) {
      const exactRationalEmi = computeExactRationalBaseEmi(
        c.principalPaise,
        c.annualInterestBps,
        c.tenureMonths,
      );
      const result = simulateAndValidateEmiSchedule({
        principalPaise: c.principalPaise,
        annualInterestBps: c.annualInterestBps,
        gstRateBps: c.gstRateBps,
        tenureMonths: c.tenureMonths,
        startDate,
        emiDayOfMonth: 15,
      });

      expect(result.baseEmiPaise, c.label).toBe(exactRationalEmi);
      expect(result.baseEmiPaise, c.label).toBe(c.expectedBaseEmi);
      expect(result.totalPrincipalPaise, c.label).toBe(c.principalPaise);
      expect(result.installments.at(-1)?.principalPaise, c.label).toBe(c.expectedFinalPrincipal);
      expect(result.finalResiduePaise, c.label).toBe(c.expectedResidue);
      expect(result.finalResiduePaise <= result.mProofPaise!, c.label).toBe(true);
      expect(result.finalResiduePaise <= result.mRelPaise!, c.label).toBe(true);
      expect(result.installments.every((i) => i.principalPaise >= 1n && i.totalPaise > 0n)).toBe(
        true,
      );
    }
  });

  it("handles high-interest & short-tenure combinations (up to 10000 bps) and GST precision", () => {
    // ₹1,00,000 @ 100% APR, 24 months
    const cardMax24 = simulateAndValidateEmiSchedule({
      principalPaise: 10_000_000n,
      annualInterestBps: 10_000,
      gstRateBps: 1800,
      tenureMonths: 24,
      startDate,
      emiDayOfMonth: 15,
    });
    expect(cardMax24.baseEmiPaise).toBe(computeExactRationalBaseEmi(10_000_000n, 10_000, 24));
    expect(cardMax24.baseEmiPaise).toBe(976_322n);
    expect(cardMax24.installments[0]?.principalPaise).toBe(142_989n);
    expect(cardMax24.installments[0]?.interestPaise).toBe(833_333n);
    expect(cardMax24.installments[0]?.gstPaise).toBe(150_000n); // 18% of 833333 = 149999.94 -> 150000
    expect(cardMax24.installments[23]?.principalPaise).toBe(901_252n);
    expect(cardMax24.finalResiduePaise).toBe(34n);
    expect(cardMax24.mProofPaise).toBe(72n);
    expect(cardMax24.totalPrincipalPaise).toBe(10_000_000n);

    // 5000 paise @ 100% APR over 3 months
    const short3 = simulateAndValidateEmiSchedule({
      principalPaise: 5_000n,
      annualInterestBps: 10_000,
      gstRateBps: 1800,
      tenureMonths: 3,
      startDate,
      emiDayOfMonth: 5,
    });
    expect(short3.baseEmiPaise).toBe(1_952n);
    expect(short3.installments.map((i) => [i.principalPaise, i.interestPaise])).toEqual([
      [1_535n, 417n],
      [1_663n, 289n],
      [1_802n, 150n],
    ]);
    expect(short3.totalPrincipalPaise).toBe(5_000n);

    // Also verify 1M, 6M, 12M at 10000 bps
    for (const tenureMonths of [1, 6, 12]) {
      const s = simulateAndValidateEmiSchedule({
        principalPaise: 1_000_000n,
        annualInterestBps: 10_000,
        gstRateBps: 1800,
        tenureMonths,
        startDate,
        emiDayOfMonth: 10,
      });
      expect(s.baseEmiPaise).toBe(computeExactRationalBaseEmi(1_000_000n, 10_000, tenureMonths));
      expect(s.totalPrincipalPaise).toBe(1_000_000n);
    }
  });

  it("handles 1-month tenure, 1-bps boundary, and tiny valid principals", () => {
    const oneMonth = simulateAndValidateEmiSchedule({
      principalPaise: 100_000n,
      annualInterestBps: 1800,
      gstRateBps: 1800,
      tenureMonths: 1,
      startDate,
      emiDayOfMonth: 15,
    });
    expect(oneMonth.baseEmiPaise).toBe(101_500n);
    expect(oneMonth.mProofPaise).toBeNull();
    expect(oneMonth.mRelPaise).toBeNull();
    expect(oneMonth.installments[0]?.principalPaise).toBe(100_000n);
    expect(oneMonth.installments[0]?.interestPaise).toBe(1_500n);
    expect(oneMonth.installments[0]?.gstPaise).toBe(270n);
    expect(oneMonth.installments[0]?.totalPaise).toBe(101_770n);

    // Minimum possible valid EMI: 1 paisa, 1 bps, 1 month
    const minOnePaisa = simulateAndValidateEmiSchedule({
      principalPaise: 1n,
      annualInterestBps: 1,
      gstRateBps: 0,
      tenureMonths: 1,
      startDate,
      emiDayOfMonth: 1,
    });
    expect(minOnePaisa.installments[0]?.principalPaise).toBe(1n);
    expect(minOnePaisa.installments[0]?.totalPaise).toBe(1n);

    // Tiny valid 12 paise @ 1 bps, 12 months & ₹1.00 @ 18%, 12 months
    const tiny12 = simulateAndValidateEmiSchedule({
      principalPaise: 12n,
      annualInterestBps: 1,
      gstRateBps: 0,
      tenureMonths: 12,
      startDate,
      emiDayOfMonth: 1,
    });
    expect(tiny12.finalResiduePaise).toBe(0n);
    expect(tiny12.totalPrincipalPaise).toBe(12n);

    const tiny100 = simulateAndValidateEmiSchedule({
      principalPaise: 100n,
      annualInterestBps: 1800,
      gstRateBps: 0,
      tenureMonths: 12,
      startDate,
      emiDayOfMonth: 1,
    });
    expect(tiny100.baseEmiPaise).toBe(9n);
    expect(tiny100.finalResiduePaise).toBe(2n);
    expect(tiny100.mRelPaise).toBe(2n);
    expect(tiny100.totalPrincipalPaise).toBe(100n);

    // Minimum 1 bps across maximum 360 months
    const minRate360 = simulateAndValidateEmiSchedule({
      principalPaise: 500_000_000n,
      annualInterestBps: 1,
      gstRateBps: 0,
      tenureMonths: 360,
      startDate,
      emiDayOfMonth: 28,
    });
    expect(minRate360.baseEmiPaise).toBe(computeExactRationalBaseEmi(500_000_000n, 1, 360));
    expect(minRate360.totalPrincipalPaise).toBe(500_000_000n);
  });

  it("verifies MAX_EMI_PRINCIPAL_PAISE (10^14) across multiple rates/tenures against exact rational oracle", () => {
    expect(MAX_EMI_PRINCIPAL_PAISE).toBe(100_000_000_000_000n);

    const combos: Array<[number, number]> = [
      [1, 2],
      [1, 360],
      [850, 360],
      [1200, 360],
      [1500, 360],
      [10_000, 24],
    ];

    for (const [bps, months] of combos) {
      const exact = computeExactRationalBaseEmi(MAX_EMI_PRINCIPAL_PAISE, bps, months);
      const res = simulateAndValidateEmiSchedule({
        principalPaise: MAX_EMI_PRINCIPAL_PAISE,
        annualInterestBps: bps,
        gstRateBps: 1800,
        tenureMonths: months,
        startDate,
        emiDayOfMonth: 15,
      });
      expect(res.baseEmiPaise).toBe(exact);
      expect(res.totalPrincipalPaise).toBe(MAX_EMI_PRINCIPAL_PAISE);
      expect(res.finalResiduePaise <= res.mProofPaise!).toBe(true);
      expect(res.finalResiduePaise <= res.mRelPaise!).toBe(true);
    }

    // Principal exceeding MAX_EMI_PRINCIPAL_PAISE must be rejected explicitly
    expect(() =>
      simulateAndValidateEmiSchedule({
        principalPaise: MAX_EMI_PRINCIPAL_PAISE + 1n,
        annualInterestBps: 1200,
        gstRateBps: 0,
        tenureMonths: 12,
        startDate,
        emiDayOfMonth: 15,
      }),
    ).toThrow(EmiScheduleValidationError);
  });

  it("explicitly rejects zero-principal, negative-amortization, balloon, and invalid schedules", () => {
    // 1. Perpetuity-like zero-principal schedule (₹50L @ 100% APR, 360 months)
    expect(() =>
      simulateAndValidateEmiSchedule({
        principalPaise: 500_000_000n,
        annualInterestBps: 10_000,
        gstRateBps: 0,
        tenureMonths: 360,
        startDate,
        emiDayOfMonth: 15,
      }),
    ).toThrow(EmiScheduleValidationError);

    // 2. Tiny zero-principal installment (24 paise @ 100% APR, 24 months)
    expect(() =>
      simulateAndValidateEmiSchedule({
        principalPaise: 24n,
        annualInterestBps: 10_000,
        gstRateBps: 0,
        tenureMonths: 24,
        startDate,
        emiDayOfMonth: 15,
      }),
    ).toThrow(EmiScheduleValidationError);

    // 3. Disproportionate tiny-principal schedules caught by M_rel = baseEmiPaise / 4n
    const balloonCases: Array<[bigint, number, number]> = [
      [8n, 500, 6], // 300% final installment (baseEmi=1, final=3)
      [26n, 1800, 24], // 300% final installment (baseEmi=1, final=3)
      [50n, 500, 24], // 200% final installment (baseEmi=2, final=4)
      [1_050n, 850, 360], // 800% final installment (baseEmi=8, final=64)
      [MAX_EMI_PRINCIPAL_PAISE, 10_000, 360], // -33.3% deviation exceeds 25% M_rel
    ];
    for (const [principalPaise, annualInterestBps, tenureMonths] of balloonCases) {
      let caught: unknown;
      try {
        simulateAndValidateEmiSchedule({
          principalPaise,
          annualInterestBps,
          gstRateBps: 0,
          tenureMonths,
          startDate,
          emiDayOfMonth: 15,
        });
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(EmiScheduleValidationError);
      expect((caught as EmiScheduleValidationError).code).toBe("INVALID_EMI_SCHEDULE");
    }

    // 4. Invalid boundary arguments
    const badInputs = [
      { principalPaise: 0n, annualInterestBps: 1200, gstRateBps: 0, tenureMonths: 12, day: 15 },
      { principalPaise: -100n, annualInterestBps: 1200, gstRateBps: 0, tenureMonths: 12, day: 15 },
      { principalPaise: 11n, annualInterestBps: 0, gstRateBps: 0, tenureMonths: 12, day: 15 },
      { principalPaise: 10000n, annualInterestBps: 1200, gstRateBps: 0, tenureMonths: 0, day: 15 },
      {
        principalPaise: 10000n,
        annualInterestBps: 1200,
        gstRateBps: 0,
        tenureMonths: 361,
        day: 15,
      },
      { principalPaise: 10000n, annualInterestBps: -1, gstRateBps: 0, tenureMonths: 12, day: 15 },
      {
        principalPaise: 10000n,
        annualInterestBps: 10001,
        gstRateBps: 0,
        tenureMonths: 12,
        day: 15,
      },
      {
        principalPaise: 10000n,
        annualInterestBps: 1200,
        gstRateBps: -1,
        tenureMonths: 12,
        day: 15,
      },
      {
        principalPaise: 10000n,
        annualInterestBps: 1200,
        gstRateBps: 5001,
        tenureMonths: 12,
        day: 15,
      },
      { principalPaise: 10000n, annualInterestBps: 1200, gstRateBps: 0, tenureMonths: 12, day: 29 },
    ];
    for (const bad of badInputs) {
      expect(() =>
        simulateAndValidateEmiSchedule({
          principalPaise: bad.principalPaise,
          annualInterestBps: bad.annualInterestBps,
          gstRateBps: bad.gstRateBps,
          tenureMonths: bad.tenureMonths,
          startDate,
          emiDayOfMonth: bad.day,
        }),
      ).toThrow(EmiScheduleValidationError);
    }
  });

  it("produces deterministic schedules, valid UTC dueDates across years, and fast max-tenure execution", () => {
    const t0 = Date.now();
    const s1 = simulateAndValidateEmiSchedule({
      principalPaise: 500_000_000n,
      annualInterestBps: 850,
      gstRateBps: 1800,
      tenureMonths: 360,
      startDate: parseCalendarDateString("2026-12-28"),
      emiDayOfMonth: 28,
    });
    const s2 = simulateAndValidateEmiSchedule({
      principalPaise: 500_000_000n,
      annualInterestBps: 850,
      gstRateBps: 1800,
      tenureMonths: 360,
      startDate: parseCalendarDateString("2026-12-28"),
      emiDayOfMonth: 28,
    });
    const elapsedMs = Date.now() - t0;

    expect(s1).toEqual(s2);
    expect(elapsedMs).toBeLessThan(1000);
    expect(s1.installments[0]?.dueDate.toISOString().slice(0, 10)).toBe("2026-12-28");
    // Month 3 (Feb 2027) and Feb 2028 (leap year) both use day 28 cleanly
    expect(s1.installments[2]?.dueDate.toISOString().slice(0, 10)).toBe("2027-02-28");
    expect(s1.installments[14]?.dueDate.toISOString().slice(0, 10)).toBe("2028-02-28");
    expect(
      computeInstallmentDueDate(parseCalendarDateString("2026-12-10"), 15, 2)
        .toISOString()
        .slice(0, 10),
    ).toBe("2027-01-15");
  });
});
