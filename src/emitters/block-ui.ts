import type { Model, ModelProperty, Program } from "@typespec/compiler";
import { getDoc } from "@typespec/compiler";
import {
  ConditionProblem,
  jsonFormsCondition,
  ownCondition,
  conditionDeclarations,
} from "../conditions/index.js";
import { addElementRule, mergeRules } from "./rules.js";
import {
  Block,
  childBlock,
  modelLabel,
  modelOrder,
  modelProperties,
  propLabel,
  propOmit,
  propReadOnly,
  propWidget,
  readBlock,
} from "../model.js";

type Rule = Parameters<typeof mergeRules>[0];

export interface UiNode {
  type: string;
  scope?: string;
  label?: string;
  text?: string;
  elements?: UiNode[];
  options?: Record<string, unknown>;
  rule?: Record<string, unknown>;
  /**
   * The visibility rule of an element whose `rule` is an enablement rule. `wrapVisibility`
   * writes it on a VerticalLayout around the element.
   */
  showRule?: Record<string, unknown>;
}

/** Re-prefix a rule's condition, and each condition an AND or OR combines, under `propName`. */
function rescopeCondition(
  condition: Record<string, unknown>,
  propName: string,
): Record<string, unknown> {
  if (Array.isArray(condition.conditions))
    return {
      ...condition,
      conditions: condition.conditions.map((c: Record<string, unknown>) =>
        rescopeCondition(c, propName),
      ),
    };
  if (typeof condition.scope === "string" && condition.scope.startsWith("#/"))
    return {
      ...condition,
      scope: `#/properties/${propName}/${condition.scope.slice(2)}`,
    };
  if (condition.scope === "#" && condition.schema !== undefined)
    return {
      ...condition,
      schema: {
        properties: { [propName]: condition.schema },
        required: [propName],
      },
    };
  return condition;
}

/** Re-prefix every Control scope so a child's tree sits under `propName`. */
export function rescopeUi(node: UiNode, propName: string): UiNode {
  const out: UiNode = { ...node };
  if (typeof out.scope === "string" && out.scope.startsWith("#/")) {
    out.scope = `#/properties/${propName}/${out.scope.slice(2)}`;
  }
  for (const key of ["rule", "showRule"] as const) {
    const condition = out[key]?.condition as
      Record<string, unknown> | undefined;
    if (condition)
      out[key] = {
        ...out[key],
        condition: rescopeCondition(condition, propName),
      };
  }
  if (out.elements)
    out.elements = out.elements.map((c) => rescopeUi(c, propName));
  return out;
}

/**
 * Every property a model's answers carry, inherited ones included, in `@UI.order`.
 *
 * Not `orderedProps`, which keeps a question to its own properties because its JSON Schema
 * composes the base through `allOf`. A layout has no `allOf` to fall back on: a question
 * whose fields are all inherited -- `primary-org/address` extends `generics/address` and adds
 * none -- would lay out as an empty group, and a form-local extension could not interleave
 * its fields with the ones it inherits.
 */
function layoutProps(program: Program, model: Model): ModelProperty[] {
  const props = modelProperties(model).filter((p) => !propOmit(program, p));
  const order = modelOrder(program, model);
  if (!order) return props;
  const byName = new Map(props.map((p) => [p.name, p]));
  const out = order
    .map((n) => byName.get(n))
    .filter(Boolean) as ModelProperty[];
  for (const p of props) if (!out.includes(p)) out.push(p);
  return out;
}

/** What laying out a model needs, which a block has and a form-local model can supply. */
type LayoutSource = Pick<Block, "model" | "scalar" | "label" | "doc">;

/** A model laid out as a block would be, whether or not it is one. */
export const layoutSource = (program: Program, model: Model): LayoutSource =>
  readBlock(program, model) ?? {
    model,
    scalar: false,
    label: modelLabel(program, model),
    doc: getDoc(program, model),
  };

/**
 * The layout of one entry of a repeated property, which JSON Forms reads from a list
 * control's `options.detail`. Its scopes are relative to the entry rather than the form, so
 * it is not re-scoped when the list is composed into a larger block.
 *
 * Without it a renderer has nothing to order the entry's fields by but the item schema, and
 * a composed item spreads its fields across `allOf` branches.
 */
function itemDetail(program: Program, prop: ModelProperty): UiNode | undefined {
  const type = prop.type;
  if (type.kind !== "Model" || !type.indexer) return undefined;
  const item = type.indexer.value;
  // A list of scalars has no fields of its own to lay out.
  if (item.kind !== "Model") return undefined;
  return emitBlockUi(program, layoutSource(program, item));
}

/** The model a property's fields lay out from: a composed question, or a model of the form's own. */
function fieldSource(
  program: Program,
  prop: ModelProperty,
): LayoutSource | undefined {
  const type = prop.type;
  // A list lays out as one control, even when a question names it (#41).
  if (type.kind === "Model" && type.indexer) return undefined;
  const child = childBlock(program, prop);
  if (child) return child.scalar ? undefined : child;
  if (type.kind !== "Model") return undefined;
  return layoutSource(program, type);
}

/** The effect each display condition writes while its condition is true. */
const EFFECTS = [
  ["SHOW", "@UI.visible"],
  ["ENABLE", "@UI.enabled"],
  ["DISABLE", "@UI.readOnly"],
] as const;

/** How to lay out a property or block. */
export interface UiOptions {
  /**
   * Add the rules that properties and models set on fields inside them. A layout turns this
   * off and adds them wherever it places each field. Defaults to true.
   */
  nestedFieldRules?: boolean;
}

/** A rule on a field inside a property's type or a model, and that field's scope. */
export interface NestedFieldRule {
  scope: string;
  rule: Rule;
}

/**
 * A property's or model's display rules as JSON Forms rules, scoped from the model that
 * declares the property, or from the model itself: the property's own rules, the rules on
 * fields inside it, and the scopes of fields it makes read-only without a condition.
 */
export function propRules(
  program: Program,
  owner: ModelProperty | Model,
): { own: Rule[]; nestedFields: NestedFieldRule[]; readOnly: string[] } {
  const own: Rule[] = [];
  const nestedFields: NestedFieldRule[] = [];
  const readOnly: string[] = [];
  const prefix = owner.kind === "ModelProperty" ? [owner.name] : [];
  for (const [effect, decorator] of EFFECTS)
    for (const declaration of conditionDeclarations(
      program,
      owner,
      decorator,
    )) {
      const { condition, pathOf } = ownCondition(program, owner, declaration);
      if (!condition) continue;
      if (!declaration.condition) {
        // `@UI.readOnly` without a condition is the field's read-only status, not a rule.
        if (effect === "DISABLE" && condition.nestedField)
          readOnly.push(scopeOf([...prefix, ...condition.nestedField]));
        continue;
      }
      let rule: Rule;
      try {
        rule = {
          effect,
          condition: jsonFormsCondition(condition.expression, pathOf),
        };
      } catch (error) {
        if (error instanceof ConditionProblem) continue;
        throw error;
      }
      if (condition.nestedField)
        nestedFields.push({
          scope: scopeOf([...prefix, ...condition.nestedField]),
          rule,
        });
      else own.push(rule);
    }
  return { own, nestedFields, readOnly };
}

/** Add each rule to the element bound to its scope, and mark each read-only scope. */
export function applyNestedFieldRules(
  node: UiNode,
  {
    nestedFields,
    readOnly,
  }: { nestedFields: NestedFieldRule[]; readOnly: string[] },
): UiNode {
  const ruled = nestedFields.reduce(
    (out, { scope, rule }) => addRule(out, scope, rule),
    node,
  );
  return readOnly.reduce(markReadOnly, ruled);
}

/**
 * The scopes of the fields a list property makes read-only without a condition, relative to
 * the list's item: `#/properties/name` for `@UI.readOnly(Item.name) items?: Item[]`.
 */
export function itemReadOnly(program: Program, prop: ModelProperty): string[] {
  const prefix = scopeOf([prop.name]);
  return propRules(program, prop).readOnly.map(
    (scope) => `#${scope.slice(prefix.length)}`,
  );
}

/**
 * Set `options.readonly` on every Control in `node`, including the controls in a list's
 * `detail`, for a read-only object or list property.
 */
export function markAllReadOnly(node: UiNode): UiNode {
  if (node.type === "Control") {
    const detail = node.options?.detail as UiNode | undefined;
    return {
      ...node,
      options: {
        ...(node.options ?? {}),
        readonly: true,
        ...(detail?.type ? { detail: markAllReadOnly(detail) } : {}),
      },
    };
  }
  if (!node.elements) return node;
  return { ...node, elements: node.elements.map(markAllReadOnly) };
}

/**
 * Set `options.readonly` on the element bound to `scope`, and on each Control inside it when
 * `scope` is an object's or a list's.
 */
export function markReadOnly(node: UiNode, scope: string): UiNode {
  if (node.scope === scope || node.scope?.startsWith(`${scope}/`))
    return markAllReadOnly(node);
  if (!node.elements) return node;
  return {
    ...node,
    elements: node.elements.map((child) => markReadOnly(child, scope)),
  };
}

const scopeOf = (path: string[]) =>
  `#/${path.map((step) => `properties/${step}`).join("/")}`;

/**
 * Add `rule` to the element bound to `scope`, combined with any rule it has, or to each element
 * inside it when `scope` is an object's.
 */
export function addRule(node: UiNode, scope: string, rule: Rule): UiNode {
  if (node.scope === scope || node.scope?.startsWith(`${scope}/`))
    return addElementRule(node, rule);
  if (!node.elements) return node;
  // Add a visibility rule to a layout that contains only the object's controls, so its label
  // hides with them.
  const isVisibility = rule.effect === "SHOW" || rule.effect === "HIDE";
  if (isVisibility && !node.scope && containsOnly(node, scope))
    return addElementRule(node, rule);
  return {
    ...node,
    elements: node.elements.map((child) => addRule(child, scope, rule)),
  };
}

/** Whether `node` contains at least one scoped element and all of them are inside `scope`. */
function containsOnly(node: UiNode, scope: string): boolean {
  const scopes: string[] = [];
  const collect = (child: UiNode): void => {
    if (child.scope) scopes.push(child.scope);
    else child.elements?.forEach(collect);
  };
  node.elements?.forEach(collect);
  return (
    scopes.length > 0 &&
    scopes.every((s) => s === scope || s.startsWith(`${scope}/`))
  );
}

/**
 * One property as its model lays it out, scoped to that model: a Group of a composed
 * question's fields, or of a model the form declares itself, or a Control.
 *
 * A Group takes the property's label before the question's, and the property's doc comment
 * as its description, so a question asked in several roles is told apart by role.
 */
export function propertyUi(
  program: Program,
  prop: ModelProperty,
  options: UiOptions = {},
): UiNode {
  const child = fieldSource(program, prop);
  if (child) {
    const group = rescopeUi(emitBlockUi(program, child, options), prop.name);
    const label = propLabel(program, prop);
    if (label) group.label = label;
    const description = getDoc(program, prop);
    const widget = propWidget(program, prop);
    if (description || widget)
      group.options = {
        ...(group.options ?? {}),
        ...(description ? { description } : {}),
        ...(widget ? { widget } : {}),
      };
    // Add the rules after re-scoping the fields: their conditions name fields from the model
    // that declares the property.
    const rules = propRules(program, prop);
    const ruled = rules.own.reduce(
      addElementRule,
      propReadOnly(program, prop) ? markAllReadOnly(group) : group,
    );
    return options.nestedFieldRules === false
      ? ruled
      : applyNestedFieldRules(ruled, rules);
  }

  const node: UiNode = {
    type: "Control",
    scope: `#/properties/${prop.name}`,
  };
  const label = propLabel(program, prop);
  if (label) node.label = label;

  const detail = itemDetail(program, prop);
  if (detail)
    node.options = {
      ...(node.options ?? {}),
      detail: itemReadOnly(program, prop).reduce(markReadOnly, detail),
    };

  const widget = propWidget(program, prop);
  if (widget) node.options = { ...(node.options ?? {}), widget };
  return propRules(program, prop).own.reduce(
    addElementRule,
    propReadOnly(program, prop) ? markAllReadOnly(node) : node,
  );
}

/**
 * The canonical UI artifact for one block. Scopes are relative to this block's own
 * root, so it renders standalone; children are incorporated and re-scoped.
 */
export function emitBlockUi(
  program: Program,
  block: LayoutSource,
  options: UiOptions = {},
): UiNode {
  // A single-value question renders as one Control at its own root.
  if (block.scalar) {
    const node: UiNode = { type: "Control", scope: "#" };
    if (block.label) node.label = block.label;
    return node;
  }

  const nodeForProperty = (prop: ModelProperty) =>
    propertyUi(program, prop, options);

  const props =
    block.model.kind === "Model" ? layoutProps(program, block.model) : [];
  const elements = props.map(nodeForProperty);

  let group: UiNode = { type: "Group", elements };
  if (block.label) group.label = block.label;
  else if (block.doc) group.label = block.doc;
  if (block.model.kind === "Model" && options.nestedFieldRules !== false)
    group = applyNestedFieldRules(group, propRules(program, block.model));
  return group;
}
