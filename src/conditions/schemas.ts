import type { Expression, LiteralValue } from "../expressions/index.js";
import { negate } from "../emitters/rules.js";
import type { PathOf } from "./resolver.js";

/** Why an expression can't be written as a JSON Forms condition or a JSON Schema `if`. */
export class ConditionProblem extends Error {}

type Json = Record<string, unknown>;

/** Matches any present value: Ajv fails every type for a missing one. */
const ANY_TYPE = {
  type: ["null", "boolean", "object", "array", "number", "string"],
};

/** An answered value: not `null`, `""`, or `[]`. */
const ANSWERED = {
  not: {
    anyOf: [{ type: "null" }, { const: "" }, { type: "array", maxItems: 0 }],
  },
};

/**
 * An unanswered value: missing, `null`, `""`, or `[]`. Ajv fails every type for a missing
 * value, so a rule without `failWhenUndefined` matches it with `not` every type.
 */
const UNANSWERED = {
  anyOf: [
    { not: ANY_TYPE },
    { type: "null" },
    { const: "" },
    { type: "array", maxItems: 0 },
  ],
};

/** A comparison's data path and the schema its value must match. */
interface Leaf {
  path: string[];
  schema: Json;
  /** The comparison is false while the value is missing, though its schema would pass. */
  failWhenUndefined?: true;
}

function leaf(expression: Expression, pathOf: PathOf): Leaf {
  const answered = answeredField(expression);
  if (answered)
    return {
      path: fieldPath(answered, pathOf),
      schema: ANSWERED,
      failWhenUndefined: true,
    };
  if (expression.kind === "exists")
    return { path: fieldPath(expression.value, pathOf), schema: ANY_TYPE };
  if (expression.kind !== "is")
    throw new ConditionProblem(`${expression.kind} isn't a condition`);
  const { left, operator, right, as } = expression;
  if (as) return comparisonAs(expression, as, pathOf);
  if (left.kind === "count") {
    const minimum = literalOf(right);
    if (
      (operator !== "gte" && operator !== "gt") ||
      typeof minimum !== "number" ||
      !Number.isInteger(minimum) ||
      minimum < (operator === "gte" ? 1 : 0)
    )
      throw new ConditionProblem(
        "Count compares only with gte or gt a whole number, and at least one item",
      );
    return {
      path: fieldPath(left.items, pathOf),
      schema: {
        type: "array",
        minItems: operator === "gte" ? minimum : minimum + 1,
      },
    };
  }
  if (operator === "in" && left.kind === "literal")
    // A missing list or `null` has no items, so it contains nothing.
    return {
      path: fieldPath(right, pathOf),
      schema: { type: "array", contains: { const: left.value } },
      failWhenUndefined: true,
    };
  const path = fieldPath(left, pathOf);
  if (operator === "in") {
    if (
      right.kind !== "list" ||
      right.items.some((item) => item.kind !== "literal")
    )
      throw new ConditionProblem(
        '"in" compares a field with a tuple of literals, or a literal with a list field',
      );
    return { path, schema: { enum: right.items.map(literalOf) } };
  }
  const literal = literalOf(right);
  if (literal === undefined)
    throw new ConditionProblem("a comparison compares a field with a literal");
  if (operator === "eq") return { path, schema: { const: literal } };
  if (typeof literal !== "number")
    throw new ConditionProblem(`"${operator}" compares with a number`);
  const bound = {
    lt: "exclusiveMaximum",
    lte: "maximum",
    gt: "exclusiveMinimum",
    gte: "minimum",
  }[operator];
  return { path, schema: { type: "number", [bound]: literal } };
}

/** A positive unsigned decimal string: one with a non-zero digit. */
const POSITIVE_DECIMAL = "^(?=.*[1-9])\\d*(?:\\.\\d+)?$";

/**
 * A comparison that reads both sides `as` one type. JSON Schema can't read a string as a
 * number, so only `Is<money, "gt", 0>` on a decimal string has a schema: a pattern.
 */
function comparisonAs(
  expression: Extract<Expression, { kind: "is" }>,
  as: string,
  pathOf: PathOf,
): Leaf {
  const zero = literalOf(expression.right);
  if (
    as === "decimal" &&
    expression.operator === "gt" &&
    (zero === 0 || (typeof zero === "string" && /^0+(?:\.0+)?$/.test(zero)))
  )
    return {
      path: fieldPath(expression.left, pathOf),
      schema: { type: "string", pattern: POSITIVE_DECIMAL },
    };
  throw new ConditionProblem(
    `it reads values As.${as}, which JSON Schema can't do except for a decimal "gt" 0`,
  );
}

/**
 * The field `Answered<field>` reads, when `expression` is its expansion:
 * `And<[Exists<field>, Not<Is<field, "in", [null, "", []]>>]>`.
 */
export function answeredField(expression: Expression): Expression | undefined {
  if (expression.kind !== "and" || expression.conditions.length !== 2)
    return undefined;
  const [exists, not] = expression.conditions;
  if (exists.kind !== "exists" || not.kind !== "not") return undefined;
  const is = not.condition;
  if (
    is.kind !== "is" ||
    is.operator !== "in" ||
    is.right.kind !== "list" ||
    !sameField(exists.value, is.left)
  )
    return undefined;
  const [blank, empty, list, ...rest] = is.right.items;
  const isBlank =
    blank?.kind === "literal" &&
    blank.value === null &&
    empty?.kind === "literal" &&
    empty.value === "" &&
    list?.kind === "list" &&
    !list.items.length &&
    !rest.length;
  return isBlank ? exists.value : undefined;
}

/** Whether two expressions read the same field, with the same selection. */
const sameField = (a: Expression, b: Expression) =>
  a.kind === "field" &&
  b.kind === "field" &&
  a.input === b.input &&
  !!a.root === !!b.root &&
  JSON.stringify(a.select) === JSON.stringify(b.select) &&
  a.path.length === b.path.length &&
  a.path.every((step, i) => step === b.path[i]);

function fieldPath(expression: Expression, pathOf: PathOf): string[] {
  if (expression.kind !== "field")
    throw new ConditionProblem(
      `a comparison reads a field, not ${expression.kind}`,
    );
  if (expression.select)
    throw new ConditionProblem("a comparison can't read Item or Slice");
  const path = pathOf(expression);
  if (!path)
    throw new ConditionProblem(
      `${expression.path.map((p) => p.name).join(".")} is inside a list item`,
    );
  return path;
}

function literalOf(expression: Expression): LiteralValue | undefined {
  return expression.kind === "literal" ? expression.value : undefined;
}

const scope = (path: string[]) =>
  `#/${path.map((step) => `properties/${step}`).join("/")}`;

/**
 * The JSON Forms rule condition an expression writes. A comparison fails while its field is
 * missing, and `Not<>` is true while it is, as the expression runtime does.
 */
export function jsonFormsCondition(
  expression: Expression,
  pathOf: PathOf,
): Json {
  const unanswered =
    expression.kind === "not" && answeredField(expression.condition);
  if (unanswered)
    return {
      scope: scope(fieldPath(unanswered, pathOf)),
      schema: UNANSWERED,
    };
  switch (expression.kind) {
    case "not":
      return negate(jsonFormsCondition(expression.condition, pathOf));
    case "and":
    case "or": {
      if (answeredField(expression)) break;
      requireConditions(expression);
      const conditions = expression.conditions.map((c) =>
        jsonFormsCondition(c, pathOf),
      );
      if (conditions.length === 1) return conditions[0];
      // Write an AND of one field's conditions as one schema, with `allOf`.
      const fields = new Set(conditions.map((c) => c.scope));
      if (
        expression.kind === "and" &&
        fields.size === 1 &&
        conditions.every((c) => c.scope && c.schema)
      )
        return {
          scope: conditions[0].scope,
          schema: { allOf: conditions.map((c) => c.schema) },
          ...(conditions.some((c) => c.failWhenUndefined)
            ? { failWhenUndefined: true }
            : {}),
        };
      // Write an OR of one field's conditions as one schema, with `anyOf`.
      const scopes = new Set(conditions.map((c) => c.scope));
      if (
        expression.kind === "or" &&
        scopes.size === 1 &&
        conditions.every((c) => c.scope && c.schema && !c.failWhenUndefined)
      )
        return {
          scope: conditions[0].scope,
          schema: { anyOf: conditions.map((c) => c.schema) },
        };
      return {
        type: expression.kind === "and" ? "AND" : "OR",
        conditions,
      };
    }
  }
  const { path, schema, failWhenUndefined } = leaf(expression, pathOf);
  return {
    scope: scope(path),
    schema,
    ...(failWhenUndefined ? { failWhenUndefined } : {}),
  };
}

/**
 * The JSON Schema an expression writes as an `if`. Each level of a field's path is required,
 * so a missing field fails a comparison rather than passing it, and each level above the field
 * is an object, so a `null` parent fails it too.
 */
export function schemaCondition(expression: Expression, pathOf: PathOf): Json {
  if (!answeredField(expression))
    switch (expression.kind) {
      case "not":
        return { not: schemaCondition(expression.condition, pathOf) };
      case "and":
      case "or":
        requireConditions(expression);
        return {
          [expression.kind === "and" ? "allOf" : "anyOf"]:
            expression.conditions.map((c) => schemaCondition(c, pathOf)),
        };
      case "exists":
        return requirePath(fieldPath(expression.value, pathOf), true);
    }
  const { path, schema } = leaf(expression, pathOf);
  let nested: Json = schema;
  for (const [i, step] of [...path.entries()].reverse())
    nested = {
      ...(i > 0 ? { type: "object" } : {}),
      properties: { [step]: nested },
      required: [step],
    };
  return nested;
}

/** And<[]> and Or<[]> write `allOf: []` and `anyOf: []`, which JSON Schema rejects. */
function requireConditions(expression: {
  kind: string;
  conditions: unknown[];
}) {
  if (!expression.conditions.length)
    throw new ConditionProblem(
      `${expression.kind === "and" ? "And" : "Or"}<[]> needs at least one condition`,
    );
}

/** Require every step of `path`. With `objects`, also require each step above the last to be an object. */
export function requirePath(
  [head, ...rest]: string[],
  objects = false,
  nested = false,
): Json {
  if (!head) return {};
  return {
    ...(objects && nested ? { type: "object" } : {}),
    required: [head],
    ...(rest.length
      ? { properties: { [head]: requirePath(rest, objects, true) } }
      : {}),
  };
}

/**
 * Require the last step of `path`, and nothing above it: a nested field is required only while the
 * objects that contain it are present.
 */
export function requireNestedField(path: string[]): Json {
  let nested: Json = { required: [path[path.length - 1]] };
  for (const step of path.slice(0, -1).reverse())
    nested = { properties: { [step]: nested } };
  return nested;
}
