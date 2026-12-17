/**
 * A reference evaluator for the `$`-JSON in `cases/expressions`, to check each case's expected
 * output: the value of `expression` read against `input`, with each list entry that has no
 * value written as `null`. `undefined` is no value. An object that isn't one `$` word is a
 * document: each key is evaluated, and keys with no value are left out. Throws for an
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
  if (entries.length !== 1 || !entries[0][0].startsWith("$"))
    return Object.fromEntries(
      entries
        .map(([key, value]) => [key, run(value)])
        .filter(([, value]) => value !== undefined),
    );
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
    case "$match": {
      const value = serialize(run(arg.value));
      if (blank(value)) return undefined;
      const key = typeof value === "string" ? value : JSON.stringify(value);
      if (key in arg.case) return arg.case[key];
      if (arg.default === undefined) throw new Error(`no case for ${key}`);
      return run(arg.default);
    }
    case "$transform": {
      if (blank(serialize(run(arg.value)))) return undefined;
      throw new Error(`unknown transform ${arg.name}`);
    }
    case "$sum": {
      const values = (list(run(arg)) ?? []).filter(
        (v) => v !== MISSING && v !== null,
      );
      return values.map(amount).reduce((total, value) => total + value, 0);
    }
    case "$multiply": {
      const values = list(run(arg));
      if (values === undefined || values.includes(MISSING)) return undefined;
      if (values.includes(null)) return null;
      return values.map(amount).reduce((product, value) => product * value, 1);
    }
    case "$subtract": {
      const value = run(arg.value);
      const minus = (arg.minus as unknown[])
        .map(run)
        .filter((v) => v !== undefined);
      if (value === undefined) return undefined;
      if (value === null || minus.includes(null)) return null;
      return minus.reduce<number>((a, b) => a - amount(b), amount(value));
    }
    case "$divide": {
      const [value, by] = [run(arg.value), run(arg.by)];
      if (value === undefined || by === undefined) return undefined;
      if (value === null || by === null) return null;
      if (amount(by) === 0) throw new Error("division by zero");
      return amount(value) / amount(by);
    }
    case "$round": {
      const input = run(arg.value);
      if (input == null) return input;
      return roundExactly(amount(input), arg.places ?? 0);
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
 * equal or in order. With `as`, each value is read as that type first, and a missing list
 * entry on the right of `in` matches nothing.
 */
function compare(
  left: unknown,
  operator: string,
  right: unknown,
  as?: string,
): boolean {
  if (left === undefined || right === undefined) return false;
  if (as !== undefined) {
    const a = readAs(left, as);
    if (operator === "in")
      return (
        Array.isArray(right) &&
        right.some(
          (entry) => entry !== MISSING && order(a, readAs(entry, as)) === 0,
        )
      );
    return holds(operator, order(a, readAs(right, as)));
  }
  const equal = (a: unknown, b: unknown) =>
    JSON.stringify(serialize(a)) === JSON.stringify(serialize(b));
  switch (operator) {
    case "eq":
      return equal(left, right);
    case "in":
      return Array.isArray(right) && right.some((entry) => equal(left, entry));
  }
  if (
    typeof left !== typeof right ||
    !["number", "string"].includes(typeof left)
  )
    return false;
  const [a, b] = [left as number, right as number];
  return holds(operator, a < b ? -1 : a > b ? 1 : 0);
}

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

/** A value read by `$is`'s `as`. Decimals are `digits / 10^scale`, exactly. */
type Read =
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

/** `value` read as `as`. Throws for a value that can't be read as that type. */
function readAs(value: unknown, as: string): Read {
  const fail = () => {
    throw new Error(`not ${as}: ${JSON.stringify(serialize(value))}`);
  };
  switch (as) {
    case "string":
      if (typeof value !== "string") fail();
      return { type: "string", text: value as string };
    case "numeric":
      return { type: "numeric", number: Number(decimalText(value) ?? fail()) };
    case "decimal": {
      const text = decimalText(value) ?? fail();
      const [, sign, whole, fraction = "", exponent = "0"] = DECIMAL.exec(
        text as string,
      )!;
      return {
        type: "decimal",
        digits: BigInt(`${sign}${whole}${fraction}`),
        scale: fraction.length - Number(exponent),
      };
    }
    case "date":
      if (typeof value !== "string" || epochDays(value) === undefined) fail();
      return { type: "date", text: value as string };
    case "datetime": {
      const m = typeof value === "string" ? DATETIME.exec(value) : null;
      const days = m ? epochDays(m[1]) : undefined;
      if (!m || days === undefined) return fail();
      const [h, min, sec, oh, om] = [m[2], m[3], m[4], m[8], m[9]].map(Number);
      if (h > 23 || min > 59 || sec > 59 || oh > 23 || om > 59) fail();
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
  throw new Error(`unknown as ${as}`);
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

/** The order of two values read as the same type: -1, 0, or 1. */
function order(a: Read, b: Read): number {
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

/** An arithmetic input as a number: a number, or a decimal string. Throws for anything else. */
/**
 * `value` rounded to `places`, with halves away from zero. Rounds the shortest decimal form,
 * so 2.675 gives 2.68 instead of the 2.67 its binary value gives.
 */
function roundExactly(value: number, places: number): number {
  const [whole, fraction = ""] = Math.abs(value).toString().split(".");
  if (fraction.length <= places) return value;
  const digits = BigInt(whole + fraction.slice(0, places));
  const rounded = Number(fraction[places]) >= 5 ? digits + 1n : digits;
  return (Math.sign(value) * Number(rounded)) / 10 ** places;
}

function amount(value: unknown): number {
  if (typeof value === "number") return value;
  if (typeof value === "string" && /^-?\d+(\.\d+)?$/.test(value.trim()))
    return Number(value);
  throw new Error(`not a number: ${JSON.stringify(value)}`);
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

/** A value with each `MISSING` list entry as `null`, in lists inside documents too. */
function serialize(value: unknown): unknown {
  if (value === MISSING) return null;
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
