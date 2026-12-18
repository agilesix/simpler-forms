import type { ComparisonType } from "./types.js";

/** A value read by `$is`'s `as`. Decimals are `digits / 10^scale`, exactly. */
export type ReadValue =
  | { type: "string" | "date"; text: string }
  | { type: "numeric"; number: number }
  | { type: "decimal"; digits: bigint; scale: number }
  | { type: "datetime"; nanoseconds: bigint };

/** Digits of a decimal string or a JSON number's shortest form, with an optional exponent. */
const DECIMAL = /^(-?)(\d*)(?:\.(\d+))?(?:e([+-]?\d+))?$/i;

/** A `YYYY-MM-DD` date. */
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** An RFC 3339 date and time, with seconds and an offset. */
const DATETIME =
  /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|([+-])(\d{2}):(\d{2}))$/i;

/**
 * `value` read as `as`, or undefined for a value that can't be read as that type: `"abc"` or
 * `"1e3"` as `decimal`, `"2026-02-30"` as `date`, or `null` as any type.
 */
export function readAs(
  value: unknown,
  as: ComparisonType,
): ReadValue | undefined {
  switch (as) {
    case "string":
      return typeof value === "string"
        ? { type: "string", text: value }
        : undefined;
    case "numeric": {
      const text = decimalText(value);
      return text === undefined
        ? undefined
        : { type: "numeric", number: Number(text) };
    }
    case "decimal": {
      const text = decimalText(value);
      if (text === undefined) return undefined;
      const [, sign, whole, fraction = "", exponent = "0"] =
        DECIMAL.exec(text)!;
      return {
        type: "decimal",
        digits: BigInt(`${sign}${whole}${fraction}`),
        scale: fraction.length - Number(exponent),
      };
    }
    case "date":
      return typeof value === "string" && epochDays(value) !== undefined
        ? { type: "date", text: value }
        : undefined;
    case "datetime": {
      const m = typeof value === "string" ? DATETIME.exec(value) : null;
      const days = m ? epochDays(m[1]) : undefined;
      if (!m || days === undefined) return undefined;
      const [h, min, sec, oh, om] = [m[2], m[3], m[4], m[8], m[9]].map(Number);
      if (h > 23 || min > 59 || sec > 59 || oh > 23 || om > 59)
        return undefined;
      const offset =
        m[6].toUpperCase() === "Z"
          ? 0
          : (m[7] === "-" ? -1 : 1) * (oh * 60 + om);
      const seconds = days * 86400 + h * 3600 + min * 60 + sec - offset * 60;
      return {
        type: "datetime",
        nanoseconds:
          BigInt(seconds) * 1_000_000_000n +
          BigInt((m[5] ?? "").padEnd(9, "0")),
      };
    }
  }
}

/**
 * A number or numeric string as decimal text, such as `"12.50"`, `"-.5"`, or `"1e+21"` for a
 * large JSON number, or undefined for anything else. A string can't have an exponent.
 */
function decimalText(value: unknown): string | undefined {
  if (typeof value === "number")
    return Number.isFinite(value) ? String(value) : undefined;
  if (typeof value !== "string" || /e/i.test(value)) return undefined;
  const m = DECIMAL.exec(value);
  return m && (m[2] || m[3]) ? value : undefined;
}

/** The days from 1970-01-01 to a `YYYY-MM-DD` date, or undefined for one that doesn't exist. */
function epochDays(text: string): number | undefined {
  const m = DATE.exec(text);
  if (!m) return undefined;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(0);
  date.setUTCFullYear(y, mo - 1, d);
  return date.getUTCFullYear() === y &&
    date.getUTCMonth() === mo - 1 &&
    date.getUTCDate() === d
    ? date.getTime() / 86_400_000
    : undefined;
}
