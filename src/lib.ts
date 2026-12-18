import {
  createTypeSpecLibrary,
  paramMessage,
  type JSONSchemaType,
} from "@typespec/compiler";
import type { FormSpecOptions } from "./emitter.js";

const EmitterOptionsSchema: JSONSchemaType<FormSpecOptions> = {
  type: "object",
  additionalProperties: false,
  properties: {
    "base-uri": { type: "string", nullable: true },
    "property-casing": {
      type: "string",
      enum: ["preserve", "snake"],
      nullable: true,
      default: "preserve",
    },
  },
  required: [],
};

/**
 * Named diagnostics for everything that makes an artifact wrong, and state keys for
 * everything the decorators record.
 *
 * The split between these and the linter rules in `linter.ts` is forced rather than
 * chosen: a TypeSpec linter rule may only be a warning. So a check whose failure means the
 * emitted artifact is broken is reported from `$onValidate` as an error, and the linter
 * carries the checks that describe a specification worth tidying.
 */
export const $lib = createTypeSpecLibrary({
  name: "simpler-forms",
  // Pins the diagnostic short name, so moving the package into an npm scope later
  // leaves every `#suppress "simpler-forms/<rule>"` in a specification working.
  alias: "simpler-forms",
  diagnostics: {
    "form-scoped-question-id": {
      severity: "error",
      messages: {
        default: paramMessage`Question id "${"id"}" names a form. Questions are named for what they mean; present a question differently in one form with that form's @UI.layout.`,
      },
    },
    "layout-not-form": {
      severity: "error",
      messages: {
        default: paramMessage`${"name"} presents ${"presented"}, which has no @Meta.form. A layout presents a form.`,
      },
    },
    "layout-duplicate": {
      severity: "error",
      messages: {
        default: paramMessage`${"form"} is presented by both ${"first"} and ${"second"}. A form has one layout; remove one of them.`,
      },
    },
    "layout-ref-root": {
      severity: "error",
      messages: {
        default: paramMessage`${"ref"} starts from ${"root"}, but entries here lay out ${"here"}. Start it from ${"start"}, or from ${"presented"} for a path from the form.`,
        list: paramMessage`${"ref"} is outside the list ${"list"}, whose entries are laid out here. Place it outside that list's @UI.field.`,
      },
    },
    "layout-entry-invalid": {
      severity: "error",
      messages: {
        default: paramMessage`Layout entry ${"name"} is neither a field reference nor a model of entries. Give it a field as its type, e.g. \`${"name"}: Form.${"name"}\`, or a model of entries.`,
      },
    },
    "layout-unplaced": {
      severity: "error",
      messages: {
        default: paramMessage`${"presented"}.${"field"} is not placed in any section of ${"layout"}. Place it, or @UI.omit it.`,
        partial: paramMessage`Only ${"parts"} of ${"presented"}.${"field"} is placed in ${"layout"}. Place the field itself, or lay out the rest of it with @UI.field.`,
      },
    },
    "layout-placed-twice": {
      severity: "error",
      messages: {
        default: paramMessage`${"path"} is placed twice in ${"layout"}.`,
      },
    },
    "layout-section-not-group": {
      severity: "error",
      messages: {
        default: paramMessage`Top-level entries of ${"layout"} are sections. Give ${"name"} a model of entries, with @UI.field to lay out one field's contents.`,
      },
    },
    "layout-validation": {
      severity: "error",
      messages: {
        default: paramMessage`@Validation.${"decorator"} on layout entry ${"name"} would make validity depend on the presentation. Declare it on ${"presented"}, which every layout of it shares.`,
      },
    },
    "layout-condition-self": {
      severity: "error",
      messages: {
        default: paramMessage`${"name"}'s condition reads ${"source"}, which is inside the field it controls.`,
      },
    },
    "layout-duplicate-label": {
      severity: "warning",
      messages: {
        default: paramMessage`Two entries in ${"where"} render as "${"label"}" (${"first"} and ${"second"}).`,
      },
    },
    "layout-entry-name": {
      severity: "warning",
      messages: {
        default: paramMessage`${"name"} places ${"path"}. Name it for the field (${"field"}) or for a step on its path.`,
      },
    },
    "layout-flatten-leaf": {
      severity: "warning",
      messages: {
        default: paramMessage`${"name"} has no fields of its own to flatten.`,
      },
    },
    "layout-condition-hides-required": {
      severity: "warning",
      messages: {
        always: paramMessage`${"name"} is always required, but "${"condition"}" can hide or disable it.`,
        narrower: paramMessage`${"name"} is required when ${"required"}, but this layout makes it usable only when ${"condition"}.`,
        inverted: paramMessage`${"name"} is required when ${"condition"}, which is exactly when this layout hides or disables it.`,
        default: paramMessage`${"name"} can be hidden while it is required.`,
      },
    },
    "layout-condition-source-omitted": {
      severity: "warning",
      messages: {
        default: paramMessage`${"name"} waits on ${"source"}, which this layout omits, so an applicant can never answer it.`,
      },
    },
    "layout-read-only-without-condition": {
      severity: "error",
      messages: {
        default: paramMessage`${"name"} uses @UI.readOnly without a condition in a layout. Put it on the form's field, or give it a condition in When<…>.`,
      },
    },
    "layout-condition-replaces": {
      severity: "warning",
      messages: {
        default: paramMessage`${"name"}'s condition replaces the one ${"field"} declares itself. Restate that condition here if both should apply.`,
      },
    },
    "duplicate-block-id": {
      severity: "error",
      messages: {
        default: paramMessage`Block id "${"id"}" is claimed by both ${"first"} and ${"second"}. Two blocks would collide on one output path; a form-local extension should use \`extends\`, which carries no identity.`,
      },
    },
    "condition-value-not-in-enum": {
      severity: "error",
      messages: {
        default: paramMessage`"${"value"}" is not a member of ${"enumName"}, so this condition is constant -- never holding, or always holding if it is negated. Members: ${"members"}.`,
      },
    },
    "mapping-target-undeclared": {
      severity: "error",
      messages: {
        default: paramMessage`${"name"} is a root of mapping ${"mapping"} from ${"enumName"}, which no namespace declares with @Mapping.targets, so no emitter is known to produce it. Declare the program's mappings once, e.g. @Mapping.targets(${"enumName"}).`,
      },
    },
    "mapping-from-unresolved": {
      severity: "error",
      messages: {
        default: paramMessage`In mapping ${"mapping"}, ${"target"} is filled from ${"source"}, which is not a field of ${"context"}, the field its parent is filled from.`,
      },
    },
    "mapping-from-if-without-else": {
      severity: "error",
      messages: {
        default: paramMessage`${"target"} is filled from an If<> with no else. Pass the condition as @Mapping.from's second argument instead, which leaves the property out while the condition fails.`,
      },
    },
    "mapping-from-cardinality-mismatch": {
      severity: "error",
      messages: {
        default: paramMessage`In mapping ${"mapping"}, ${"target"} is ${"targetShape"} but ${"source"}, which fills it, is ${"sourceShape"}.`,
      },
    },
    "mapping-from-object-mismatch": {
      severity: "error",
      messages: {
        default: paramMessage`In mapping ${"mapping"}, ${"target"} is ${"targetShape"} but ${"source"}, which fills it, is ${"sourceShape"}.`,
      },
    },
    "mapping-else-shape-mismatch": {
      severity: "error",
      messages: {
        default: paramMessage`In mapping ${"mapping"}, ${"target"} is filled from ${"source"} or, when its condition fails, ${"otherwise"}, which is a different kind of field. Name an object where the other is an object, and a list where the other is a list.`,
      },
    },
    "mapping-from-object-value": {
      severity: "error",
      messages: {
        default: paramMessage`In mapping ${"mapping"}, ${"target"} is an object, so it can't be filled from a ${"template"}. Fill it from a field, and apply the ${"template"} to its properties.`,
      },
    },
    "mapping-root-duplicate": {
      severity: "error",
      messages: {
        default: paramMessage`${"name"} is a root of ${"form"}'s mapping ${"mapping"}, but ${"other"} already is. Keep one @Mapping.for(${"mapping"}, ${"form"}).`,
      },
    },
    "mapping-from-wrapper": {
      severity: "warning",
      messages: {
        default: paramMessage`In mapping ${"mapping"}, ${"target"} has no field of its own: it wraps fields of ${"context"}. Rules keyed by the response's properties cannot write an element with no property behind it, so its contents are left out.`,
      },
    },
    "tag-not-declared": {
      severity: "error",
      messages: {
        default: paramMessage`${"name"} is tagged ${"tag"} from ${"enumName"}, which no namespace declares with @Meta.tags. Declare the program's tags once, e.g. @Meta.tags(${"enumName"}).`,
      },
    },
    "entity-not-declared": {
      severity: "error",
      messages: {
        default: paramMessage`${"name"} is asked about entity ${"entity"} from ${"enumName"}, which no namespace declares with @Meta.entities. Declare the program's entities once, e.g. @Meta.entities(${"enumName"}).`,
      },
    },
    "widget-not-declared": {
      severity: "error",
      messages: {
        default: paramMessage`${"name"} uses widget ${"widget"} from ${"enumName"}, which no namespace declares with @UI.widgets, so no renderer is known to provide it. Declare the program's widgets once, e.g. @UI.widgets(${"enumName"}).`,
      },
    },
    "condition-stacked": {
      severity: "error",
      messages: {
        default: paramMessage`${"decorator"} is applied to ${"name"} more than once for the same nested field. Combine the conditions in one expression with And<[…]> or Or<[…]>.`,
        model: paramMessage`${"decorator"} on ${"name"} names a field that ${"decorator"} on its model also names. Combine the conditions in one expression with And<[…]> or Or<[…]>.`,
      },
    },
    "condition-field-not-nested": {
      severity: "error",
      messages: {
        default: paramMessage`${"decorator"} on ${"name"} names ${"field"}, which isn't a field in ${"type"}.${"suggestion"}`,
        scalar: paramMessage`${"decorator"} on ${"name"} names ${"field"}, but ${"name"} is ${"kind"} with no nested fields.${"suggestion"}`,
        missing: paramMessage`${"decorator"} on model ${"name"} needs a nested field: the field of ${"name"} it applies to.`,
        section: paramMessage`${"decorator"} on ${"name"} names a nested field, but ${"name"} is a section with no nested fields.`,
      },
    },
    "condition-argument-extra": {
      severity: "error",
      messages: {
        condition: paramMessage`${"decorator"} takes one condition. Combine the conditions in one When<> with And<[…]> or Or<[…]>.`,
        patch: paramMessage`${"decorator"} takes one patch. Combine the constraints in one object, such as #{ minLength: 3, maxLength: 5 }.`,
      },
    },
    "condition-patch-missing": {
      severity: "error",
      messages: {
        default: paramMessage`@Validation.constraints on ${"name"} has no constraints. Add a patch after the nested field, such as #{ minLength: 9 }.`,
      },
    },
    "condition-self": {
      severity: "error",
      messages: {
        default: paramMessage`${"decorator"}'s condition on ${"name"} reads ${"source"}, which is inside the field it controls, so an applicant can't change it. Read a field outside ${"name"} instead.`,
      },
    },
    "condition-not-wrapped": {
      severity: "error",
      messages: {
        default: paramMessage`Wrap ${"decorator"}'s condition in When<>, as in ${"example"}.`,
      },
    },
    "condition-unsupported": {
      severity: "error",
      messages: {
        default: paramMessage`${"decorator"} on ${"name"} can't be written as ${"artifact"}: ${"reason"}.`,
      },
    },
    "cardinality-model-not-emitted": {
      severity: "error",
      messages: {
        default: paramMessage`Cardinality annotations on model ${"model"} would not be emitted. Put them on a semantic block or on the property where that block is composed.`,
      },
    },
    "block-not-emitted": {
      severity: "error",
      messages: {
        default: paramMessage`${"name"} produced no schema under id "${"id"}", so none of its artifacts were written. The ids that were produced are: ${"available"}.`,
      },
    },
    "entity-id-mismatch": {
      severity: "error",
      messages: {
        default: paramMessage`${"name"} declares entity "${"entity"}" but its id is "${"id"}". The first segment of the id is the entity, so these must agree.`,
      },
    },
    "at-least-one-invalid": {
      severity: "error",
      messages: {
        default: paramMessage`@Validation.atLeastOneOf on ${"model"} must name at least two distinct properties owned by that model; received ${"properties"}.`,
      },
    },
    "encoded-checkbox-contract-invalid": {
      severity: "error",
      messages: {
        default: paramMessage`Encoded checkbox contract on ${"name"} is invalid: ${"reason"}.`,
      },
    },
    "expression-invalid": {
      severity: "error",
      messages: {
        default: paramMessage`${"type"} isn't an expression. Use a field, a literal, a tuple, or an expression template such as Is or Sum.`,
      },
    },
    "expression-field-unresolved": {
      severity: "error",
      messages: {
        default: paramMessage`${"field"} isn't a field of ${"input"}. Name a field below one of its fields with Path, e.g. Path<[Form.applicant, Applicant.name]>.`,
      },
    },
    "expression-type-route": {
      severity: "error",
      messages: {
        default: paramMessage`${"route"} uses ::type, which expressions don't read. Name each property with Path, e.g. Path<[Form.applicant, Applicant.name]>.`,
      },
    },
    "expression-path-invalid": {
      severity: "error",
      messages: {
        default: `Path takes a tuple of one or more properties, e.g. Path<[Form.applicant, Applicant.name]>.`,
      },
    },
    "expression-path-step-unrelated": {
      severity: "error",
      messages: {
        default: paramMessage`${"step"} isn't a property of ${"type"}, the type of ${"previous"}. Each step of a Path is a property of the step before it.`,
      },
    },
    "expression-path-through-list": {
      severity: "error",
      messages: {
        default: paramMessage`Path can't continue past ${"previous"}, which is a list. Read its items with Each, Filter, or Item.`,
      },
    },
    "expression-not-a-list": {
      severity: "error",
      messages: {
        default: paramMessage`${"template"} reads a list, but ${"field"} isn't one.`,
      },
    },
    "expression-in-not-a-list": {
      severity: "error",
      messages: {
        default: `Is with "in" is true when the left side is one of a list's items, so its right side is a tuple, e.g. ["A", "B"], or a list field.`,
      },
    },
    "expression-lookup-not-a-table": {
      severity: "error",
      messages: {
        default: paramMessage`Lookup's In is a table, such as #{ a: "A" }, or a field whose value is an object. ${"table"} isn't an object.`,
      },
    },
    "expression-lookup-entry-word": {
      severity: "error",
      messages: {
        default: paramMessage`Lookup's In table has the key ${"key"}, which a runtime reads as an expression. Lookup returns an entry as data, so write keys without a leading $.`,
      },
    },
    "expression-unreadable-as": {
      severity: "error",
      messages: {
        default: paramMessage`Is reads both sides as ${"as"}, but ${"value"} can't be read as ${"as"}.`,
        field: paramMessage`Is reads both sides as ${"as"}, but ${"field"} can be ${"value"}, which can't be read as ${"as"}.`,
        result: paramMessage`Is reads both sides as ${"as"}, but ${"word"} gives a ${"value"}, which can't be read as ${"as"}.`,
      },
    },
    "expression-as-conflict": {
      severity: "error",
      messages: {
        default: paramMessage`${"field"} is a DecimalString, which Is compares as decimal, but it's given As.${"as"}. Remove As, or use As.decimal.`,
      },
    },
    "expression-when-misplaced": {
      severity: "error",
      messages: {
        default: `Use When<> only for a decorator's condition, such as @Mapping.from(F.name, When<F.flag>). Inside If<>, And<>, and Filter<>, write the condition without When<>.`,
      },
    },
    "expression-condition-not-boolean": {
      severity: "error",
      messages: {
        default: paramMessage`${"condition"} must be true or false, but it's ${"value"}.`,
        field: paramMessage`${"condition"} must be true or false, but ${"field"} is ${"value"}.`,
        fieldCan: paramMessage`${"condition"} must be true or false, but ${"field"} can be ${"value"}.`,
        result: paramMessage`${"condition"} must be true or false, but ${"word"} gives ${"value"}.`,
      },
    },
    "expression-slice-negative": {
      severity: "error",
      messages: {
        default: paramMessage`Slice counts from the start of the list, so its bounds can't be negative, but it's given ${"bound"}. Use Item<…, -1> for the last item.`,
      },
    },
    "expression-round-places-negative": {
      severity: "error",
      messages: {
        default: paramMessage`Round's places can't be negative, but it's given ${"places"}.`,
      },
    },
    "expression-too-few-values": {
      severity: "error",
      messages: {
        default: paramMessage`${"template"} takes at least one value to subtract.`,
      },
    },
    "expression-transform-undeclared": {
      severity: "error",
      messages: {
        default: paramMessage`Transform names ${"transform"} from ${"enumName"}, which no namespace declares with @Mapping.transforms, so no emitter is known to implement it. Declare the program's transformations once, e.g. @Mapping.transforms(${"enumName"}).`,
      },
    },
    "populate-nested-overlap": {
      severity: "error",
      messages: {
        default: paramMessage`${"name"} and ${"object"} each have a @Populate.value, and one is inside the other. Keep one of the two values.`,
      },
    },
    "populate-duplicate": {
      severity: "error",
      messages: {
        default: paramMessage`${"name"} has more than one @Populate.value. Keep one value for this field.`,
      },
    },
    "populate-nested-field": {
      severity: "error",
      messages: {
        unknown: paramMessage`${"field"} isn't a field of ${"name"}'s type, ${"type"}. Name a field of ${"type"}, or a Path<[…]> from it.`,
        scalar: paramMessage`${"name"} isn't an object, so @Populate.value can't name a field inside it. Leave out the field to write ${"name"} itself.`,
        list: paramMessage`${"name"} is a list, so @Populate.value can't name a field in its items. Put @Populate.value on the item's field.`,
      },
    },
    "populate-registration-duplicate": {
      severity: "error",
      messages: {
        default: paramMessage`The program already declares @Populate.${"decorator"}(${"first"}). Declare it once.`,
      },
    },
    "populate-stages-missing": {
      severity: "error",
      messages: {
        default: paramMessage`${"name"} has a @Populate.value, but the program declares no stages. Declare them once on a namespace, e.g. @Populate.stages(Stage).`,
      },
    },
    "populate-stage-missing": {
      severity: "error",
      messages: {
        default: paramMessage`${"name"} is a @Populate.sources source without a stage. Add @Populate.stage with a member of ${"stages"}.`,
      },
    },
    "populate-stage-unregistered": {
      severity: "error",
      messages: {
        default: paramMessage`@Populate.stage on ${"name"} names ${"member"}, which isn't a member of the @Populate.stages enum${"stages"}.`,
      },
    },
    "populate-stage-outside-sources": {
      severity: "error",
      messages: {
        default: paramMessage`@Populate.stage on ${"name"} needs a property of the @Populate.sources model${"sources"}.`,
      },
    },
    "populate-cycle": {
      severity: "error",
      messages: {
        default: paramMessage`${"name"} reads itself through ${"cycle"}. Remove one of the values in the loop.`,
      },
    },
    "populate-read-across-list": {
      severity: "error",
      messages: {
        default: paramMessage`${"name"} is inside the list ${"list"} and reads ${"field"} from outside it, through another list. Read it from the item, or from a model outside every list.`,
      },
    },
    "populate-money-needs-round": {
      severity: "error",
      messages: {
        default: paramMessage`${"name"} is money, but its value is a number. Round it to cents with Round<…, 2>.`,
      },
    },
    "populate-not-money": {
      severity: "error",
      messages: {
        default: paramMessage`${"name"} is money, but its value isn't a number. Calculate it from money fields, or read a money field.`,
      },
    },
    "populate-shape-mismatch": {
      severity: "error",
      messages: {
        list: paramMessage`${"name"} is a list, but its value is a single value. Give it a list, such as Each<…> or a list field.`,
        single: paramMessage`${"name"} is a single value, but its value is a list. Give it one value, such as Sum<…> or Item<…>.`,
      },
    },
    "populate-list-of-lists": {
      severity: "error",
      messages: {
        default: paramMessage`${"name"} is a list of lists, so the populated values inside it can't be filled. Put the inner list in a model field, such as rows?: Row[] with cells?: Cell[] in Row.`,
      },
    },
    "populate-not-number": {
      severity: "error",
      messages: {
        default: paramMessage`${"name"} is a number, but its value isn't a number. Calculate it from number fields, or read a number field.`,
      },
    },
    "populate-not-whole": {
      severity: "error",
      messages: {
        default: paramMessage`${"name"} is an integer, but its value can have decimals. Round it with Round<…, 0>.`,
      },
    },
    "date-order-source-invalid": {
      severity: "error",
      messages: {
        default: paramMessage`@Validation.notBefore on ${"target"} must reference a different sibling property; received ${"source"}.`,
      },
    },
    "required-but-unreachable": {
      severity: "error",
      messages: {
        default: paramMessage`${"name"} is always required but only sometimes visible, so an applicant can be blocked by a field they cannot see. Make it optional and use @Validation.required with a condition, or drop the visibility condition.`,
      },
    },
    "property-casing-collision": {
      severity: "error",
      messages: {
        default: paramMessage`${"model"}.${"first"} and ${"model"}.${"second"} would both be emitted as "${"name"}". Rename one, or give one an @encodedName("application/json", ...).`,
      },
    },
    "property-casing-inconsistent": {
      severity: "error",
      messages: {
        default: paramMessage`${"property"} would be emitted as "${"name"}", but ${"other"} as "${"otherName"}". A property name is emitted the same way everywhere, so give both the same @encodedName.`,
      },
    },
  },
  emitter: {
    options: EmitterOptionsSchema,
  },
  state: {
    questionMeta: {},
    formMeta: {},
    layout: {},
    layoutField: {},
    flatten: {},
    tagSets: {},
    tags: {},
    tagMembers: {},
    entitySets: {},
    entity: {},
    entityMember: {},
    responseRole: {},
    label: {},
    helpText: {},
    widgets: {},
    widget: {},
    widgetMember: {},
    encodedCheckboxGroup: {},
    order: {},
    readOnly: {},
    omit: {},
    notBefore: {},
    validationConstraints: {},
    exclusiveValues: {},
    atLeastOneOf: {},
    populateStages: {},
    populateSources: {},
    populateStage: {},
    populateValue: {},
    populateNestedValue: {},
    mappingTargets: {},
    mappingFor: {},
    mappingTransformSets: {},
  },
} as const);

export const { reportDiagnostic, createDiagnostic, stateKeys } = $lib;
