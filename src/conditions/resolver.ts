import { getTypeName } from "@typespec/compiler";
import type {
  Diagnostic,
  Model,
  ModelProperty,
  Program,
  Type,
} from "@typespec/compiler";
import {
  type Expression,
  type FieldExpression,
  resolveExpression,
} from "../expressions/index.js";
import { createDiagnostic } from "../lib.js";
import {
  type ConditionDeclaration,
  resolveNestedField,
} from "./declarations.js";

/** A condition resolved for one place: a property and its model, or a layout entry. */
export interface ResolvedCondition {
  /** The condition, or the literal `true` for a rule without one. */
  expression: Expression;
  /** The nested field's path inside `inner`. */
  nestedField?: string[];
  /** True when every field the condition reads is inside `inner`. */
  insideInner: boolean;
}

/** The object a property's type is, or its item model for a list. */
export function innerModel(type: Type): Model | undefined {
  if (type.kind !== "Model") return undefined;
  if (!type.indexer) return type;
  return type.indexer.value.kind === "Model" ? type.indexer.value : undefined;
}

export const isListType = (type: Type) =>
  type.kind === "Model" && !!type.indexer;

/**
 * Resolve a declaration's condition against `inner`, the decorated property's type or model,
 * and then `outer`, and its nested field against `inner` alone. A bare field in a condition holds
 * while it's `true`.
 */
export function resolveCondition(
  program: Program,
  declaration: ConditionDeclaration,
  owner: Model | ModelProperty,
  inner: Model | undefined,
  outer: Model[],
): { condition?: ResolvedCondition; diagnostics: Diagnostic[] } {
  const inputs = [...(inner ? [inner] : []), ...outer];
  const { expression, diagnostics } = declaration.condition
    ? resolveExpression(program, declaration.condition, inputs, {
        condition: `${declaration.decorator}'s condition`,
      })
    : { expression: ALWAYS, diagnostics: [] as Diagnostic[] };
  let nestedField: string[] | undefined;
  if (declaration.nestedField) {
    const resolved = resolveNestedField(
      program,
      declaration.nestedField,
      owner,
    );
    nestedField = resolved.path;
    if (resolved.diagnostics.length) diagnostics.push(...resolved.diagnostics);
    else if (!nestedField)
      diagnostics.push(
        createDiagnostic({
          code: "condition-field-not-nested",
          target: declaration.nestedField.node ?? declaration.nestedField.value,
          messageId: inner ? "default" : "scalar",
          format: {
            decorator: declaration.decorator,
            name: owner.name || "an anonymous model",
            field: describeType(declaration.nestedField.value as Type),
            type: inner?.name || "the property's type",
          },
        }),
      );
  }
  if (!expression || diagnostics.length) return { diagnostics };
  const condition = asCondition(expression);
  return {
    condition: {
      expression: condition,
      ...(nestedField ? { nestedField } : {}),
      insideInner:
        !!inner && fieldsOf(condition).every((field) => field.input === inner),
    },
    diagnostics,
  };
}

const ALWAYS: Expression = { kind: "literal", value: true };

/** Read a bare field where a condition is expected as `Is<field, "eq", true>`. */
function asCondition(expression: Expression): Expression {
  switch (expression.kind) {
    case "field":
      return {
        kind: "is",
        left: expression,
        operator: "eq",
        right: { kind: "literal", value: true },
      };
    case "not":
      return { kind: "not", condition: asCondition(expression.condition) };
    case "and":
    case "or":
      return {
        kind: expression.kind,
        conditions: expression.conditions.map(asCondition),
      };
    default:
      return expression;
  }
}

/** A property's or model's condition, resolved against its type and the model that declares it. */
export function ownCondition(
  program: Program,
  owner: Model | ModelProperty,
  declaration: ConditionDeclaration,
): {
  condition?: ResolvedCondition;
  diagnostics: Diagnostic[];
  inner?: Model;
  /** A field's path from the model that declares `owner`. */
  pathOf: PathOf;
} {
  const property = owner.kind === "ModelProperty" ? owner : undefined;
  const inner = property ? innerModel(property.type) : (owner as Model);
  const outer = property?.model ? [property.model] : [];
  const list = !!property && isListType(property.type);
  const pathOf: PathOf = (field) => {
    const names = field.path.map((p) => p.name);
    if (!property || field.input !== inner) return names;
    return list ? undefined : [property.name, ...names];
  };
  return {
    ...resolveCondition(program, declaration, owner, inner, outer),
    inner,
    pathOf,
  };
}

/** A field's path from the model it was read from. */
export const pathInInput: PathOf = (field) => field.path.map((p) => p.name);

const describeType = (type: Type) =>
  type.kind === "ModelProperty"
    ? `${type.model?.name ? `${type.model.name}.` : ""}${type.name}`
    : type.kind === "Model"
      ? getTypeName(type)
      : type.kind;

/** Every field an expression reads, outside `Each` and `Filter`. */
function fieldsOf(expression: Expression): FieldExpression[] {
  switch (expression.kind) {
    case "field":
      return [expression];
    case "is":
      return [...fieldsOf(expression.left), ...fieldsOf(expression.right)];
    case "exists":
      return fieldsOf(expression.value);
    case "count":
      return fieldsOf(expression.items);
    case "not":
      return fieldsOf(expression.condition);
    case "and":
    case "or":
      return expression.conditions.flatMap(fieldsOf);
    case "list":
      return expression.items.flatMap(fieldsOf);
    default:
      return [];
  }
}

/** The fields a condition reads, by path. */
export const conditionFields = fieldsOf;

/**
 * The conditions an expression's top-level `Or` lists, or the expression itself. Write each
 * one as its own `if`.
 */
export const disjuncts = (expression: Expression): Expression[] =>
  expression.kind === "or" ? expression.conditions : [expression];

/** A field's data path, or undefined when it can't be addressed from the rule's root. */
export type PathOf = (field: FieldExpression) => string[] | undefined;

/** Whether an expression is the literal `true`: a condition that always holds. */
export const always = (expression: Expression) =>
  expression.kind === "literal" && expression.value === true;
