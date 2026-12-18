import type { Expression, FieldExpression } from "./types.js";

/**
 * Every field an expression reads, including fields inside `Each` and `Filter`, which are
 * relative to the list's items unless they're marked `root`.
 */
export function expressionFields(expression: Expression): FieldExpression[] {
  const out: FieldExpression[] = [];
  const visit = (e: Expression | undefined) => {
    if (!e) return;
    if (e.kind === "field") out.push(e);
    children(e).forEach(visit);
  };
  visit(expression);
  return out;
}

/** The expressions directly inside `e`, in the order `$`-JSON writes them. */
function children(e: Expression): (Expression | undefined)[] {
  switch (e.kind) {
    case "field":
    case "literal":
      return [];
    case "list":
      return e.items;
    case "each":
      return [e.items, e.return];
    case "filter":
      return [e.items, e.where];
    case "count":
      return [e.items];
    case "is":
      return [e.left, e.right];
    case "exists":
    case "round":
    case "transform":
      return [e.value];
    case "and":
    case "or":
      return e.conditions;
    case "not":
      return [e.condition];
    case "if":
      return [e.condition, e.then, e.else];
    case "lookup":
      return [e.value, e.in, e.else];
    case "sum":
    case "multiply":
      return [e.values];
    case "subtract":
      return [e.value, ...e.minus];
    case "divide":
      return [e.value, e.by];
  }
}
