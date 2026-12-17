import type {
  Enum,
  EnumMember,
  Model,
  ModelProperty,
  Namespace,
  Scalar,
  Type,
} from "@typespec/compiler";
import { $summary } from "@typespec/compiler";
import { stateKeys } from "../lib.js";
import { type Ctx, plain, set } from "./shared.js";

// --- layouts --------------------------------------------------------------

export const $layout = (ctx: Ctx, target: Model, form: Model) =>
  set(ctx, stateKeys.layout, target, form);

/**
 * Records the argument's syntax as well as the property it resolves to. A reference to a
 * nested occurrence (`Form.payee::type.address`) resolves to the declaration, so the
 * syntax is the only place the occurrence's path survives. A `Path<[…]>` names every step
 * itself.
 */
export const $field = (
  ctx: Ctx,
  target: ModelProperty,
  field: ModelProperty | Model,
) =>
  set(ctx, stateKeys.layoutField, target, {
    field,
    node: ctx.getArgumentTarget(0),
  });

export const $flatten = (ctx: Ctx, target: ModelProperty) =>
  set(ctx, stateKeys.flatten, target, true);

// --- presentation ---------------------------------------------------------

/**
 * A field label. Also delegated to `@summary`, which the JSON Schema emitter maps to
 * `title` -- so the canonical schema carries the label without this library emitting
 * any schema keyword itself.
 */
export const $label = (
  ctx: Ctx,
  target: Model | Scalar | Enum | ModelProperty,
  text: string,
) => {
  set(ctx, stateKeys.label, target, text);
  $summary(ctx as any, target as any, text);
};

/**
 * Secondary guidance shown with the field. Distinct from the doc comment, which is the
 * question's own description: help text is what a form says *about asking it here*.
 */
export const $helpText = (ctx: Ctx, target: ModelProperty, text: string) =>
  set(ctx, stateKeys.helpText, target, text);

export const $widgets = (ctx: Ctx, target: Namespace, widgets: Enum) =>
  set(ctx, stateKeys.widgets, target, widgets);

/**
 * Records the emitted name now and the member itself for `$onValidate`, which checks it
 * against the declared sets once every `@UI.widgets` has run.
 */
export const $widget = (
  ctx: Ctx,
  target: ModelProperty | Scalar | Model,
  widget: EnumMember,
) => {
  set(
    ctx,
    stateKeys.widget,
    target,
    typeof widget.value === "string" ? widget.value : widget.name,
  );
  set(ctx, stateKeys.widgetMember, target, widget);
};

export const $encodedCheckboxGroup = (
  ctx: Ctx,
  target: ModelProperty,
  contract: unknown,
) => {
  set(ctx, stateKeys.widget, target, "EncodedCheckboxGroup");
  set(ctx, stateKeys.encodedCheckboxGroup, target, plain(ctx, contract));
};

export const $order = (ctx: Ctx, target: Model, ...props: ModelProperty[]) =>
  set(
    ctx,
    stateKeys.order,
    target,
    props.map((p) => p.name),
  );

export const $omit = (ctx: Ctx, target: ModelProperty) =>
  set(ctx, stateKeys.omit, target, true);

/**
 * Store only `@UI.readOnly()` with no arguments, on a property. `propReadOnlyRules` reads the
 * other forms from the decorator's application.
 */
export const $readOnly = (
  ctx: Ctx,
  target: Model | ModelProperty,
  subjectOrCondition?: Type,
) => {
  if (!subjectOrCondition && target.kind === "ModelProperty")
    set(ctx, stateKeys.readOnly, target, true);
};

// --- conditional behavior -------------------------------------------------
//
// `@UI.visible` and `@UI.enabled` store nothing: `propVisibleRules` and `propEnabledRules` read
// their arguments from the decorator's application, which TypeSpec keeps with each argument's
// syntax.

export const $visible = (
  _ctx: Ctx,
  _target: Model | ModelProperty,
  _subjectOrCondition?: Type,
  _condition?: Type,
) => {};

export const $enabled = (
  _ctx: Ctx,
  _target: Model | ModelProperty,
  _subjectOrCondition?: Type,
  _condition?: Type,
) => {};
