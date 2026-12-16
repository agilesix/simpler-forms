import type {
  Enum,
  EnumMember,
  Model,
  ModelProperty,
  Namespace,
  Type,
} from "@typespec/compiler";
import { stateKeys } from "../lib.js";
import type { MappingRoot } from "../model.js";
import { type Ctx, push, set } from "./shared.js";

export const $targets = (ctx: Ctx, target: Namespace, targets: Enum) =>
  set(ctx, stateKeys.mappingTargets, target, targets);

export const $transforms = (ctx: Ctx, target: Namespace, transforms: Enum) =>
  set(ctx, stateKeys.mappingTransformSets, target, transforms);

export const $for = (
  ctx: Ctx,
  target: Model,
  mapping: EnumMember,
  form: Model,
) =>
  push(ctx, stateKeys.mappingFor, target, {
    mapping,
    form,
  } satisfies Omit<MappingRoot, "root">);

/**
 * Store nothing: `propMappingFrom` reads each expression from the decorator's application on
 * the property, which TypeSpec keeps with the argument's syntax.
 */
export const $from = (
  _ctx: Ctx,
  _target: ModelProperty,
  _expression: Type,
) => {};

/** Mark the property, so `$onValidate` can report a stacked `@Mapping.when`. */
export const $when = (ctx: Ctx, target: ModelProperty, _condition: Type) => {
  ctx.program.stateSet(stateKeys.mappingWhen).add(target);
};
