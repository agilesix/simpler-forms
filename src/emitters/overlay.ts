import type { Model, ModelProperty, Program, Type } from "@typespec/compiler";
import {
  ConditionProblem,
  always as isAlways,
  disjuncts,
  ownCondition,
  pathInInput,
  requireNestedField,
  schemaCondition,
  propReadOnlyRules,
  propRequiredRules,
  propConstraintsRules,
} from "../conditions/index.js";
import {
  Block,
  modelAtLeastOneOf,
  orderedProps,
  propHelpText,
  propEncodedCheckboxGroup,
  propExclusiveValues,
  propReadOnly,
  propValidationConstraints,
  readBlock,
} from "../model.js";

/**
 * Whether a model's schema has a definition of its own in `$defs`, written with its own
 * overlay, so what it requires shouldn't be repeated beside each `$ref` to it.
 */
export type OwnsDefinition = (model: Model) => boolean;

/**
 * The parts of a block's JSON Schema that `@typespec/json-schema` cannot produce: what the
 * `@Validation.*` decorators require, and the help text, read-only status and choice
 * contracts the `@UI.*` decorators carry into the schema.
 *
 * Everything else -- types, constraints, enums, arrays, `required`, `$ref` composition,
 * `extends` as `allOf` -- comes from the stock emitter. The build merges this over it.
 */
export function emitSchemaOverlay(
  program: Program,
  block: Block,
  ownsDefinition: OwnsDefinition = () => false,
): Record<string, unknown> | undefined {
  if (block.model.kind !== "Model") return undefined;
  const model = block.model;
  const conditionals = conditionalValidation(
    program,
    orderedProps(program, block),
  );
  const readOnly = readOnlyAnnotations(program, model);
  const helpText = helpTextAnnotations(program, model);
  const constraints = constraintAnnotations(program, model);
  const cardinality = cardinalityAnnotations(program, model, ownsDefinition);
  const encodedCheckboxes = encodedCheckboxAnnotations(program, model);
  const exclusiveValues = exclusiveValueAnnotations(
    program,
    model,
    ownsDefinition,
  );
  const alternatives = atLeastOneAnnotations(program, model);
  const parts = [
    conditionals,
    readOnly,
    helpText,
    constraints,
    cardinality,
    encodedCheckboxes,
    exclusiveValues,
    alternatives,
  ].filter(Boolean) as Record<string, unknown>[];
  if (!parts.length) return undefined;
  return parts.reduce(merge, {});
}

/** Decorator-derived JSON Schema for an unpublished model embedded under `$defs`. */
export function emitModelOverlay(
  program: Program,
  model: Model,
  ownsDefinition: OwnsDefinition = () => false,
): Record<string, unknown> | undefined {
  const parts = [
    conditionalValidation(program, [...model.properties.values()]),
    readOnlyAnnotations(program, model),
    helpTextAnnotations(program, model),
    constraintAnnotations(program, model),
    cardinalityAnnotations(program, model, ownsDefinition),
    encodedCheckboxAnnotations(program, model),
    exclusiveValueAnnotations(program, model, ownsDefinition),
    atLeastOneAnnotations(program, model),
  ].filter(Boolean) as Record<string, unknown>[];
  return parts.length ? parts.reduce(merge, {}) : undefined;
}

/**
 * Carry array-choice exclusivity as both portable machine metadata and ordinary JSON Schema.
 * Consumers may use the metadata for immediate interaction; every validator still rejects a
 * response where one of the named values appears beside another selection.
 */
function exclusiveValueAnnotations(
  program: Program,
  model: Model,
  ownsDefinition: OwnsDefinition,
  seen = new Set<Model>(),
): Record<string, unknown> | undefined {
  if (seen.has(model)) return undefined;
  seen.add(model);
  const properties: Record<string, unknown> = {};
  for (const property of model.properties.values()) {
    let patch: Record<string, unknown> = {};
    const values = propExclusiveValues(program, property);
    if (values.length) {
      patch = {
        "x-exclusive-values": values,
        allOf: values.map((value) => ({
          if: { contains: { const: value } },
          then: { maxItems: 1 },
        })),
      };
    }
    const child = childModel(property.type);
    // Published questions, and local models with a `$defs` definition of their own, carry
    // their exclusivity in that schema. Don't repeat it beside each `$ref`; only a model
    // inlined where it's used needs it projected.
    if (
      child &&
      !readBlock(program, child.model) &&
      !ownsDefinition(child.model)
    ) {
      const nested = exclusiveValueAnnotations(
        program,
        child.model,
        ownsDefinition,
        new Set(seen),
      );
      if (nested)
        patch = merge(patch, child.repeated ? { items: nested } : nested);
    }
    if (Object.keys(patch).length) properties[property.name] = patch;
  }
  return Object.keys(properties).length ? { properties } : undefined;
}

/** Emit a model-level choice as ordinary, portable JSON Schema. */
function atLeastOneAnnotations(
  program: Program,
  model: Model,
): Record<string, unknown> | undefined {
  const groups = modelAtLeastOneOf(program, model);
  if (!groups.length) return undefined;
  return {
    allOf: groups.map((properties) => ({
      anyOf: properties.map((property) => ({ required: [property] })),
    })),
  };
}

/**
 * Add occurrence-specific requiredness beside a reusable block's `$ref`.
 *
 * JSON Schema composition can add constraints but cannot subtract them. Reusable object
 * blocks therefore carry their least-restrictive source-backed cardinality, and a form that
 * requires more narrows that occurrence with this overlay.
 */
function cardinalityAnnotations(
  program: Program,
  model: Model,
  ownsDefinition: OwnsDefinition,
  seen = new Set<Model>(),
): Record<string, unknown> | undefined {
  if (seen.has(model)) return undefined;
  seen.add(model);

  let own = nestedFieldAnnotations(program, model);

  const properties: Record<string, unknown> = {};
  for (const property of model.properties.values()) {
    let patch = nestedFieldAnnotations(program, property);
    const child = childModel(property.type);
    // The paths of a list's own decorators name fields of its items, so its patch
    // constrains each item, as its nested patch below does.
    if (child?.repeated && Object.keys(patch).length) patch = { items: patch };
    // A published question, or a local model with a `$defs` definition of its own, owns its
    // cardinality in that schema. Crossing that reference boundary would copy the same
    // constraints beside every `$ref`, causing validators to report each missing path
    // twice. Only a model inlined where it's used needs them projected.
    if (
      child &&
      !readBlock(program, child.model) &&
      !ownsDefinition(child.model)
    ) {
      const nested = cardinalityAnnotations(
        program,
        child.model,
        ownsDefinition,
        new Set(seen),
      );
      if (nested)
        patch = merge(patch, child.repeated ? { items: nested } : nested);
    }
    if (Object.keys(patch).length) properties[property.name] = patch;
  }
  if (Object.keys(properties).length) own = merge(own, { properties });
  return Object.keys(own).length ? own : undefined;
}

/**
 * What the rules with a nested field say inside the decorated property's type or model: the
 * nested fields `@Validation.required` always requires, the constraints and read-only status that
 * always apply, then an `if` for each condition that reads only fields inside it. A condition
 * that reads fields outside the type is written on the model that declares the property.
 */
function nestedFieldAnnotations(
  program: Program,
  owner: Model | ModelProperty,
): Record<string, unknown> {
  let always: Record<string, unknown> = {};
  const conditionals: Record<string, unknown>[] = [];
  const inside = (condition: { insideInner: boolean }) =>
    condition.insideInner || owner.kind === "Model";
  for (const declaration of propRequiredRules(program, owner)) {
    const { condition } = ownCondition(program, owner, declaration);
    const nestedField = condition?.nestedField;
    if (!nestedField) continue;
    if (isAlways(condition.expression))
      always = merge(always, requireNestedField(nestedField));
    else if (inside(condition))
      conditionals.push(
        ...guarded(() =>
          disjuncts(condition.expression).map((expression) => ({
            if: schemaCondition(expression, pathInInput),
            then: requireNestedField(nestedField),
          })),
        ),
      );
  }
  for (const declaration of propConstraintsRules(program, owner)) {
    const { condition } = ownCondition(program, owner, declaration);
    const nestedField = condition?.nestedField;
    if (!nestedField) continue;
    const patch = nestUnder(nestedField, declaration.patch ?? {});
    if (!declaration.condition) always = merge(always, patch);
    else if (owner.kind === "Model")
      conditionals.push(
        ...guarded(() => [
          {
            if: schemaCondition(condition.expression, pathInInput),
            then: patch,
          },
        ]),
      );
  }
  for (const declaration of propReadOnlyRules(program, owner)) {
    if (declaration.condition) continue;
    const { condition } = ownCondition(program, owner, declaration);
    if (condition?.nestedField)
      always = merge(
        always,
        nestUnder(condition.nestedField, { readOnly: true }),
      );
  }
  if (!conditionals.length) return always;
  // Merge a property's rules that share an `if`, so a required parent and its nested field
  // are in one block. Write a model's rules as one block each.
  const allOf =
    owner.kind === "Model" ? conditionals : mergeSharedConditions(conditionals);
  return merge(always, { allOf });
}

/** `patch` at `path` inside an object's schema. */
function nestUnder(
  path: string[],
  patch: Record<string, unknown>,
): Record<string, unknown> {
  let nested = patch;
  for (const step of [...path].reverse())
    nested = { properties: { [step]: nested } };
  return nested;
}

/** The result of `write`, or nothing for a condition validation reports. */
function guarded<T>(write: () => T[]): T[] {
  try {
    return write();
  } catch (error) {
    if (error instanceof ConditionProblem) return [];
    throw error;
  }
}

/** Carry the declarative choice-to-wire mapping beside the enum it governs. */
function encodedCheckboxAnnotations(
  program: Program,
  model: Model,
  seen = new Set<Model>(),
): Record<string, unknown> | undefined {
  if (seen.has(model)) return undefined;
  seen.add(model);
  const properties: Record<string, unknown> = {};
  for (const property of model.properties.values()) {
    let patch: Record<string, unknown> = {};
    const contract = propEncodedCheckboxGroup(program, property);
    if (contract) patch["x-encoded-checkbox-group"] = contract;
    const child = childModel(property.type);
    if (child) {
      const nested = encodedCheckboxAnnotations(
        program,
        child.model,
        new Set(seen),
      );
      if (nested)
        patch = merge(patch, child.repeated ? { items: nested } : nested);
    }
    if (Object.keys(patch).length) properties[property.name] = patch;
  }
  return Object.keys(properties).length ? { properties } : undefined;
}

/** Carry form-use constraints into JSON Schema without creating another semantic question. */
function constraintAnnotations(
  program: Program,
  model: Model,
  seen = new Set<Model>(),
): Record<string, unknown> | undefined {
  if (seen.has(model)) return undefined;
  seen.add(model);
  const properties: Record<string, unknown> = {};
  for (const property of model.properties.values()) {
    let patch = propValidationConstraints(program, property);
    const child = childModel(property.type);
    if (child) {
      const nested = constraintAnnotations(program, child.model, new Set(seen));
      if (nested)
        patch = merge(patch, child.repeated ? { items: nested } : nested);
    }
    if (Object.keys(patch).length) properties[property.name] = patch;
  }
  return Object.keys(properties).length ? { properties } : undefined;
}

/** Carry portable field guidance into JSON Schema at every nested depth. */
function helpTextAnnotations(
  program: Program,
  model: Model,
  seen = new Set<Model>(),
): Record<string, unknown> | undefined {
  if (seen.has(model)) return undefined;
  seen.add(model);
  const properties: Record<string, unknown> = {};
  for (const property of model.properties.values()) {
    let patch: Record<string, unknown> = {};
    const helpText = propHelpText(program, property);
    if (helpText) patch.description = helpText;
    const child = childModel(property.type);
    if (child) {
      const nested = helpTextAnnotations(program, child.model, new Set(seen));
      if (nested)
        patch = merge(patch, child.repeated ? { items: nested } : nested);
    }
    if (Object.keys(patch).length) properties[property.name] = patch;
  }
  return Object.keys(properties).length ? { properties } : undefined;
}

function childModel(
  type: Type,
): { model: Model; repeated: boolean } | undefined {
  if (type.kind !== "Model") return undefined;
  if (!type.indexer) return { model: type, repeated: false };
  return type.indexer.value.kind === "Model"
    ? { model: type.indexer.value, repeated: true }
    : undefined;
}

/** Carry declared output status into JSON Schema at every nested depth. */
function readOnlyAnnotations(
  program: Program,
  model: Model,
  seen = new Set<Model>(),
): Record<string, unknown> | undefined {
  if (seen.has(model)) return undefined;
  seen.add(model);
  const properties: Record<string, unknown> = {};
  for (const property of model.properties.values()) {
    let patch: Record<string, unknown> = {};
    if (propReadOnly(program, property)) patch.readOnly = true;
    const child = childModel(property.type);
    if (child) {
      const nested = readOnlyAnnotations(program, child.model, new Set(seen));
      if (nested)
        patch = merge(patch, child.repeated ? { items: nested } : nested);
    }
    if (Object.keys(patch).length) properties[property.name] = patch;
  }
  return Object.keys(properties).length ? { properties } : undefined;
}

function conditionalValidation(
  program: Program,
  properties: ModelProperty[],
): Record<string, unknown> | undefined {
  const conditionals: Record<string, unknown>[] = [];
  for (const prop of properties) {
    for (const declaration of propRequiredRules(program, prop)) {
      if (!declaration.condition) continue;
      const { condition, pathOf } = ownCondition(program, prop, declaration);
      if (!condition || isAlways(condition.expression)) continue;
      // A nested field whose condition reads only its own type is written inside the property.
      if (condition.nestedField && condition.insideInner) continue;
      const then = requireNestedField([
        prop.name,
        ...(condition.nestedField ?? []),
      ]);
      conditionals.push(
        ...guarded(() =>
          disjuncts(condition.expression).map((expression) => ({
            if: schemaCondition(expression, pathOf),
            then,
          })),
        ),
      );
    }
    for (const declaration of propConstraintsRules(program, prop)) {
      if (!declaration.condition) continue;
      const { condition, pathOf } = ownCondition(program, prop, declaration);
      if (!condition) continue;
      const patch = nestUnder(
        [prop.name, ...(condition.nestedField ?? [])],
        declaration.patch ?? {},
      );
      conditionals.push(
        ...guarded(() => [
          { if: schemaCondition(condition.expression, pathOf), then: patch },
        ]),
      );
    }
  }
  if (!conditionals.length) return undefined;
  return { allOf: mergeSharedConditions(conditionals) };
}

/**
 * Merge the `then` blocks of conditionals with identical `if`s into one block. A consumer that
 * moves a missing parent's error onto its required nested field needs one block that requires both.
 */
function mergeSharedConditions(
  conditionals: Record<string, unknown>[],
): Record<string, unknown>[] {
  const merged: Record<string, unknown>[] = [];
  for (const c of conditionals) {
    const twin = merged.find(
      (m) => JSON.stringify(m.if) === JSON.stringify(c.if),
    );
    if (twin) {
      twin.then = merge(
        twin.then as Record<string, unknown>,
        c.then as Record<string, unknown>,
      );
    } else merged.push({ ...c });
  }
  return merged;
}

function merge(
  a: Record<string, unknown>,
  b: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...a };
  for (const [key, value] of Object.entries(b)) {
    const existing = out[key];
    if (key === "required" && Array.isArray(existing) && Array.isArray(value)) {
      out[key] = [...new Set([...existing, ...value])];
    } else if (
      key === "allOf" &&
      Array.isArray(existing) &&
      Array.isArray(value)
    ) {
      out[key] = [...existing, ...value];
    } else {
      out[key] =
        isRecord(existing) && isRecord(value) ? merge(existing, value) : value;
    }
  }
  return out;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
