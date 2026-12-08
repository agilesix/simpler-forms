import type { Model, ModelProperty, Program } from "@typespec/compiler";
import { getDoc } from "@typespec/compiler";
import {
  AtomicCondition,
  Block,
  Condition,
  childBlock,
  modelLabel,
  modelOrder,
  modelProperties,
  propEnabledWhen,
  propLabel,
  propOmit,
  propReadOnly,
  propReadOnlyWhen,
  propVisibleWhen,
  propWidget,
  readBlock,
} from "../model.js";

/** An answered value: not null, not blank, not an empty list. */
const answeredSchema = {
  not: {
    anyOf: [{ type: "null" }, { const: "" }, { type: "array", maxItems: 0 }],
  },
};

/**
 * Matches an unanswered source, including a missing one: Ajv fails every type for a missing
 * value, so a rule without `failWhenUndefined` passes it to `not` every type.
 */
const unansweredSchema = {
  anyOf: [
    {
      not: {
        type: ["null", "boolean", "object", "array", "number", "string"],
      },
    },
    { type: "null" },
    { const: "" },
    { type: "array", maxItems: 0 },
  ],
};

const conditionSchema = (
  condition: AtomicCondition,
): Record<string, unknown> =>
  condition.operator === "in"
    ? { enum: condition.values }
    : condition.operator === "countAtLeast"
      ? { type: "array", minItems: condition.minimum }
      : condition.operator === "present"
        ? answeredSchema
        : condition.operator === "notEquals"
          ? condition.requiresAnswer
            ? { allOf: [answeredSchema, { not: { const: condition.value } }] }
            : { not: { const: condition.value } }
          : condition.orUnanswered
            ? { anyOf: [unansweredSchema, { const: condition.value }] }
            : { const: condition.value };

/** A condition over the block root, used only for the bounded cross-field disjunction. */
const rootConditionSchema = (
  condition: AtomicCondition,
): Record<string, unknown> => {
  let schema = conditionSchema(condition);
  for (const step of [...condition.sourcePath].reverse()) {
    schema = { properties: { [step]: schema }, required: [step] };
  }
  return schema;
};

export const jsonFormsCondition = (
  condition: Condition,
): Record<string, unknown> =>
  condition.operator === "any"
    ? {
        scope: "#",
        schema: { anyOf: condition.predicates.map(rootConditionSchema) },
      }
    : {
        scope: `#/${condition.sourcePath.map((step) => `properties/${step}`).join("/")}`,
        schema: conditionSchema(condition),
        // JSON Forms passes a condition whose source is absent unless told otherwise.
        ...(condition.operator === "notEquals" && condition.requiresAnswer
          ? { failWhenUndefined: true }
          : {}),
      };

export interface UiNode {
  type: string;
  scope?: string;
  label?: string;
  text?: string;
  elements?: UiNode[];
  options?: Record<string, unknown>;
  rule?: Record<string, unknown>;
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
  const condition = out.rule?.condition as Record<string, unknown> | undefined;
  if (condition)
    out.rule = {
      ...out.rule,
      condition: rescopeCondition(condition, propName),
    };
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

/**
 * The JSON Forms rule for a property's own display condition. A visibility condition wins
 * over an enabling one, and an enabling one over a read-only one.
 */
function propRule(
  program: Program,
  prop: ModelProperty,
): UiNode["rule"] | undefined {
  const visible = propVisibleWhen(program, prop);
  if (visible.length === 1)
    return { effect: "SHOW", condition: jsonFormsCondition(visible[0]) };
  const enabled = propEnabledWhen(program, prop);
  if (enabled.length === 1)
    return { effect: "ENABLE", condition: jsonFormsCondition(enabled[0]) };
  const readOnly = propReadOnlyWhen(program, prop);
  if (readOnly.length === 1)
    return { effect: "DISABLE", condition: jsonFormsCondition(readOnly[0]) };
  return undefined;
}

/**
 * One property as its model lays it out, scoped to that model: a Group of a composed
 * question's fields, or of a model the form declares itself, or a Control.
 *
 * A Group takes the property's label before the question's, and the property's doc comment
 * as its description, so a question asked in several roles is told apart by role.
 */
export function propertyUi(program: Program, prop: ModelProperty): UiNode {
  const child = fieldSource(program, prop);
  if (child) {
    const group = rescopeUi(emitBlockUi(program, child), prop.name);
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
    // Add the rule after re-scoping the fields: its condition names a sibling of the property.
    const rule = propRule(program, prop);
    if (rule) group.rule = rule;
    return group;
  }

  const node: UiNode = {
    type: "Control",
    scope: `#/properties/${prop.name}`,
  };
  const label = propLabel(program, prop);
  if (label) node.label = label;

  const detail = itemDetail(program, prop);
  if (detail) node.options = { ...(node.options ?? {}), detail };

  const widget = propWidget(program, prop);
  if (widget) node.options = { ...(node.options ?? {}), widget };
  if (propReadOnly(program, prop))
    node.options = { ...(node.options ?? {}), readonly: true };

  const rule = propRule(program, prop);
  if (rule) node.rule = rule;

  return node;
}

/**
 * The canonical UI artifact for one block. Scopes are relative to this block's own
 * root, so it renders standalone; children are incorporated and re-scoped.
 */
export function emitBlockUi(program: Program, block: LayoutSource): UiNode {
  // A single-value question renders as one Control at its own root.
  if (block.scalar) {
    const node: UiNode = { type: "Control", scope: "#" };
    if (block.label) node.label = block.label;
    return node;
  }

  const nodeForProperty = (prop: ModelProperty) => propertyUi(program, prop);

  const props =
    block.model.kind === "Model" ? layoutProps(program, block.model) : [];
  const elements = props.map(nodeForProperty);

  const group: UiNode = { type: "Group", elements };
  if (block.label) group.label = block.label;
  else if (block.doc) group.label = block.doc;
  return group;
}
