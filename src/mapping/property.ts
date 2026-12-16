import {
  type Diagnostic,
  type EnumMember,
  getEntityName,
  isArrayModelType,
  type Model,
  type ModelProperty,
  type Program,
  type Type,
} from "@typespec/compiler";
import {
  type Expression,
  type FieldExpression,
  resolveExpression,
} from "../expressions/index.js";
import { createDiagnostic } from "../lib.js";
import { allMappingRoots, propMappingFrom, propMappingWhen } from "../model.js";

/** A target property's `@Mapping.from` and `@Mapping.when`, resolved in one scope. */
export interface PropertyMapping {
  /**
   * The first `@Mapping.from` expression whose fields are all in scope. Undefined when the
   * property has none, or none resolves, which `diagnostics` reports.
   */
  from?: Expression;
  /** The `@Mapping.when` condition, if any. */
  when?: Expression;
  /** Whether the property has a `@Mapping.from`, whether or not it resolves. */
  declared: boolean;
  diagnostics: Diagnostic[];
}

/**
 * A target property's `@Mapping.from` and `@Mapping.when`, with field paths relative to
 * `scope`: the form at a mapping's root, or the model of the field the property's parent is
 * filled from. A target several forms fill has one `@Mapping.from` per form; the first whose
 * fields are all in `scope` is used. Inside a list of objects, `root` is the form, and a
 * field that isn't in `scope` is read from it as a `$$ROOT` field.
 */
export function resolveMappingProperty(
  program: Program,
  prop: ModelProperty,
  scope: Model,
  mapping: EnumMember,
  root?: Model,
): PropertyMapping {
  const options = root ? { root } : {};
  const diagnostics: Diagnostic[] = [];
  const links = propMappingFrom(program, prop);
  let from: Expression | undefined;
  let failed: Diagnostic[] | undefined;
  for (const link of links) {
    const resolved = resolveExpression(program, link, scope, options);
    const expression = resolved.expression;
    if (expression?.kind === "when" && !expression.else) {
      failed ??= [
        createDiagnostic({
          code: "mapping-from-when-without-else",
          target: link.node ?? prop,
          format: { target: describe(prop) },
        }),
      ];
      continue;
    }
    if (expression) {
      from = expression;
      break;
    }
    const unresolved = resolved.diagnostics.every(
      (d) => d.code === "simpler-forms/expression-field-unresolved",
    );
    if (!unresolved) failed ??= resolved.diagnostics;
  }
  if (!from && failed) diagnostics.push(...failed);
  else if (!from && links.length)
    diagnostics.push(
      createDiagnostic({
        code: "mapping-from-unresolved",
        target: prop,
        format: {
          mapping: mapping.name,
          target: describe(prop),
          source: links.map((link) => getEntityName(link.value)).join(" or "),
          context: scope.name || "an anonymous model",
        },
      }),
    );
  const [condition] = propMappingWhen(program, prop);
  const when =
    condition && resolveExpression(program, condition, scope, options);
  if (when) diagnostics.push(...when.diagnostics);
  return {
    ...(from ? { from } : {}),
    ...(when?.expression ? { when: when.expression } : {}),
    declared: links.length > 0,
    diagnostics,
  };
}

/** The root that names `form` with `@Mapping.for` in `mapping`. */
export function mappedFromRoot(
  program: Program,
  form: Model,
  mapping: EnumMember,
): Model | undefined {
  return allMappingRoots(program).find(
    (root) => root.mapping === mapping && root.form === form,
  )?.root;
}

/** Whether a type is a list, and the object it holds (directly or as each entry), if any. */
export function shapeOf(type: Type): { array: boolean; object?: Model } {
  if (type.kind !== "Model") return { array: false };
  if (isArrayModelType(type)) {
    const item = type.indexer!.value;
    return { array: true, object: item.kind === "Model" ? item : undefined };
  }
  return { array: false, object: type };
}

/**
 * The field an expression fills its target from: the expression itself, the value inside a
 * `Transform` or `Match`, or the `then` of a `When`, whose `else` is `otherwise`.
 */
export function filledFrom(expression: Expression): {
  field?: FieldExpression;
  otherwise?: FieldExpression;
} {
  switch (expression.kind) {
    case "field":
      return { field: expression };
    case "transform":
    case "match":
      return { field: filledFrom(expression.value).field };
    case "when":
      return {
        field: filledFrom(expression.then).field,
        otherwise: expression.else && filledFrom(expression.else).field,
      };
    default:
      return {};
  }
}

/** What a field fills: one item of a list is a single value or object; a slice is a list. */
export function selectedShape(field: FieldExpression) {
  const listed = shapeOf(field.property.type);
  return field.select && "index" in field.select
    ? { array: false, object: listed.object }
    : listed;
}

const describe = (prop: ModelProperty) =>
  prop.model?.name ? `${prop.model.name}.${prop.name}` : prop.name;
