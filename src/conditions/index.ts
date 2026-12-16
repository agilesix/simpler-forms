/**
 * Conditions: the rules `@UI.visible`, `@UI.enabled`, `@UI.readOnly`, `@Validation.required`,
 * and `@Validation.constraints` declare, each with an optional subject and condition.
 *
 * An emitter resolves a declaration with `resolveCondition`, then writes it as a JSON Forms
 * rule condition with `jsonFormsCondition` or a JSON Schema `if` with `schemaCondition`.
 */
export {
  always,
  conditionFields,
  disjuncts,
  innerModel,
  isListType,
  ownCondition,
  pathInInput,
  resolveCondition,
} from "./resolver.js";
export {
  conditionDeclarations,
  propConstraintsRules,
  propEnabledRules,
  propReadOnlyRules,
  propRequiredRules,
  propVisibleRules,
  subjectModel,
  subjectPath,
} from "./declarations.js";
export type {
  ConditionDeclaration,
  ConditionDecorator,
} from "./declarations.js";
export type { PathOf, ResolvedCondition } from "./resolver.js";
export {
  answeredField,
  ConditionProblem,
  jsonFormsCondition,
  requirePath,
  requireSubject,
  schemaCondition,
} from "./schemas.js";
