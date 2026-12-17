import type { EnumMember, Model, ModelProperty } from "@typespec/compiler";
import type { MappingSelection } from "../model.js";

/** An expression read from an expression template, typed by its word. */
export type Expression =
  | FieldExpression
  | LiteralExpression
  | ListExpression
  | { kind: "each"; items: Expression; return?: Expression }
  | { kind: "filter"; items: Expression; where: Expression }
  | { kind: "count"; items: Expression }
  | {
      kind: "is";
      left: Expression;
      operator: ComparisonOperator;
      right: Expression;
      as?: ComparisonType;
    }
  | { kind: "exists"; value: Expression }
  | { kind: "and" | "or"; conditions: Expression[] }
  | { kind: "not"; condition: Expression }
  | {
      kind: "if";
      condition: Expression;
      then: Expression;
      else?: Expression;
    }
  | {
      kind: "lookup";
      value: Expression;
      in: Expression;
      else?: Expression;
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
 * `property` last. `select` picks one item or a slice of a list field, from `Item`
 * or `Slice`. `root` is true for a field that reads the form while the expression
 * runs on a list item, inside `Each` or `Filter` or in a value populated once per item.
 * `$get` writes it as `$$INPUT.<path>`.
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

/** The operators `Is` takes. */
export type ComparisonOperator = "eq" | "lt" | "lte" | "gt" | "gte" | "in";

/** The types `Is` can read both sides as, from the `As` enum. */
export type ComparisonType =
  "string" | "numeric" | "decimal" | "date" | "datetime";

/** A literal JSON value in an expression. */
export type LiteralValue =
  | string
  | number
  | boolean
  | null
  | LiteralValue[]
  | { [key: string]: LiteralValue };
