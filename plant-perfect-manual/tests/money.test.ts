import { describe, expect, it } from "vitest";
import {
  AMOUNT_BELOW_ZERO,
  AMOUNT_NOT_READ,
  AMOUNT_TOO_FINE,
  AMOUNT_TOO_LARGE,
  MAX_CENTS,
  formatMoney,
  parseMoney,
} from "@/lib/money";
import { AppError } from "@/lib/permissions";

/**
 * Money is US dollars kept as whole cents. A person may type an amount a
 * few ways; the app reads all of them as the same number and always shows
 * it one way. Anything it cannot read is refused in a plain sentence,
 * never guessed at.
 */

const cents = (n: number | string) => BigInt(n);
/** The sentence the amount is refused with. */
const refused = (text: unknown): string => {
  try {
    parseMoney(text);
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    return (error as Error).message;
  }
  throw new Error(`Expected ${JSON.stringify(text)} to be refused, but it was read.`);
};

describe("reading an amount a person typed", () => {
  it("reads the four ways the form accepts, as the same kind of number", () => {
    expect(parseMoney("4200")).toBe(cents(420000));
    expect(parseMoney("4,200")).toBe(cents(420000));
    expect(parseMoney("4200.5")).toBe(cents(420050));
    expect(parseMoney("$4,200.50")).toBe(cents(420050));
  });

  it("reads small, zero and large amounts", () => {
    expect(parseMoney("0")).toBe(cents(0));
    expect(parseMoney("0.07")).toBe(cents(7));
    expect(parseMoney("7")).toBe(cents(700));
    expect(parseMoney("007")).toBe(cents(700));
    expect(parseMoney("12.3")).toBe(cents(1230));
    expect(parseMoney("1,234,567.89")).toBe(cents(123456789));
    expect(parseMoney("$ 15")).toBe(cents(1500));
    expect(parseMoney("999999999.99")).toBe(MAX_CENTS);
    expect(parseMoney("$999,999,999.99")).toBe(MAX_CENTS);
  });

  it("does not mind spaces at the ends, and an empty box is no amount", () => {
    expect(parseMoney("  4,200 ")).toBe(cents(420000));
    expect(parseMoney("\t4200\n")).toBe(cents(420000));
    expect(parseMoney("")).toBeNull();
    expect(parseMoney("   ")).toBeNull();
    expect(parseMoney(null)).toBeNull();
    expect(parseMoney(undefined)).toBeNull();
  });

  it("refuses what is not an amount, in a plain sentence", () => {
    for (const odd of ["1,2,3", "$", "$$5", "4,20", "42,00", "1,2345", ",200", "4200.", ".", "abc", "4 200", "4200 dollars", "12.5.1", "1e3", "0x10", "4200$", "four", "4,200,", "4.2,0"]) {
      expect(refused(odd), odd).toBe(AMOUNT_NOT_READ);
    }
    expect(AMOUNT_NOT_READ).toBe("That amount could not be read. Type it in dollars and cents, like 4200 or $4,200.50.");
    // Something that is not text at all (a browser can send anything).
    expect(refused(4200)).toBe(AMOUNT_NOT_READ);
    expect(refused({ amount: "4200" })).toBe(AMOUNT_NOT_READ);
    expect(refused(["4200"])).toBe(AMOUNT_NOT_READ);
  });

  it("refuses more than two digits after the point, rather than rounding", () => {
    expect(refused("4.555")).toBe(AMOUNT_TOO_FINE);
    expect(refused("$4,200.505")).toBe(AMOUNT_TOO_FINE);
    expect(refused("0.001")).toBe(AMOUNT_TOO_FINE);
    expect(AMOUNT_TOO_FINE).toBe("An amount has at most two digits after the point, like 4200.50.");
  });

  it("refuses an amount below zero, however it is written", () => {
    const realMinus = String.fromCodePoint(0x2212);
    for (const below of ["-5", "-$5", "$-5", "- 5", `${realMinus}5`, "(5)", "$(5.00)", "-0"]) {
      expect(refused(below), below).toBe(AMOUNT_BELOW_ZERO);
    }
    expect(AMOUNT_BELOW_ZERO).toBe("An amount can't be below zero. Type it without a minus sign.");
  });

  it("refuses more than the largest amount the app keeps", () => {
    expect(refused("1000000000")).toBe(AMOUNT_TOO_LARGE);
    expect(refused("1,000,000,000.00")).toBe(AMOUNT_TOO_LARGE);
    expect(refused("999999999999999999999999999999")).toBe(AMOUNT_TOO_LARGE);
    expect(refused(`${"9".repeat(5000)}`)).toBe(AMOUNT_TOO_LARGE);
    // Leading zeros do not make an amount too large.
    expect(parseMoney("000000000000042")).toBe(cents(4200));
    expect(AMOUNT_TOO_LARGE).toBe("That amount is too large. The most that can be entered is $999,999,999.99.");
  });

  it("no refusal asks for a reload (the amount box sits in a form that holds other typed fields)", () => {
    for (const sentence of [AMOUNT_NOT_READ, AMOUNT_BELOW_ZERO, AMOUNT_TOO_FINE, AMOUNT_TOO_LARGE]) {
      expect(sentence).not.toMatch(/reload/i);
    }
  });
});

describe("showing an amount", () => {
  it("always shows dollars with commas and two digits after the point", () => {
    expect(formatMoney(cents(420050))).toBe("$4,200.50");
    expect(formatMoney(cents(420000))).toBe("$4,200.00");
    expect(formatMoney(cents(0))).toBe("$0.00");
    expect(formatMoney(cents(7))).toBe("$0.07");
    expect(formatMoney(cents(70))).toBe("$0.70");
    expect(formatMoney(cents(99999))).toBe("$999.99");
    expect(formatMoney(cents(100000))).toBe("$1,000.00");
    expect(formatMoney(cents(123456789))).toBe("$1,234,567.89");
    expect(formatMoney(MAX_CENTS)).toBe("$999,999,999.99");
  });

  it("shows a sum below zero with its sign in front (no amount is stored below zero, but a difference can be)", () => {
    expect(formatMoney(cents(-150))).toBe("-$1.50");
  });

  it("what it shows can be read back as the same amount", () => {
    for (const amount of [0, 1, 99, 100, 101, 420050, 123456789, "99999999999"]) {
      expect(parseMoney(formatMoney(cents(amount)))).toBe(cents(amount));
    }
  });

  it("an amount travels to a browser as the text of its cents, and comes back whole", () => {
    // (The format pages use to talk to the browser cannot hold this kind of number.)
    expect(() => JSON.stringify({ amount: cents(420050) })).toThrow();
    const sent = JSON.stringify({ amount: String(cents(420050)) });
    expect(sent).toBe('{"amount":"420050"}');
    expect(BigInt(JSON.parse(sent).amount)).toBe(cents(420050));
  });
});
