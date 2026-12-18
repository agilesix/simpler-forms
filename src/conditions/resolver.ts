import { getTypeName } from "@typespec/compiler";
import type {
  DecoratorArgument,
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
import { withoutNull } from "../expressions/comparison-types.js";
import { isPath, pathSteps } from "../expressions/resolver.js";
import {
  argumentText,
  type ConditionDeclaration,
  type ConditionDecorator,
  placedType,
  resolveNestedField,
  wrapInWhen,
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

/** The object a property's type is, or its item model for a list, without `| null`. */
export function innerModel(nullable: Type): Model | undefined {
  const type = withoutNull(nullable);
  if (type.kind !== "Model") return undefined;
  if (!type.indexer) return type;
  return type.indexer.value.kind === "Model" ? type.indexer.value : undefined;
}

export const isListType = (nullable: Type) => {
  const type = withoutNull(nullable);
  return type.kind === "Model" && !!type.indexer;
};

/**
 * Resolve a declaration's condition against `inner`, the decorated property's type or model,
 * and then `outer`, and its nested field against `inner` alone. A bare field in a condition is
 * true while it's `true`.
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
  if (declaration.unwrapped)
    diagnostics.push(
      createDiagnostic({
        code: "condition-not-wrapped",
        target: declaration.unwrapped.node ?? owner,
        format: {
          decorator: declaration.decorator,
          example: wrapInWhen(declaration.decorator, declaration.unwrapped),
        },
      }),
    );
  if (declaration.extra)
    diagnostics.push(
      createDiagnostic({
        code: "condition-argument-extra",
        messageId: declaration.extra.kind,
        target: declaration.extra.argument.node ?? owner,
        format: { decorator: declaration.decorator },
      }),
    );
  if (declaration.decorator === "@Validation.constraints" && !declaration.patch)
    diagnostics.push(
      createDiagnostic({
        code: "condition-patch-missing",
        target: owner,
        format: { name: owner.name || "an anonymous model" },
      }),
    );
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
        notNested(program, declaration, declaration.nestedField, owner, inner),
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

/** What each decorator does to the decorated property, as `condition-field-not-nested` says it. */
const ACTIONS: Record<ConditionDecorator, (name: string) => string> = {
  "@UI.visible": (name) => `show ${name} only`,
  "@UI.enabled": (name) => `enable ${name} only`,
  "@UI.readOnly": (name) => `make ${name} read-only`,
  "@Validation.required": (name) => `require ${name} only`,
  "@Validation.constraints": (name) => `constrain ${name} only`,
};

/**
 * `condition-field-not-nested` for a field that isn't inside the property's type or the model.
 * Without a condition in `When<…>`, and for a boolean field, the message suggests wrapping the
 * field in `When<…>`, since the author likely meant it as the condition.
 */
function notNested(
  program: Program,
  declaration: ConditionDeclaration,
  field: DecoratorArgument,
  owner: Model | ModelProperty,
  inner: Model | undefined,
): Diagnostic {
  const name = owner.name || "an anonymous model";
  const text = argumentText(field);
  const suggestion =
    !declaration.condition && isBooleanField(program, field)
      ? ` To ${ACTIONS[declaration.decorator](name)} when ${text} is true, write ${wrapInWhen(declaration.decorator, field)}.`
      : "";
  return createDiagnostic({
    code: "condition-field-not-nested",
    target: field.node ?? field.value,
    messageId: inner ? "default" : "scalar",
    format: {
      decorator: declaration.decorator,
      name,
      field: text,
      type: inner?.name || "the property's type",
      kind:
        owner.kind === "ModelProperty"
          ? describeKind(placedType(program, owner))
          : "a model",
      suggestion,
    },
  });
}

/** Whether a field argument, or the last step of a `Path<[…]>`, is a boolean. */
function isBooleanField(program: Program, field: DecoratorArgument): boolean {
  const value = field.value as Type;
  const prop =
    value.kind === "ModelProperty"
      ? value
      : value.kind === "Model" && isPath(value)
        ? lastStep(program, value)
        : undefined;
  return !!prop && isBoolean(prop.type);
}

function lastStep(program: Program, path: Model): ModelProperty | undefined {
  const result = pathSteps(program, path, undefined);
  return "steps" in result ? result.steps[result.steps.length - 1] : undefined;
}

const isBoolean = (type: Type): boolean =>
  type.kind === "Union"
    ? [...type.variants.values()].every(
        (v) => isNull(v.type) || isBoolean(v.type),
      ) && [...type.variants.values()].some((v) => !isNull(v.type))
    : (type.kind === "Scalar" && type.name === "boolean") ||
      type.kind === "Boolean";

const isNull = (type: Type) =>
  type.kind === "Intrinsic" && type.name === "null";

/** A type as `condition-field-not-nested` names it: `a string`, `an int32`, or `a list`. */
function describeKind(type: Type): string {
  if (type.kind === "Union") {
    const variants = [...type.variants.values()].filter((v) => !isNull(v.type));
    return variants.length === 1 ? describeKind(variants[0].type) : "a union";
  }
  if (type.kind === "Scalar")
    return `${/^[aeio]/i.test(type.name) ? "an" : "a"} ${type.name}`;
  if (type.kind === "Model" && type.indexer) return "a list";
  if (type.kind === "Enum") return "an enum";
  return `a ${getTypeName(type)}`;
}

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

/** Whether an expression is the literal `true`: a condition that is always true. */
export const always = (expression: Expression) =>
  expression.kind === "literal" && expression.value === true;
