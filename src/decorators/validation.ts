import type { Model, ModelProperty, Type } from "@typespec/compiler";
import { reportDiagnostic, stateKeys } from "../lib.js";
import { type Ctx, literal, plain, push, set } from "./shared.js";

// --- constraints ----------------------------------------------------------

/**
 * Store only `@Validation.constraints(patch)` on a property. `propConstraintsRules` reads the
 * forms with a subject or a condition from the decorator's application.
 */
export const $validationConstraints = (
  ctx: Ctx,
  target: Model | ModelProperty,
  subjectOrPatch: unknown,
  patchOrCondition?: unknown,
) => {
  if (
    target.kind === "ModelProperty" &&
    patchOrCondition === undefined &&
    !isType(subjectOrPatch)
  )
    set(
      ctx,
      stateKeys.validationConstraints,
      target,
      plain(ctx, subjectOrPatch),
    );
};

const isType = (value: unknown) =>
  !!value &&
  typeof value === "object" &&
  (value as { entityKind?: string }).entityKind === "Type";

export const $exclusiveValues = (
  ctx: Ctx,
  target: ModelProperty,
  ...values: unknown[]
) =>
  set(ctx, stateKeys.exclusiveValues, target, [
    ...new Set(values.map(literal)),
  ]);

// --- conditional requiredness ---------------------------------------------

/** Store nothing: `propRequiredRules` reads the decorator's application. */
export const $required = (
  _ctx: Ctx,
  _owner: Model | ModelProperty,
  _subjectOrCondition?: Type,
  _condition?: Type,
) => {};

/** Record a portable JSON Schema any-of-required constraint on sibling properties. */
export const $atLeastOneOf = (
  ctx: Ctx,
  target: Model,
  ...properties: ModelProperty[]
) => {
  const names = [...new Set(properties.map((property) => property.name))];
  if (
    names.length < 2 ||
    properties.some((property) => property.model !== target)
  ) {
    reportDiagnostic(ctx.program, {
      code: "at-least-one-invalid",
      target,
      format: {
        model: target.name || "an anonymous model",
        properties: names.join(", ") || "none",
      },
    });
    return;
  }
  push(ctx, stateKeys.atLeastOneOf, target, names);
};

export const $notBefore = (
  ctx: Ctx,
  target: ModelProperty,
  source: ModelProperty,
) => set(ctx, stateKeys.notBefore, target, source);
