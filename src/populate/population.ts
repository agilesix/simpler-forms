import {
  type Diagnostic,
  type EnumMember,
  type Model,
  type ModelProperty,
  type Program,
  type Type,
} from "@typespec/compiler";
import {
  type Expression,
  expressionJson,
  type FieldExpression,
  resolveExpression,
} from "../expressions/index.js";
import { behind, isList } from "../layout.js";
import { withoutNull } from "../expressions/comparison-types.js";
import { createDiagnostic } from "../lib.js";
import { modelProperties } from "../model.js";
import { type NumberKind, numberKind } from "./numbers.js";
import {
  populationStages,
  populationSources,
  type ValueDeclaration,
  valueDeclarations,
} from "./registrations.js";
import {
  inferStage,
  nestedFieldPath,
  resolveCondition,
  sourcesRead,
} from "./value.js";

/** A `@Populate.value` at one place in a form. */
export interface Population {
  /** The populated property, as the form uses it here. */
  property: ModelProperty;
  /** The properties from the form down to `property`, `property` last. */
  path: ModelProperty[];
  /**
   * The innermost list that contains the field: the value runs once per item. `path` is the
   * properties from the form down to the list, and `item` is the item's model.
   */
  list?: { path: ModelProperty[]; item: Model };
  /**
   * The expression, with each field read from one of three inputs: `list.item`, with a path
   * from the item; the form, with a path from the form; or the `@Populate.sources` model.
   * Fields inside `Each` and `Filter` are read from the list's items, as in any expression.
   */
  expression: Expression;
  /**
   * The expression's `$`-JSON, with property names from `ResolvePopulationOptions.name`. A
   * source field and a form field with the same path are written the same way, so read
   * `expression` to tell them apart.
   */
  json: unknown;
  /**
   * `@Populate.value`'s condition, with fields read like `expression`'s, and its `$`-JSON. Write
   * the value only when the condition is true.
   */
  when?: { expression: Expression; json: unknown };
  /**
   * The stage it runs in: the latest stage among the sources and populated fields in
   * `expression` and `when`, or the first.
   */
  stage: EnumMember;
  /** The `@Populate.sources` properties in `expression` and `when`, in order. */
  sources: ModelProperty[];
  /** The other populated fields in `expression` and `when`. Each runs before this value. */
  dependsOn: Population[];
  /** 1 when it reads no populated field, otherwise one more than the highest of `dependsOn`. */
  order: number;
  /** The populated field's type, or its item type for a list, and how a number is written into it. */
  result: { type: Type; number?: NumberKind };
}

/** Options for `resolvePopulation`. */
export interface ResolvePopulationOptions {
  /** The name each property in a field path is written under in `json`. Defaults to its TypeSpec name. */
  name?: (property: ModelProperty) => string;
}

/** A model the walk is inside: the properties from the form down to it, and whether a list is among them. */
interface Scope {
  model: Model;
  path: ModelProperty[];
  inList: boolean;
}

/**
 * Every `@Populate.value` in `form`, at each place the form uses its model, in the order the
 * form declares them. Returns the problems with values that can't be read at their place,
 * such as a path that starts at a model this place isn't inside.
 */
export function resolvePopulation(
  p: Program,
  form: Model,
  options: ResolvePopulationOptions = {},
): { populations: Population[]; diagnostics: Diagnostic[] } {
  const populations: Population[] = [];
  const diagnostics: Diagnostic[] = [];
  const stages = populationStages(p);
  const sources = populationSources(p);
  if (!stages) return { populations, diagnostics };

  /** The places each population reads, as keys of property names from the form. */
  const reads = new Map<Population, Read[]>();

  /**
   * Place `declaration`, which writes `prop` at `path`. Its fields are read from `scopes`, the
   * models that contain the decorated property.
   */
  const place = (
    prop: ModelProperty,
    declaration: ValueDeclaration,
    path: ModelProperty[],
    scopes: Scope[],
    list: Population["list"],
  ) => {
    // Keep the first value at a path. `checkPopulation` reports the second.
    if (populations.some((x) => names(x.path) === names(path))) return;
    const argument = declaration.value;
    const inputs = [
      ...[...scopes].reverse().map((s) => s.model),
      ...(sources ? [sources] : []),
    ];
    const resolved = resolveExpression(p, argument, inputs);
    const condition = resolveCondition(p, declaration.condition, inputs);
    if (!resolved.expression || (condition && !condition.expression)) {
      diagnostics.push(
        ...resolved.diagnostics,
        ...(condition?.diagnostics ?? []),
      );
      return;
    }
    const scopeOf = new Map(scopes.map((s) => [s.model, s]));
    let problem = false;
    const reroot = (field: FieldExpression): FieldExpression => {
      if (field.input === sources) return field;
      const scope = scopeOf.get(field.input)!;
      const at = [...scope.path, ...field.path];
      // A `$$INPUT` field inside `Each` or `Filter` keeps its path from the form.
      if (field.root && !scope.inList)
        return { ...field, input: form, path: at };
      if (!field.root && list && startsWith(scope.path, list.path))
        return { ...field, input: list.item, path: at.slice(list.path.length) };
      if (scope.inList) {
        problem = true;
        diagnostics.push(
          createDiagnostic({
            code: "populate-read-across-list",
            target: argument.node ?? prop,
            format: {
              name: prop.name,
              list: names(list!.path),
              field: names(at),
            },
          }),
        );
      }
      // A value that runs once per item writes a form field as `$$INPUT.<path>`.
      return {
        ...field,
        input: form,
        path: at,
        ...(list ? { root: true } : {}),
      };
    };
    const expression = mapFields(resolved.expression, reroot);
    const when = condition && mapFields(condition.expression!, reroot);
    if (problem) return;
    const absolute = (field: FieldExpression) =>
      field.input === sources
        ? undefined
        : field.input === form
          ? field.path
          : [...list!.path, ...field.path];
    const read = [expression, ...(when ? [when] : [])];
    const found = sourcesRead(p, read);
    const declared = withoutNull(prop.type);
    const type = isList(declared)
      ? (declared as Model).indexer!.value
      : prop.type;
    const population: Population = {
      property: prop,
      path,
      ...(list ? { list } : {}),
      expression,
      json: expressionJson(expression, options),
      ...(when
        ? { when: { expression: when, json: expressionJson(when, options) } }
        : {}),
      stage: inferStage(p, stages, found),
      sources: found,
      dependsOn: [],
      order: 1,
      result: { type, ...optional("number", numberKind(p, type)) },
    };
    populations.push(population);
    reads.set(
      population,
      read.flatMap((e) =>
        placesRead(e, absolute).map(({ path, whole }) => ({
          key: names(path),
          whole,
        })),
      ),
    );
  };

  const isListOfLists = (type: Type) =>
    isList(type) && isList(withoutNull((type as Model).indexer!.value));
  // Whether a type, or a model in it, has a populated field.
  const containsPopulated = (type: Type, seen = new Set<Model>()): boolean => {
    const inner = withoutNull(type);
    if (inner.kind !== "Model") return false;
    if (inner.indexer) return containsPopulated(inner.indexer.value, seen);
    if (seen.has(inner)) return false;
    seen.add(inner);
    return modelProperties(inner).some(
      (prop) =>
        valueDeclarations(prop).length > 0 ||
        containsPopulated(prop.type, seen),
    );
  };

  const walk = (scopes: Scope[], list: Population["list"]) => {
    const scope = scopes.at(-1)!;
    for (const prop of modelProperties(scope.model)) {
      const path = [...scope.path, prop];
      for (const declaration of valueDeclarations(prop)) {
        if (!declaration.field) {
          place(prop, declaration, path, scopes, list);
          continue;
        }
        // `checkPopulation` reports a nested field that doesn't resolve.
        const nested = nestedFieldPath(p, prop, declaration.field).path;
        if (nested)
          place(
            nested.at(-1)!,
            declaration,
            [...path, ...nested],
            scopes,
            list,
          );
      }
      const type = withoutNull(prop.type);
      if (isListOfLists(type) && containsPopulated(type))
        diagnostics.push(
          createDiagnostic({
            code: "populate-list-of-lists",
            target: prop,
            format: { name: names(path) },
          }),
        );
      const inner = behind(type);
      if (!inner || scopes.some((s) => s.model === inner)) continue;
      const listed = isList(type);
      walk(
        [...scopes, { model: inner, path, inList: scope.inList || listed }],
        listed ? { path, item: inner } : list,
      );
    }
  };
  walk([{ model: form, path: [], inList: false }], undefined);

  const byKey = new Map(populations.map((x) => [names(x.path), x]));
  for (const population of populations) {
    const own = names(population.path);
    const deps = new Set<Population>();
    for (const read of reads.get(population)!)
      for (const [key, other] of byKey)
        if (
          key !== own &&
          (key === read.key ||
            read.key.startsWith(`${key}.`) ||
            (read.whole && key.startsWith(`${read.key}.`)))
        )
          deps.add(other);
    population.dependsOn = [...deps];
  }
  // Run each value in the latest stage among the populated fields it reads.
  const stageIndex = (x: Population) =>
    [...stages.members.values()].indexOf(x.stage);
  const raised = new Set<Population>();
  const raise = (x: Population, path: Population[]): void => {
    if (raised.has(x) || path.includes(x)) return;
    for (const d of x.dependsOn) {
      raise(d, [...path, x]);
      if (stageIndex(d) > stageIndex(x)) x.stage = d.stage;
    }
    raised.add(x);
  };
  for (const population of populations) raise(population, []);
  const orders = new Map<Population, number>();
  const orderOf = (x: Population, path: Population[]): number => {
    const known = orders.get(x);
    if (known !== undefined) return known;
    // `$onValidate` reports a loop, so stop at one rather than recurse forever.
    if (path.includes(x)) return 1;
    const order =
      1 + Math.max(0, ...x.dependsOn.map((d) => orderOf(d, [...path, x])));
    orders.set(x, order);
    return order;
  };
  for (const population of populations)
    population.order = orderOf(population, []);
  return { populations, diagnostics };
}

/**
 * Return a copy of `e` with `fn` applied to each field read in `e`'s own context, and to each
 * `$$INPUT` field inside `Each` and `Filter`. Leave the other fields inside them as they are,
 * since they're read from the list's items.
 */
function mapFields(
  e: Expression,
  fn: (field: FieldExpression) => FieldExpression,
  inItem = false,
): Expression {
  const m = (x: Expression) => mapFields(x, fn, inItem);
  const item = (x: Expression) => mapFields(x, fn, true);
  switch (e.kind) {
    case "field":
      return !inItem || e.root ? fn(e) : e;
    case "literal":
      return e;
    case "list":
      return { ...e, items: e.items.map(m) };
    case "each":
      return {
        ...e,
        items: m(e.items),
        ...(e.return ? { return: item(e.return) } : {}),
      };
    case "filter":
      return { ...e, items: m(e.items), where: item(e.where) };
    case "count":
      return { ...e, items: m(e.items) };
    case "is":
      return { ...e, left: m(e.left), right: m(e.right) };
    case "exists":
    case "round":
    case "transform":
      return { ...e, value: m(e.value) };
    case "and":
    case "or":
      return { ...e, conditions: e.conditions.map(m) };
    case "not":
      return { ...e, condition: m(e.condition) };
    case "if":
      return {
        ...e,
        condition: m(e.condition),
        then: m(e.then),
        ...(e.else ? { else: m(e.else) } : {}),
      };
    case "lookup":
      return {
        ...e,
        value: m(e.value),
        in: m(e.in),
        ...(e.else ? { else: m(e.else) } : {}),
      };
    case "sum":
    case "multiply":
      return { ...e, values: m(e.values) };
    case "subtract":
      return { ...e, value: m(e.value), minus: e.minus.map(m) };
    case "divide":
      return { ...e, value: m(e.value), by: m(e.by) };
  }
}

/**
 * A place a value reads, as a key of property names from the form. `whole` is false for a
 * list that `Each` with `Return`, `Filter`, or `Count` reads only item by item, so the value
 * depends on the populated fields inside its items that it names, not on all of them.
 */
interface Read {
  key: string;
  whole: boolean;
}

/**
 * The places in the form each field of `e` reads, as properties from the form. `at` places a
 * field read in `e`'s own context; a field inside `Each` or `Filter` is placed below its list.
 * `whole` is false for a list read only item by item, as `Read` describes.
 */
function placesRead(
  e: Expression,
  at: (field: FieldExpression) => ModelProperty[] | undefined,
): { path: ModelProperty[]; whole: boolean }[] {
  const out: { path: ModelProperty[]; whole: boolean }[] = [];
  const listAt = (items: Expression): ModelProperty[] | undefined => {
    if (items.kind === "field") return at(items);
    if (items.kind === "filter" || (items.kind === "each" && !items.return))
      return listAt(items.items);
    return undefined;
  };
  const visit = (x: Expression | undefined, whole = true) => {
    if (!x) return;
    if (x.kind === "field") {
      const found = at(x);
      if (found) out.push({ path: found, whole });
      return;
    }
    if (x.kind === "count") return visit(x.items, false);
    if (x.kind === "each" || x.kind === "filter") {
      // `Filter` and `Each` without `Return` give the items themselves.
      const items = x.kind === "each" && x.return ? false : whole;
      visit(x.items, items);
      const list = listAt(x.items);
      const inner = x.kind === "each" ? x.return : x.where;
      if (list && inner)
        out.push(
          ...placesRead(inner, (f) => (f.root ? at(f) : [...list, ...f.path])),
        );
      return;
    }
    children(x).forEach((child) => visit(child));
  };
  visit(e);
  return out;
}

/** An expression's direct sub-expressions. */
function children(e: Expression): (Expression | undefined)[] {
  switch (e.kind) {
    case "field":
    case "literal":
      return [];
    case "list":
      return e.items;
    case "each":
      return [e.items, e.return];
    case "filter":
      return [e.items, e.where];
    case "count":
      return [e.items];
    case "is":
      return [e.left, e.right];
    case "exists":
    case "round":
    case "transform":
      return [e.value];
    case "and":
    case "or":
      return e.conditions;
    case "not":
      return [e.condition];
    case "if":
      return [e.condition, e.then, e.else];
    case "lookup":
      return [e.value, e.in, e.else];
    case "sum":
    case "multiply":
      return [e.values];
    case "subtract":
      return [e.value, ...e.minus];
    case "divide":
      return [e.value, e.by];
  }
}

const names = (path: ModelProperty[]) => path.map((x) => x.name).join(".");

const startsWith = (path: ModelProperty[], prefix: ModelProperty[]) =>
  prefix.every((step, i) => path[i] === step);

const optional = <K extends string, V>(key: K, value: V | undefined) =>
  (value === undefined ? {} : { [key]: value }) as Partial<Record<K, V>>;
