import { AppError } from "./permissions";

/**
 * Money (Phase 4: quotes and payments).
 *
 * An amount is US dollars, kept as a whole number of cents, never below
 * zero. It is a value, not words: whatever way it was typed, the screen
 * always shows it the same way, "$4,200.50".
 *
 * Inside the rules an amount is a `bigint`. It never leaves them as one,
 * because the format pages and actions talk to the browser in (JSON)
 * cannot hold a bigint: in the activity log's `data`, and in anything
 * handed to a piece that runs in the browser, an amount travels as the
 * decimal text of its cents (`String(cents)`, "420050") or as what
 * `formatMoney` returns. A sum worked out by the database comes back as
 * text and goes through `BigInt(...)`.
 */

/** The largest amount the app keeps: $999,999,999.99. */
export const MAX_CENTS = BigInt("99999999999");

const HUNDRED = BigInt(100);
const ZERO = BigInt(0);
/** The minus sign some keyboards type instead of a hyphen (given by its number, so nothing here is invisible). */
const MINUS_SIGN = String.fromCodePoint(0x2212);

export const AMOUNT_NOT_READ =
  "That amount could not be read. Type it in dollars and cents, like 4200 or $4,200.50.";
export const AMOUNT_BELOW_ZERO = "An amount can't be below zero. Type it without a minus sign.";
export const AMOUNT_TOO_FINE = "An amount has at most two digits after the point, like 4200.50.";
export const AMOUNT_TOO_LARGE = "That amount is too large. The most that can be entered is $999,999,999.99.";

/**
 * Read an amount a person typed. Accepted: `4200`, `4,200`, `4200.5`,
 * `$4,200.50` (digits, with or without a dollar sign in front, commas
 * between every three digits or none at all, and up to two digits after
 * the point). Spaces at the ends do not count. An empty box is "no amount"
 * (null). Anything else is refused in a plain sentence.
 */
export function parseMoney(text: unknown): bigint | null {
  if (text === null || text === undefined) return null;
  if (typeof text !== "string") throw new AppError(AMOUNT_NOT_READ);
  const typed = text.trim();
  if (typed === "") return null;
  const unsigned = typed.replace(/^\$ */, "");
  if (unsigned.startsWith("-") || unsigned.startsWith(MINUS_SIGN) || /^\(.*\)$/.test(unsigned)) {
    throw new AppError(AMOUNT_BELOW_ZERO);
  }
  const match = /^\$? *(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d*))?$/.exec(typed);
  if (!match) throw new AppError(AMOUNT_NOT_READ);
  const dollars = match[1].replace(/,/g, "");
  const after = match[2];
  // "4200." has nothing after the point: that is a slip of the finger, not an amount.
  if (after !== undefined && after.length === 0) throw new AppError(AMOUNT_NOT_READ);
  if (after !== undefined && after.length > 2) throw new AppError(AMOUNT_TOO_FINE);
  // The largest amount has nine digits of dollars, all of them nines: so
  // "too large" is exactly "more than nine digits", and a number of any
  // length typed or pasted into the box is never worked out.
  if (dollars.replace(/^0+/, "").length > 9) throw new AppError(AMOUNT_TOO_LARGE);
  return BigInt(dollars) * HUNDRED + BigInt((after ?? "").padEnd(2, "0"));
}

/** "$4,200.50" for 420050 cents. Always two digits after the point. */
export function formatMoney(cents: bigint): string {
  const below = cents < ZERO;
  const whole = below ? -cents : cents;
  const dollars = (whole / HUNDRED).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const rest = (whole % HUNDRED).toString().padStart(2, "0");
  return `${below ? "-" : ""}$${dollars}.${rest}`;
}
