import {
  type DecoratorArgument,
  type Enum,
  type EnumMember,
  type Model,
  type ModelProperty,
  type Program,
} from "@typespec/compiler";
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

/** A field's `@Populate.value` expression. A second one is an error, and is left out. */
export const declaredValue = (
  _p: Program,
  prop: ModelProperty,
): DecoratorArgument | undefined =>
  getDecoratorArguments(prop, "SimplerForms.Populate.value")[0]?.[0];

/** A field's `@Populate.value` condition: the `When<…>` argument, if it has one. */
export const declaredCondition = (
  _p: Program,
  prop: ModelProperty,
): DecoratorArgument | undefined =>
  getDecoratorArguments(prop, "SimplerForms.Populate.value")[0]?.[1];

/** Whether a property has a `@Populate.value`. */
export const propPopulated = (p: Program, prop: ModelProperty): boolean =>
  declaredValue(p, prop) !== undefined;
