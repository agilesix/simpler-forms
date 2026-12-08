import { describe, expect, it } from "vitest";
import type { UiNode } from "../src/emitters/block-ui.js";
import {
  inheritEnablement,
  mergeRules,
  negate,
} from "../src/emitters/rules.js";

const MISSING = {
  not: { type: ["null", "boolean", "object", "array", "number", "string"] },
};
const isUsa = { scope: "#/properties/country", schema: { const: "USA" } };
const notUsa = {
  scope: "#/properties/country",
  schema: { not: { const: "USA" } },
};
const checked = { scope: "#/properties/same", schema: { const: true } };
const unchecked = {
  scope: "#/properties/same",
  schema: { not: { const: true } },
};

describe("negate", () => {
  it.each([
    { kind: "a schema", condition: isUsa, negated: notUsa },
    { kind: "a negated schema", condition: notUsa, negated: isUsa },
    {
      kind: "a condition that fails for a missing source",
      condition: { ...notUsa, failWhenUndefined: true },
      negated: { ...isUsa, schema: { anyOf: [isUsa.schema, MISSING] } },
    },
    {
      kind: "an AND",
      condition: { type: "AND", conditions: [isUsa, checked] },
      negated: { type: "OR", conditions: [notUsa, unchecked] },
    },
  ])(
    "returns the condition that holds when $kind doesn't",
    ({ condition, negated }) => {
      expect(negate(condition)).toEqual(negated);
    },
  );
});

describe("mergeRules", () => {
  it.each([
    {
      rules: "two ENABLE rules",
      own: { effect: "ENABLE", condition: isUsa },
      outer: { effect: "ENABLE", condition: unchecked },
      merged: {
        effect: "ENABLE",
        condition: { type: "AND", conditions: [isUsa, unchecked] },
      },
    },
    {
      rules: "an ENABLE rule and a DISABLE rule",
      own: { effect: "ENABLE", condition: isUsa },
      outer: { effect: "DISABLE", condition: checked },
      merged: {
        effect: "ENABLE",
        condition: { type: "AND", conditions: [isUsa, unchecked] },
      },
    },
    {
      rules: "two SHOW rules",
      own: { effect: "SHOW", condition: notUsa },
      outer: { effect: "SHOW", condition: unchecked },
      merged: {
        effect: "SHOW",
        condition: { type: "AND", conditions: [notUsa, unchecked] },
      },
    },
    {
      rules: "a SHOW rule and an ENABLE rule",
      own: { effect: "SHOW", condition: notUsa },
      outer: { effect: "ENABLE", condition: unchecked },
      merged: {
        effect: "SHOW",
        condition: { type: "AND", conditions: [notUsa, unchecked] },
      },
    },
    {
      rules: "an ENABLE rule and a SHOW rule",
      own: { effect: "ENABLE", condition: isUsa },
      outer: { effect: "SHOW", condition: unchecked },
      merged: {
        effect: "SHOW",
        condition: { type: "AND", conditions: [isUsa, unchecked] },
      },
    },
  ])(
    "combines $rules into one rule that holds while both hold",
    ({ own, outer, merged }) => {
      expect(mergeRules(own, outer)).toEqual(merged);
    },
  );
});

describe("inheritEnablement", () => {
  const control = (scope: string, rule?: UiNode["rule"]): UiNode => ({
    type: "Control",
    scope,
    ...(rule ? { rule } : {}),
  });

  it("adds a layout's enable rule to a control's own enable rule at any depth", () => {
    const ui: UiNode = {
      type: "Group",
      rule: { effect: "ENABLE", condition: unchecked },
      elements: [
        {
          type: "HorizontalLayout",
          elements: [
            control("#/properties/street"),
            control("#/properties/state", {
              effect: "ENABLE",
              condition: isUsa,
            }),
          ],
        },
      ],
    };
    const [row] = inheritEnablement(ui).elements!;
    expect(row.elements).toEqual([
      control("#/properties/street"),
      control("#/properties/state", {
        effect: "ENABLE",
        condition: { type: "AND", conditions: [isUsa, unchecked] },
      }),
    ]);
  });

  it.each([
    {
      ui: "a rule without an enable rule around it",
      node: control("#/properties/state", {
        effect: "DISABLE",
        condition: checked,
      }),
    },
    {
      ui: "a visibility rule inside an enable rule",
      node: {
        type: "Group",
        rule: { effect: "ENABLE", condition: unchecked },
        elements: [
          control("#/properties/province", {
            effect: "SHOW",
            condition: notUsa,
          }),
        ],
      },
    },
    {
      ui: "a list's detail inside an enable rule",
      node: {
        type: "Group",
        rule: { effect: "ENABLE", condition: unchecked },
        elements: [
          {
            type: "Control",
            scope: "#/properties/sites",
            options: {
              detail: control("#/properties/state", {
                effect: "ENABLE",
                condition: isUsa,
              }),
            },
          },
        ],
      },
    },
  ])("leaves $ui unchanged", ({ node }) => {
    expect(inheritEnablement(node as UiNode)).toEqual(node);
  });
});
