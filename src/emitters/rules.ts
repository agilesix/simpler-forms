/*
  Combine JSON Forms rules. JSON Forms gives an element one rule, and a control with its own
  enable rule ignores the enablement its layout passes down, so combine every rule that
  applies to an element into that element's own rule.
*/

import type { UiNode } from "./block-ui.js";

type Condition = Record<string, unknown>;
type Rule = { effect: string; condition: Condition };

/** Matches a missing value: Ajv fails every type for one. */
const MISSING = {
  not: { type: ["null", "boolean", "object", "array", "number", "string"] },
};

/** The condition that holds exactly when `condition` doesn't. */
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
  // A condition that fails for a missing source holds for one once negated.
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

/**
 * One rule for an element with its own rule and an outer one. Rules of one kind combine with
 * AND. A visibility rule and an enablement rule can't share an element, so show it only while
 * both hold: the element hides where it would be disabled.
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
