/**
 * The API a target emitter reads.
 *
 * A consuming application contributes its own decorators, state, validation and emitted
 * files through its own TypeSpec library, listed alongside this one in `tspconfig.yaml`.
 * To do that it has to read the block graph this library builds, which is what the
 * exports below are for.
 *
 * Everything here is public API and semver-governed. Nothing else in `src/` is: the
 * decorator implementations, the emitters and the validators are internal, and a target
 * that reaches past this module is depending on something that can change in a patch.
 */

// --- the block graph ------------------------------------------------------
export {
  /** Every question and form in the program, in declaration order. */
  allBlocks,
  /** Read one model as a block, or undefined if it is neither a question nor a form. */
  readBlock,
  /** The block a property's type resolves to, if that type is itself a block. */
  childBlock,
  /** A block's chain of enclosing blocks, nearest first. */
  blockAncestry,
  type Block,
} from "./model.js";

// --- forms ----------------------------------------------------------------
// Each `@Meta.form` is published as `forms/<id>/`, and a target emitter writing a form's
// artifacts beside the others writes them there.
export {
  /** Every publishable `@Meta.form`, with the layout that presents it, if any. */
  resolveForms,
  type PublishedForm,
} from "./forms.js";
export {
  type FormMeta,
  /** Every `@UI.layout` model, with the model it presents. */
  allLayouts,
} from "./model.js";

// --- conditions -----------------------------------------------------------
// Each condition decorator stores its arguments: an optional subject and an optional
// condition. An emitter resolves them against the decorated property's type and model, then
// writes the condition as a rule or an `if`.
export {
  /** A rule's condition and subject, read from the property's type, then `outer`. */
  resolveCondition,
  /** The JSON Forms rule condition an expression writes. */
  jsonFormsCondition,
  /** The JSON Schema `if` an expression writes. */
  schemaCondition,
  /** Each condition decorator's rules on a property or model, with subject and condition. */
  propVisibleRules,
  propEnabledRules,
  propReadOnlyRules,
  propRequiredRules,
  propConstraintsRules,
  type ConditionDeclaration,
  type ConditionDecorator,
  type ResolvedCondition,
} from "./conditions/index.js";

// --- model-level state ----------------------------------------------------
export {
  modelLabel,
  modelOrder,
  modelAtLeastOneOf,
  /** Own and inherited properties in declaration order, derived declaration winning. */
  modelProperties,
  /** `modelProperties` with `@UI.order` applied. */
  orderedProps,
  typeTags,
  typeResponseRole,
  enumValues,
  scalarType,
  scalarConstraints,
} from "./model.js";

// --- property-level state -------------------------------------------------
export {
  propLabel,
  propHelpText,
  propWidget,
  propEncodedCheckboxGroup,
  propOmit,
  propReadOnly,
  propResponseRole,
  propValidationConstraints,
  propExclusiveValues,
  propNotBefore,
  type ResponseRole,
} from "./model.js";

// --- cardinality ----------------------------------------------------------
// Conditional-requiredness declarations, resolved against the type graph.
export {
  cardinalityAtLeastOnePathWhenPresent,
  cardinalityRequiredPathWhenPositiveDecimalString,
  cardinalityPositiveDecimalStringWhenPathPresent,
} from "./model.js";

// --- formulas -------------------------------------------------------------
// An emitter that calculates answers reads each field's formula here. Sources are resolved
// to the fields they read, so it never has to look models up in the form.
export {
  /** A field's `@Formula`, with each source resolved to the fields it reads. */
  propFormula,
  /** The block a formula on a type works on field by field, if it's a block. */
  formulaBlock,
  /** The fields a formula on a block calculates: all but the block's own formulas. */
  formulaBlockFields,
  type Formula,
  type FormulaName,
  type FormulaSource,
} from "./formula.js";

// --- expressions ----------------------------------------------------------
// An emitter resolves a decorator's argument against the model its fields are read from,
// then writes it as `$`-JSON.
export {
  /** An expression read from a template, with each field's path relative to an input model. */
  resolveExpression,
  /** The `$`-JSON an expression writes, such as `{ "$get": "applicant.name" }`. */
  expressionJson,
  /** Every field an expression reads. */
  expressionFields,
  type Expression,
  type ExpressionJsonOptions,
  type ResolveExpressionOptions,
  type FieldExpression,
  type LiteralExpression,
  type ListExpression,
  type LiteralValue,
  type ComparisonOperator,
  type ComparisonType,
} from "./expressions/index.js";
export type { MappingSelection } from "./model.js";

// --- mapping --------------------------------------------------------------
// A mapping emitter takes the targets it emits as an option, checks them against
// `mappingTargets`, and writes each form's `mappingDocument` once per target.
export {
  /** A form's mapping in one target, as a document shaped like the target. */
  mappingDocument,
  type MappingDocument,
  type MappingDocumentOptions,
  type MappingDocumentResult,
} from "./mapping/index.js";
export {
  /** Every member of every enum declared with `@Mapping.targets`. */
  mappingTargets,
} from "./model.js";

// --- property casing ------------------------------------------------------
// A target emitter writing its own artifacts uses these to name properties as this one does.
export {
  /** The name a property is emitted under, honoring `@encodedName("application/json")`. */
  jsonPropertyName,
  snakeCase,
  type PropertyCasing,
} from "./casing.js";
