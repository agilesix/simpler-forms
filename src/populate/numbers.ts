import {
  type Model,
  type Program,
  type Scalar,
  type Type,
} from "@typespec/compiler";
import {
  isDecimalString,
  withoutNull,
} from "../expressions/comparison-types.js";
import { type Expression, type LiteralValue } from "../expressions/index.js";
import { isList } from "../layout.js";

/**
 * How a number is written into a field of this type: `money` for a scalar that extends
 * `DecimalString`, `integer` for a whole-number scalar, `number` for any other numeric
 * scalar. Undefined for a type that isn't a number.
 */
export type NumberKind = "money" | "integer" | "number";

/** The `NumberKind` of a field's type, without `| null`, or undefined when it isn't a number. */
export function numberKind(p: Program, type: Type): NumberKind | undefined {
  if (isDecimalString(type)) return "money";
  const inner = withoutNull(type);
  const chain: Scalar[] = [];
  for (
    let s: Scalar | undefined = inner.kind === "Scalar" ? inner : undefined;
    s;
    s = s.baseScalar
  )
    chain.push(s);
  if (chain.some((s) => p.checker.isStdType(s, "integer"))) return "integer";
  if (chain.some((s) => p.checker.isStdType(s, "numeric"))) return "number";
  return undefined;
}

/**
 * What an expression produces, for the checks on its result field. `rounded` is a number
 * rounded to at most two places, so it can go into money. `empty` is `null`, which fits any
 * field. `other` isn't a number, and `unknown` can't be told from the types, such as a
 * `Transform`.
 */
type ValueKind = NumberKind | "rounded" | "empty" | "other" | "unknown";

const NUMERIC: ValueKind[] = ["money", "integer", "number", "rounded"];

export function valueKind(p: Program, e: Expression): ValueKind {
  const kinds = (es: Expression[]) => es.map((x) => valueKind(p, x));
  switch (e.kind) {
    case "field": {
      const type = e.property.type;
      if (!isList(type)) return fieldKind(p, type);
      // One item of a list, from `Item`, is a value; the list itself isn't.
      return e.select && "index" in e.select
        ? fieldKind(p, (type as Model).indexer!.value)
        : "other";
    }
    case "literal":
      return literalKind(e.value);
    case "count":
      return "integer";
    case "sum":
      return additive(itemKinds(p, e.values));
    case "subtract":
      return additive(kinds([e.value, ...e.minus]));
    case "multiply": {
      const all = itemKinds(p, e.values);
      if (all.includes("unknown")) return "unknown";
      if (!all.every((k) => NUMERIC.includes(k))) return "other";
      const money = all.filter((k) => k === "money").length;
      if (money === 1) return "money";
      if (money > 1) return "number";
      return all.every((k) => k === "integer") ? "integer" : "number";
    }
    case "divide": {
      const [value, by] = kinds([e.value, e.by]);
      if (value === "unknown" || by === "unknown") return "unknown";
      if (!NUMERIC.includes(value) || !NUMERIC.includes(by)) return "other";
      return value === "money" && by !== "money" ? "money" : "number";
    }
    case "round": {
      const kind = valueKind(p, e.value);
      if (kind === "money") return e.places <= 0 ? "integer" : kind;
      if (kind === "integer") return e.places > 0 ? "rounded" : kind;
      if (kind !== "number" && kind !== "rounded") return kind;
      if (e.places <= 0) return "integer";
      return e.places <= 2 ? "rounded" : "number";
    }
    case "if":
      return join(kinds(e.else ? [e.then, e.else] : [e.then]));
    case "lookup": {
      const table = e.in.kind === "literal" ? e.in.value : undefined;
      if (!table || typeof table !== "object" || Array.isArray(table))
        return "unknown";
      return join([
        ...Object.values(table).map(literalKind),
        ...(e.else ? [valueKind(p, e.else)] : []),
      ]);
    }
    case "transform":
      return "unknown";
    default:
      return "other";
  }
}

/**
 * The kind of a field's value. A field whose type lists its values, such as an enum of
 * amounts, has the kind those values share.
 */
function fieldKind(p: Program, type: Type): ValueKind {
  const kind = numberKind(p, type);
  if (kind) return kind;
  const inner = withoutNull(type);
  const values = choices(inner);
  if (values) return join(values.map(literalKind));
  return inner.kind === "Union" ? "unknown" : "other";
}

/** The values a type lists: an enum's members, a literal, or a union of those. */
function choices(type: Type): LiteralValue[] | undefined {
  switch (type.kind) {
    case "Enum":
      return [...type.members.values()].map((m) => m.value ?? m.name);
    case "EnumMember":
      return [type.value ?? type.name];
    case "String":
    case "Number":
    case "Boolean":
      return [type.value];
    case "Union": {
      const all = [...type.variants.values()].map((v) => choices(v.type));
      return all.every(Boolean) ? (all.flat() as LiteralValue[]) : undefined;
    }
    default:
      return undefined;
  }
}

/**
 * Whether an expression gives a list or a single value: `unknown` when the types can't tell,
 * such as a `Transform`, or an `If` whose branches differ.
 */
export function valueShape(e: Expression): "list" | "single" | "unknown" {
  switch (e.kind) {
    case "field":
      return isList(withoutNull(e.property.type)) &&
        !(e.select && "index" in e.select)
        ? "list"
        : "single";
    case "each":
    case "filter":
    case "list":
      return "list";
    case "literal":
      return Array.isArray(e.value) ? "list" : "single";
    case "if": {
      const then = valueShape(e.then);
      return !e.else || valueShape(e.else) === then ? then : "unknown";
    }
    case "lookup":
    case "transform":
      return "unknown";
    default:
      return "single";
  }
}

/** What each item of a list value is, for the checks on a list field. */
export const listItemKind = (p: Program, e: Expression): ValueKind =>
  join(itemKinds(p, e));

/** The kinds of the values `Sum` or `Multiply` reads: a tuple's entries, or a list's items. */
function itemKinds(p: Program, values: Expression): ValueKind[] {
  switch (values.kind) {
    case "list":
      return values.items.map((v) => valueKind(p, v));
    case "each":
      return values.return
        ? [valueKind(p, values.return)]
        : itemKinds(p, values.items);
    case "filter":
      return itemKinds(p, values.items);
    case "field": {
      const type = withoutNull(values.property.type);
      if (!isList(type)) return [valueKind(p, values)];
      return [fieldKind(p, (type as Model).indexer!.value)];
    }
    case "if":
      return [
        join([
          ...itemKinds(p, values.then),
          ...(values.else ? itemKinds(p, values.else) : []),
        ]),
      ];
    default:
      return ["unknown"];
  }
}

/** A string with at most two decimal places, such as `"0.00"`, is money. */
const MONEY_LITERAL = /^-?\d+(\.\d{1,2})?$/;

const literalKind = (value: LiteralValue): ValueKind =>
  value === null
    ? "empty"
    : typeof value === "number"
      ? Number.isInteger(value)
        ? "integer"
        : "number"
      : typeof value === "string" && MONEY_LITERAL.test(value)
        ? "money"
        : "other";

/**
 * What adding or subtracting values of these kinds produces. Money with whole numbers or
 * numbers rounded to cents is still money, since the result has at most two places.
 */
function additive(kinds: ValueKind[]): ValueKind {
  const all = kinds.filter((k) => k !== "empty");
  if (all.includes("unknown")) return "unknown";
  if (!all.every((k) => NUMERIC.includes(k))) return "other";
  if (all.includes("number")) return "number";
  if (all.includes("money")) return "money";
  return all.includes("rounded") ? "rounded" : "integer";
}

/** What a choice between values of these kinds produces. `null` fits with any of them. */
function join(kinds: ValueKind[]): ValueKind {
  const all = kinds.filter((k) => k !== "empty");
  if (!all.length) return kinds.length ? "empty" : "unknown";
  if (all.includes("unknown")) return "unknown";
  if (all.every((k) => k === all[0])) return all[0];
  if (!all.every((k) => NUMERIC.includes(k))) return "other";
  return all.every((k) => k === "integer" || k === "rounded")
    ? "rounded"
    : "number";
}
