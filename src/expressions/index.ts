/**
 * Expressions: the templates in `lib/expressions.tsp`, read from a decorator's argument and
 * written as `$`-JSON.
 *
 * An emitter resolves a decorator's argument against the model its fields are read from with
 * `resolveExpression`, then writes it with `expressionJson`.
 */
export { resolveExpression, unwrapWhen } from "./resolver.js";
export type { ResolveExpressionOptions } from "./resolver.js";
export { expressionJson } from "./json.js";
export type { ExpressionJsonOptions } from "./json.js";
export { expressionFields } from "./fields.js";
export type {
  ComparisonOperator,
  ComparisonType,
  Expression,
  FieldExpression,
  ListExpression,
  LiteralExpression,
  LiteralValue,
} from "./types.js";
