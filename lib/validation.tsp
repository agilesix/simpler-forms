// The JS that implements the `extern dec` declarations below. Imported here rather than
// only from `main.tsp` so that this file type-checks on its own -- an editor opens one
// file, not an entry point, and an unimplemented `extern dec` is an error.
import "../dist/src/index.js";
import "./types.tsp";
import "./expressions.tsp";

using TypeSpec.Reflection;

namespace SimplerForms.Validation;

/**
 * Apply source-specific limits to this use of a reusable question without changing its
 * identity, such as `#{ minLength: 9 }`. With a condition, apply them only while it's true.
 *
 * On a property: `@Validation.constraints(patch, When<condition>?)` for the property itself,
 * or `@Validation.constraints(field, patch, When<condition>?)` for a field inside its type. On
 * a model: `@Validation.constraints(field, patch, When<condition>?)`, where the field is a
 * field of the model or a path from one. Conditions work as they do on `@Validation.required`.
 *
 * @param fieldOrPatch The nested field to constrain, such as `Contact.email`, or the patch,
 *   such as `#{ minLength: 9 }`.
 * @param patchOrCondition The patch, after a nested field, or the condition, in `When<…>`.
 * @param condition The condition, in `When<…>`, such as `When<Answered<Form.kind>>`, after a
 *   nested field and a patch.
 */
extern dec constraints(
  target: Model | ModelProperty,
  fieldOrPatch:
    | ModelProperty
    | Path<ModelProperty[]>
    | (valueof ValidationConstraints),
  patchOrCondition?: unknown | (valueof ValidationConstraints),
  condition?: When
);

/**
 * Declare array values that must be the only selected value when present.
 *
 * This models source-defined choices such as "None" and "Do Not Wish to Provide"
 * without assigning those presentation mechanics a new semantic identity.
 */
extern dec exclusiveValues(target: ModelProperty, ...values: valueof unknown[]);

/** Require a value for at least one of the named sibling properties. */
extern dec atLeastOneOf(target: Model, ...properties: ModelProperty[]);

/**
 * Require the property, or a field inside it, while the condition is true, such as
 * `@Validation.required(When<Is<Form.country, "eq", Country.USA>>)`. A bare boolean field, such
 * as `When<Form.isUS>`, is true while it's `true`.
 *
 * On a property: `@Validation.required(When<condition>)` for the property itself, or
 * `@Validation.required(field, When<condition>?)` for a field inside its type, such as
 * `Contact.email`. On a model: `@Validation.required(field, When<condition>?)`, where the
 * field is a field of the model or a path from one, such as
 * `Path<[Form.contact, Contact.email]>`.
 *
 * A nested field is required only while the object that contains it is present: requiring
 * `Contact.email` on `contact` doesn't require `contact`.
 *
 * @param fieldOrCondition The nested field to require, such as `Contact.email`, or the
 *   condition in `When<…>` when there's no nested field.
 * @param condition The condition, in `When<…>`, such as `When<Answered<Form.kind>>`.
 */
extern dec required(
  target: Model | ModelProperty,
  fieldOrCondition?: unknown,
  condition?: When
);

/** Require this date to be the same as or later than a sibling date. */
extern dec notBefore(target: ModelProperty, source: ModelProperty);
