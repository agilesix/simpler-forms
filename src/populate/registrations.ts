import {
  type DecoratorArgument,
  type Enum,
  type EnumMember,
  type Model,
  type ModelProperty,
  type Program,
} from "@typespec/compiler";
import { isWhen } from "../expressions/resolver.js";
import { stateKeys } from "../lib.js";
import { getDecoratorArguments } from "../model.js";

/** The enum declared with `@Populate.stages`: the program's stages, in the order they run. */
export const populationStages = (p: Program): Enum | undefined =>
  [...p.stateMap(stateKeys.populateStages).values()][0] as Enum | undefined;

/** The model declared with `@Populate.sources`: every source outside the form. */
export const populationSources = (p: Program): Model | undefined =>
  [...p.stateMap(stateKeys.populateSources).values()][0] as Model | undefined;

/** A source property's `@Populate.stage`. */
export const sourceStage = (
  p: Program,
  source: ModelProperty,
): EnumMember | undefined =>
  p.stateMap(stateKeys.populateStage).get(source) as EnumMember | undefined;

/** The arguments of one `@Populate.value`. */
export interface ValueDeclaration {
  /** The field inside the property to write, such as `Profile.name`. Undefined for the property itself. */
  field?: DecoratorArgument;
  /** The expression. */
  value: DecoratorArgument;
  /** The `When<…>` argument. */
  condition?: DecoratorArgument;
}

/**
 * Each `@Populate.value` on a property. When the second argument isn't a `When<…>`, the first
 * is the nested field: `@Populate.value(Profile.name, Path<[…]>)`.
 */
export function valueDeclarations(prop: ModelProperty): ValueDeclaration[] {
  // Sort in the order they're written. TypeSpec applies decorators from the last one up.
  const written = (args: DecoratorArgument[]) => args[0]?.node?.pos ?? 0;
  return getDecoratorArguments(prop, "SimplerForms.Populate.value")
    .sort((a, b) => written(a) - written(b))
    .map(([first, second, third]): ValueDeclaration =>
      third || (second && !isWhen(second.value))
        ? {
            field: first,
            value: second,
            ...(third ? { condition: third } : {}),
          }
        : { value: first, ...(second ? { condition: second } : {}) },
    );
}

/** A field's own `@Populate.value`, without a nested field. A second one is an error, and is left out. */
const ownDeclaration = (prop: ModelProperty) =>
  valueDeclarations(prop).find((declaration) => !declaration.field);

/** A field's own `@Populate.value` expression. */
export const declaredValue = (
  _p: Program,
  prop: ModelProperty,
): DecoratorArgument | undefined => ownDeclaration(prop)?.value;

/** A field's own `@Populate.value` condition: the `When<…>` argument, if it has one. */
export const declaredCondition = (
  _p: Program,
  prop: ModelProperty,
): DecoratorArgument | undefined => ownDeclaration(prop)?.condition;

/** The `@Populate.value`s on a property that name a nested field. */
export const nestedDeclarations = (prop: ModelProperty): ValueDeclaration[] =>
  valueDeclarations(prop).filter((declaration) => declaration.field);

/** Whether a property has a `@Populate.value`. */
export const propPopulated = (p: Program, prop: ModelProperty): boolean =>
  declaredValue(p, prop) !== undefined;
