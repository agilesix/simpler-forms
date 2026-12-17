import type {
  DecoratorArgument,
  Diagnostic,
  Model,
  ModelProperty,
  Program,
  Type,
  Value,
} from "@typespec/compiler";
import { serializeValueAsJson } from "@typespec/compiler";
import { resolveExpression } from "../expressions/index.js";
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
  /** The condition. Without one, the rule always applies. */
  condition?: DecoratorArgument;
  /** `@Validation.constraints`'s constraints. */
  patch?: Record<string, unknown>;
}

/**
 * Each application of `decorator` on `owner`, bottom to top as TypeSpec lists them, with its
 * arguments sorted into a nested field and a condition. On a property, one argument is the nested field
 * when it's a field inside the property's type, and the condition otherwise. On a model, the
 * first argument is always the nested field.
 */
export function conditionDeclarations(
  program: Program,
  owner: Model | ModelProperty,
  decorator: ConditionDecorator,
): ConditionDeclaration[] {
  return getDecoratorArguments(owner, `SimplerForms.${decorator.slice(1)}`).map(
    (args) => split(program, owner, decorator, args),
  );
}

function split(
  program: Program,
  owner: Model | ModelProperty,
  decorator: ConditionDecorator,
  args: DecoratorArgument[],
): ConditionDeclaration {
  let rest = args;
  let patch: Record<string, unknown> | undefined;
  if (decorator === "@Validation.constraints") {
    const at = args.findIndex((arg) => isValue(arg.value));
    if (at >= 0) {
      patch = jsonOf(program, args[at].value as Value);
      rest = [...args.slice(0, at), ...args.slice(at + 1)];
    }
  }
  const [first, second] = rest;
  const named = (
    nestedField?: DecoratorArgument,
    condition?: DecoratorArgument,
  ) => ({
    decorator,
    ...(nestedField ? { nestedField } : {}),
    ...(condition ? { condition } : {}),
    ...(patch ? { patch } : {}),
  });
  // On a model, one argument that isn't a field is a condition with no nested field, which
  // validation reports.
  if (owner.kind === "Model" && !second && first && !isField(first))
    return named(undefined, first);
  if (second || owner.kind === "Model") return named(first, second);
  if (!first) return named();
  return nestedFieldPath(program, first, owner)
    ? named(first)
    : named(undefined, first);
}

/**
 * The path of a nested field inside the model `owner` decorates, or inside a property's type. A
 * nested field is a field (`Contact.email`) or a `Path<[…]>` to one, from the decorated model, the
 * property's type, or the property (`Path<[Form.contact, Contact.email]>` on `contact`).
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
 * A nested field's path, as `nestedFieldPath` reads it. Without a path, `diagnostics` contains the
 * errors of a malformed `Path<[…]>` or a `::type` route, such as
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
  const names = (model: Model, direct = false) => {
    const { expression, diagnostics } = resolveExpression(
      program,
      argument,
      model,
      { direct },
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
    owner.kind === "ModelProperty" && owner.model && names(owner.model, true);
  if (route && route.length > 1 && route[0] === owner.name)
    return { path: route.slice(1), diagnostics: [] };
  return { diagnostics: problems };
}

/**
 * The model a property's nested fields are inside: its type, its list's item model, or for a
 * layout entry, the type of the field it places.
 */
export function nestedFieldModel(
  program: Program,
  prop: ModelProperty,
): Model | undefined {
  const placed = placedField(
    program,
    entryField(program, prop)?.field ?? prop.type,
  );
  const type = placed ? placed.type : prop.type;
  if (type.kind !== "Model") return undefined;
  if (!type.indexer) return type;
  return type.indexer.value.kind === "Model" ? type.indexer.value : undefined;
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
