import { readAs, type ReadValue } from "../../src/expressions/read-as.js";
import type { ComparisonType } from "../../src/expressions/types.js";
import * as decimal from "./decimal.js";
import { Decimal, decimalOf } from "./decimal.js";

/**
 * A reference evaluator for the `$`-JSON in `cases/expressions`, to check each case's expected
 * output: the value of `expression` read against `input`, with each list entry that has no
 * value written as `null`. `undefined` is no value. An object that isn't one `$` word is a
 * document: each key is evaluated, keys with no value are left out, and a document with no
 * keys left has no value. Math is exact decimal math (`decimal.ts`). Throws for an
 * expression that is an error. It registers no transforms: `$transform` gives no value for a
 * blank input and throws for any other.
 */
export function evaluate(expression: unknown, input: unknown): unknown {
  return serialize(valueOf(expression, input, input));
}

/** A list entry that has no value, which list words tell apart from `null`. */
const MISSING = Symbol("missing");

/**
 * The value of `expression`. `scope` is the current item inside `$each` and `$filter`, `root`
 * is the input, and `index` is the item's position, which `$$INDEX` reads. Lists keep `MISSING`
 * for an entry that has no value.
 */
function valueOf(
  expression: unknown,
  scope: unknown,
  root: unknown,
  index?: number,
): unknown {
  const run = (e: unknown) => valueOf(e, scope, root, index);
  const inItem = (e: unknown, item: unknown, at: number) =>
    valueOf(e, item === MISSING ? undefined : item, root, at);
  if (Array.isArray(expression))
    return expression.map((e) => orMissing(run(e)));
  if (expression === null || typeof expression !== "object") return expression;
  const entries = Object.entries(expression);
  if (entries.length !== 1 || !entries[0][0].startsWith("$")) {
    const kept = entries
      .map(([key, value]) => [key, run(value)])
      .filter(([, value]) => value !== undefined);
    return kept.length ? Object.fromEntries(kept) : undefined;
  }
  const [word, arg] = entries[0] as [string, any];
  switch (word) {
    case "$get": {
      const path = arg as string;
      if (path === "$$INDEX") return index;
      if (path === "$$INPUT") return root;
      return path.startsWith("$$INPUT.")
        ? read(root, path.slice("$$INPUT.".length))
        : read(scope, path);
    }
    case "$each": {
      const items = list(run(arg.items));
      if (items === undefined || arg.return === undefined) return items;
      return items.map((item, i) => orMissing(inItem(arg.return, item, i)));
    }
    case "$filter": {
      const items = list(run(arg.items));
      return items?.filter((item, i) => truth(inItem(arg.where, item, i)));
    }
    case "$count": {
      return list(run(arg))?.length ?? 0;
    }
    case "$is":
      return compare(run(arg.left), arg.operator, run(arg.right), arg.as);
    case "$exists":
      return run(arg) !== undefined;
    case "$and":
      return conditions(run(arg)).every((c) => c);
    case "$or":
      return conditions(run(arg)).some((c) => c);
    case "$not":
      return !truth(run(arg));
    case "$if":
      return truth(run(arg.condition))
        ? run(arg.then)
        : arg.else === undefined
          ? undefined
          : run(arg.else);
    case "$lookup": {
      const [value, table] = [serialize(run(arg.value)), run(arg.in)];
      if (value !== null && typeof value === "object")
        throw new Error("lookup value is an object or list");
      if (table != null && (typeof table !== "object" || Array.isArray(table)))
        throw new Error("lookup table isn't an object");
      if (value != null && table != null) {
        const key = typeof value === "string" ? value : JSON.stringify(value);
        if (Object.hasOwn(table as object, key))
          return (table as Record<string, unknown>)[key];
      }
      return arg.else === undefined ? undefined : run(arg.else);
    }
    case "$transform": {
      if (blank(serialize(run(arg.value)))) return undefined;
      throw new Error(`unknown transform ${arg.name}`);
    }
    case "$sum": {
      const values = (list(run(arg)) ?? []).filter(
        (v) => v !== MISSING && v !== null,
      );
      return values.map(amount).reduce(decimal.add, new Decimal(0n, 0));
    }
    case "$multiply": {
      const values = list(run(arg));
      if (values === undefined || values.includes(MISSING)) return undefined;
      if (values.includes(null)) return null;
      return values.map(amount).reduce(decimal.multiply, new Decimal(1n, 0));
    }
    case "$subtract": {
      const value = run(arg.value);
      const minus = (arg.minus as unknown[])
        .map(run)
        .filter((v) => v !== undefined);
      if (value === undefined) return undefined;
      if (value === null || minus.includes(null)) return null;
      return minus.reduce<Decimal>(
        (a, b) => decimal.subtract(a, amount(b)),
        amount(value),
      );
    }
    case "$divide": {
      const [value, by] = [run(arg.value), run(arg.by)];
      if (value === undefined || by === undefined) return undefined;
      if (value === null || by === null) return null;
      if (amount(by).digits === 0n) throw new Error("division by zero");
      return decimal.divide(amount(value), amount(by));
    }
    case "$round": {
      const places = arg.places ?? 0;
      if (!Number.isInteger(places) || places < 0)
        throw new Error(`places isn't a whole number: ${places}`);
      const input = run(arg.value);
      if (input == null) return input;
      return decimal.round(amount(input), places);
    }
  }
  throw new Error(`unknown word ${word}`);
}

/** The value at a `$get` path, such as `sites[0].name` or `sites[-1]`. */
function read(scope: unknown, path: string): unknown {
  if (path.startsWith("$$")) throw new Error(`unknown path: ${path}`);
  let value = scope;
  for (const step of path.match(/[^.[\]]+|\[[^\]]*\]/g) ?? []) {
    if (step.startsWith("[") && !/^\[-?\d+\]$/.test(step))
      throw new Error(`not a path: ${path}`);
    if (value === undefined || value === null) return undefined;
    if (!step.startsWith("[")) {
      value = Object.hasOwn(value as object, step)
        ? (value as Record<string, unknown>)[step]
        : undefined;
      continue;
    }
    value = Array.isArray(value)
      ? value.at(Number(step.slice(1, -1)))
      : undefined;
  }
  return value;
}

/**
 * Whether `left operator right` holds. Without `as`, values of different JSON types are never
 * equal or in order, and numbers compare exactly. With `as`, each value is read as that type
 * first. False when a side is `null` or missing, and a `null` or missing entry on the right of
 * `in` matches nothing.
 */
function compare(
  left: unknown,
  operator: string,
  right: unknown,
  as?: string,
): boolean {
  if (left === undefined || right === undefined) return false;
  if (as !== undefined) {
    if (left === null) return false;
    const a = readOrThrow(left, as);
    if (operator === "in")
      return (
        Array.isArray(right) &&
        right.some(
          (entry) =>
            entry !== MISSING &&
            entry !== null &&
            order(a, readOrThrow(entry, as)) === 0,
        )
      );
    if (right === null) return false;
    return holds(operator, order(a, readOrThrow(right, as)));
  }
  switch (operator) {
    case "eq":
      return same(left, right);
    case "in":
      return Array.isArray(right) && right.some((entry) => same(left, entry));
  }
  if (isNumber(left) && isNumber(right))
    return holds(operator, decimal.compare(amount(left), amount(right)));
  if (typeof left === "string" && typeof right === "string")
    return holds(operator, left < right ? -1 : left > right ? 1 : 0);
  return false;
}

/**
 * Whether two values are equal as JSON, entry by entry: numbers compare exactly, a boolean
 * never equals a number, and a missing list entry equals `null`.
 */
function same(a: unknown, b: unknown): boolean {
  [a, b] = [a, b].map((v) => (v === MISSING ? null : v));
  if (isNumber(a) && isNumber(b))
    return decimal.compare(amount(a), amount(b)) === 0;
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((entry, i) => same(entry, b[i]));
  if (isDocument(a) && isDocument(b)) {
    const keys = Object.keys(a);
    return (
      keys.length === Object.keys(b).length &&
      keys.every((key) => Object.hasOwn(b, key) && same(a[key], b[key]))
    );
  }
  return a === b;
}

const isNumber = (value: unknown): value is number | Decimal =>
  typeof value === "number" || value instanceof Decimal;

const isDocument = (value: unknown): value is Record<string, unknown> =>
  value !== null &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  !(value instanceof Decimal);

/** Whether `operator` holds for two values whose order is `sign`: -1, 0, or 1. */
function holds(operator: string, sign: number): boolean {
  switch (operator) {
    case "eq":
      return sign === 0;
    case "lt":
      return sign < 0;
    case "lte":
      return sign <= 0;
    case "gt":
      return sign > 0;
    case "gte":
      return sign >= 0;
  }
  throw new Error(`unknown operator ${operator}`);
}

/**
 * `value` read as `as`. Read a computed decimal by its digit string for `decimal`, so no digit
 * is lost. Throws for a value that can't be read as that type.
 */
function readOrThrow(value: unknown, as: string): ReadValue {
  if (!TYPES.includes(as)) throw new Error(`unknown as ${as}`);
  const raw =
    value instanceof Decimal
      ? as === "decimal"
        ? value.toString()
        : value.toNumber()
      : value;
  const result = readAs(raw, as as ComparisonType);
  if (!result)
    throw new Error(`not ${as}: ${JSON.stringify(serialize(value))}`);
  return result;
}

const TYPES = ["string", "numeric", "decimal", "date", "datetime"];

/** The order of two values read as the same type: -1, 0, or 1. */
function order(a: ReadValue, b: ReadValue): number {
  const sign = (x: number | bigint | string, y: typeof x) =>
    x < y ? -1 : x > y ? 1 : 0;
  if (a.type === "decimal" && b.type === "decimal") {
    const scale = Math.max(a.scale, b.scale);
    const align = (r: typeof a) => r.digits * 10n ** BigInt(scale - r.scale);
    return sign(align(a), align(b));
  }
  if (a.type === "numeric" && b.type === "numeric")
    return sign(a.number, b.number);
  if (a.type === "datetime" && b.type === "datetime")
    return sign(a.nanoseconds, b.nanoseconds);
  if ("text" in a && "text" in b) return sign(a.text, b.text);
  throw new Error(`can't compare ${a.type} with ${b.type}`);
}

/** An arithmetic input as a decimal: a number, or a decimal string. Throws for anything else. */
function amount(value: unknown): Decimal {
  const result = decimalOf(value);
  if (!result) throw new Error(`not a number: ${JSON.stringify(value)}`);
  return result;
}

/**
 * A list word's input: the list, or undefined when it's absent or `null`. Throws for any other
 * value that isn't a list, `""` included.
 */
function list(value: unknown): unknown[] | undefined {
  if (Array.isArray(value)) return value;
  if (value === undefined || value === null) return undefined;
  throw new Error(`not a list: ${JSON.stringify(value)}`);
}

/** A condition's value as a boolean: false for no value. Throws for any other value. */
function truth(value: unknown): boolean {
  if (value === undefined || value === MISSING) return false;
  if (typeof value === "boolean") return value;
  throw new Error(`not a condition: ${JSON.stringify(value)}`);
}

/**
 * The conditions of `$and` or `$or` as booleans, or `[false]` when the list has no value, so
 * both words give false. Throws for a value that isn't a list.
 */
function conditions(value: unknown): boolean[] {
  if (value === undefined) return [false];
  if (!Array.isArray(value))
    throw new Error(`not a list of conditions: ${JSON.stringify(value)}`);
  return value.map(truth);
}

/** A list entry's value, or `MISSING` for no value. */
const orMissing = (value: unknown) => (value === undefined ? MISSING : value);

/**
 * A value as JSON: each `MISSING` list entry as `null`, in lists inside documents too, and
 * each decimal as the nearest number.
 */
function serialize(value: unknown): unknown {
  if (value === MISSING) return null;
  if (value instanceof Decimal) return value.toNumber();
  if (Array.isArray(value)) return value.map(serialize);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [key, serialize(entry)]),
  );
}

/** Whether a value is absent, `null`, `""`, or `[]`. */
const blank = (value: unknown): boolean =>
  value === undefined ||
  value === null ||
  value === "" ||
  (Array.isArray(value) && !value.length);
