/**
 * Exact decimal math for the reference runtime. `add`, `subtract`, `multiply`, and `divide`
 * round each result to 28 significant digits, with halves to even, like Python's default
 * `decimal` context. 0.1 + 0.2 is 0.3, and 1 / 3 is 0.333…3.
 */

/** Significant digits in each arithmetic result. */
const PRECISION = 28;

/** An exact decimal: `digits` × 10^-`scale`. A negative `scale` adds zeros. */
export class Decimal {
  constructor(
    readonly digits: bigint,
    readonly scale: number,
  ) {}

  /** The decimal written without an exponent, such as `"0.30"` or `"1200"`. */
  toString(): string {
    const sign = this.digits < 0n ? "-" : "";
    const text = abs(this.digits).toString();
    if (this.scale <= 0) return sign + text + "0".repeat(-this.scale);
    const padded = text.padStart(this.scale + 1, "0");
    const point = padded.length - this.scale;
    return `${sign}${padded.slice(0, point)}.${padded.slice(point)}`;
  }

  /** The nearest JSON number. */
  toNumber(): number {
    return Number(this.toString());
  }
}

/**
 * A number or decimal string as a `Decimal`, or undefined for anything else. A number reads
 * as its shortest decimal form, so 0.1 is exactly 0.1. A string may have spaces around it.
 */
export function decimalOf(value: unknown): Decimal | undefined {
  if (value instanceof Decimal) return value;
  if (typeof value === "number")
    return Number.isFinite(value) ? parse(String(value)) : undefined;
  if (typeof value === "string" && /^-?\d+(\.\d+)?$/.test(value.trim()))
    return parse(value.trim());
  return undefined;
}

export const add = (a: Decimal, b: Decimal) =>
  fit(align(a, b, (x, y) => x + y));

export const subtract = (a: Decimal, b: Decimal) =>
  fit(align(a, b, (x, y) => x - y));

export const multiply = (a: Decimal, b: Decimal) =>
  fit(new Decimal(a.digits * b.digits, a.scale + b.scale));

/** `a` divided by a nonzero `b`, to 28 significant digits. */
export function divide(a: Decimal, b: Decimal): Decimal {
  const extra = PRECISION + 2 + length(b.digits) - length(a.digits);
  const shift = Math.max(0, extra);
  const numerator = abs(a.digits) * 10n ** BigInt(shift);
  const quotient = numerator / abs(b.digits);
  // Append 1 for a nonzero remainder, so fit() rounds an inexact half up, not to even.
  const sticky = numerator % abs(b.digits) === 0n ? 0n : 1n;
  const sign = a.digits < 0n !== b.digits < 0n ? -1n : 1n;
  return fit(
    new Decimal(
      sign * (quotient * 10n + sticky),
      a.scale - b.scale + shift + 1,
    ),
  );
}

/** `a` rounded to `places` decimal places, with halves rounded away from zero. */
export function round(a: Decimal, places: number): Decimal {
  if (a.scale <= places) return a;
  const divisor = 10n ** BigInt(a.scale - places);
  const [quotient, remainder] = [
    abs(a.digits) / divisor,
    abs(a.digits) % divisor,
  ];
  const rounded = remainder * 2n >= divisor ? quotient + 1n : quotient;
  return new Decimal(a.digits < 0n ? -rounded : rounded, places);
}

/** The order of two decimals: -1, 0, or 1. */
export function compare(a: Decimal, b: Decimal): number {
  const difference = align(a, b, (x, y) => x - y).digits;
  return difference < 0n ? -1 : difference > 0n ? 1 : 0;
}

/** A decimal string such as `"-3.50"` or `"1e-7"`, as `String(number)` writes it. */
function parse(text: string): Decimal {
  const [mantissa, exponent = "0"] = text.toLowerCase().split("e");
  const [whole, fraction = ""] = mantissa.split(".");
  return new Decimal(
    BigInt(whole + fraction),
    fraction.length - Number(exponent),
  );
}

/** `combine` applied to the digits of `a` and `b` at their common scale. */
function align(
  a: Decimal,
  b: Decimal,
  combine: (x: bigint, y: bigint) => bigint,
): Decimal {
  const scale = Math.max(a.scale, b.scale);
  const at = (d: Decimal) => d.digits * 10n ** BigInt(scale - d.scale);
  return new Decimal(combine(at(a), at(b)), scale);
}

/** `a` rounded to 28 significant digits, with halves rounded to even. */
function fit(a: Decimal): Decimal {
  const drop = length(a.digits) - PRECISION;
  if (drop <= 0) return a;
  const divisor = 10n ** BigInt(drop);
  const [quotient, remainder] = [
    abs(a.digits) / divisor,
    abs(a.digits) % divisor,
  ];
  const twice = remainder * 2n;
  const up = twice > divisor || (twice === divisor && quotient % 2n === 1n);
  const rounded = up ? quotient + 1n : quotient;
  return fit(new Decimal(a.digits < 0n ? -rounded : rounded, a.scale - drop));
}

const abs = (n: bigint) => (n < 0n ? -n : n);

const length = (n: bigint) => abs(n).toString().length;
