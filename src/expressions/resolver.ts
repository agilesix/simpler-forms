import {
  type DecoratorArgument,
  type Diagnostic,
  type DiagnosticTarget,
  getNamespaceFullName,
  getTypeName,
  type Model,
  type ModelProperty,
  type Program,
  type Tuple,
  type Type,
  type Value,
} from "@typespec/compiler";
import { behind } from "../layout.js";
import { createDiagnostic } from "../lib.js";
import { comparisonType } from "./comparison-types.js";
import { conditionProblem } from "./condition-types.js";
import {
  declaredTransformSets,
  type MappingSelection,
  modelProperties,
} from "../model.js";
import {
  argumentSyntax,
  expand,
  type Syntax,
  tupleSyntax,
  typeRouteOf,
} from "./syntax.js";
import type {
  ComparisonOperator,
  ComparisonType,
  Expression,
  FieldExpression,
  ListExpression,
  LiteralValue,
} from "./types.js";

/**
 * Read `argument`, one of a decorator application's `args`, as an expression whose fields are
 * relative to `inputs`. Each field's path starts at the first input that contains it, directly
 * or below one of the input's object properties, and `Path<[Form.applicant, Applicant.name]>`
 * names each step from there. Inside `Each` and `Filter`, fields are read from the list's
 * item model, or from `inputs` as `$$INPUT` fields when the item model doesn't contain them.
 * A `::type` route, such as `Form.applicant::type.name`, is an error.
 *
 * With `options.root`, `inputs` are the item model of a list in `root`, and a field that isn't
 * in them is read from `root` as a `$$INPUT` field.
 *
 * Returns the expression, or the diagnostics that explain why it isn't one.
 */
export function resolveExpression(
  program: Program,
  argument: DecoratorArgument,
  inputs: Model | Model[],
  options: ResolveExpressionOptions = {},
): { expression?: Expression; diagnostics: Diagnostic[] } {
  const diagnostics: Diagnostic[] = [];
  const fallback: DiagnosticTarget = argument.node ?? argument.value;
  const transforms = declaredTransformSets(program);
  const roots = Array.isArray(inputs) ? inputs : [inputs];
  const outer = options.root ? [options.root] : roots;

  const report = (
    code: Parameters<typeof createDiagnostic>[0]["code"],
    syntax: Syntax | undefined,
    format: Record<string, string>,
    messageId?: string,
  ) =>
    diagnostics.push(
      createDiagnostic({
        code,
        target: syntax?.node ?? fallback,
        format,
        ...(messageId ? { messageId } : {}),
      } as Parameters<typeof createDiagnostic>[0]),
    );

  /** `expression`, or undefined with a diagnostic when it can't be true or false. */
  const condition = (
    expression: Expression | undefined,
    syntax: Syntax | undefined,
    name: string,
  ): Expression | undefined => {
    const problem =
      expression && conditionProblem(program, expression, describeExpression);
    if (!problem) return expression;
    report(
      "expression-condition-not-boolean",
      syntax,
      { condition: name, ...problem.format },
      problem.messageId,
    );
    return undefined;
  };

  const read = (
    entity: Type | Value | undefined,
    syntax: Syntax | undefined,
    scope: Scope,
  ): Expression | undefined => {
    if (!entity) return undefined;
    if (entity.entityKind === "Value")
      return { kind: "literal", value: plain(entity) };
    const type = entity;
    switch (type.kind) {
      case "ModelProperty":
        return field(type, syntax, scope);
      case "String":
      case "Number":
      case "Boolean":
        return { kind: "literal", value: type.value };
      case "EnumMember":
        return { kind: "literal", value: type.value ?? type.name };
      case "Intrinsic":
        if (type.name === "null") return { kind: "literal", value: null };
        break;
      case "Tuple":
        return list(type, syntax, scope);
      case "Model":
        return template(type, syntax, scope);
    }
    report("expression-invalid", syntax, { type: getTypeName(type) });
    return undefined;
  };

  const list = (
    tuple: Tuple,
    syntax: Syntax | undefined,
    scope: Scope,
  ): ListExpression | undefined => {
    const values = tupleSyntax(program, syntax, tuple.values.length);
    const items = tuple.values.map((value, i) => read(value, values[i], scope));
    return items.every((item) => item)
      ? { kind: "list", items: items as Expression[] }
      : undefined;
  };

  const field = (
    property: ModelProperty,
    syntax: Syntax | undefined,
    scope: Scope,
    select?: MappingSelection,
    route?: PathRoute,
  ): FieldExpression | undefined => {
    const typeRoute = !route && syntax && typeRouteOf(program, syntax);
    if (typeRoute) {
      report("expression-type-route", syntax, { route: typeRoute });
      return undefined;
    }
    const steps = route ? route.steps.map((p) => p.name) : [property.name];
    // Check the path's first step as well as its last: `Path<[A.person, Person.name]>`
    // doesn't read `B.person.name`.
    const startsAtHead = (path: ModelProperty[]) =>
      !route || sameProperty(path[path.length - steps.length], route.steps[0]);
    const found = (models: Model[], direct: boolean, root?: true) => {
      for (const input of models) {
        const path = locate(input, steps, property, startsAtHead, !direct);
        if (path)
          return {
            kind: "field" as const,
            property,
            input,
            path,
            ...(select ? { select } : {}),
            ...(root ? { root } : {}),
          };
      }
      return undefined;
    };
    const direct = !!options.direct;
    const result =
      found(scope.models, !scope.item && direct) ??
      (scope.item ? found(outer, direct, true) : undefined);
    if (!result)
      report("expression-field-unresolved", syntax, {
        field: route ? describePath(route.steps) : describe(property),
        input: scope.name,
      });
    return result;
  };

  /** A `Path<[…]>` as a field. */
  const path = (
    model: Model,
    syntax: Syntax | undefined,
    scope: Scope,
    select?: MappingSelection,
  ): FieldExpression | undefined => {
    const result = pathSteps(program, model, syntax);
    if ("code" in result) {
      report(result.code, result.syntax, result.format);
      return undefined;
    }
    const { steps } = result;
    return field(steps[steps.length - 1], syntax, scope, select, { steps });
  };

  /** A `ModelProperty` or `Path<[…]>` read as a field, or undefined for any other type. */
  const source = (
    type: Type | Value | undefined,
    syntax: Syntax | undefined,
    scope: Scope,
    select?: MappingSelection,
  ): FieldExpression | undefined => {
    if (type?.entityKind !== "Type") return undefined;
    if (type.kind === "ModelProperty")
      return field(type, syntax, scope, select);
    if (type.kind === "Model" && isPath(type))
      return path(type, syntax, scope, select);
    report("expression-invalid", syntax, { type: getTypeName(type) });
    return undefined;
  };

  const template = (
    model: Model,
    syntax: Syntax | undefined,
    scope: Scope,
  ): Expression | undefined => {
    if (isWhen(model)) {
      report("expression-when-misplaced", syntax, {});
      return undefined;
    }
    const namespace = model.namespace && getNamespaceFullName(model.namespace);
    const args = model.templateMapper?.args;
    const word =
      args && namespace === "SimplerForms" && WORDS.has(model.name)
        ? model.name
        : undefined;
    if (!word || !args) {
      report("expression-invalid", syntax, { type: getTypeName(model) });
      return undefined;
    }
    const nodes = argumentSyntax(program, model, syntax);
    const arg = (i: number) => unwrap(args[i]);
    const sub = (i: number, at: Scope = scope) => read(arg(i), nodes[i], at);
    const given = (i: number) => {
      const a = arg(i);
      return !(
        a?.entityKind === "Type" &&
        a.kind === "Intrinsic" &&
        a.name === "never"
      );
    };

    switch (word) {
      case "Path":
        return path(model, syntax, scope);
      case "Item":
      case "Slice": {
        const [first, second] = [arg(1), arg(2)].map(numberOf);
        const negative = [first, second].find((n) => n !== undefined && n < 0);
        if (word === "Slice" && negative !== undefined) {
          report("expression-slice-negative", nodes[first! < 0 ? 1 : 2], {
            bound: String(negative),
          });
          return undefined;
        }
        const select: MappingSelection =
          word === "Item"
            ? { index: first ?? 0 }
            : second === undefined
              ? { start: first ?? 0 }
              : { start: first ?? 0, stop: second };
        const found = source(arg(0), nodes[0], scope, select);
        if (found && !listed(found.property)) {
          report("expression-not-a-list", nodes[0], {
            template: word,
            field: describe(found.property),
          });
          return undefined;
        }
        return found;
      }
      case "Each":
      case "Filter": {
        const items = sub(0);
        if (!items) return undefined;
        const item = itemModel(items, word, nodes[0]);
        if (item === null) return undefined;
        const inner: Scope = {
          models: item ? [item] : [],
          name: `the items of ${describeExpression(items)}`,
          item: true,
        };
        if (word === "Each") {
          if (!given(1)) return { kind: "each", items };
          const value = sub(1, inner);
          return value && { kind: "each", items, return: value };
        }
        const where = condition(sub(1, inner), nodes[1], "Filter's Where");
        return where && { kind: "filter", items, where };
      }
      case "Count": {
        const items = sub(0);
        if (!items || itemModel(items, word, nodes[0]) === null)
          return undefined;
        return { kind: "count", items };
      }
      case "Is": {
        const [left, right] = [sub(0), sub(2)];
        const operator = literalOf(arg(1)) as ComparisonOperator;
        if (operator === "in" && right?.kind === "literal") {
          report("expression-in-not-a-list", nodes[2], {});
          return undefined;
        }
        if (!left || !right) return undefined;
        const member = given(3) ? arg(3) : undefined;
        const items =
          operator === "in" && right.kind === "list"
            ? tupleSyntax(program, nodes[2], right.items.length)
            : [];
        const { as, problems } = comparisonType(
          program,
          {
            left: { expression: left, node: nodes[0] },
            right: { expression: right, node: nodes[2] },
            ...(right.kind === "list" && operator === "in"
              ? {
                  items: right.items.map((expression, i) => ({
                    expression,
                    node: items[i] ?? nodes[2],
                  })),
                }
              : {}),
          },
          operator,
          {
            type:
              member?.entityKind === "Type" && member.kind === "EnumMember"
                ? (member.name as ComparisonType)
                : undefined,
            node: nodes[3],
          },
          describeExpression,
        );
        for (const p of problems) report(p.code, p.node, p.format, p.messageId);
        if (problems.length) return undefined;
        return { kind: "is", left, operator, right, ...(as ? { as } : {}) };
      }
      case "Exists": {
        const value = sub(0);
        return value && { kind: "exists", value };
      }
      case "Not": {
        const negated = condition(sub(0), nodes[0], "Not's condition");
        return negated && { kind: "not", condition: negated };
      }
      case "And":
      case "Or": {
        const tuple = arg(0);
        const items =
          tuple?.entityKind === "Type" && tuple.kind === "Tuple"
            ? tupleSyntax(program, nodes[0], tuple.values.length)
            : [];
        const conditions = entries(0)?.map((e, i) =>
          condition(e, items[i] ?? nodes[0], `Each condition of ${word}`),
        );
        if (!conditions?.every((c) => c)) return undefined;
        return {
          kind: word === "And" ? "and" : "or",
          conditions: conditions as Expression[],
        };
      }
      case "If": {
        const [test, then] = [
          condition(sub(0), nodes[0], "If's condition"),
          sub(1),
        ];
        const otherwise = given(2) ? sub(2) : undefined;
        if (!test || !then || (given(2) && !otherwise)) return undefined;
        return {
          kind: "if",
          condition: test,
          then,
          ...(otherwise ? { else: otherwise } : {}),
        };
      }
      case "Lookup": {
        const value = sub(0);
        const table = arg(1);
        const dollar = table && dollarKey(plain(table));
        if (table?.entityKind === "Value" && dollar) {
          report("expression-lookup-entry-word", nodes[1], { key: dollar });
          return undefined;
        }
        const from = sub(1);
        if (from && !tableLike(from)) {
          report("expression-lookup-not-a-table", nodes[1], {
            table:
              from.kind === "literal"
                ? JSON.stringify(from.value)
                : from.kind === "list"
                  ? "a tuple"
                  : describeExpression(from),
          });
          return undefined;
        }
        const otherwise = given(2) ? sub(2) : undefined;
        if (!value || !from || (given(2) && !otherwise)) return undefined;
        return {
          kind: "lookup",
          value,
          in: from,
          ...(otherwise ? { else: otherwise } : {}),
        };
      }
      case "Sum":
      case "Multiply": {
        const values = sub(0);
        if (!values || itemModel(values, word, nodes[0]) === null)
          return undefined;
        return { kind: word === "Sum" ? "sum" : "multiply", values };
      }
      case "Subtract": {
        const [value, minus] = [sub(0), entries(1)];
        if (!value || !minus) return undefined;
        if (!minus.length) {
          report("expression-too-few-values", nodes[1], { template: word });
          return undefined;
        }
        return { kind: "subtract", value, minus };
      }
      case "Divide": {
        const [value, by] = [sub(0), sub(1)];
        return value && by && { kind: "divide", value, by };
      }
      case "Round": {
        const value = sub(0);
        return value && { kind: "round", value, places: numberOf(arg(1)) ?? 0 };
      }
      case "Transform": {
        const member = arg(0);
        if (member?.entityKind !== "Type" || member.kind !== "EnumMember")
          return undefined;
        if (!transforms.has(member.enum)) {
          report("expression-transform-undeclared", nodes[0], {
            transform: member.name,
            enumName: member.enum.name,
          });
          return undefined;
        }
        const value = sub(1);
        const params = plain(arg(2) as Value) as Record<string, LiteralValue>;
        return (
          value && {
            kind: "transform",
            name: String(member.value ?? member.name),
            member,
            value,
            ...(Object.keys(params).length ? { params } : {}),
          }
        );
      }
    }
    return undefined;

    /** The entries of a tuple argument, each read as an expression. */
    function entries(i: number): Expression[] | undefined {
      const tuple = arg(i);
      if (tuple?.entityKind !== "Type" || tuple.kind !== "Tuple") {
        report("expression-invalid", nodes[i], {
          type: tuple?.entityKind === "Type" ? getTypeName(tuple) : "value",
        });
        return undefined;
      }
      return list(tuple, nodes[i], scope)?.items;
    }
  };

  /**
   * The model of a list expression's items: undefined for a list of values, and null, with a
   * diagnostic, for a field that isn't a list.
   */
  const itemModel = (
    items: Expression,
    template: string,
    syntax: Syntax | undefined,
  ): Model | undefined | null => {
    switch (items.kind) {
      case "field": {
        if (items.select && "index" in items.select) break;
        if (!listed(items.property)) break;
        return behind(withoutNull(items.property.type));
      }
      case "filter":
        return itemModel(items.items, template, syntax);
      case "each":
        return items.return
          ? undefined
          : itemModel(items.items, template, syntax);
      default:
        return undefined;
    }
    report("expression-not-a-list", syntax, {
      template,
      field: describeExpression(items),
    });
    return null;
  };

  const top = argument.node && {
    node: argument.node,
    bindings: new Map<string, Syntax>(),
  };
  const syntax = top && expand(program, top);
  const value = read(argument.value, syntax, {
    models: roots,
    name: roots.map((r) => r.name || "an anonymous model").join(" or "),
    ...(options.root ? { item: true as const } : {}),
  });
  const expression = options.condition
    ? condition(value, syntax, options.condition)
    : value;
  return diagnostics.length || !expression
    ? { diagnostics }
    : { expression, diagnostics };
}

/** Options for `resolveExpression`. */
export interface ResolveExpressionOptions {
  /** The model that contains the list of `inputs` items, such as the form. */
  root?: Model;
  /**
   * Read a field only as a property of `inputs` (or of `root`), or a path from one, and never
   * from a model inside them. Inside `Each` and `Filter`, a field can be any field in the item's
   * model.
   */
  direct?: boolean;
  /**
   * Read the expression as a condition, which must be true or false. The string names the
   * condition in a diagnostic, e.g. `@Mapping.from's condition`.
   */
  condition?: string;
}

/**
 * The models fields are read from, and their name for diagnostics. `item` is true inside
 * `Each` and `Filter`, where a field the item model doesn't contain is read from the inputs.
 */
interface Scope {
  models: Model[];
  name: string;
  item?: true;
}

const WORDS = new Set([
  "Path",
  "Item",
  "Slice",
  "Each",
  "Filter",
  "Count",
  "Is",
  "Exists",
  "And",
  "Or",
  "Not",
  "If",
  "Lookup",
  "Sum",
  "Subtract",
  "Multiply",
  "Divide",
  "Round",
  "Transform",
]);

/**
 * The properties from `input` to `property`: `steps` from `input` itself, or with `nested`,
 * from an object property below it, depth first. Undefined when neither reaches `property`,
 * or `accept` rejects every path that does.
 */
function locate(
  input: Model,
  steps: string[],
  property: ModelProperty,
  accept: (path: ModelProperty[]) => boolean,
  nested: boolean,
  prefix: ModelProperty[] = [],
  seen: Model[] = [],
): ModelProperty[] | undefined {
  const direct = walk(input, steps);
  if (
    direct &&
    sameProperty(direct.at(-1)!, property) &&
    accept([...prefix, ...direct])
  )
    return [...prefix, ...direct];
  if (!nested) return undefined;
  for (const prop of modelProperties(input)) {
    const inner = objectOf(prop.type);
    if (!inner || seen.includes(inner) || inner === input) continue;
    const below = locate(
      inner,
      steps,
      property,
      accept,
      true,
      [...prefix, prop],
      [...seen, input],
    );
    if (below) return below;
  }
  return undefined;
}

/** The properties `steps` name from `model`, through object properties. */
function walk(model: Model, steps: string[]): ModelProperty[] | undefined {
  const path: ModelProperty[] = [];
  let current: Model | undefined = model;
  for (const step of steps) {
    const prop: ModelProperty | undefined =
      current && modelProperties(current).find((p) => p.name === step);
    if (!prop) return undefined;
    path.push(prop);
    current = objectOf(prop.type);
  }
  return path;
}

/**
 * A property's model type, or undefined for a list or a non-model type. A union of one model
 * and `null`, such as `Applicant | null`, is that model.
 */
const objectOf = (type: Type): Model | undefined => {
  const inner = withoutNull(type);
  return inner.kind === "Model" && !inner.indexer ? inner : undefined;
};

/** A type without `| null`: `Applicant` for `Applicant | null`. */
function withoutNull(type: Type): Type {
  if (type.kind !== "Union") return type;
  const variants = [...type.variants.values()]
    .map((v) => v.type)
    .filter((t) => !(t.kind === "Intrinsic" && t.name === "null"));
  return variants.length === 1 ? variants[0] : type;
}

const isList = (type: Type) => {
  const inner = withoutNull(type);
  return inner.kind === "Model" && !!inner.indexer;
};

const listed = (prop: ModelProperty) => isList(prop.type);

/**
 * Whether `Lookup`'s `In` can be an object: a literal object, a field whose type is a model
 * or record, or a word whose type isn't known until it runs, such as `If`.
 */
function tableLike(e: Expression): boolean {
  switch (e.kind) {
    case "literal":
      return isObject(e.value);
    case "list":
      return false;
    case "field": {
      if (e.select && "start" in e.select) return false;
      const listedType = withoutNull(e.property.type);
      const type =
        e.select && listedType.kind === "Model" && listedType.indexer
          ? withoutNull(listedType.indexer.value)
          : listedType;
      return (
        type.kind === "Model" &&
        (!type.indexer || type.indexer.key.name === "string")
      );
    }
    default:
      return true;
  }
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** The first key that starts with `$` in a literal object, at any depth. */
function dollarKey(value: unknown): string | undefined {
  if (Array.isArray(value)) {
    for (const item of value) {
      const key = dollarKey(item);
      if (key) return key;
    }
    return undefined;
  }
  if (!isObject(value)) return undefined;
  for (const [key, entry] of Object.entries(value)) {
    if (key.startsWith("$")) return key;
    const inner = dollarKey(entry);
    if (inner) return inner;
  }
  return undefined;
}

/** Whether a model is an instance of `Path<…>`. */
export const isPath = (model: Model) =>
  model.name === "Path" &&
  !!model.templateMapper &&
  !!model.namespace &&
  getNamespaceFullName(model.namespace) === "SimplerForms";

/** Whether a type is an instance of `When<…>`, a decorator's condition. */
export const isWhen = (type: Type | Value | undefined): boolean =>
  type?.entityKind === "Type" &&
  type.kind === "Model" &&
  type.name === "When" &&
  !!type.templateMapper &&
  !!type.namespace &&
  getNamespaceFullName(type.namespace) === "SimplerForms";

/**
 * The condition inside a `When<…>` decorator argument, with the syntax of `When`'s argument,
 * so a diagnostic underlines the condition rather than the whole `When<…>`. Undefined when
 * the argument isn't a `When`.
 */
export function unwrapWhen(
  program: Program,
  argument: DecoratorArgument,
): DecoratorArgument | undefined {
  const when = argument.value as Model;
  if (!isWhen(when)) return undefined;
  const condition = unwrap(when.templateMapper!.args[0]);
  if (!condition) return undefined;
  const [syntax] = argumentSyntax(
    program,
    when,
    argument.node && { node: argument.node, bindings: new Map() },
  );
  return {
    value: condition,
    jsValue: condition,
    node: syntax?.node ?? argument.node,
  };
}

/** The properties of a `Path<[…]>`, in order. */
interface PathRoute {
  steps: ModelProperty[];
}

/** A path's steps as written: `Path<[Form.applicant, Applicant.name]>`. */
export const describePath = (steps: ModelProperty[]) =>
  `Path<[${steps.map(describe).join(", ")}]>`;

/**
 * The steps of a `Path<[…]>`, or the diagnostic that explains why they aren't a path. Each
 * step after the first must be a property of the previous step's model, unwrapping `| null`,
 * and no step but the last can be a list.
 */
export function pathSteps(
  program: Program,
  model: Model,
  syntax: Syntax | undefined,
):
  | { steps: ModelProperty[] }
  | {
      code:
        | "expression-path-invalid"
        | "expression-path-through-list"
        | "expression-path-step-unrelated";
      syntax: Syntax | undefined;
      format: Record<string, string>;
    } {
  const tuple = unwrap(model.templateMapper?.args[0]);
  const values =
    tuple?.entityKind === "Type" && tuple.kind === "Tuple" ? tuple.values : [];
  const nodes = tupleSyntax(
    program,
    argumentSyntax(program, model, syntax)[0],
    values.length,
  );
  if (!values.length || values.some((v) => v.kind !== "ModelProperty"))
    return { code: "expression-path-invalid", syntax, format: {} };
  const steps = values as ModelProperty[];
  for (let i = 1; i < steps.length; i++) {
    const [previous, step] = [steps[i - 1], steps[i]];
    const at = nodes[i] ?? syntax;
    if (isList(previous.type))
      return {
        code: "expression-path-through-list",
        syntax: at,
        format: { previous: describe(previous) },
      };
    const inner = objectOf(previous.type);
    if (!inner || !modelProperties(inner).some((p) => sameProperty(p, step)))
      return {
        code: "expression-path-step-unrelated",
        syntax: at,
        format: {
          step: describe(step),
          previous: describe(previous),
          type: inner?.name || getTypeName(previous.type),
        },
      };
  }
  return { steps };
}

/** The same property, or one copied from the other by a spread, `is`, or `OmitProperties`. */
function sameProperty(found: ModelProperty, wanted: ModelProperty): boolean {
  for (let p: ModelProperty | undefined = found; p; p = p.sourceProperty)
    if (p === wanted) return true;
  for (let p: ModelProperty | undefined = wanted; p; p = p.sourceProperty)
    if (p === found) return true;
  return false;
}

/** Unwrap an indeterminate template argument, such as a literal, to its type. */
function unwrap(
  arg: Type | Value | { entityKind: "Indeterminate"; type: Type } | undefined,
): Type | Value | undefined {
  return arg?.entityKind === "Indeterminate" ? arg.type : arg;
}

/** The number a `valueof int32` argument is, or undefined for `null`. */
function numberOf(arg: Type | Value | undefined): number | undefined {
  if (arg?.entityKind === "Value" && arg.valueKind === "NumericValue")
    return arg.value.asNumber() ?? undefined;
  if (arg?.entityKind === "Type" && arg.kind === "Number") return arg.value;
  return undefined;
}

/** The string a `valueof` string argument is. */
function literalOf(arg: Type | Value | undefined): string | undefined {
  if (arg?.entityKind === "Value" && arg.valueKind === "StringValue")
    return arg.value;
  if (arg?.entityKind === "Type" && arg.kind === "String") return arg.value;
  return undefined;
}

/** A value as plain JSON: enum members as their value, numbers as JS numbers. */
function plain(value: Value | Type | undefined): LiteralValue {
  if (!value) return null;
  if (value.entityKind === "Type")
    return value.kind === "String" ||
      value.kind === "Number" ||
      value.kind === "Boolean"
      ? value.value
      : null;
  switch (value.valueKind) {
    case "StringValue":
    case "BooleanValue":
      return value.value;
    case "NumericValue":
      return value.value.asNumber();
    case "NullValue":
      return null;
    case "EnumValue":
      return value.value.value ?? value.value.name;
    case "ArrayValue":
      return value.values.map(plain);
    case "ObjectValue":
      return Object.fromEntries(
        [...value.properties.values()].map((p) => [p.name, plain(p.value)]),
      );
    default:
      return null;
  }
}

const describe = (prop: ModelProperty) =>
  prop.model?.name ? `${prop.model.name}.${prop.name}` : prop.name;

/** An expression's name in a diagnostic: a field's path, `Item<codes, 0>`, or its word. */
function describeExpression(e: Expression): string {
  if (e.kind !== "field") return e.kind;
  const path = e.path.map((p) => p.name).join(".");
  if (!e.select) return path;
  if ("index" in e.select) return `Item<${path}, ${e.select.index}>`;
  const stop = e.select.stop === undefined ? "" : `, ${e.select.stop}`;
  return `Slice<${path}, ${e.select.start}${stop}>`;
}
