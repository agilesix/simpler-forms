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
extern dec readOnly(target: ModelProperty);

extern dec visibleWhen(
  target: ModelProperty,
  source: ModelProperty | SimplerForms.Path<ModelProperty[]>,
  equals: valueof unknown
);
/**
 * Hide the field until the source is answered with a value other than `equals` -- so while the
 * source equals it, and while the source is still unanswered.
 *
 * The negation of `visibleWhen`, for the reason `disabledWhen` negates `enabledWhen`: a rule
 * stated against the complement of a value -- "Province applies unless Country is the US" --
 * would otherwise have to list every other member of a code list.
 */
extern dec hiddenWhen(
  target: ModelProperty,
  source: ModelProperty | SimplerForms.Path<ModelProperty[]>,
  equals: valueof unknown
);
/**
 * Keep the field visible but enable it only while the predicate holds.
 *
 * With `whileUnanswered`, also enable it while the source is unanswered. Use it for a field
 * that comes before its source, like State before Country, so the field stays in the Tab
 * order until the applicant answers its source.
 */
extern dec enabledWhen(
  target: ModelProperty,
  source: ModelProperty | SimplerForms.Path<ModelProperty[]>,
  equals: valueof unknown,
  options?: valueof SimplerForms.ConditionOptions
);
/**
 * Keep the field visible but disable it while the predicate holds.
 *
 * The negation of `enabledWhen`, for source rules stated against the complement of a value
 * -- "Province is inactive when Country is the US, active otherwise". Enumerating every
 * other member of a code list instead would produce a condition no reviewer could check
 * against the sentence it came from.
 */
extern dec disabledWhen(
  target: ModelProperty,
  source: ModelProperty | SimplerForms.Path<ModelProperty[]>,
  equals: valueof unknown
);
/** Enable the field when the source equals any one of the supplied values. */
extern dec enabledWhenAny(
  target: ModelProperty,
  source: ModelProperty | SimplerForms.Path<ModelProperty[]>,
  ...equals: valueof unknown[]
);
/** Enable the field once a sibling list reaches the declared entry count. */
extern dec enabledWhenCount(
  target: ModelProperty,
  source: ModelProperty,
  minimum: valueof int32
);
/**
 * Enable an overflow field at a list threshold or while that field already has a saved value.
 * This preserves access to an existing upload if the list later falls below the threshold.
 */
extern dec enabledWhenCountOrPresent(
  target: ModelProperty,
  source: ModelProperty,
  minimum: valueof int32
);
extern dec readOnlyWhen(
  target: ModelProperty,
  source: ModelProperty | SimplerForms.Path<ModelProperty[]>,
  equals: valueof unknown
);
