import { MAX_AMOUNT_CENTS } from "../configuration/constants.js";
import { ApplicationError, ERROR_CODES } from "./applicationError.js";

const VALID_DOLLAR_PATTERN = /^\d+(\.\d{1,2})?$/;

// Converts a positive USD dollar value (string or number) into exact integer cents.
// Uses string splitting instead of `Number(value) * 100` to avoid floating-point bugs
// like `19.99 * 100 === 1998.9999999999998`.
export function parseDollarsToCents(rawAmount) {
  if (rawAmount === null || rawAmount === undefined) {
    throw new ApplicationError(
      ERROR_CODES.INVALID_INPUT,
      "Amount is required and must be a positive USD value."
    );
  }

  if (typeof rawAmount === "number") {
    if (!Number.isFinite(rawAmount)) {
      throw new ApplicationError(
        ERROR_CODES.INVALID_INPUT,
        "Amount must be a finite positive USD number."
      );
    }
  } else if (typeof rawAmount !== "string") {
    throw new ApplicationError(
      ERROR_CODES.INVALID_INPUT,
      "Amount must be a positive USD number or numeric string."
    );
  }

  const normalizedAmount = String(rawAmount).trim();

  if (!VALID_DOLLAR_PATTERN.test(normalizedAmount)) {
    throw new ApplicationError(
      ERROR_CODES.INVALID_INPUT,
      "Amount must be a positive USD value with at most 2 decimal places (example: 300 or 300.50)."
    );
  }

  const [wholeDollarsText, fractionText = ""] = normalizedAmount.split(".");
  const wholeDollars = Number(wholeDollarsText);
  const centsPart = Number(fractionText.padEnd(2, "0"));
  const totalCents = wholeDollars * 100 + centsPart;

  if (!Number.isSafeInteger(totalCents) || totalCents <= 0) {
    throw new ApplicationError(
      ERROR_CODES.INVALID_INPUT,
      "Amount must be greater than $0.00."
    );
  }

  if (totalCents > MAX_AMOUNT_CENTS) {
    throw new ApplicationError(
      ERROR_CODES.INVALID_INPUT,
      "Amount exceeds the maximum allowed request size of $10,000,000.00."
    );
  }

  return totalCents;
}

// Formats integer cents into a readable USD string (example: 970050 -> "$9,700.50").
export function formatCentsAsDollars(centsValue) {
  const safeCents = toSafeIntegerCents(centsValue, "amount");
  const isNegative = safeCents < 0;
  const absoluteCents = Math.abs(safeCents);

  const wholeDollars = Math.floor(absoluteCents / 100);
  const remainingCents = absoluteCents % 100;

  const formattedDollars = wholeDollars.toLocaleString("en-US");
  const formattedCents = String(remainingCents).padStart(2, "0");

  return `${isNegative ? "-" : ""}$${formattedDollars}.${formattedCents}`;
}

// PostgreSQL BIGINT columns come back as strings in node-pg.
// Convert them safely to JS integers before doing arithmetic.
export function toSafeIntegerCents(databaseValue, fieldName = "cents value") {
  const numericValue = Number(databaseValue);

  if (!Number.isSafeInteger(numericValue)) {
    throw new ApplicationError(
      ERROR_CODES.DATABASE_ERROR,
      `Invalid integer value for ${fieldName}: ${String(databaseValue)}`
    );
  }

  return numericValue;
}

// Calculates remaining unreserved funding using exact integer cents.
export function calculateAvailableCents(allocatedCents, committedCents, paidCents) {
  return allocatedCents - committedCents - paidCents;
}
