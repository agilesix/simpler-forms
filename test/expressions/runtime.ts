/**
 * A reference evaluator for the `$`-JSON in `cases/expressions`, to check each case's expected
 * output. `scope` is the current item inside `$each` and `$filter`, `root` is the input, and
 * `index` is the item's position, which `$$INDEX` reads. `undefined` is no value. An object that
 * isn't one `$` word is a document: each key is evaluated, and keys with no value are left out.
 * Throws for an expression that is an error. It registers no transforms: `$transform` gives no
 * value for a blank input and throws for any other.
 */
export function evaluate(
  expression: unknown,
  scope: unknown,
  root: unknown = scope,
  index?: number,
): unknown {
  const run = (e: unknown) => evaluate(e, scope, root, index);
  const inItem = (e: unknown, item: unknown, at: number) =>
    evaluate(e, item, root, at);
  if (Array.isArray(expression)) return expression.map((e) => run(e) ?? null);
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
      return items.map((item, i) => inItem(arg.return, item, i) ?? null);
    }
    case "$filter": {
      const items = list(run(arg.items));
      return items?.filter((item, i) => inItem(arg.where, item, i) === true);
    }
    case "$count": {
      return list(run(arg))?.length ?? 0;
    }
    case "$is":
      return compare(run(arg.left), arg.operator, run(arg.right));
    case "$exists":
      return run(arg) !== undefined;
    case "$and":
      return (arg as unknown[]).every((c) => run(c) === true);
    case "$or":
      return (arg as unknown[]).some((c) => run(c) === true);
    case "$not":
      return run(arg) !== true;
    case "$if":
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
      const values = (list(run(arg)) ?? []).filter((v) => v != null);
      return values.map(amount).reduce((total, value) => total + value, 0);
    }
    case "$multiply": {
      // Read a tuple's entries one by one, so an absent entry stays absent instead of null.
      const values = Array.isArray(arg) ? arg.map(run) : list(run(arg));
      if (values === undefined || values.includes(undefined)) return undefined;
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
      const value = amount(input);
      const scale = 10 ** (arg.places ?? 0);
      return (
        (Math.sign(value) * Math.floor(Math.abs(value) * scale + 0.5)) / scale
      );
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

function compare(left: unknown, operator: string, right: unknown): boolean {
  if (left === undefined || right === undefined) return false;
  const equal = (a: unknown, b: unknown) =>
    JSON.stringify(a) === JSON.stringify(b);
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
  return operator === "lt"
    ? a < b
    : operator === "lte"
      ? a <= b
      : operator === "gt"
        ? a > b
        : a >= b;
}

/** An arithmetic input as a number: a number, or a decimal string. Throws for anything else. */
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

/** Whether a value is absent, `null`, `""`, or `[]`. */
const blank = (value: unknown): boolean =>
  value === undefined ||
  value === null ||
  value === "" ||
  (Array.isArray(value) && !value.length);
