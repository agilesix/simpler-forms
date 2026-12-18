import {
  getEncode,
  getNamespaceFullName,
  getTypeName,
  type ModelProperty,
  type Program,
  type Scalar,
  type Type,
} from "@typespec/compiler";
import { readAs } from "./read-as.js";
import type {
  ComparisonOperator,
  ComparisonType,
  Expression,
  FieldExpression,
  LiteralValue,
} from "./types.js";

/** One value `Is` compares, and the syntax node for its diagnostics. */
export interface ComparedSide<Node> {
  expression: Expression;
  node: Node;
}

/** A side whose values can't be read as the comparison's `As` type, for a diagnostic. */
export interface ComparisonProblem<Node> {
  code: "expression-unreadable-as" | "expression-as-conflict";
  messageId?: "field" | "result";
  node: Node;
  format: Record<string, string>;
}

/**
 * The `As` type of `Is<left, operator, right, given>`, and the problems with it. Without
 * `given`, it's `decimal` when a side reads a `DecimalString` field (`decimalField`), and any
 * other `given` type for that side is a conflict. Each side, and with `in` each item of
 * `right`, must be readable as the type: a literal by `readAs`, and a field by every value of
 * its type. `describe` names a field in a diagnostic.
 */
export function comparisonType<Node>(
  program: Program,
  sides: {
    left: ComparedSide<Node>;
    right: ComparedSide<Node>;
    items?: ComparedSide<Node>[];
  },
  operator: ComparisonOperator,
  given: { type?: ComparisonType; node: Node },
  describe: (field: FieldExpression) => string,
): { as?: ComparisonType; problems: ComparisonProblem<Node>[] } {
  const checked = [sides.left, ...(sides.items ?? [sides.right])];
  const items = (e: Expression) =>
    operator === "in" && e === sides.right.expression;
  const money = checked
    .map((side) => decimalField(side.expression, items(side.expression)))
    .find((field) => field !== undefined);
  if (money && given.type && given.type !== "decimal")
    return {
      as: given.type,
      problems: [
        {
          code: "expression-as-conflict",
          node: given.node,
          format: { field: describe(money), as: given.type },
        },
      ],
    };
  // Compare a DecimalString with null, "", or [] as JSON, so Answered<> works on money.
  const blankTest =
    (operator === "eq" || operator === "in") &&
    checked.every(
      ({ expression: e }) => isBlank(e) || decimalField(e, items(e)),
    );
  const as = given.type ?? (money && !blankTest ? "decimal" : undefined);
  if (!as) return { problems: [] };
  const problems: ComparisonProblem<Node>[] = [];
  for (const { expression: e, node } of checked) {
    if (e.kind === "literal") {
      if (!readAs(e.value, as))
        problems.push({
          code: "expression-unreadable-as",
          node,
          format: { as, value: JSON.stringify(e.value) },
        });
      continue;
    }
    if (e.kind === "field") {
      const type = valueType(e, items(e));
      const found = type && unreadableValue(program, type, as, e.property);
      if (found)
        problems.push({
          code: "expression-unreadable-as",
          messageId: "field",
          node,
          format: {
            as,
            value: found.value,
            field: items(e) ? `an item of ${describe(e)}` : describe(e),
          },
        });
      continue;
    }
    const result = RESULTS[e.kind];
    if (result && !READABLE[result.kind].includes(as))
      problems.push({
        code: "expression-unreadable-as",
        messageId: "result",
        node,
        format: { as, word: result.word, value: result.kind },
      });
  }
  return { as, problems };
}

/**
 * The `DecimalString` field `e` reads: the field itself, either branch of `If`, the `Return`
 * of `Each`, or the items of `Each` or `Filter`. With `items`, `e` is the list on the right of
 * `in`, and the field must be its item type.
 */
function decimalField(
  e: Expression,
  items: boolean,
): FieldExpression | undefined {
  switch (e.kind) {
    case "field":
      return isDecimalString(valueType(e, items)) ? e : undefined;
    case "if":
      return (
        decimalField(e.then, items) ?? (e.else && decimalField(e.else, items))
      );
    case "each":
      if (!items) return undefined;
      return e.return
        ? decimalField(e.return, false)
        : decimalField(e.items, true);
    case "filter":
      return items ? decimalField(e.items, true) : undefined;
  }
  return undefined;
}

/** The value kind of each word that gives a number or a boolean, and its template's name. */
export const RESULTS: Partial<
  Record<Expression["kind"], { word: string; kind: "number" | "boolean" }>
> = {
  count: { word: "Count", kind: "number" },
  sum: { word: "Sum", kind: "number" },
  multiply: { word: "Multiply", kind: "number" },
  subtract: { word: "Subtract", kind: "number" },
  divide: { word: "Divide", kind: "number" },
  round: { word: "Round", kind: "number" },
  is: { word: "Is", kind: "boolean" },
  exists: { word: "Exists", kind: "boolean" },
  and: { word: "And", kind: "boolean" },
  or: { word: "Or", kind: "boolean" },
  not: { word: "Not", kind: "boolean" },
};

/**
 * The type of a field's value: the item type for `Item<…>`, or with `items`, the type of each
 * item of the list field. Undefined when `items` is set and the field isn't a list.
 */
export function valueType(
  field: FieldExpression,
  items: boolean,
): Type | undefined {
  let type = withoutNull(field.property.type);
  if (field.select && "index" in field.select) type = itemOf(type) ?? type;
  return items ? itemOf(type) : type;
}

/** The item type of a list type, without `| null`, or undefined for any other type. */
const itemOf = (type: Type): Type | undefined =>
  type.kind === "Model" && type.indexer?.key.name === "integer"
    ? withoutNull(type.indexer.value)
    : undefined;

/**
 * What a field's values are in JSON, by its scalar: `text` for applicant-entered text,
 * `decimal` for a decimal string or a number encoded as one, and `string` for text that's
 * only readable as `As.string`, such as a time or a duration.
 */
type ValueKind =
  "text" | "decimal" | "number" | "boolean" | "date" | "datetime" | "string";

/** The `As` types each kind of value can be read as. */
const READABLE: Record<ValueKind, ComparisonType[]> = {
  text: ["string", "numeric", "decimal", "date", "datetime"],
  decimal: ["string", "numeric", "decimal"],
  number: ["numeric", "decimal"],
  boolean: [],
  date: ["string", "date"],
  datetime: ["string", "datetime"],
  string: ["string"],
};

/** The kind of each standard scalar, by name. Scalars not listed aren't checked. */
const STANDARD: Record<string, ValueKind> = {
  string: "text",
  url: "text",
  boolean: "boolean",
  plainDate: "date",
  utcDateTime: "datetime",
  offsetDateTime: "datetime",
  plainTime: "string",
  duration: "string",
  bytes: "string",
  ...Object.fromEntries(
    [
      "numeric",
      "integer",
      "float",
      "decimal",
      "decimal128",
      "float32",
      "float64",
      "int8",
      "int16",
      "int32",
      "int64",
      "safeint",
      "uint8",
      "uint16",
      "uint32",
      "uint64",
    ].map((name) => [name, "number" as const]),
  ),
};

/** A value of a field's type that can't be read as an `As` type: `"Y"`, or `boolean`. */
export interface Unreadable {
  value: string;
}

/**
 * A value of `type` that can't be read as `as`, or undefined when every value can be, or the
 * type doesn't say. `property` is the field, for its `@encode`. `null` in a union isn't
 * checked, since it's an answer like any other.
 */
export function unreadableValue(
  program: Program,
  type: Type,
  as: ComparisonType,
  property?: ModelProperty,
): Unreadable | undefined {
  const literal = (value: LiteralValue) =>
    readAs(value, as) ? undefined : { value: JSON.stringify(value) };
  switch (type.kind) {
    case "Scalar": {
      const kind = valueKind(program, type, property);
      return kind && !READABLE[kind].includes(as)
        ? { value: getTypeName(type) }
        : undefined;
    }
    case "String":
    case "Number":
    case "Boolean":
      return literal(type.value);
    case "EnumMember":
      return literal(type.value ?? type.name);
    case "Enum":
      for (const member of type.members.values()) {
        const found = literal(member.value ?? member.name);
        if (found) return found;
      }
      return undefined;
    case "Union":
      for (const variant of type.variants.values()) {
        if (isNull(variant.type)) continue;
        const found = unreadableValue(program, variant.type, as, property);
        if (found) return found;
      }
      return undefined;
    case "Intrinsic":
      return type.name === "null" ? literal(null) : undefined;
    case "Model":
    case "Tuple":
      return { value: getTypeName(type) };
  }
  return undefined;
}

/** Whether `type`, or its type without `| null`, is or extends `DecimalString`. */
export function isDecimalString(type: Type | undefined): boolean {
  const inner = type && withoutNull(type);
  for (
    let s: Scalar | undefined = inner?.kind === "Scalar" ? inner : undefined;
    s;
    s = s.baseScalar
  )
    if (
      s.name === "DecimalString" &&
      s.namespace &&
      getNamespaceFullName(s.namespace) === "SimplerForms"
    )
      return true;
  return false;
}

/**
 * The kind of a scalar's values in JSON, read through `@encode` on the property or the scalar:
 * `unixTimestamp` gives a number, and `rfc7231` a string that isn't RFC 3339.
 */
export function valueKind(
  program: Program,
  scalar: Scalar,
  property?: ModelProperty,
): ValueKind | undefined {
  if (isDecimalString(scalar)) return "decimal";
  let standard: Scalar | undefined = scalar;
  while (standard && !isStandard(standard)) standard = standard.baseScalar;
  const kind = standard && STANDARD[standard.name];
  const encode =
    (property && getEncode(program, property)) ?? getEncode(program, scalar);
  if (!kind || !encode) return kind;
  const encoded = valueKind(program, encode.type);
  if (encoded === "number") return "number";
  if (kind === "number") return "decimal";
  return encode.encoding === "rfc3339" ? kind : "string";
}

const isStandard = (scalar: Scalar) =>
  !!scalar.namespace && getNamespaceFullName(scalar.namespace) === "TypeSpec";

const isNull = (type: Type) =>
  type.kind === "Intrinsic" && type.name === "null";

/** A type without `| null`: `Applicant` for `Applicant | null`. */
export function withoutNull(type: Type): Type {
  if (type.kind !== "Union") return type;
  const variants = [...type.variants.values()]
    .map((v) => v.type)
    .filter((t) => !isNull(t));
  return variants.length === 1 ? variants[0] : type;
}

/** Whether an expression is the literal `null`, `""`, or `[]`. */
const isBlank = (e: Expression): boolean =>
  e.kind === "list"
    ? e.items.length === 0
    : e.kind === "literal" &&
      (e.value === null ||
        e.value === "" ||
        (Array.isArray(e.value) && e.value.length === 0));
