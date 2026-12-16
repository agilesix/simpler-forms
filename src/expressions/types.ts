import type { EnumMember, Model, ModelProperty } from "@typespec/compiler";
import type { MappingSelection } from "../model.js";

/** An expression read from an expression template, typed by its word. */
export type Expression =
  | FieldExpression
  | LiteralExpression
  | ListExpression
  | { kind: "each"; items: Expression; map?: Expression }
  | { kind: "filter"; items: Expression; where: Expression }
  | { kind: "count"; items: Expression }
  | {
      kind: "compare";
      value: Expression;
      op: ComparisonOperator;
      to: Expression;
    }
  | { kind: "exists"; value: Expression }
  | { kind: "and" | "or"; conditions: Expression[] }
  | { kind: "not"; condition: Expression }
  | {
      kind: "when";
      condition: Expression;
      then: Expression;
      else?: Expression;
    }
  | {
      kind: "match";
      value: Expression;
      cases: Record<string, LiteralValue>;
      default?: Expression;
    }
  | { kind: "sum" | "multiply"; values: Expression }
  | { kind: "subtract"; value: Expression; minus: Expression[] }
  | { kind: "divide"; value: Expression; by: Expression }
  | { kind: "round"; value: Expression; places: number }
  | {
      kind: "transform";
      name: string;
      member: EnumMember;
      value: Expression;
      params?: Record<string, LiteralValue>;
    };

/**
 * A field the expression reads: `path` is the properties from `input` down to `property`,
 * `property` last. `select` picks one item or a slice of a list field, from `Mapping.Item`
 * or `Mapping.Slice`. `root` is true for a field inside `Each` or `Filter` that reads the
 * form instead of the item, which `$field` writes as `$$ROOT.<path>`.
 */
export interface FieldExpression {
  kind: "field";
  property: ModelProperty;
  input: Model;
  path: ModelProperty[];
  select?: MappingSelection;
  root?: true;
}

/** A literal: a string, number, boolean, `null`, or an enum member's value. */
export interface LiteralExpression {
  kind: "literal";
  value: LiteralValue;
}

/** A tuple of expressions, written as a JSON array. */
export interface ListExpression {
  kind: "list";
  items: Expression[];
}

/** The operators `Compare` takes. */
export type ComparisonOperator =
  "=" | "!=" | "<" | "<=" | ">" | ">=" | "in" | "contains";

/** A literal JSON value in an expression. */
export type LiteralValue =
  | string
  | number
  | boolean
  | null
  | LiteralValue[]
  | { [key: string]: LiteralValue };
