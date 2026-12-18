import {
  type Diagnostic,
  type Enum,
  type EnumMember,
  isTemplateDeclaration,
  type Model,
  type ModelProperty,
  navigateProgram,
  type Program,
} from "@typespec/compiler";
import {
  type Expression,
  expressionFields,
  resolveExpression,
  unwrapWhen,
} from "../expressions/index.js";
import { behind } from "../layout.js";
import { modelProperties } from "../model.js";
import {
  declaredCondition,
  declaredValue,
  populationStages,
  populationSources,
  sourceStage,
} from "./registrations.js";

/** A field's `@Populate.value`, read where the field is declared. */
export interface PopulatedValue {
  /**
   * The expression. A field's `input` is the populated field's model, a model that contains
   * it, or the `@Populate.sources` model.
   */
  expression: Expression;
  /**
   * `@Populate.value`'s condition, with the same inputs as `expression`. Write the value only
   * when it's true.
   */
  when?: Expression;
  /**
   * The stage it runs in: the latest stage among the sources and populated fields in
   * `expression` and `when`, or the first.
   */
  stage: EnumMember;
  /** The `@Populate.sources` properties in `expression` and `when`, in order. */
  sources: ModelProperty[];
}

/**
 * A field's `@Populate.value`, or undefined when it has none or has a problem `$onValidate`
 * reports. Use `resolvePopulation` to read a form's values with their paths and order.
 */
export function propPopulation(
  p: Program,
  prop: ModelProperty,
): PopulatedValue | undefined {
  return populatedValue(p, prop, []);
}

/** `propPopulation`, skipping the fields in `path` to stop at a loop `$onValidate` reports. */
function populatedValue(
  p: Program,
  prop: ModelProperty,
  path: ModelProperty[],
): PopulatedValue | undefined {
  const argument = declaredValue(p, prop);
  const stages = populationStages(p);
  if (!argument || !stages || !prop.model) return undefined;
  const { expression } = resolveExpression(
    p,
    argument,
    declarationInputs(p, prop.model),
  );
  if (!expression) return undefined;
  const condition = resolveCondition(p, prop, declarationInputs(p, prop.model));
  if (condition && !condition.expression) return undefined;
  const when = condition?.expression;
  const read = [expression, ...(when ? [when] : [])];
  const sources = sourcesRead(p, read);
  const members = [...stages.members.values()];
  let stage = inferStage(p, stages, sources);
  // Run in the latest stage among the populated fields it reads, too.
  for (const field of read.flatMap((e) => expressionFields(e))) {
    if (field.input === populationSources(p)) continue;
    // Each step can be populated: `Path<[F.org, Organization.uei]>` reads a populated `org`.
    for (const step of field.path) {
      // Skip the field itself. A condition such as `Not<Exists<…>>` reads its answer before
      // the write.
      if (step === prop || path.includes(step)) continue;
      const other = populatedValue(p, step, [...path, prop]);
      if (other && members.indexOf(other.stage) > members.indexOf(stage))
        stage = other.stage;
    }
  }
  return { expression, ...(when ? { when } : {}), stage, sources };
}

/**
 * Resolve a field's `@Populate.value` condition against `inputs`. Return undefined when it has
 * none.
 */
export function resolveCondition(
  p: Program,
  prop: ModelProperty,
  inputs: Model[],
): { expression?: Expression; diagnostics: Diagnostic[] } | undefined {
  const argument = declaredCondition(p, prop);
  if (!argument) return undefined;
  return resolveExpression(p, unwrapWhen(p, argument) ?? argument, inputs, {
    condition: "@Populate.value's condition",
  });
}

/** The inputs a declaration's paths start at: its model, the models that contain it, then the sources. */
export function declarationInputs(p: Program, model: Model): Model[] {
  const sources = populationSources(p);
  const outer = containers(p, model).filter((m) => m !== sources);
  return [model, ...outer, ...(sources ? [sources] : [])];
}

/** The `@Populate.sources` properties in `expressions`, each once. */
export function sourcesRead(
  p: Program,
  expressions: Expression[],
): ModelProperty[] {
  const sources = populationSources(p);
  const out: ModelProperty[] = [];
  for (const field of expressions.flatMap((e) => expressionFields(e)))
    if (field.input === sources && !out.includes(field.path[0]))
      out.push(field.path[0]);
  return out;
}

/** The latest stage among `sources`, or the first stage when there are none. */
export function inferStage(
  p: Program,
  stages: Enum,
  sources: ModelProperty[],
): EnumMember {
  const members = [...stages.members.values()];
  let latest = 0;
  for (const source of sources) {
    const stage = sourceStage(p, source);
    const index = stage ? members.indexOf(stage) : -1;
    if (index > latest) latest = index;
  }
  return members[latest];
}

const containersCache = new WeakMap<Program, Map<Model, Model[]>>();

/**
 * Every model that contains `model`, or a copy of it made by `is`, a spread, or `extends`,
 * through object or list properties, nearest first.
 */
function containers(p: Program, model: Model): Model[] {
  let parents = containersCache.get(p);
  if (!parents) {
    const built = new Map<Model, Model[]>();
    const add = (child: Model, parent: Model) =>
      built.set(child, [...(built.get(child) ?? []), parent]);
    navigateProgram(p, {
      model(m) {
        if (isTemplateDeclaration(m)) return;
        for (const prop of modelProperties(m)) {
          const inner = behind(prop.type);
          if (inner && inner !== m) add(inner, m);
        }
      },
    });
    parents = built;
    containersCache.set(p, parents);
  }
  const copies = derivedModels(p);
  const out: Model[] = [];
  const queue = [model];
  const seen = new Set<Model>([model]);
  while (queue.length) {
    const current = queue.shift()!;
    const same = [current, ...(copies.get(current) ?? [])];
    for (const m of same)
      for (const parent of parents.get(m) ?? [])
        if (!seen.has(parent)) {
          seen.add(parent);
          out.push(parent);
          queue.push(parent);
        }
  }
  return out;
}

const derivedCache = new WeakMap<Program, Map<Model, Model[]>>();

/** Each model's copies made by `is`, a spread, or `extends`, at any depth. */
function derivedModels(p: Program): Map<Model, Model[]> {
  const cached = derivedCache.get(p);
  if (cached) return cached;
  const direct = new Map<Model, Model[]>();
  const add = (from: Model, to: Model) =>
    direct.set(from, [...(direct.get(from) ?? []), to]);
  navigateProgram(p, {
    model(m) {
      if (isTemplateDeclaration(m)) return;
      if (m.baseModel) add(m.baseModel, m);
      for (const s of m.sourceModels) add(s.model, m);
    },
  });
  const all = new Map<Model, Model[]>();
  for (const from of direct.keys()) {
    const out: Model[] = [];
    const queue = [...direct.get(from)!];
    while (queue.length) {
      const m = queue.shift()!;
      if (out.includes(m)) continue;
      out.push(m);
      queue.push(...(direct.get(m) ?? []));
    }
    all.set(from, out);
  }
  derivedCache.set(p, all);
  return all;
}
