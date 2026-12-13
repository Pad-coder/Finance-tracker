import { z } from "zod";
import { parsePaiseString, parsePositivePaiseString } from "./paise.js";

/**
 * Zod schema validating a strictly positive integer paise string (> 0).
 */
export const positivePaiseStringSchema = z
  .string()
  .trim()
  .regex(/^[1-9]\d*$/, "amountPaise must be a strictly positive integer string (paise > 0)")
  .refine((val) => {
    try {
      return parsePositivePaiseString(val) > 0n;
    } catch {
      return false;
    }
  }, "Invalid positive paise amount");

/**
 * Zod schema validating any signed integer paise string (positive, zero, or negative).
 */
export const signedPaiseStringSchema = z
  .string()
  .trim()
  .regex(/^-?\d+$/, "amountPaise must be a valid integer string in paise")
  .refine((val) => {
    try {
      parsePaiseString(val);
      return true;
    } catch {
      return false;
    }
  }, "Invalid integer paise amount");

/**
 * Zod schema validating non-negative integer paise string (>= 0).
 */
export const nonNegativePaiseStringSchema = z
  .string()
  .trim()
  .regex(/^(0|[1-9]\d*)$/, "amountPaise must be a non-negative integer string in paise");
