/**
 * Population: values `@Populate.value` writes into a form's answers, each with the stage it
 * runs in and the order it runs in.
 *
 * An emitter reads a form's values with `resolvePopulation`.
 */
export { resolvePopulation } from "./population.js";
export type { Population, ResolvePopulationOptions } from "./population.js";
export {
  populationStages,
  populationSources,
  propPopulated,
  sourceStage,
} from "./registrations.js";
export { numberKind } from "./numbers.js";
export type { NumberKind } from "./numbers.js";
export { propPopulation } from "./value.js";
export type { PopulatedValue } from "./value.js";
export { checkPopulation } from "./checks.js";
