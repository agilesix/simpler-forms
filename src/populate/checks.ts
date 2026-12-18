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

  const values: Write[] = [];
  const add = (
    prop: ModelProperty,
    value: PopulatedValue,
    written: ModelProperty[] = [prop],
  ) => values.push({ prop, value, written });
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
      // Report a second value that writes the field: a value on an object above it, or a
      // nested value inside or above it. The two values run in either order.
      const above = [owner, ...nested.path.slice(0, -1)].find((step) =>
        declaredValue(p, step),
      );
      const overlap =
        above?.name ??
        [...written].find(
          (other) =>
            name.startsWith(`${other}.`) || other.startsWith(`${name}.`),
        );
      if (overlap) {
        if (!repeated)
          reportDiagnostic(p, {
            code: "populate-nested-overlap",
            target: at,
            format: { name, object: overlap },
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
      add(prop, declarationValue(p, prop, owner.model, declaration)!, [
        owner,
        ...nested.path,
      ]);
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
/** A populated value and its written path: the field, or the owner and its nested field. */
interface Write {
  prop: ModelProperty;
  value: PopulatedValue;
  written: ModelProperty[];
}

function checkCycles(p: Program, values: Write[]): void {
  /** Whether one path is a prefix of the other. */
  const compatible = (a: ModelProperty[], b: ModelProperty[]) =>
    a.slice(0, b.length).every((step, i) => step === b[i]);
  // Match a path to a write when one of its steps is the first written step and the remaining
  // steps agree. Also match a path from inside the owner's model at a later written step, such
  // as `[name]` in a value on Profile.title.
  const readsWrite = (path: ModelProperty[], write: Write) =>
    path.some((step, i) =>
      write.written.some(
        (written, k) =>
          step === written &&
          (k === 0 || i === 0) &&
          compatible(write.written.slice(k + 1), path.slice(i + 1)),
      ),
    );
  const writesRead = (paths: ModelProperty[][]) =>
    values.filter((write) => paths.some((path) => readsWrite(path, write)));
  // Skip the write in its own condition. The condition uses the answer from before the write.
  const reads = (write: Write) => [
    ...writesRead(expressionFields(write.value.expression).map((f) => f.path)),
    ...(write.value.when
      ? writesRead(
          expressionFields(write.value.when).map((f) => f.path),
        ).filter((other) => other !== write)
      : []),
  ];
  const label = ({ written }: Write) =>
    `${written[0].model?.name}.${written.map((step) => step.name).join(".")}`;
  const reported = new Set<string>();
  const done = new Set<Write>();
  const visit = (write: Write, path: Write[]): Write[] | undefined => {
    const start = path.indexOf(write);
    if (start >= 0) return [...path.slice(start), write];
    if (done.has(write)) return undefined;
    for (const next of reads(write)) {
      const cycle = visit(next, [...path, write]);
      if (cycle) return cycle;
    }
    done.add(write);
    return undefined;
  };
  // Start from the value declared first, since decorators run in the order references
  // resolve them, not the order they're written.
  const declaredFirst = [...values].sort(
    (a, b) => (a.written[0].node?.pos ?? 0) - (b.written[0].node?.pos ?? 0),
  );
  for (const write of declaredFirst) {
    if (done.has(write)) continue;
    const cycle = visit(write, []);
    if (!cycle) continue;
    for (const member of cycle) done.add(member);
    // A copy repeats its original's loop; report it once.
    const key = cycle
      .map(({ written }) =>
        written
          .map(origin)
          .map((o) => `${o.model?.name}.${o.name}`)
          .join("/"),
      )
      .sort()
      .join(" ");
    if (reported.has(key)) continue;
    reported.add(key);
    reportDiagnostic(p, {
      code: "populate-cycle",
      target: cycle[0].written[0],
      format: {
        name: cycle[0].written.map((step) => step.name).join("."),
        cycle: cycle.map(label).join(" -> "),
      },
    });
  }
}

/** The property a copy made by `model … is` or a spread was made from. */
function origin(prop: ModelProperty): ModelProperty {
  while (prop.sourceProperty) prop = prop.sourceProperty;
  return prop;
}
