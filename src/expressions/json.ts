import type { ModelProperty } from "@typespec/compiler";
import type { Expression, FieldExpression } from "./types.js";

/** Options for `expressionJson`. */
export interface ExpressionJsonOptions {
  /** The name each property in a field path is written under. Defaults to its TypeSpec name. */
  name?: (property: ModelProperty) => string;
  /**
   * A path written before each field read outside `Each` and `Filter`, such as `applicant`
   * for fields read relative to the form's `applicant` object.
   */
  prefix?: string;
}

/**
 * The `$`-JSON an expression writes: `{ "$field": "applicant.name" }`, a literal, or one word
 * such as `{ "$compare": { "value": …, "op": "=", "to": … } }`.
 */
export function expressionJson(
  expression: Expression,
  options: ExpressionJsonOptions = {},
): unknown {
  const name = options.name ?? ((p: ModelProperty) => p.name);
  const prefix = options.prefix ? `${options.prefix}.` : "";
  let depth = 0;
  const inItem = (e: Expression) => {
    depth++;
    const out = json(e);
    depth--;
    return out;
  };
  const json = (e: Expression): unknown => {
    switch (e.kind) {
      case "field":
        return {
          $field: `${depth || e.root ? "" : prefix}${fieldPath(e, name)}`,
        };
      case "literal":
        return e.value;
      case "list":
        return e.items.map(json);
      case "each":
        return {
          $each: {
            items: json(e.items),
            ...(e.map ? { map: inItem(e.map) } : {}),
          },
        };
      case "filter":
        return { $filter: { items: json(e.items), where: inItem(e.where) } };
      case "count":
        return { $count: json(e.items) };
      case "compare":
        return {
          $compare: { value: json(e.value), op: e.op, to: json(e.to) },
        };
      case "exists":
        return { $exists: json(e.value) };
      case "and":
      case "or":
        return { [`$${e.kind}`]: e.conditions.map(json) };
      case "not":
        return { $not: json(e.condition) };
      case "when":
        return {
          $when: {
            condition: json(e.condition),
            then: json(e.then),
            ...(e.else ? { else: json(e.else) } : {}),
          },
        };
      case "match":
        return {
          $match: {
            value: json(e.value),
            case: e.cases,
            ...(e.default ? { default: json(e.default) } : {}),
          },
        };
      case "sum":
      case "multiply":
        return { [`$${e.kind}`]: json(e.values) };
      case "subtract":
        return {
          $subtract: { value: json(e.value), minus: e.minus.map(json) },
        };
      case "divide":
        return { $divide: { value: json(e.value), by: json(e.by) } };
      case "round":
        return {
          $round: {
            value: json(e.value),
            ...(e.places ? { places: e.places } : {}),
          },
        };
      case "transform":
        return {
          $transform: {
            name: e.name,
            value: json(e.value),
            ...(e.params ? { params: e.params } : {}),
          },
        };
    }
  };
  return json(expression);
}

/**
 * A field's path as `$field` writes it: `sites[0]` for `Item<…, 0>`, and `sites[:2]` for
 * `Slice<…, 0, 2>`, with a start of 0 left out. A field that reads the form from inside an
 * item starts with `$$ROOT.`.
 */
function fieldPath(
  field: FieldExpression,
  name: (property: ModelProperty) => string,
): string {
  const path = `${field.root ? "$$ROOT." : ""}${field.path.map(name).join(".")}`;
  const select = field.select;
  if (!select) return path;
  if ("index" in select) return `${path}[${select.index}]`;
  return `${path}[${select.start || ""}:${select.stop ?? ""}]`;
}
