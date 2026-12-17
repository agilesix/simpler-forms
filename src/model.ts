import type {
  DecoratorArgument,
  Enum,
  EnumMember,
  Model,
  ModelProperty,
  Program,
  Scalar,
  Type,
} from "@typespec/compiler";
import {
  getDoc,
  getNamespaceFullName,
  getMaxLength,
  getMinLength,
  getMaxItems,
  getMinItems,
} from "@typespec/compiler";
import type { Node } from "@typespec/compiler/ast";
import { stateKeys } from "./lib.js";

interface ConditionBase {
  sourcePath: string[];
  sourceIsArray: boolean;
}
export interface EqualsCondition extends ConditionBase {
  operator: "equals";
  value: string | number | boolean | null;
  /**
   * Also hold while the source is unanswered, for a field that comes before its source:
   * State stays usable until Country is answered.
   */
  orUnanswered?: boolean;
}
/**
 * The negation of `equals`, and the only negated operator.
 *
 * It exists because some source rules are stated against the complement of a value rather
 * than the value -- "active unless the country is the US" -- and expressing those by
 * enumerating every other member of a code list produces a condition no reviewer can check
 * against the source sentence it came from.
 */
export interface NotEqualsCondition extends ConditionBase {
  operator: "notEquals";
  value: string | number | boolean | null;
  /**
   * Hold only once the source is answered. An unanswered source is not a different value:
   * "Province applies to a non-US country" does not apply before a country is chosen.
   */
  requiresAnswer?: boolean;
}
export interface InCondition extends ConditionBase {
  operator: "in";
  values: (string | number | boolean | null)[];
}
export interface CountAtLeastCondition extends ConditionBase {
  operator: "countAtLeast";
  minimum: number;
}
export interface PresentCondition extends ConditionBase {
  operator: "present";
}
export type AtomicCondition =
  | EqualsCondition
  | NotEqualsCondition
  | InCondition
  | CountAtLeastCondition
  | PresentCondition;

const conditionSourceModels = new WeakMap<AtomicCondition, Model>();

/** Retain compiler identity out-of-band so declarative conditions remain JSON-serializable. */
export function rememberConditionSourceModel(
  condition: AtomicCondition,
  model: Model | undefined,
): void {
  if (model) conditionSourceModels.set(condition, model);
}

export const conditionSourceModel = (
  condition: AtomicCondition,
): Model | undefined => conditionSourceModels.get(condition);
/**
 * The only compound predicate currently authored by the library. Keeping this to a flat
 * disjunction avoids introducing a general expression language for one source-backed use case.
 */
export interface AnyCondition {
  operator: "any";
  predicates: AtomicCondition[];
}
export type Condition = AtomicCondition | AnyCondition;

/** Everything the emitters need about one block, read out of decorator state. */
export interface Block {
  /**
   * A Model for object-valued blocks, a Scalar for single-value questions, and an Enum for a
   * code list published as a question of its own.
   */
  model: Model | Scalar | Enum;
  kind: "question" | "form";
  /** True when the block is a single value rather than an object. */
  scalar: boolean;
  id: string;
  meta: Record<string, unknown>;
  classification: "semanticQuestion" | "captureMechanism";
  tags: string[];
  entity?: string;
  responseRole?: ResponseRole;
  label?: string;
  doc?: string;
  order?: string[];
}

export type ResponseRole =
  | "applicantInput"
  | "calculatedOutput"
  | "systemValue"
  | "technicalField"
  | "attestation"
  | "staticContent";

const g = (p: Program, k: symbol, t: Type) => p.stateMap(k).get(t);

function enumName(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (value && typeof value === "object" && "name" in value) {
    return String((value as EnumMember).name);
  }
  if (value && typeof value === "object" && "value" in value) {
    return enumName((value as { value: unknown }).value);
  }
  return undefined;
}

export function readBlock(
  program: Program,
  model: Model | Scalar | Enum,
): Block | undefined {
  const q = g(program, stateKeys.questionMeta, model) as
    Record<string, unknown> | undefined;
  const s = g(program, stateKeys.formMeta, model) as
    Record<string, unknown> | undefined;
  if (!q && !s) return undefined;
  const meta = (q ?? s)!;
  return {
    model,
    kind: q ? "question" : "form",
    scalar: model.kind !== "Model",
    id: String(meta.id),
    meta,
    classification: (enumName(meta.classification) ??
      "semanticQuestion") as Block["classification"],
    tags: (g(program, stateKeys.tags, model) as string[]) ?? [],
    entity: g(program, stateKeys.entity, model) as string | undefined,
    responseRole: g(program, stateKeys.responseRole, model) as
      ResponseRole | undefined,
    label: g(program, stateKeys.label, model) as string | undefined,
    doc: getDoc(program, model),
    order: g(program, stateKeys.order, model) as string[] | undefined,
  };
}

/** A form's identity, from `@Meta.form`. */
export interface FormMeta {
  id: string;
  formName: string;
  revision?: string;
}

/** `@Meta.form` on a model, if it has one. */
export const modelFormMeta = (p: Program, model: Model) =>
  g(p, stateKeys.formMeta, model) as FormMeta | undefined;

/** Every model with `@Meta.form`, in the order the decorators ran. */
export const allFormMetas = (p: Program) =>
  p.stateMap(stateKeys.formMeta) as Map<Model, FormMeta>;

/** Every `@UI.layout` model, with the model it presents. */
export const allLayouts = (p: Program) =>
  p.stateMap(stateKeys.layout) as Map<Model, Model>;

/** A `@UI.field` on a layout entry: the field it lays out, and the reference's syntax. */
export interface LayoutFieldRef {
  /** The field `@UI.field` names: a property, or a `Path<[…]>`. */
  field: ModelProperty | Model;
  node: Node;
}

export const entryField = (p: Program, prop: ModelProperty) =>
  g(p, stateKeys.layoutField, prop) as LayoutFieldRef | undefined;

export const propFlatten = (p: Program, prop: ModelProperty) =>
  g(p, stateKeys.flatten, prop) === true;

/** All blocks in the program, in declaration order. */
export function allBlocks(program: Program): Block[] {
  const out: Block[] = [];
  const seen = new Set<Model | Scalar | Enum>();
  const walk = (ns: any): void => {
    for (const m of [
      ...ns.models.values(),
      ...ns.scalars.values(),
      ...ns.enums.values(),
    ]) {
      if (seen.has(m)) continue;
      seen.add(m);
      const b = readBlock(program, m);
      if (b) out.push(b);
    }
    for (const child of ns.namespaces.values()) walk(child);
  };
  walk(program.getGlobalNamespaceType());
  return out;
}

/** A property's label: its own `@UI.label`, else the one its scalar, model or enum type declares. */
export const propLabel = (p: Program, prop: ModelProperty) =>
  (g(p, stateKeys.label, prop) ??
    (prop.type.kind === "Scalar" ||
    prop.type.kind === "Model" ||
    prop.type.kind === "Enum"
      ? g(p, stateKeys.label, prop.type)
      : undefined)) as string | undefined;
export const propHelpText = (p: Program, prop: ModelProperty) =>
  g(p, stateKeys.helpText, prop) as string | undefined;
/** A property's widget: its own `@UI.widget`, else its type's, or a base scalar's. */
export const propWidget = (p: Program, prop: ModelProperty) => {
  const own = g(p, stateKeys.widget, prop) as string | undefined;
  if (own) return own;
  if (prop.type.kind === "Model")
    return g(p, stateKeys.widget, prop.type) as string | undefined;
  for (
    let s = prop.type.kind === "Scalar" ? prop.type : undefined;
    s;
    s = s.baseScalar
  ) {
    const widget = g(p, stateKeys.widget, s) as string | undefined;
    if (widget) return widget;
  }
  return undefined;
};

/** Every enum a namespace declares with `@Meta.tags`: the tags the program catalogues by. */
export const declaredTagSets = (p: Program) =>
  new Set(p.stateMap(stateKeys.tagSets).values() as Iterable<Enum>);

/** Each question or scalar given a `@Meta.tag`, with the enum members it named. */
export const tagMembers = (p: Program) =>
  p.stateMap(stateKeys.tagMembers) as Map<Model | Scalar | Enum, EnumMember[]>;

/** Every enum a namespace declares with `@Meta.entities`: what questions are asked about. */
export const declaredEntitySets = (p: Program) =>
  new Set(p.stateMap(stateKeys.entitySets).values() as Iterable<Enum>);

/** Each question that names an entity, with the enum member it named. */
export const entityMembers = (p: Program) =>
  p.stateMap(stateKeys.entityMember) as Map<Model | Scalar | Enum, EnumMember>;

/** Every enum a namespace declares with `@UI.widgets`: the widgets the program provides. */
export const declaredWidgetSets = (p: Program) =>
  new Set(p.stateMap(stateKeys.widgets).values() as Iterable<Enum>);

/** Each property given a `@UI.widget`, with the enum member it named. */
export const widgetMembers = (p: Program) =>
  p.stateMap(stateKeys.widgetMember) as Map<
    ModelProperty | Scalar | Model,
    EnumMember
  >;
export const propEncodedCheckboxGroup = (p: Program, prop: ModelProperty) =>
  g(p, stateKeys.encodedCheckboxGroup, prop) as
    Record<string, unknown> | undefined;
export const propReadOnly = (p: Program, prop: ModelProperty) =>
  g(p, stateKeys.readOnly, prop) === true;
export const propResponseRole = (p: Program, prop: ModelProperty) =>
  g(p, stateKeys.responseRole, prop) as ResponseRole | undefined;
export const typeResponseRole = (p: Program, type: Model | Scalar | Enum) =>
  g(p, stateKeys.responseRole, type) as ResponseRole | undefined;
export const typeTags = (p: Program, type: Model | Scalar | Enum) =>
  (g(p, stateKeys.tags, type) as string[]) ?? [];
export const propReadOnlyWhen = (p: Program, prop: ModelProperty) =>
  (g(p, stateKeys.readOnlyWhen, prop) as Condition[]) ?? [];
export const propOmit = (p: Program, prop: ModelProperty) =>
  g(p, stateKeys.omit, prop) === true;
export const propVisibleWhen = (p: Program, prop: ModelProperty) =>
  (g(p, stateKeys.visibleWhen, prop) as Condition[]) ?? [];
export const propEnabledWhen = (p: Program, prop: ModelProperty) =>
  (g(p, stateKeys.enabledWhen, prop) as Condition[]) ?? [];
export const propRequiredWhen = (p: Program, prop: ModelProperty) =>
  (g(p, stateKeys.requiredWhen, prop) as Condition[]) ?? [];
/**
 * The sibling date `prop` must not precede. A spread or `OptionalProperties<>` copy repeats the
 * decorator with the original sibling, so resolve it by name in the copy's own model. Returns
 * nothing when the source isn't a different sibling, which validation reports.
 */
export const propNotBefore = (
  p: Program,
  prop: ModelProperty,
): ModelProperty | undefined => {
  const source = g(p, stateKeys.notBefore, prop) as ModelProperty | undefined;
  if (!source || !prop.model) return undefined;
  if (!copiedFrom(prop).some((origin) => origin.model === source.model))
    return undefined;
  const sibling = prop.model.properties.get(source.name);
  return sibling && sibling !== prop ? sibling : undefined;
};

/** Whether `prop` has a `@Validation.notBefore`, resolvable or not. */
export const hasNotBefore = (p: Program, prop: ModelProperty) =>
  g(p, stateKeys.notBefore, prop) !== undefined;

/** The name of the property `@Validation.notBefore` names, as written. */
export const notBeforeSourceName = (p: Program, prop: ModelProperty) =>
  (g(p, stateKeys.notBefore, prop) as ModelProperty | undefined)?.name ?? "";

/** `prop` and each property it was copied from, nearest first. */
function copiedFrom(prop: ModelProperty): ModelProperty[] {
  const out: ModelProperty[] = [];
  for (let at: ModelProperty | undefined = prop; at; at = at.sourceProperty)
    out.push(at);
  return out;
}

// --- mapping ----------------------------------------------------------------

/** One `@Mapping.for`: `root` is the root of `form`'s mapping in `mapping`. */
export interface MappingRoot {
  mapping: EnumMember;
  root: Model;
  form: Model;
}

/**
 * Which items of a list field `Item` or `Slice` reads: one by `index`, where a negative index
 * counts back from the end, or those from `start` to `stop`, excluded.
 */
export type MappingSelection =
  { index: number } | { start: number; stop?: number };

/** Every `@Mapping.for`, in declaration order on each root. */
export const allMappingRoots = (p: Program): MappingRoot[] =>
  [
    ...(
      p.stateMap(stateKeys.mappingFor) as Map<
        Model,
        Omit<MappingRoot, "root">[]
      >
    ).entries(),
  ].flatMap(([root, links]) =>
    // TypeSpec lists a property's decorators bottom to top.
    [...links].reverse().map((link) => ({ ...link, root })),
  );

/**
 * The arguments of each application of `decorator`, such as `SimplerForms.Mapping.from`, on
 * `target`, in the order the decorators run. TypeSpec keeps each application on the type, with
 * each argument's syntax.
 */
export function getDecoratorArguments(
  target: Type,
  decorator: string,
): DecoratorArgument[][] {
  const applications = "decorators" in target ? target.decorators : [];
  return applications
    .filter(({ definition }) => {
      if (!definition?.namespace) return false;
      const namespace = getNamespaceFullName(definition.namespace);
      return `${namespace}.${definition.name.slice(1)}` === decorator;
    })
    .map(({ args }) => args);
}

/** One `@Mapping.from`: the expression a target property is filled from, and its condition. */
export interface MappingFromArguments {
  value: DecoratorArgument;
  condition?: DecoratorArgument;
}

/**
 * The `@Mapping.from` applications on a target property, one per form that fills it, top to
 * bottom as written.
 */
export const propMappingFrom = (
  _p: Program,
  prop: ModelProperty,
): MappingFromArguments[] =>
  getDecoratorArguments(prop, "SimplerForms.Mapping.from")
    .map(([value, condition]) => ({
      value,
      ...(condition ? { condition } : {}),
    }))
    // TypeSpec lists a property's decorators bottom to top.
    .reverse();

/** Every enum a namespace declares with `@Mapping.targets`: the mappings the program produces. */
export const declaredMappingSets = (p: Program) =>
  new Set(p.stateMap(stateKeys.mappingTargets).values() as Iterable<Enum>);

/** Every enum a namespace declares with `@Mapping.transforms`: the transformations emitters implement. */
export const declaredTransformSets = (p: Program) =>
  new Set(
    p.stateMap(stateKeys.mappingTransformSets).values() as Iterable<Enum>,
  );

/** Every member of a declared mapping set, in declaration order. */
export const mappingTargets = (p: Program): EnumMember[] =>
  [...declaredMappingSets(p)].flatMap((e) => [...e.members.values()]);

export const propValidationConstraints = (p: Program, prop: ModelProperty) =>
  (g(p, stateKeys.validationConstraints, prop) as
    Record<string, unknown> | undefined) ?? {};
export const propExclusiveValues = (p: Program, prop: ModelProperty) =>
  (g(p, stateKeys.exclusiveValues, prop) as
    (string | number | boolean | null)[] | undefined) ?? [];
export const propValidationConstraintsWhen = (
  p: Program,
  prop: ModelProperty,
) =>
  (g(p, stateKeys.validationConstraintsWhen, prop) as
    | {
        condition: Condition;
        patch: Record<string, unknown>;
      }[]
    | undefined) ?? [];
export const cardinalityRequiredPaths = (
  p: Program,
  target: Model | ModelProperty,
) => (g(p, stateKeys.requiredPaths, target) as string[] | undefined) ?? [];
export const cardinalityRequiredWhen = (
  p: Program,
  target: Model | ModelProperty,
) =>
  (g(p, stateKeys.requiredPathWhen, target) as
    | {
        targetPath: string;
        sourcePath: string;
        value: string | number | boolean | null;
      }[]
    | undefined) ?? [];
export const cardinalityAtLeastOnePathWhenPresent = (
  p: Program,
  target: Model | ModelProperty,
) =>
  (g(p, stateKeys.atLeastOnePathWhenPresent, target) as
    | {
        sourcePath: string;
        targetPaths: string[];
      }[]
    | undefined) ?? [];
export const cardinalityRequiredPathWhenPositiveDecimalString = (
  p: Program,
  target: Model | ModelProperty,
) =>
  (g(p, stateKeys.requiredPathWhenPositiveDecimalString, target) as
    | {
        targetPath: string;
        sourcePath: string;
      }[]
    | undefined) ?? [];
export const cardinalityPositiveDecimalStringWhenPathPresent = (
  p: Program,
  target: Model | ModelProperty,
) =>
  (g(p, stateKeys.positiveDecimalStringWhenPathPresent, target) as
    | {
        targetPath: string;
        sourcePath: string;
      }[]
    | undefined) ?? [];
export const modelAtLeastOneOf = (p: Program, model: Model) =>
  (g(p, stateKeys.atLeastOneOf, model) as string[][] | undefined) ?? [];
/** `@UI.label` for any model, block or not. */
export const modelLabel = (p: Program, model: Model) =>
  g(p, stateKeys.label, model) as string | undefined;
/** `@UI.order` for any model, block or not. */
export const modelOrder = (p: Program, model: Model) =>
  g(p, stateKeys.order, model) as string[] | undefined;

/** Own and inherited properties in declaration order, with the derived declaration winning. */
export function modelProperties(model: Model): ModelProperty[] {
  const chain: Model[] = [];
  for (
    let current: Model | undefined = model;
    current;
    current = current.baseModel
  ) {
    chain.unshift(current);
  }
  const byName = new Map<string, ModelProperty>();
  for (const current of chain) {
    for (const property of current.properties.values())
      byName.set(property.name, property);
  }
  return [...byName.values()];
}

/** Properties in @UI.order if given, else declaration order; omitted ones dropped. */
export function orderedProps(program: Program, block: Block): ModelProperty[] {
  if (block.model.kind !== "Model") return [];
  // A form may extend a question to preserve flat response fields with explicit semantic
  // lineage. Its inherited fields remain its members for presentation.
  // Question artifacts themselves keep their local surface and compose their base through
  // JSON Schema `allOf`, so walking inherited properties there would duplicate that surface.
  const candidates =
    block.kind === "form"
      ? modelProperties(block.model)
      : [...block.model.properties.values()];
  const props = candidates.filter((p) => !propOmit(program, p));
  if (!block.order) return props;
  const byName = new Map(props.map((p) => [p.name, p]));
  const out = block.order
    .map((n) => byName.get(n))
    .filter(Boolean) as ModelProperty[];
  for (const p of props) if (!out.includes(p)) out.push(p);
  return out;
}

/**
 * A block's own id and those of the questions it extends, nearest first.
 *
 * An entity question is a shape given a meaning -- `aor/signature` extends
 * `generics/signature` -- so anything inferred from a shape has to look past the name at the
 * front. Without this, naming a question stops the inference that its shape implied, which is
 * exactly backwards.
 */
export function blockAncestry(
  program: Program,
  model: Model | Scalar | Enum,
): string[] {
  // An enum extends nothing: its ancestry is itself.
  if (model.kind === "Enum") {
    const block = readBlock(program, model);
    return block ? [block.id] : [];
  }
  const out: string[] = [];
  let current: Model | Scalar | undefined = model;
  while (current) {
    const block = readBlock(program, current);
    if (block) out.push(block.id);
    current =
      current.kind === "Model"
        ? current.baseModel
        : (current as Scalar).baseScalar;
  }
  return out;
}

/** The child block a property composes, if any. */
export function childBlock(
  program: Program,
  prop: ModelProperty,
): Block | undefined {
  const t = prop.type;
  if (t.kind === "Model" || t.kind === "Scalar") return readBlock(program, t);
  return undefined;
}

export function scalarConstraints(
  program: Program,
  prop: ModelProperty,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const min = getMinLength(program, prop),
    max = getMaxLength(program, prop);
  if (min !== undefined) out.minLength = min;
  if (max !== undefined) out.maxLength = max;
  const mnI = getMinItems(program, prop),
    mxI = getMaxItems(program, prop);
  if (mnI !== undefined) out.minItems = mnI;
  if (mxI !== undefined) out.maxItems = mxI;
  return out;
}

export function enumValues(e: Enum): (string | number)[] {
  return [...e.members.values()].map(
    (m) => (m.value ?? m.name) as string | number,
  );
}

export function scalarType(s: Scalar): string {
  let cur: Scalar | undefined = s;
  while (cur) {
    if (["string", "url", "uuid"].includes(cur.name)) return "string";
    if (["boolean"].includes(cur.name)) return "boolean";
    if (
      ["int8", "int16", "int32", "int64", "integer", "safeint"].includes(
        cur.name,
      )
    )
      return "integer";
    if (
      [
        "float",
        "float32",
        "float64",
        "decimal",
        "decimal128",
        "numeric",
      ].includes(cur.name)
    )
      return "number";
    cur = cur.baseScalar;
  }
  return "string";
}
