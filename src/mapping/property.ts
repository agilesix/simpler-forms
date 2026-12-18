import {
  type Diagnostic,
  type Entity,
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
  type ResolveExpressionOptions,
  unwrapWhen,
} from "../expressions/index.js";
import { withoutNull } from "../expressions/comparison-types.js";
import { expressionFields } from "../expressions/fields.js";
import { createDiagnostic } from "../lib.js";
import { allMappingRoots, propMappingFrom } from "../model.js";

/** A target property's `@Mapping.from`, resolved in one scope. */
export interface PropertyMapping {
  /**
   * The expression of the first `@Mapping.from` whose fields are all in scope. Undefined when
   * the property has none, or none resolves, which `diagnostics` reports.
   */
  from?: Expression;
  /** The condition of that `@Mapping.from`, if it has one. */
  when?: Expression;
  /** Whether the property has a `@Mapping.from`, whether or not it resolves. */
  declared: boolean;
  diagnostics: Diagnostic[];
}

/**
 * A target property's `@Mapping.from`, with field paths relative to `scope`: the form at a
 * mapping's root, or the model of the field the property's parent is filled from. A target
 * several forms fill has one `@Mapping.from` per form; the first whose expression and
 * condition have all their fields in `scope` is used, and its condition decides at run time
 * whether the property is written. Inside a list of objects, `options.root` is the form, and a
 * field that isn't in `scope` is read from it as a `$$INPUT` field. There, the first link that
 * reads only the item is used, then the first that reads the form.
 */
export function resolveMappingProperty(
  program: Program,
  prop: ModelProperty,
  scope: Model,
  mapping: EnumMember,
  options: ResolveExpressionOptions = {},
): PropertyMapping {
  const diagnostics: Diagnostic[] = [];
  const links = propMappingFrom(program, prop);
  let chosen: { from: Expression; when?: Expression } | undefined;
  let outside: typeof chosen;
  for (const link of links) {
    const value = resolveExpression(program, link.value, scope, options);
    const when =
      link.condition && (unwrapWhen(program, link.condition) ?? link.condition);
    const condition =
      when &&
      resolveExpression(program, when, scope, {
        ...options,
        condition: "@Mapping.from's condition",
      });
    const problems = [...value.diagnostics, ...(condition?.diagnostics ?? [])];
    if (problems.length) {
      const unresolved = problems.every(
        (d) => d.code === "simpler-forms/expression-field-unresolved",
      );
      // Report a link for this form even when a later link resolves.
      if (!unresolved) diagnostics.push(...problems);
      continue;
    }
    const expression = value.expression!;
    if (expression.kind === "if" && !expression.else) {
      diagnostics.push(
        createDiagnostic({
          code: "mapping-from-if-without-else",
          target: link.value.node ?? prop,
          format: { target: describe(prop) },
        }),
      );
      continue;
    }
    const candidate = {
      from: expression,
      ...(condition?.expression ? { when: condition.expression } : {}),
    };
    const readsForm = [expression, condition?.expression].some(
      (e) => e && expressionFields(e).some((field) => field.root),
    );
    if (readsForm) outside ??= candidate;
    else chosen ??= candidate;
  }
  chosen ??= outside;
  if (!chosen && links.length && !diagnostics.length)
    diagnostics.push(
      createDiagnostic({
        code: "mapping-from-unresolved",
        target: prop,
        format: {
          mapping: mapping.name,
          target: describe(prop),
          source: links
            .map((link) => getEntityName(link.value.value as Entity))
            .join(" or "),
          context: scope.name || "an anonymous model",
        },
      }),
    );
  return {
    ...(chosen ?? {}),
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

/**
 * Whether a type is a list, and the object it is or lists, if any. A record, or a list of lists
 * or records, is a value, since a target can't map its entries one property at a time.
 */
export function shapeOf(type: Type): { array: boolean; object?: Model } {
  const inner = withoutNull(type);
  if (inner.kind !== "Model") return { array: false };
  if (isArrayModelType(inner))
    return { array: true, object: objectOf(inner.indexer!.value) };
  return { array: false, object: objectOf(inner) };
}

const objectOf = (type: Type): Model | undefined => {
  const inner = withoutNull(type);
  return inner.kind === "Model" && !inner.indexer ? inner : undefined;
};

/** Why an expression can't fill a target, for a diagnostic. */
export type FillProblem =
  | {
      code:
        "mapping-from-cardinality-mismatch" | "mapping-from-object-mismatch";
      field: FieldExpression;
      targetShape: string;
      sourceShape: string;
    }
  | { code: "mapping-from-object-value"; template: "Transform" | "Lookup" }
  | {
      code: "mapping-else-shape-mismatch";
      field: FieldExpression;
      otherwise: FieldExpression;
    };

/**
 * Why `expression` can't fill a target of type `type`, or undefined when it can. A field must
 * match the target's shape: a list or a single value, and an object or a value. A `Transform`
 * or `Lookup` can't fill an object. With `If`, it checks each branch.
 */
export function fillProblem(
  type: Type,
  expression: Expression,
): FillProblem | undefined {
  const to = shapeOf(type);
  const word = (shape: { array: boolean; object?: Model }) =>
    shape.array ? "a list" : shape.object ? "an object" : "a single value";
  const branch = (e: Expression): FillProblem | undefined => {
    if (e.kind === "transform" || e.kind === "lookup") {
      if (to.object)
        return {
          code: "mapping-from-object-value",
          template: e.kind === "transform" ? "Transform" : "Lookup",
        };
      const inner = filledFrom(e.value).field;
      const shape = inner && selectedShape(inner);
      return inner && shape!.array !== to.array
        ? {
            code: "mapping-from-cardinality-mismatch",
            field: inner,
            targetShape: word(to),
            sourceShape: word(shape!),
          }
        : undefined;
    }
    if (e.kind !== "field") return undefined;
    const shape = selectedShape(e);
    if (shape.array === to.array && !shape.object === !to.object)
      return undefined;
    if (shape.array !== to.array)
      return {
        code: "mapping-from-cardinality-mismatch",
        field: e,
        targetShape: word(to),
        sourceShape: word(shape),
      };
    // Name what each list contains, since both sides are lists.
    const items = (shape: { object?: Model }) =>
      shape.object ? "a list of objects" : "a list of values";
    return {
      code: "mapping-from-object-mismatch",
      field: e,
      targetShape: to.array ? items(to) : word(to),
      sourceShape: shape.array ? items(shape) : word(shape),
    };
  };
  // Check each branch of an If, including the branches of a nested If.
  const check = (e: Expression): FillProblem | undefined => {
    if (e.kind !== "if") return branch(e);
    const then = check(e.then);
    if (then || !e.else) return then;
    const otherwise = check(e.else);
    const field = filledFrom(e.then).field;
    return otherwise && "field" in otherwise && field
      ? {
          code: "mapping-else-shape-mismatch",
          field,
          otherwise: otherwise.field,
        }
      : otherwise;
  };
  return check(expression);
}

/**
 * The field an expression fills its target from: the expression itself, the value inside a
 * `Transform` or `Lookup`, or the `then` of an `If`, whose `else` is `otherwise`.
 */
export function filledFrom(expression: Expression): {
  field?: FieldExpression;
  otherwise?: FieldExpression;
} {
  switch (expression.kind) {
    case "field":
      return { field: expression };
    case "transform":
    case "lookup":
      return { field: filledFrom(expression.value).field };
    case "if":
      return {
        field: filledFrom(expression.then).field,
        otherwise: expression.else && filledFrom(expression.else).field,
      };
    default:
      return {};
  }
}

/** What a field fills: one item of a list has the item's shape; a slice is a list. */
export function selectedShape(field: FieldExpression) {
  const type = withoutNull(field.property.type);
  return field.select && "index" in field.select
    ? type.kind === "Model" && isArrayModelType(type)
      ? shapeOf(type.indexer!.value)
      : { array: false }
    : shapeOf(type);
}

const describe = (prop: ModelProperty) =>
  prop.model?.name ? `${prop.model.name}.${prop.name}` : prop.name;
