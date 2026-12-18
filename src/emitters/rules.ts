/*
  Combine JSON Forms rules. JSON Forms gives an element one rule, and a control with its own
  enable rule ignores the enablement its layout passes down, so combine every enablement rule
  that applies to an element into that element's own rule. An element with a visibility rule
  too gets a VerticalLayout around it for that rule.
*/

import type { UiNode } from "./block-ui.js";

type Condition = Record<string, unknown>;
type Rule = { effect: string; condition: Condition };

/** Matches a missing value: Ajv fails every type for one. */
const MISSING = {
  not: { type: ["null", "boolean", "object", "array", "number", "string"] },
};

/** The condition that is true exactly when `condition` isn't. */
export function negate(condition: Condition): Condition {
  if (condition.type === "AND" || condition.type === "OR")
    return {
      type: condition.type === "AND" ? "OR" : "AND",
      conditions: (condition.conditions as Condition[]).map(negate),
    };
  const { schema, failWhenUndefined, ...rest } = condition as {
    schema: Condition;
    failWhenUndefined?: boolean;
  };
  const keys = Object.keys(schema);
  const not =
    keys.length === 1 && keys[0] === "not"
      ? (schema.not as Condition)
      : { not: schema };
  // A condition that fails for a missing source is true for one once negated.
  return {
    ...rest,
    schema: failWhenUndefined ? { anyOf: [not, MISSING] } : not,
  };
}

/** `rule` as SHOW or ENABLE, the effects that combine with AND. */
const positive = (rule: Rule): Rule =>
  rule.effect === "HIDE"
    ? { effect: "SHOW", condition: negate(rule.condition) }
    : rule.effect === "DISABLE"
      ? { effect: "ENABLE", condition: negate(rule.condition) }
      : rule;

const conjuncts = (condition: Condition): Condition[] =>
  condition.type === "AND"
    ? (condition.conditions as Condition[])
    : [condition];

const and = (...conditions: Condition[]): Condition => {
  const all = conditions.flatMap(conjuncts);
  return all.length === 1 ? all[0] : { type: "AND", conditions: all };
};

const isEnablement = (rule: Rule | undefined) =>
  rule?.effect === "ENABLE" || rule?.effect === "DISABLE";

/** An element's visibility rule and its enablement rule. */
type ElementRules = { show?: Rule; enable?: Rule };

function rulesOf(node: UiNode): ElementRules {
  const rule = node.rule as Rule | undefined;
  return {
    show:
      (node.showRule as Rule | undefined) ??
      (isEnablement(rule) ? undefined : rule),
    enable: isEnablement(rule) ? rule : undefined,
  };
}

/** Return `node` with `rules`. Store the visibility rule in `showRule` when it has both. */
function withRules(node: UiNode, { show, enable }: ElementRules): UiNode {
  const { rule: _rule, showRule: _showRule, ...out } = node;
  if (show && enable) return { ...out, rule: enable, showRule: show };
  const rule = show ?? enable;
  return rule ? { ...out, rule } : out;
}

const kindOf = (rule: Rule) => (isEnablement(rule) ? "enable" : "show");

/** Add `rule` to the element's rule of the same kind, combined with AND. */
export function addElementRule(node: UiNode, rule: Rule): UiNode {
  const rules = rulesOf(node);
  const kind = kindOf(rule);
  const own = rules[kind];
  return withRules(node, {
    ...rules,
    [kind]: own ? mergeRules(own, rule) : rule,
  });
}

/** Replace the element's rules of each kind `rules` has with `rules`, combined with AND. */
export function replaceElementRules(node: UiNode, rules: Rule[]): UiNode {
  const own = rulesOf(node);
  for (const rule of rules) delete own[kindOf(rule)];
  return rules.reduce(addElementRule, withRules(node, own));
}

/**
 * Split an element's rules for a section: return the visibility rule for the section, and the
 * element with its enablement rule. Return the only rule of an element with one for the section.
 */
export function sectionRules(node: UiNode): {
  section?: Rule;
  control: UiNode;
} {
  const { show, enable } = rulesOf(node);
  if (show && enable)
    return { section: show, control: withRules(node, { enable }) };
  return { section: show ?? enable, control: withRules(node, {}) };
}

/**
 * Drop the enablement rule of each element with `options.readonly`. JSON Forms reads an
 * enablement rule before `options.readonly`, so the rule would make the element editable.
 */
export function dropReadOnlyEnablement(node: UiNode): UiNode {
  let out = node;
  if (out.options?.readonly === true && isEnablement(out.rule as Rule)) {
    const { show } = rulesOf(out);
    out = withRules(out, { show });
  }
  if (out.elements)
    out = { ...out, elements: out.elements.map(dropReadOnlyEnablement) };
  const detail = out.options?.detail as UiNode | undefined;
  if (detail?.type)
    out = {
      ...out,
      options: { ...out.options, detail: dropReadOnlyEnablement(detail) },
    };
  return out;
}

/**
 * Write each `showRule` on a VerticalLayout around its element, and leave the enablement rule
 * on the element. JSON Forms gives an element one rule, and the layout renders no markup.
 */
export function wrapVisibility(node: UiNode): UiNode {
  const { showRule, ...out } = node;
  if (out.elements) out.elements = out.elements.map(wrapVisibility);
  const detail = out.options?.detail as UiNode | undefined;
  if (detail?.type)
    out.options = { ...out.options, detail: wrapVisibility(detail) };
  return showRule
    ? { type: "VerticalLayout", rule: showRule, elements: [out] }
    : out;
}

/** The element inside a VerticalLayout that `wrapVisibility` adds, or `node` itself. */
export const unwrap = (node: UiNode): UiNode =>
  node.type === "VerticalLayout" &&
  node.rule &&
  node.elements?.length === 1 &&
  !node.label
    ? node.elements[0]
    : node;

/**
 * One rule for an element with its own rule and an outer one. Rules of one kind combine with
 * AND. A visibility rule and an enablement rule can't share an element, so show it only while
 * both are true: the element hides where it would be disabled.
 */
export function mergeRules(own: Rule, outer: Rule): Rule {
  const a = positive(own);
  const b = positive(outer);
  return {
    effect: a.effect === b.effect ? a.effect : "SHOW",
    condition: and(a.condition, b.condition),
  };
}

/**
 * Add each layout's enable rule to the elements under it that have an enable rule of their
 * own. A list's detail scopes its rules to the item and can't refer to the form, so start it
 * afresh: a disabled list doesn't disable an item field with its own enable rule.
 */
export function inheritEnablement(node: UiNode, outer?: Condition): UiNode {
  const rule = node.rule as Rule | undefined;
  let condition = outer;
  let out: UiNode = node;
  if (isEnablement(rule)) {
    const own = positive(rule!).condition;
    condition = outer ? and(own, outer) : own;
    if (outer) out = { ...out, rule: { effect: "ENABLE", condition } };
  }
  if (out.elements)
    out = {
      ...out,
      elements: out.elements.map((child) =>
        inheritEnablement(child, condition),
      ),
    };
  const detail = out.options?.detail as UiNode | undefined;
  if (detail?.type)
    out = {
      ...out,
      options: { ...out.options, detail: inheritEnablement(detail) },
    };
  return out;
}
