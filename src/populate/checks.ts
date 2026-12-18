import {
  type DiagnosticTarget,
  type Enum,
  type EnumMember,
  type Model,
  type ModelProperty,
  type Program,
} from "@typespec/compiler";
import {
  type Expression,
  expressionFields,
  resolveExpression,
} from "../expressions/index.js";
import { withoutNull } from "../expressions/comparison-types.js";
import { isList } from "../layout.js";
import { reportDiagnostic, stateKeys } from "../lib.js";
import { modelProperties } from "../model.js";
import { resolveForms } from "../forms.js";
import { listItemKind, numberKind, valueKind, valueShape } from "./numbers.js";
import { resolvePopulation } from "./population.js";
import {
  declaredCondition,
  declaredValue,
  nestedDeclarations,
  populationStages,
  populationSources,
  propPopulated,
  sourceStage,
} from "./registrations.js";
import {
  declarationInputs,
  declarationValue,
  nestedFieldPath,
  type PopulatedValue,
  propPopulation,
  resolveCondition,
} from "./value.js";

/**
 * Report bad registrations, values whose paths don't resolve, values that read each other
 * in a loop, numbers that don't fit their field, and values a published form can't read at
 * their place.
 */
export function checkPopulation(p: Program): void {
  const stages = populationStages(p);
  const sources = populationSources(p);
  checkRegistrations(p, stages, sources);

  const values = new Map<ModelProperty, PopulatedValue[]>();
  const add = (prop: ModelProperty, value: PopulatedValue) =>
    values.set(prop, [...(values.get(prop) ?? []), value]);
  for (const target of p.stateSet(stateKeys.populateValue)) {
    const prop = target as ModelProperty;
    const argument = declaredValue(p, prop)!;
    // A copy made by `model … is` or a spread repeats its original's value, which is
    // checked once. A value added to a copy with `@@Populate.value` is the copy's own.
    const repeated =
      prop.sourceProperty !== undefined && propPopulated(p, origin(prop));
    if (!stages) {
      if (!repeated)
        reportDiagnostic(p, {
          code: "populate-stages-missing",
          target: prop,
          format: { name: prop.name },
        });
      continue;
    }
    if (!prop.model) continue;
    const inputs = declarationInputs(p, prop.model);
    const resolved = resolveExpression(p, argument, inputs);
    const condition = resolveCondition(p, declaredCondition(p, prop), inputs);
    if (!resolved.expression || (condition && !condition.expression)) {
      if (!repeated)
        p.reportDiagnostics([
          ...resolved.diagnostics,
          ...(condition?.diagnostics ?? []),
        ]);
      continue;
    }
    add(prop, propPopulation(p, prop)!);
    if (!repeated) checkNumbers(p, prop, resolved.expression);
  }
  for (const target of p.stateSet(stateKeys.populateNestedValue)) {
    const owner = target as ModelProperty;
    const repeated =
      owner.sourceProperty !== undefined &&
      nestedDeclarations(origin(owner)).length > 0;
    if (!stages) {
      if (!repeated)
        reportDiagnostic(p, {
          code: "populate-stages-missing",
          target: owner,
          format: { name: owner.name },
        });
      continue;
    }
    if (!owner.model) continue;
    const inputs = declarationInputs(p, owner.model);
    const written = new Set<string>();
    for (const declaration of nestedDeclarations(owner)) {
      const nested = nestedFieldPath(p, owner, declaration.field!);
      if (!nested.path) {
        if (!repeated) p.reportDiagnostics(nested.diagnostics);
        continue;
      }
      const prop = nested.path.at(-1)!;
      const name = [owner, ...nested.path].map((step) => step.name).join(".");
      const at = declaration.field!.node ?? owner;
      // Report a second value for the field: another nested one, or the field's own.
      if (written.has(name) || declaredValue(p, prop)) {
        if (!repeated)
          reportDiagnostic(p, {
            code: "populate-duplicate",
            target: at,
            format: { name },
          });
        continue;
      }
      written.add(name);
      const resolved = resolveExpression(p, declaration.value, inputs);
      const condition = resolveCondition(p, declaration.condition, inputs);
      if (!resolved.expression || (condition && !condition.expression)) {
        if (!repeated)
          p.reportDiagnostics([
            ...resolved.diagnostics,
            ...(condition?.diagnostics ?? []),
          ]);
        continue;
      }
      add(prop, declarationValue(p, prop, owner.model, declaration)!);
      if (!repeated) checkNumbers(p, prop, resolved.expression, at, name);
    }
  }
  checkCycles(p, values);

  if (!stages) return;
  const reported = new Set<string>();
  for (const { model } of resolveForms(p).forms)
    for (const diagnostic of resolvePopulation(p, model).diagnostics) {
      const target = diagnostic.target as { pos?: number; file?: unknown };
      const key = `${diagnostic.code}|${diagnostic.message}|${target?.pos}`;
      if (reported.has(key)) continue;
      reported.add(key);
      p.reportDiagnostic(diagnostic);
    }
}

function checkRegistrations(
  p: Program,
  stages: Enum | undefined,
  sources: Model | undefined,
): void {
  const stagesOf = p.stateMap(stateKeys.populateStage);
  for (const [target, member] of stagesOf) {
    const prop = target as ModelProperty;
    const stage = member as EnumMember;
    // Skip a copy made by `is` or a spread. Its original's stage is checked.
    if (prop.sourceProperty && stagesOf.get(origin(prop)) === stage) continue;
    if (!sources || !isSourceProperty(prop, sources))
      reportDiagnostic(p, {
        code: "populate-stage-outside-sources",
        target: prop,
        format: {
          name: prop.name,
          sources: sources ? `, ${sources.name}` : "",
        },
      });
    else if (stage.enum !== stages)
      reportDiagnostic(p, {
        code: "populate-stage-unregistered",
        target: prop,
        format: {
          name: prop.name,
          member: `${stage.enum.name}.${stage.name}`,
          stages: stages ? `, ${stages.name}` : "",
        },
      });
  }
  if (!sources) return;
  for (const prop of modelProperties(sources))
    if (!sourceStage(p, prop))
      reportDiagnostic(p, {
        code: "populate-stage-missing",
        target: prop,
        format: { name: prop.name, stages: stages?.name ?? "the stages enum" },
      });
}

/** Whether `prop` is a property of `sources`, or the original of one in a copy made by `is`. */
const isSourceProperty = (prop: ModelProperty, sources: Model) =>
  modelProperties(sources).some((s) => s === prop || origin(s) === prop);

/**
 * Report a value that doesn't fit the populated field's type: a list for a single field or the
 * reverse, or a number that doesn't fit the field, or each item of a list field.
 */
function checkNumbers(
  p: Program,
  prop: ModelProperty,
  expression: Expression,
  target: DiagnosticTarget = prop,
  name = prop.name,
): void {
  const declared = withoutNull(prop.type);
  const listField = isList(declared);
  const shape = valueShape(expression);
  if (shape !== "unknown" && (shape === "list") !== listField)
    return reportDiagnostic(p, {
      code: "populate-shape-mismatch",
      messageId: listField ? "list" : "single",
      target,
      format: { name },
    });
  const type = listField ? (declared as Model).indexer!.value : prop.type;
  const field = numberKind(p, type);
  const kind = listField
    ? listItemKind(p, expression)
    : valueKind(p, expression);
  const code =
    field === "money"
      ? kind === "integer" || kind === "number"
        ? "populate-money-needs-round"
        : kind === "other"
          ? "populate-not-money"
          : undefined
      : field && kind === "other"
        ? "populate-not-number"
        : field === "integer" &&
            (kind === "money" || kind === "number" || kind === "rounded")
          ? "populate-not-whole"
          : undefined;
  if (code) reportDiagnostic(p, { code, target, format: { name } });
}

/**
 * Report each loop of values that read each other once, naming the loop. Every value is a
 * node, copies included, so values added to a copy can form a loop.
 */
function checkCycles(
  p: Program,
  values: Map<ModelProperty, PopulatedValue[]>,
): void {
  // A value reads each property on its path in the model it starts from, so a path on a
  // copy's own model reads the copy's property, and Path<[F.b, X.y]> reads a populated b.
  // Skip the field in its own condition, which reads the answer before the write.
  const reads = (prop: ModelProperty) =>
    values.get(prop)!.flatMap(({ expression, when }) => {
      const fromCondition = when
        ? expressionFields(when).flatMap((f) =>
            f.path.filter((s) => s !== prop),
          )
        : [];
      return [
        ...expressionFields(expression).flatMap((f) => f.path),
        ...fromCondition,
      ].filter((step) => values.has(step));
    });
  const reported = new Set<string>();
  const done = new Set<ModelProperty>();
  const visit = (
    prop: ModelProperty,
    path: ModelProperty[],
  ): ModelProperty[] | undefined => {
    const start = path.indexOf(prop);
    if (start >= 0) return [...path.slice(start), prop];
    if (done.has(prop)) return undefined;
    for (const next of reads(prop)) {
      const cycle = visit(next, [...path, prop]);
      if (cycle) return cycle;
    }
    done.add(prop);
    return undefined;
  };
  // Start from the value declared first, since decorators run in the order references
  // resolve them, not the order they're written.
  const declaredFirst = [...values.keys()].sort(
    (a, b) => (a.node?.pos ?? 0) - (b.node?.pos ?? 0),
  );
  for (const prop of declaredFirst) {
    if (done.has(prop)) continue;
    const cycle = visit(prop, []);
    if (!cycle) continue;
    for (const member of cycle) done.add(member);
    // A copy repeats its original's loop; report it once.
    const key = cycle
      .map((f) => {
        const o = origin(f);
        return `${o.model?.name}.${o.name}`;
      })
      .sort()
      .join(" ");
    if (reported.has(key)) continue;
    reported.add(key);
    reportDiagnostic(p, {
      code: "populate-cycle",
      target: cycle[0],
      format: {
        name: cycle[0].name,
        cycle: cycle.map((f) => `${f.model?.name}.${f.name}`).join(" -> "),
      },
    });
  }
}

/** The property a copy made by `model … is` or a spread was made from. */
function origin(prop: ModelProperty): ModelProperty {
  while (prop.sourceProperty) prop = prop.sourceProperty;
  return prop;
}
