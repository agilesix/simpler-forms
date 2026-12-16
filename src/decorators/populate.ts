import type {
  Enum,
  EnumMember,
  Model,
  ModelProperty,
  Namespace,
  Type,
} from "@typespec/compiler";
import { reportDiagnostic, stateKeys } from "../lib.js";
import { type Ctx, set } from "./shared.js";

/** Record a namespace's registration, and report a second one anywhere in the program. */
function register(
  ctx: Ctx,
  key: symbol,
  decorator: string,
  target: Namespace,
  value: Type,
): void {
  const existing = ctx.program.stateMap(key);
  const first = [...existing.values()][0] as Enum | Model | undefined;
  if (first && first !== value) {
    reportDiagnostic(ctx.program, {
      code: "populate-registration-duplicate",
      target: ctx.decoratorTarget,
      format: { decorator, first: first.name },
    });
    return;
  }
  set(ctx, key, target, value);
}

export const $populateStages = (ctx: Ctx, target: Namespace, stages: Enum) =>
  register(ctx, stateKeys.populateStages, "stages", target, stages);

export const $populateSources = (ctx: Ctx, target: Namespace, sources: Model) =>
  register(ctx, stateKeys.populateSources, "sources", target, sources);

export const $populateStage = (
  ctx: Ctx,
  target: ModelProperty,
  stage: EnumMember,
) => set(ctx, stateKeys.populateStage, target, stage);

/**
 * Mark the field, and report a second `@Populate.value` on it. `declaredValue` reads the
 * expression from the decorator's application, which TypeSpec keeps with its syntax.
 */
export function $populateValue(
  ctx: Ctx,
  target: ModelProperty,
  _expr: Type,
): void {
  const populated = ctx.program.stateSet(stateKeys.populateValue);
  if (populated.has(target)) {
    reportDiagnostic(ctx.program, {
      code: "populate-duplicate",
      target: ctx.decoratorTarget,
      format: { name: target.name },
    });
    return;
  }
  populated.add(target);
}
