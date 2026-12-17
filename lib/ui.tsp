// The JS that implements the `extern dec` declarations below. Imported here rather than
// only from `main.tsp` so that this file type-checks on its own -- an editor opens one
// file, not an entry point, and an unimplemented `extern dec` is an error.
import "../dist/src/index.js";
import "./types.tsp";
import "./expressions.tsp";

using TypeSpec.Reflection;

namespace SimplerForms.UI;

/**
 * This model is a presentation of `form`. Its properties are sections, in order.
 *
 * A property inside a section is one of three things. A field reference
 * (`payee: Form.payee;`) places that field as its model lays it out. A nested field's
 * reference names each step, `Path<[Form.payee, Person.name]>`, or uses
 * `Form.payee::type.name`. A model with
 * `@UI.field` places that field with the changes it lists. A model without `@UI.field` is a
 * new group of only what it lists.
 */
extern dec layout(target: Model, form: Model);

/**
 * Lay out one field's contents here. Entries inside are relative to the field's type, or
 * its item type for a list. The field's unlisted children follow in their declared order.
 */
extern dec field(
  target: ModelProperty,
  field: ModelProperty | SimplerForms.Path<ModelProperty[]>
);

/** Place the referenced field's children here instead of as a group of their own. */
extern dec flatten(target: ModelProperty);

extern dec label(
  target: Model | Scalar | Enum | ModelProperty,
  text: valueof string
);
extern dec helpText(target: ModelProperty, text: valueof string);
/**
 * Declare the widgets a program's renderers provide, as `@versioned` declares its versions.
 * The set belongs to the consuming program, not to this library: declare it once, on any
 * namespace, and `@UI.widget` accepts its members. A member's string value, when it has
 * one, is the name emitted; otherwise its name is.
 */
extern dec widgets(target: Namespace, widgets: Enum);

/**
 * Render the property with a widget declared by `@UI.widgets`. On a property whose type is
 * a question with fields of its own, the widget applies to the group those fields lay out as.
 * On a scalar or model, it is the widget every property of that type renders with unless the
 * property names its own; a scalar passes it to the scalars that extend it.
 */
extern dec widget(target: ModelProperty | Scalar | Model, widget: EnumMember);
/** Render source-approved checkbox choices while preserving one encoded wire value. */
extern dec encodedCheckboxGroup(
  target: ModelProperty,
  contract: valueof Record<unknown>
);
extern dec order(target: Model, ...props: ModelProperty[]);
extern dec omit(target: ModelProperty);
/**
 * Make the property, or a field inside it, read-only. Without a condition it's always
 * read-only. With one it's read-only while the condition holds, such as
 * `Is<Form.status, "eq", Status.Final>`.
 *
 * On a property: `@UI.readOnly(condition?)` for the property itself, or
 * `@UI.readOnly(field, condition?)` for a field inside its type, such as `Contact.email`.
 * One argument is the nested field when it's a field inside the property's type, and the condition
 * otherwise. On a model: `@UI.readOnly(field, condition?)`, where the nested field is a field of
 * the model or a path from one, such as `Path<[Form.contact, Contact.email]>`.
 *
 * @param fieldOrCondition The field to make read-only, such as `Contact.email`, or the
 *   condition, such as `Answered<Form.kind>`. One argument is the nested field when it's a field
 *   inside the property's type, and the condition otherwise.
 * @param condition The condition, such as `Answered<Form.kind>`, when the first argument is
 *   the nested field.
 */
extern dec readOnly(
  target: Model | ModelProperty,
  fieldOrCondition?: unknown,
  condition?: unknown
);

/**
 * Show the property, or a field inside it, only while the condition holds, such as
 * `Is<Form.country, "eq", Country.USA>`. A bare boolean field, such as `Form.isUS`, holds
 * while it's `true`. The arguments work as they do on `@UI.readOnly`, except that a
 * condition is required.
 *
 * @param fieldOrCondition The field to show, such as `Contact.email`, or the
 *   condition, such as `Answered<Form.kind>`. One argument is the nested field when it's a field
 *   inside the property's type, and the condition otherwise.
 * @param condition The condition, such as `Answered<Form.kind>`, when the first argument is
 *   the nested field.
 */
extern dec visible(
  target: Model | ModelProperty,
  fieldOrCondition?: unknown,
  condition?: unknown
);

/**
 * Keep the property, or a field inside it, visible, but enable it only while the condition
 * holds. The arguments work as they do on `@UI.visible`.
 *
 * @param fieldOrCondition The field to enable, such as `Contact.email`, or the
 *   condition, such as `Answered<Form.kind>`. One argument is the nested field when it's a field
 *   inside the property's type, and the condition otherwise.
 * @param condition The condition, such as `Answered<Form.kind>`, when the first argument is
 *   the nested field.
 */
extern dec enabled(
  target: Model | ModelProperty,
  fieldOrCondition?: unknown,
  condition?: unknown
);
