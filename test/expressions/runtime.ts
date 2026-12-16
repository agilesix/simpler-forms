/**
 * A reference evaluator for the `$`-JSON in `cases/expressions`, to check each case's expected
 * output. `scope` is the current item inside `$each` and `$filter`, and `root` is the input.
 * `undefined` is no value. Throws for an expression that is an error. It registers no transforms:
 * `$transform` gives no value for a blank input and throws for any other.
 */
export function evaluate(
  expression: unknown,
  scope: unknown,
  root: unknown = scope,
): unknown {
  const run = (e: unknown) => evaluate(e, scope, root);
  const inItem = (e: unknown, item: unknown) => evaluate(e, item, root);
  if (Array.isArray(expression)) return expression.map(run);
  if (expression === null || typeof expression !== "object") return expression;
  const [word, arg] = Object.entries(expression)[0] as [string, any];
  switch (word) {
    case "$field":
      return (arg as string).startsWith("$$ROOT.")
        ? read(root, (arg as string).slice("$$ROOT.".length))
        : read(scope, arg);
    case "$each": {
      const items = list(run(arg.items));
      if (items === undefined || arg.map === undefined) return items;
      return items.map((item) => inItem(arg.map, item) ?? null);
    }
    case "$filter": {
      const items = list(run(arg.items));
      return items?.filter((item) => inItem(arg.where, item) === true);
    }
    case "$count": {
      return list(run(arg))?.length ?? 0;
    }
    case "$compare":
      return compare(run(arg.value), arg.op, run(arg.to));
    case "$exists":
      return run(arg) !== undefined;
    case "$and":
      return (arg as unknown[]).every((c) => run(c) === true);
    case "$or":
      return (arg as unknown[]).some((c) => run(c) === true);
    case "$not":
      return run(arg) !== true;
    case "$when":
      return run(arg.condition) === true
        ? run(arg.then)
        : arg.else === undefined
          ? undefined
          : run(arg.else);
    case "$match": {
      const value = run(arg.value);
      if (blank(value)) return undefined;
      const key = typeof value === "string" ? value : JSON.stringify(value);
      if (key in arg.case) return arg.case[key];
      if (arg.default === undefined) throw new Error(`no case for ${key}`);
      return run(arg.default);
    }
    case "$transform": {
      if (blank(run(arg.value))) return undefined;
      throw new Error(`unknown transform ${arg.name}`);
    }
    case "$sum": {
      const values = (list(run(arg)) ?? []).map(amount);
      return values.reduce((total, value) => total + value, 0);
    }
    case "$multiply": {
      const values = list(run(arg))?.map(amount);
      return values ? values.reduce((product, value) => product * value, 1) : 0;
    }
    case "$subtract": {
      const minus = (arg.minus as unknown[]).map(run);
      return minus.reduce<number>(
        (a, b) => a - amount(b),
        amount(run(arg.value)),
      );
    }
    case "$divide": {
      const by = numeric(run(arg.by));
      return by ? amount(run(arg.value)) / by : undefined;
    }
    case "$round": {
      const value = run(arg.value) as number | undefined;
      if (value === undefined) return undefined;
      const scale = 10 ** (arg.places ?? 0);
      return Math.floor(value * scale + 0.5) / scale;
    }
  }
  throw new Error(`unknown word ${word}`);
}

/** The value at a `$field` path, such as `sites[0].name` or `sites[1:]`. */
function read(scope: unknown, path: string): unknown {
  let value = scope;
  for (const step of path.match(/[^.[\]]+|\[[^\]]*\]/g) ?? []) {
    if (value === undefined || value === null) return undefined;
    if (!step.startsWith("[")) {
      value = Object.hasOwn(value as object, step)
        ? (value as Record<string, unknown>)[step]
        : undefined;
      continue;
    }
    if (!Array.isArray(value)) return undefined;
    const inner = step.slice(1, -1);
    if (inner.includes(":")) {
      const [start, stop] = inner.split(":");
      value = value.slice(Number(start), stop ? Number(stop) : undefined);
    } else value = value.at(Number(inner));
  }
  return value;
}

function compare(value: unknown, op: string, to: unknown): boolean {
  if (value === undefined || to === undefined) return false;
  const equal = (a: unknown, b: unknown) =>
    JSON.stringify(a) === JSON.stringify(b);
  switch (op) {
    case "=":
      return equal(value, to);
    case "!=":
      return !equal(value, to);
    case "in":
      return Array.isArray(to) && to.some((entry) => equal(value, entry));
    case "contains":
      return Array.isArray(value) && value.some((entry) => equal(entry, to));
  }
  if (
    typeof value !== typeof to ||
    !["number", "string"].includes(typeof value)
  )
    return false;
  const [a, b] = [value as number, to as number];
  return op === "<"
    ? a < b
    : op === "<="
      ? a <= b
      : op === ">"
        ? a > b
        : a >= b;
}

/** An arithmetic input as a number: a number, or a decimal string. Undefined for anything else. */
function numeric(value: unknown): number | undefined {
  if (typeof value === "number") return value;
  if (typeof value === "string" && /^-?\d+(\.\d+)?$/.test(value.trim()))
    return Number(value);
  return undefined;
}

/** An arithmetic input as a number, or 0 when it isn't one. */
const amount = (value: unknown): number => numeric(value) ?? 0;

/**
 * A list word's input: the list, or undefined when it's absent or `null`. Throws for any other
 * value that isn't a list, `""` included.
 */
function list(value: unknown): unknown[] | undefined {
  if (Array.isArray(value)) return value;
  if (value === undefined || value === null) return undefined;
  throw new Error(`not a list: ${JSON.stringify(value)}`);
}

/** Whether a value is absent, `null`, `""`, or `[]`. */
const blank = (value: unknown): boolean =>
  value === undefined ||
  value === null ||
  value === "" ||
  (Array.isArray(value) && !value.length);
