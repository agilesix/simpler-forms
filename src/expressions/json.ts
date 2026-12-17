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
  /**
   * A path written after `$$INPUT.` for each field inside `Each` and `Filter` that reads the
   * inputs instead of the item, such as `applicant` when the inputs are the form's `applicant`.
   */
  inputPrefix?: string;
}

/**
 * The `$`-JSON an expression writes: `{ "$get": "applicant.name" }`, a literal, or one word
 * such as `{ "$is": { "left": …, "operator": "eq", "right": … } }`.
 */
export function expressionJson(
  expression: Expression,
  options: ExpressionJsonOptions = {},
): unknown {
  const name = options.name ?? ((p: ModelProperty) => p.name);
  const prefix = options.prefix ? `${options.prefix}.` : "";
  const inputPrefix = options.inputPrefix ? `${options.inputPrefix}.` : "";
  let depth = 0;
  const inItem = (e: Expression) => {
    depth++;
    const out = json(e);
    depth--;
    return out;
  };
  const json = (e: Expression): unknown => {
    switch (e.kind) {
      case "field": {
        const path = e.root
          ? `$$INPUT.${inputPrefix}${fieldPath(e, name)}`
          : `${depth ? "" : prefix}${fieldPath(e, name)}`;
        return e.select && "start" in e.select
          ? slice({ $get: path }, e.select)
          : { $get: path };
      }
      case "literal":
        return e.value;
      case "list":
        return e.items.map(json);
      case "each":
        return {
          $each: {
            items: json(e.items),
            ...(e.return ? { return: inItem(e.return) } : {}),
          },
        };
      case "filter":
        return { $filter: { items: json(e.items), where: inItem(e.where) } };
      case "count":
        return { $count: json(e.items) };
      case "is":
        return {
          $is: {
            left: json(e.left),
            operator: e.operator,
            right: json(e.right),
            ...(e.as ? { as: e.as } : {}),
          },
        };
      case "exists":
        return { $exists: json(e.value) };
      case "and":
      case "or":
        return { [`$${e.kind}`]: e.conditions.map(json) };
      case "not":
        return { $not: json(e.condition) };
      case "if":
        return {
          $if: {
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

/** A field's path as `$get` writes it: `sites[0]` for `Item<…, 0>`. */
function fieldPath(
  field: FieldExpression,
  name: (property: ModelProperty) => string,
): string {
  const path = field.path.map(name).join(".");
  const select = field.select;
  return select && "index" in select ? `${path}[${select.index}]` : path;
}

/**
 * `Slice<…, start, stop>` as `$filter`: the items whose `$$INDEX` is at least `start` and, with
 * `stop`, less than it.
 */
function slice(
  items: unknown,
  { start, stop }: { start: number; stop?: number },
): unknown {
  const bound = (operator: string, right: number) => ({
    $is: { left: { $get: "$$INDEX" }, operator, right },
  });
  const lower = bound("gte", start);
  return {
    $filter: {
      items,
      where: stop === undefined ? lower : { $and: [lower, bound("lt", stop)] },
    },
  };
}
