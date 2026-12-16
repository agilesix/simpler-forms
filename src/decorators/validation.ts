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
  first: unknown,
  second?: unknown,
) => {
  if (target.kind === "ModelProperty" && second === undefined && !isType(first))
    set(ctx, stateKeys.validationConstraints, target, plain(ctx, first));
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
  _first?: Type,
  _second?: Type,
) => {};

/** Record a bounded conditional choice over descendant paths. */
export const $atLeastOnePathWhenPresent = (
  ctx: Ctx,
  target: Model | ModelProperty,
  sourcePath: unknown,
  ...targetPaths: unknown[]
) => {
  const source = String(literal(sourcePath));
  const paths = [...new Set(targetPaths.map((path) => String(literal(path))))];
  if (!source || paths.length < 2 || paths.some((path) => !path)) {
    reportDiagnostic(ctx.program, {
      code: "conditional-at-least-one-path-invalid",
      target,
      format: {
        model: target.name || "an anonymous model",
        paths: paths.join(", ") || "none",
      },
    });
    return;
  }
  push(ctx, stateKeys.atLeastOnePathWhenPresent, target, {
    sourcePath: source,
    targetPaths: paths,
  });
};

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

// --- the positive-decimal-string pair -------------------------------------
// A Grants.gov budget convention: an amount is carried as a string, and presence of
// one path makes another required (or requires it to be a positive decimal).

export const $requiredPathWhenPositiveDecimalString = (
  ctx: Ctx,
  target: Model | ModelProperty,
  targetPath: unknown,
  sourcePath: unknown,
) =>
  push(ctx, stateKeys.requiredPathWhenPositiveDecimalString, target, {
    targetPath: String(literal(targetPath)),
    sourcePath: String(literal(sourcePath)),
  });

export const $positiveDecimalStringWhenPathPresent = (
  ctx: Ctx,
  target: Model | ModelProperty,
  targetPath: unknown,
  sourcePath: unknown,
) =>
  push(ctx, stateKeys.positiveDecimalStringWhenPathPresent, target, {
    targetPath: String(literal(targetPath)),
    sourcePath: String(literal(sourcePath)),
  });
