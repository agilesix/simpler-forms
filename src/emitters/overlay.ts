import type { Model, ModelProperty, Program, Type } from "@typespec/compiler";
import {
  ConditionProblem,
  always as isAlways,
  disjuncts,
  ownCondition,
  pathInInput,
  requirePath,
  requireSubject,
  schemaCondition,
  propReadOnlyRules,
  propRequiredRules,
  propConstraintsRules,
} from "../conditions/index.js";
import {
  Block,
  cardinalityAtLeastOnePathWhenPresent,
  cardinalityPositiveDecimalStringWhenPathPresent,
  cardinalityRequiredPathWhenPositiveDecimalString,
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

  let own = subjectAnnotations(program, model);
  own = merge(
    own,
    conditionalAtLeastOnePathPatch(
      cardinalityAtLeastOnePathWhenPresent(program, model),
    ),
  );
  own = merge(
    own,
    positiveDecimalStringPathPatch(
      cardinalityRequiredPathWhenPositiveDecimalString(program, model),
      cardinalityPositiveDecimalStringWhenPathPresent(program, model),
    ),
  );

  const properties: Record<string, unknown> = {};
  for (const property of model.properties.values()) {
    let patch = subjectAnnotations(program, property);
    patch = merge(
      patch,
      conditionalAtLeastOnePathPatch(
        cardinalityAtLeastOnePathWhenPresent(program, property),
      ),
    );
    patch = merge(
      patch,
      positiveDecimalStringPathPatch(
        cardinalityRequiredPathWhenPositiveDecimalString(program, property),
        cardinalityPositiveDecimalStringWhenPathPresent(program, property),
      ),
    );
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

// The intersected source schema owns precision, scale, and length. This portable pattern adds
// only the strict > 0 predicate: an unsigned decimal lexical form containing a non-zero digit.
const POSITIVE_DECIMAL_STRING_PATTERN = "^(?=.*[1-9])\\d+(?:\\.\\d+)?$";

function positiveDecimalStringPathPatch(
  requiredTargets: { targetPath: string; sourcePath: string }[],
  positiveTargets: { targetPath: string; sourcePath: string }[],
): Record<string, unknown> {
  const conditions = [
    ...requiredTargets.map((entry) => ({
      if: constrainPath(entry.sourcePath.split(".").filter(Boolean), {
        pattern: POSITIVE_DECIMAL_STRING_PATTERN,
      }),
      then: requirePath(entry.targetPath.split(".").filter(Boolean)),
    })),
    ...positiveTargets.map((entry) => ({
      if: requirePath(entry.sourcePath.split(".").filter(Boolean)),
      then: constrainPath(entry.targetPath.split(".").filter(Boolean), {
        pattern: POSITIVE_DECIMAL_STRING_PATTERN,
      }),
    })),
  ];
  return conditions.length ? { allOf: conditions } : {};
}

function constrainPath(
  [head, ...rest]: string[],
  constraint: Record<string, unknown>,
): Record<string, unknown> {
  if (!head) return constraint;
  return {
    required: [head],
    properties: {
      [head]: rest.length ? constrainPath(rest, constraint) : constraint,
    },
  };
}

function conditionalAtLeastOnePathPatch(
  entries: { sourcePath: string; targetPaths: string[] }[],
): Record<string, unknown> {
  if (!entries.length) return {};
  return {
    allOf: entries.map((entry) => ({
      if: requirePath(entry.sourcePath.split(".").filter(Boolean)),
      then: {
        anyOf: entry.targetPaths.map((path) =>
          requirePath(path.split(".").filter(Boolean)),
        ),
      },
    })),
  };
}

/**
 * What the rules with a subject say inside the decorated property's type or model: the
 * subjects `@Validation.required` always requires, the constraints and read-only status that
 * always apply, then an `if` for each condition that reads only fields inside it. A condition
 * that reads fields outside the type is written on the model that declares the property.
 */
function subjectAnnotations(
  program: Program,
  owner: Model | ModelProperty,
): Record<string, unknown> {
  let always: Record<string, unknown> = {};
  const conditionals: Record<string, unknown>[] = [];
  const inside = (condition: { insideInner: boolean }) =>
    condition.insideInner || owner.kind === "Model";
  for (const declaration of propRequiredRules(program, owner)) {
    const { condition } = ownCondition(program, owner, declaration);
    const subject = condition?.subject;
    if (!subject) continue;
    if (isAlways(condition.expression))
      always = merge(always, requireSubject(subject));
    else if (inside(condition))
      conditionals.push(
        ...guarded(() =>
          disjuncts(condition.expression).map((expression) => ({
            if: schemaCondition(expression, pathInInput),
            then: requireSubject(subject),
          })),
        ),
      );
  }
  for (const declaration of propConstraintsRules(program, owner)) {
    const { condition } = ownCondition(program, owner, declaration);
    const subject = condition?.subject;
    if (!subject) continue;
    const patch = nestUnder(subject, declaration.patch ?? {});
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
    if (condition?.subject)
      always = merge(always, nestUnder(condition.subject, { readOnly: true }));
  }
  return conditionals.length ? merge(always, { allOf: conditionals }) : always;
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
      // A subject whose condition reads only its own type is written inside the property.
      if (condition.subject && condition.insideInner) continue;
      const then = requireSubject([prop.name, ...(condition.subject ?? [])]);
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
        [prop.name, ...(condition.subject ?? [])],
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

  // Merge conditionals sharing an identical `if`, as the golden artifacts do.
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
    } else merged.push(c);
  }
  return { allOf: merged };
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
