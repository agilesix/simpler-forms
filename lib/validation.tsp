// The JS that implements the `extern dec` declarations below. Imported here rather than
// only from `main.tsp` so that this file type-checks on its own -- an editor opens one
// file, not an entry point, and an unimplemented `extern dec` is an error.
import "../dist/src/index.js";
import "./types.tsp";

using TypeSpec.Reflection;

namespace SimplerForms.Validation;

/**
 * Apply source-specific limits to this use of a reusable question without changing its
 * identity, such as `#{ minLength: 9 }`. With a condition, apply them only while it holds.
 *
 * On a property: `@Validation.constraints(patch, condition?)` for the property itself, or
 * `@Validation.constraints(field, patch, condition?)` for a field inside its type. On a
 * model: `@Validation.constraints(field, patch, condition?)`, where the nested field is a field
 * of the model or a path from one. Conditions work as they do on `@Validation.required`.
 *
 * @param fieldOrPatch The field to limit, such as `Contact.email`, or the patch, such as
 *   `#{ minLength: 9 }`.
 * @param patchOrCondition The patch, when the first argument is the nested field, or the
 *   condition, such as `Answered<Form.kind>`.
 * @param condition The condition, such as `Answered<Form.kind>`, when the first two arguments
 *   are the nested field and the patch.
 */
extern dec constraints(
  target: Model | ModelProperty,
  fieldOrPatch:
    | ModelProperty
    | Path<ModelProperty[]>
    | (valueof ValidationConstraints),
  patchOrCondition?: unknown | (valueof ValidationConstraints),
  condition?: unknown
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
 * Require the property, or a field inside it, while the condition holds, such as
 * `Is<Form.country, "eq", Country.USA>`. A bare boolean field, such as `Form.isUS`, holds
 * while it's `true`.
 *
 * On a property: `@Validation.required(condition)` for the property itself, or
 * `@Validation.required(field, condition?)` for a field inside its type, such as
 * `Contact.email`. One argument is the nested field when it's a field inside the property's type,
 * and the condition otherwise. On a model: `@Validation.required(field, condition?)`, where
 * the nested field is a field of the model or a path from one, such as
 * `Path<[Form.contact, Contact.email]>`.
 *
 * A nested field is required only while the object that contains it is present: requiring
 * `Contact.email` on `contact` doesn't require `contact`.
 *
 * @param fieldOrCondition The field to require, such as `Contact.email`, or the
 *   condition, such as `Answered<Form.kind>`. One argument is the nested field when it's a field
 *   inside the property's type, and the condition otherwise.
 * @param condition The condition, such as `Answered<Form.kind>`, when the first argument is
 *   the nested field.
 */
extern dec required(
  target: Model | ModelProperty,
  fieldOrCondition?: unknown,
  condition?: unknown
);

/** Require this date to be the same as or later than a sibling date. */
extern dec notBefore(target: ModelProperty, source: ModelProperty);
