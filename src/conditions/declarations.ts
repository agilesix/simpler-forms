import type {
  DecoratorArgument,
  Diagnostic,
  Model,
  ModelProperty,
  Program,
  Type,
  Value,
} from "@typespec/compiler";
import {
  getSourceLocation,
  getTypeName,
  isErrorType,
  serializeValueAsJson,
} from "@typespec/compiler";
import { type Node, SyntaxKind } from "@typespec/compiler/ast";
import { resolveExpression, unwrapWhen } from "../expressions/index.js";
import { withoutNull } from "../expressions/comparison-types.js";
import { isPath, pathSteps } from "../expressions/resolver.js";
import { getDecoratorArguments, entryField } from "../model.js";

/** A condition decorator's name, as diagnostics write it. */
export type ConditionDecorator =
  | "@UI.visible"
  | "@UI.enabled"
  | "@UI.readOnly"
  | "@Validation.required"
  | "@Validation.constraints";

/** One condition decorator's arguments, read from its application. */
export interface ConditionDeclaration {
  /** The decorator, e.g. `@UI.enabled`. */
  decorator: ConditionDecorator;
  /** The field the rule is about, inside the decorated property's type or model. */
  nestedField?: DecoratorArgument;
  /**
   * The condition, read from inside `When<…>`, with the syntax of `When`'s argument. Without
   * one, the rule always applies.
   */
  condition?: DecoratorArgument;
  /** An argument that is neither a field nor in `When<…>`, such as `Is<…>`, to report. */
  unwrapped?: DecoratorArgument;
  /** `@Validation.constraints`'s constraints. */
  patch?: Record<string, unknown>;
  /** A second condition or a second patch, to report. */
  extra?: { argument: DecoratorArgument; kind: "condition" | "patch" };
}

/**
 * Each application of `decorator` on `owner`, bottom to top as TypeSpec lists them, with its
 * arguments sorted: an argument in `When<…>` is the condition, and a field or a `Path<[…]>` is
 * the nested field.
 */
export function conditionDeclarations(
  program: Program,
  owner: Model | ModelProperty,
  decorator: ConditionDecorator,
): ConditionDeclaration[] {
  return getDecoratorArguments(owner, `SimplerForms.${decorator.slice(1)}`).map(
    (args) => split(program, decorator, args),
  );
}

function split(
  program: Program,
  decorator: ConditionDecorator,
  args: DecoratorArgument[],
): ConditionDeclaration {
  const declaration: ConditionDeclaration = { decorator };
  for (const arg of args) {
    // TypeSpec has already reported an argument that failed to resolve.
    if (isErrorType(arg.value)) continue;
    const condition = unwrapWhen(program, arg);
    if (condition) {
      if (declaration.condition)
        declaration.extra ??= { argument: arg, kind: "condition" };
      else declaration.condition = condition;
    } else if (decorator === "@Validation.constraints" && isValue(arg.value)) {
      if (declaration.patch)
        declaration.extra ??= { argument: arg, kind: "patch" };
      else declaration.patch = jsonOf(program, arg.value as Value);
    } else if (isField(arg) && !declaration.nestedField)
      declaration.nestedField = arg;
    else declaration.unwrapped ??= arg;
  }
  return declaration;
}

/** The source text of a decorator argument, such as `F.flag`, or its type's name without one. */
export function argumentText(argument: DecoratorArgument): string {
  const node = argument.node;
  if (node) {
    const { file, pos, end } = getSourceLocation(node);
    return file.text.slice(pos, end);
  }
  const value = argument.value;
  return value.entityKind === "Type" ? getTypeName(value) : "the argument";
}

/**
 * The decorator application `argument` belongs to, as written, with `argument` moved to the end
 * in `When<…>`: `@UI.visible(When<F.flag>)` for `F.flag`, and
 * `@Validation.constraints(#{ minLength: 9 }, When<F.flag>)` for `F.flag` before a patch.
 * Without syntax, the decorator with only that argument.
 */
export function wrapInWhen(
  decorator: ConditionDecorator,
  argument: DecoratorArgument,
): string {
  const text = argumentText(argument);
  const application = argument.node?.parent;
  if (
    application?.kind !== SyntaxKind.DecoratorExpression &&
    application?.kind !== SyntaxKind.AugmentDecoratorStatement
  )
    return `${decorator}(When<${text}>)`;
  const { file } = getSourceLocation(application);
  const source = (node: Node) => {
    const { pos, end } = getSourceLocation(node);
    return file.text.slice(pos, end);
  };
  const augment = application.kind === SyntaxKind.AugmentDecoratorStatement;
  const args = [
    ...(augment ? [application.targetType] : []),
    ...application.arguments.filter((node) => node !== argument.node),
  ].map(source);
  return `${augment ? "@@" : "@"}${source(application.target)}(${[...args, `When<${text}>`].join(", ")})`;
}

/**
 * The path of a nested field inside the model `owner` decorates, or inside a property's type.
 * The argument is a field (`Contact.email`) or a `Path<[…]>` to one, from the decorated model,
 * the property's type, or the property (`Path<[Form.contact, Contact.email]>` on `contact`).
 * Returns undefined when the argument isn't one.
 */
export function nestedFieldPath(
  program: Program,
  argument: DecoratorArgument,
  owner: Model | ModelProperty,
): string[] | undefined {
  return resolveNestedField(program, argument, owner).path;
}

/**
 * A nested field's path, as `nestedFieldPath` reads it. Without a path, `diagnostics` contains
 * the errors of a malformed `Path<[…]>` or a `::type` route, such as
 * `expression-path-step-unrelated`, and is empty for a field outside the property's type or
 * the model.
 */
export function resolveNestedField(
  program: Program,
  argument: DecoratorArgument,
  owner: Model | ModelProperty,
): { path?: string[]; diagnostics: Diagnostic[] } {
  if (!isField(argument)) return { diagnostics: [] };
  const inner =
    owner.kind === "Model" ? owner : nestedFieldModel(program, owner);
  let problems: Diagnostic[] = [];
  const names = (model: Model) => {
    const { expression, diagnostics } = resolveExpression(
      program,
      argument,
      model,
    );
    if (
      expression?.kind === "field" &&
      !expression.select &&
      !diagnostics.length
    )
      return expression.path.map((p) => p.name);
    // Keep one input's diagnostics. A malformed path gives the same ones for each input.
    if (!problems.length)
      problems = diagnostics.filter(
        (d) => d.code !== "simpler-forms/expression-field-unresolved",
      );
    return undefined;
  };
  const inside = inner && names(inner);
  if (inside) return { path: inside, diagnostics: [] };
  // A path from the property: `Path<[Form.contact, Contact.email]>` on `contact`.
  const route =
    owner.kind === "ModelProperty" && owner.model && names(owner.model);
  if (route && route.length > 1 && route[0] === owner.name)
    return { path: route.slice(1), diagnostics: [] };
  return { diagnostics: problems };
}

/**
 * The model a property's nested fields are inside: its type, its list's item model, or for a
 * layout entry, the type of the field it places. Ignores `| null`.
 */
export function nestedFieldModel(
  program: Program,
  prop: ModelProperty,
): Model | undefined {
  const type = withoutNull(placedType(program, prop));
  if (type.kind !== "Model") return undefined;
  if (!type.indexer) return type;
  return type.indexer.value.kind === "Model" ? type.indexer.value : undefined;
}

/** A property's type, or for a layout entry, the type of the field it places. */
export function placedType(program: Program, prop: ModelProperty): Type {
  const placed = placedField(
    program,
    entryField(program, prop)?.field ?? prop.type,
  );
  return placed ? placed.type : prop.type;
}

/** The property a layout reference names: the property itself, or a `Path<[…]>`'s last step. */
function placedField(program: Program, ref: Type): ModelProperty | undefined {
  if (ref.kind === "ModelProperty") return ref;
  if (ref.kind !== "Model" || !isPath(ref)) return undefined;
  const result = pathSteps(program, ref, undefined);
  return "steps" in result ? result.steps[result.steps.length - 1] : undefined;
}

const isValue = (entity: Type | Value) => entity.entityKind === "Value";

/** Whether an argument is a property or a `Path<[…]>`, as a nested field is. */
const isField = (argument: DecoratorArgument) => {
  const value = argument.value as Type | Value;
  return (
    value.entityKind === "Type" &&
    (value.kind === "ModelProperty" ||
      (value.kind === "Model" && isPath(value)))
  );
};

function jsonOf(program: Program, value: Value): Record<string, unknown> {
  return serializeValueAsJson(program, value, value.type) as Record<
    string,
    unknown
  >;
}

/**
 * The rules each condition decorator declares on a property or model, bottom to top. A rule
 * without a nested field is about the property itself; one without a condition always applies.
 */
export const propVisibleRules = (
  p: Program,
  owner: Model | ModelProperty,
): ConditionDeclaration[] => conditionDeclarations(p, owner, "@UI.visible");
export const propEnabledRules = (
  p: Program,
  owner: Model | ModelProperty,
): ConditionDeclaration[] => conditionDeclarations(p, owner, "@UI.enabled");
/** Includes `@UI.readOnly()` with no arguments, which `propReadOnly` also reports. */
export const propReadOnlyRules = (
  p: Program,
  owner: Model | ModelProperty,
): ConditionDeclaration[] => conditionDeclarations(p, owner, "@UI.readOnly");
export const propRequiredRules = (
  p: Program,
  owner: Model | ModelProperty,
): ConditionDeclaration[] =>
  conditionDeclarations(p, owner, "@Validation.required");
/** Includes `@Validation.constraints(patch)`, which `propValidationConstraints` also reports. */
export const propConstraintsRules = (
  p: Program,
  owner: Model | ModelProperty,
): ConditionDeclaration[] =>
  conditionDeclarations(p, owner, "@Validation.constraints");
