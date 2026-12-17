import { allocatePaiseEqually } from "../money/paise.js";

export const FP_SCALE = 10n ** 24n;
export const MAX_EMI_PRINCIPAL_PAISE = 10n ** 14n; // ₹1,00,000 crore per individual EMI plan
export const MAX_EMI_TENURE_MONTHS = 360;
export const MAX_EMI_ANNUAL_INTEREST_BPS = 10_000;
export const MAX_EMI_GST_RATE_BPS = 5_000;
export const MIN_EMI_DAY_OF_MONTH = 1;
export const MAX_EMI_DAY_OF_MONTH = 28;

export class EmiScheduleValidationError extends Error {
  public readonly code = "INVALID_EMI_SCHEDULE" as const;
  public readonly details?: Record<string, unknown>;

  constructor(message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = "EmiScheduleValidationError";
    this.details = details;
  }
}

export interface SimulateEmiScheduleInput {
  principalPaise: bigint;
  annualInterestBps: number;
  gstRateBps: number;
  tenureMonths: number;
  startDate: Date;
  emiDayOfMonth: number;
}

export interface SimulatedEmiInstallment {
  installmentNo: number;
  dueDate: Date;
  principalPaise: bigint;
  interestPaise: bigint;
  gstPaise: bigint;
  totalPaise: bigint;
}

export interface SimulatedEmiSchedule {
  baseEmiPaise: bigint;
  totalPrincipalPaise: bigint;
  totalInterestPaise: bigint;
  totalGstPaise: bigint;
  totalPayablePaise: bigint;
  mProofPaise: bigint | null;
  mRelPaise: bigint | null;
  finalResiduePaise: bigint;
  installments: SimulatedEmiInstallment[];
}

/**
 * Exact non-negative half-up integer division: floor((a + floor(b / 2)) / b).
 */
export function roundHalfUpDiv(a: bigint, b: bigint): bigint {
  if (b <= 0n) {
    throw new EmiScheduleValidationError("Divisor must be strictly positive (> 0).", {
      divisor: b.toString(10),
    });
  }
  if (a < 0n) {
    throw new EmiScheduleValidationError("Dividend must be non-negative (>= 0).", {
      dividend: a.toString(10),
    });
  }
  return (a + b / 2n) / b;
}

/**
 * Exact non-negative ceiling integer division: ceil(a / b).
 */
export function ceilDiv(a: bigint, b: bigint): bigint {
  if (b <= 0n) {
    throw new EmiScheduleValidationError("Divisor must be strictly positive (> 0).", {
      divisor: b.toString(10),
    });
  }
  if (a < 0n) {
    throw new EmiScheduleValidationError("Dividend must be non-negative (>= 0).", {
      dividend: a.toString(10),
    });
  }
  if (a === 0n) {
    return 0n;
  }
  return (a + b - 1n) / b;
}

/**
 * Fixed-point multiplication under FP_SCALE with half-up rounding.
 */
export function fpMul(x: bigint, y: bigint): bigint {
  if (x < 0n || y < 0n) {
    throw new EmiScheduleValidationError("Fixed-point multiplicands must be non-negative.");
  }
  return roundHalfUpDiv(x * y, FP_SCALE);
}

/**
 * O(log n) binary exponentiation in FP_SCALE fixed-point arithmetic.
 */
export function fpPow(baseFp: bigint, exponent: number): bigint {
  if (baseFp < 0n) {
    throw new EmiScheduleValidationError("Fixed-point exponentiation base must be non-negative.");
  }
  if (!Number.isInteger(exponent) || exponent < 0) {
    throw new EmiScheduleValidationError("Exponent must be a non-negative integer.", { exponent });
  }
  let result = FP_SCALE;
  let base = baseFp;
  let exp = exponent;
  while (exp > 0) {
    if ((exp & 1) === 1) {
      result = fpMul(result, base);
    }
    exp >>= 1;
    if (exp > 0) {
      base = fpMul(base, base);
    }
  }
  return result;
}

/**
 * Computes UTC-midnight calendar dueDate for installment `installmentNo` (1-indexed).
 */
export function computeInstallmentDueDate(
  startDate: Date,
  emiDayOfMonth: number,
  installmentNo: number,
): Date {
  if (!(startDate instanceof Date) || !Number.isFinite(startDate.getTime())) {
    throw new EmiScheduleValidationError("Invalid EMI startDate.");
  }
  if (
    !Number.isInteger(emiDayOfMonth) ||
    emiDayOfMonth < MIN_EMI_DAY_OF_MONTH ||
    emiDayOfMonth > MAX_EMI_DAY_OF_MONTH
  ) {
    throw new EmiScheduleValidationError("emiDayOfMonth must be an integer between 1 and 28.", {
      emiDayOfMonth,
    });
  }
  if (!Number.isInteger(installmentNo) || installmentNo < 1) {
    throw new EmiScheduleValidationError("installmentNo must be an integer >= 1.", {
      installmentNo,
    });
  }

  const startYear = startDate.getUTCFullYear();
  const startMonth0 = startDate.getUTCMonth();

  if (installmentNo === 1) {
    return new Date(Date.UTC(startYear, startMonth0, startDate.getUTCDate()));
  }

  const totalMonths = startYear * 12 + startMonth0 + (installmentNo - 1);
  const year = Math.floor(totalMonths / 12);
  const month0 = totalMonths % 12;
  return new Date(Date.UTC(year, month0, emiDayOfMonth));
}

function validateEmiScheduleInput(input: SimulateEmiScheduleInput): void {
  if (
    !Number.isInteger(input.tenureMonths) ||
    input.tenureMonths < 1 ||
    input.tenureMonths > MAX_EMI_TENURE_MONTHS
  ) {
    throw new EmiScheduleValidationError(
      `tenureMonths must be an integer between 1 and ${MAX_EMI_TENURE_MONTHS}.`,
      { tenureMonths: input.tenureMonths },
    );
  }
  if (input.principalPaise <= 0n) {
    throw new EmiScheduleValidationError("principalPaise must be greater than 0.", {
      principalPaise: input.principalPaise.toString(10),
    });
  }
  if (input.principalPaise > MAX_EMI_PRINCIPAL_PAISE) {
    throw new EmiScheduleValidationError(
      `principalPaise exceeds maximum supported individual EMI principal of ${MAX_EMI_PRINCIPAL_PAISE.toString(10)} paise.`,
      {
        principalPaise: input.principalPaise.toString(10),
        maxPrincipalPaise: MAX_EMI_PRINCIPAL_PAISE.toString(10),
      },
    );
  }
  if (input.principalPaise < BigInt(input.tenureMonths)) {
    throw new EmiScheduleValidationError(
      "principalPaise must be at least tenureMonths paise so every installment repays positive principal.",
      {
        principalPaise: input.principalPaise.toString(10),
        tenureMonths: input.tenureMonths,
      },
    );
  }
  if (
    !Number.isInteger(input.annualInterestBps) ||
    input.annualInterestBps < 0 ||
    input.annualInterestBps > MAX_EMI_ANNUAL_INTEREST_BPS
  ) {
    throw new EmiScheduleValidationError(
      `annualInterestBps must be an integer between 0 and ${MAX_EMI_ANNUAL_INTEREST_BPS}.`,
      { annualInterestBps: input.annualInterestBps },
    );
  }
  if (
    !Number.isInteger(input.gstRateBps) ||
    input.gstRateBps < 0 ||
    input.gstRateBps > MAX_EMI_GST_RATE_BPS
  ) {
    throw new EmiScheduleValidationError(
      `gstRateBps must be an integer between 0 and ${MAX_EMI_GST_RATE_BPS}.`,
      { gstRateBps: input.gstRateBps },
    );
  }
  if (
    !Number.isInteger(input.emiDayOfMonth) ||
    input.emiDayOfMonth < MIN_EMI_DAY_OF_MONTH ||
    input.emiDayOfMonth > MAX_EMI_DAY_OF_MONTH
  ) {
    throw new EmiScheduleValidationError("emiDayOfMonth must be an integer between 1 and 28.", {
      emiDayOfMonth: input.emiDayOfMonth,
    });
  }
  if (!(input.startDate instanceof Date) || !Number.isFinite(input.startDate.getTime())) {
    throw new EmiScheduleValidationError("startDate must be a valid Date.");
  }
}

/**
 * Generates and strictly validates a complete BigInt fixed-point EMI schedule.
 * Rejects any schedule with zero-principal installments, negative amortization,
 * early payoff before final month, or final rounding residue exceeding min(M_proof, M_rel).
 */
export function simulateAndValidateEmiSchedule(
  input: SimulateEmiScheduleInput,
): SimulatedEmiSchedule {
  validateEmiScheduleInput(input);

  const { principalPaise, annualInterestBps, gstRateBps, tenureMonths, startDate, emiDayOfMonth } =
    input;

  if (annualInterestBps === 0) {
    const equalPrincipals = allocatePaiseEqually(principalPaise, tenureMonths);
    const installments: SimulatedEmiInstallment[] = [];
    let principalSum = 0n;

    for (let idx = 0; idx < tenureMonths; idx++) {
      const installmentNo = idx + 1;
      const p = equalPrincipals[idx]!;
      if (p < 1n) {
        throw new EmiScheduleValidationError(
          `Installment ${installmentNo} has non-positive principal.`,
          { installmentNo },
        );
      }
      principalSum += p;
      installments.push({
        installmentNo,
        dueDate: computeInstallmentDueDate(startDate, emiDayOfMonth, installmentNo),
        principalPaise: p,
        interestPaise: 0n,
        gstPaise: 0n,
        totalPaise: p,
      });
    }

    if (principalSum !== principalPaise) {
      throw new EmiScheduleValidationError("Zero-interest principal reconciliation failed.");
    }

    return {
      baseEmiPaise: principalPaise / BigInt(tenureMonths),
      totalPrincipalPaise: principalSum,
      totalInterestPaise: 0n,
      totalGstPaise: 0n,
      totalPayablePaise: principalSum,
      mProofPaise: null,
      mRelPaise: null,
      finalResiduePaise: 0n,
      installments,
    };
  }

  const annualBpsBig = BigInt(annualInterestBps);
  const gstBpsBig = BigInt(gstRateBps);

  const rFp = roundHalfUpDiv(annualBpsBig * FP_SCALE, 120_000n);
  const compoundFactorFp = fpPow(FP_SCALE + rFp, tenureMonths);
  const deltaFp = compoundFactorFp - FP_SCALE;
  const baseEmiPaise = roundHalfUpDiv(principalPaise * rFp * compoundFactorFp, deltaFp * FP_SCALE);

  const mProofPaise =
    tenureMonths >= 2 ? ceilDiv(deltaFp, rFp) + ceilDiv(deltaFp, rFp * 10_000n) + 1n : null;
  const mRelPaise = tenureMonths >= 2 ? baseEmiPaise / 4n : null;

  const installments: SimulatedEmiInstallment[] = [];
  let remaining = principalPaise;
  let totalPrincipal = 0n;
  let totalInterest = 0n;
  let totalGst = 0n;
  let finalResidue = 0n;

  for (let k = 1; k <= tenureMonths; k++) {
    const dueDate = computeInstallmentDueDate(startDate, emiDayOfMonth, k);

    if (k < tenureMonths) {
      const interestK = roundHalfUpDiv(remaining * annualBpsBig, 120_000n);
      if (baseEmiPaise <= interestK) {
        throw new EmiScheduleValidationError(
          `Installment ${k} has non-positive principal repayment (base EMI ${baseEmiPaise.toString(10)} paise <= interest ${interestK.toString(10)} paise).`,
          {
            installmentNo: k,
            baseEmiPaise: baseEmiPaise.toString(10),
            interestPaise: interestK.toString(10),
          },
        );
      }

      const principalK = baseEmiPaise - interestK;
      if (principalK >= remaining) {
        throw new EmiScheduleValidationError(
          `Installment ${k} exhausts remaining principal (${remaining.toString(10)} paise) before final installment ${tenureMonths}.`,
          {
            installmentNo: k,
            principalK: principalK.toString(10),
            remaining: remaining.toString(10),
            tenureMonths,
          },
        );
      }

      const gstK = roundHalfUpDiv(interestK * gstBpsBig, 10_000n);
      const totalK = principalK + interestK + gstK;
      if (totalK <= 0n) {
        throw new EmiScheduleValidationError(`Installment ${k} total must be strictly positive.`, {
          installmentNo: k,
        });
      }

      remaining -= principalK;
      totalPrincipal += principalK;
      totalInterest += interestK;
      totalGst += gstK;

      installments.push({
        installmentNo: k,
        dueDate,
        principalPaise: principalK,
        interestPaise: interestK,
        gstPaise: gstK,
        totalPaise: totalK,
      });
    } else {
      const principalN = remaining;
      if (principalN < 1n) {
        throw new EmiScheduleValidationError(
          `Final installment ${k} has non-positive principal (${principalN.toString(10)} paise).`,
          { installmentNo: k, principalN: principalN.toString(10) },
        );
      }

      const interestN = roundHalfUpDiv(remaining * annualBpsBig, 120_000n);
      const gstN = roundHalfUpDiv(interestN * gstBpsBig, 10_000n);
      const totalN = principalN + interestN + gstN;
      if (totalN <= 0n) {
        throw new EmiScheduleValidationError(
          `Final installment ${k} total must be strictly positive.`,
          { installmentNo: k },
        );
      }

      if (tenureMonths >= 2 && mProofPaise !== null && mRelPaise !== null) {
        const expectedFinalPrincipal = baseEmiPaise - interestN;
        const diff = principalN - expectedFinalPrincipal;
        finalResidue = diff < 0n ? -diff : diff;

        if (finalResidue > mProofPaise) {
          throw new EmiScheduleValidationError(
            `Final installment residue (${finalResidue.toString(10)} paise) exceeds mathematical rounding bound (${mProofPaise.toString(10)} paise).`,
            {
              finalResiduePaise: finalResidue.toString(10),
              mProofPaise: mProofPaise.toString(10),
              principalN: principalN.toString(10),
              expectedFinalPrincipal: expectedFinalPrincipal.toString(10),
            },
          );
        }

        if (finalResidue > mRelPaise) {
          throw new EmiScheduleValidationError(
            `Final installment residue (${finalResidue.toString(10)} paise) exceeds anti-balloon policy limit (${mRelPaise.toString(10)} paise).`,
            {
              finalResiduePaise: finalResidue.toString(10),
              mRelPaise: mRelPaise.toString(10),
              baseEmiPaise: baseEmiPaise.toString(10),
              principalN: principalN.toString(10),
              expectedFinalPrincipal: expectedFinalPrincipal.toString(10),
            },
          );
        }
      }

      totalPrincipal += principalN;
      totalInterest += interestN;
      totalGst += gstN;

      installments.push({
        installmentNo: k,
        dueDate,
        principalPaise: principalN,
        interestPaise: interestN,
        gstPaise: gstN,
        totalPaise: totalN,
      });
    }
  }

  if (totalPrincipal !== principalPaise) {
    throw new EmiScheduleValidationError(
      "EMI schedule principal total failed exact reconciliation.",
      {
        principalPaise: principalPaise.toString(10),
        totalPrincipal: totalPrincipal.toString(10),
      },
    );
  }

  return {
    baseEmiPaise,
    totalPrincipalPaise: totalPrincipal,
    totalInterestPaise: totalInterest,
    totalGstPaise: totalGst,
    totalPayablePaise: totalPrincipal + totalInterest + totalGst,
    mProofPaise,
    mRelPaise,
    finalResiduePaise: finalResidue,
    installments,
  };
}
