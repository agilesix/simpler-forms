import { describe, expect, it } from "vitest";
import type { UiNode } from "../src/emitters/block-ui.js";
import {
  addElementRule,
  inheritEnablement,
  mergeRules,
  negate,
  wrapVisibility,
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

describe("addElementRule", () => {
  const state: UiNode = { type: "Control", scope: "#/properties/state" };

  it.each([
    {
      rules: "two SHOW rules",
      own: { effect: "SHOW", condition: notUsa },
      added: { effect: "SHOW", condition: unchecked },
      ruled: {
        rule: {
          effect: "SHOW",
          condition: { type: "AND", conditions: [notUsa, unchecked] },
        },
      },
    },
    {
      rules: "ENABLE rule and DISABLE rule",
      own: { effect: "ENABLE", condition: isUsa },
      added: { effect: "DISABLE", condition: checked },
      ruled: {
        rule: {
          effect: "ENABLE",
          condition: { type: "AND", conditions: [isUsa, unchecked] },
        },
      },
    },
    {
      rules: "SHOW rule and ENABLE rule",
      own: { effect: "SHOW", condition: notUsa },
      added: { effect: "ENABLE", condition: unchecked },
      ruled: {
        rule: { effect: "ENABLE", condition: unchecked },
        showRule: { effect: "SHOW", condition: notUsa },
      },
    },
    {
      rules: "DISABLE rule and SHOW rule",
      own: { effect: "DISABLE", condition: checked },
      added: { effect: "SHOW", condition: notUsa },
      ruled: {
        rule: { effect: "DISABLE", condition: checked },
        showRule: { effect: "SHOW", condition: notUsa },
      },
    },
  ])("combines only rules of one kind ($rules)", ({ own, added, ruled }) => {
    expect(addElementRule({ ...state, rule: own }, added)).toEqual({
      ...state,
      ...ruled,
    });
  });
});

describe("wrapVisibility", () => {
  const province: UiNode = {
    type: "Control",
    scope: "#/properties/province",
    rule: { effect: "ENABLE", condition: unchecked },
    showRule: { effect: "SHOW", condition: notUsa },
  };
  const wrapped: UiNode = {
    type: "VerticalLayout",
    rule: { effect: "SHOW", condition: notUsa },
    elements: [
      {
        type: "Control",
        scope: "#/properties/province",
        rule: { effect: "ENABLE", condition: unchecked },
      },
    ],
  };

  it("writes visibility rule on VerticalLayout around element", () => {
    expect(
      wrapVisibility({ type: "Group", elements: [province] }).elements,
    ).toEqual([wrapped]);
  });

  it("writes visibility rule on VerticalLayout inside list's detail", () => {
    const list: UiNode = {
      type: "Control",
      scope: "#/properties/sites",
      options: { detail: { type: "Group", elements: [province] } },
    };
    expect(wrapVisibility(list).options?.detail).toEqual({
      type: "Group",
      elements: [wrapped],
    });
  });
});

describe("inheritEnablement inside visibility wrapper", () => {
  it("adds layout's enable rule to wrapped control's own enable rule", () => {
    const ui: UiNode = {
      type: "Group",
      rule: { effect: "DISABLE", condition: checked },
      elements: [
        {
          type: "VerticalLayout",
          rule: { effect: "SHOW", condition: notUsa },
          elements: [
            {
              type: "Control",
              scope: "#/properties/province",
              rule: { effect: "ENABLE", condition: isUsa },
            },
          ],
        },
      ],
    };
    const [wrapper] = inheritEnablement(ui).elements!;
    expect(wrapper).toEqual({
      type: "VerticalLayout",
      rule: { effect: "SHOW", condition: notUsa },
      elements: [
        {
          type: "Control",
          scope: "#/properties/province",
          rule: {
            effect: "ENABLE",
            condition: { type: "AND", conditions: [isUsa, unchecked] },
          },
        },
      ],
    });
  });
});
