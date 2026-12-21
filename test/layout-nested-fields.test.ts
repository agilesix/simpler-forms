import {
  createTester,
  expectDiagnosticEmpty,
} from "@typespec/compiler/testing";
import { fileURLToPath } from "url";
import { describe, expect, it } from "vitest";

/** The emitter composes `@typespec/json-schema`, so these fixtures load it as well. */
const EmitTester = createTester(fileURLToPath(new URL("..", import.meta.url)), {
  libraries: ["simpler-forms", "@typespec/json-schema"],
});

type Json = Record<string, any>;

/** Form `F` with `rule` on `sub` (or on `F` itself when `onModel`), laid out by `layout`. */
const layoutUi = async (layout: string, onModel = false): Promise<Json> => {
  const rule = onModel
    ? "@UI.visible(Path<[F.sub, Sub.t]>, When<F.flag>)"
    : "@UI.visible(Sub.t, When<F.flag>)";
  const [result, diagnostics] = await EmitTester.emit("simpler-forms")
    .compileAndDiagnose(`
    import "simpler-forms";
    import "@typespec/json-schema";
    using SimplerForms;

    @JsonSchema.jsonSchema
    namespace Forms {
      model Sub { s?: string; t?: string; }

      @Meta.form(#{ id: "f", formName: "F" })
      ${onModel ? rule : ""}
      model F {
        flag?: boolean;
        ready?: boolean;
        ${onModel ? "" : rule}
        sub?: Sub;
        other?: string;
      }

      @UI.layout(F)
      model L {
        ${layout}
        rest: { other: F.other; ${layout.includes("F.ready") ? "" : "ready: F.ready;"} };
      }
    }
  `);
  expectDiagnosticEmpty(diagnostics);
  return JSON.parse(result.outputs["forms/f/ui.json"]);
};

/** Each rule in `ui`, keyed by the scope of the Control it is on. */
const rules = (node: Json, found: Record<string, Json> = {}) => {
  if (node.rule) found[node.scope ?? node.label] = node.rule;
  for (const child of node.elements ?? []) rules(child, found);
  return found;
};

const P = "#/properties";
const shown = {
  effect: "SHOW",
  condition: { scope: `${P}/flag`, schema: { const: true } },
};

describe("rule on field inside placed property", () => {
  it.each([
    ["property placed whole", "a: { flag: F.flag; sub: F.sub; };"],
    [
      "@UI.field entry with children",
      "a: { flag: F.flag; @UI.field(F.sub) sub: { s: Sub.s; t: Sub.t; }; };",
    ],
    ["flattened property", "a: { flag: F.flag; @UI.flatten sub: F.sub; };"],
    [
      "nested field placed in another section",
      `a: { flag: F.flag; @UI.field(F.sub) sub: { s: Sub.s; }; };
       b: { t: F.sub::type.t; };`,
    ],
  ])(
    "applies to nested field wherever layout places it (%s)",
    async (_, layout) => {
      expect(rules(await layoutUi(layout))).toEqual({
        [`${P}/sub/properties/t`]: shown,
      });
    },
  );

  it("combines with condition on entry that places nested field", async () => {
    const ui = await layoutUi(`
      a: { flag: F.flag; ready: F.ready; @UI.field(F.sub) sub: { s: Sub.s; }; };
      b: { @UI.visible(When<F.ready>) t: F.sub::type.t; };
    `);
    expect(rules(ui)).toEqual({
      [`${P}/sub/properties/t`]: {
        effect: "SHOW",
        condition: {
          type: "AND",
          conditions: [
            { scope: `${P}/ready`, schema: { const: true } },
            { scope: `${P}/flag`, schema: { const: true } },
          ],
        },
      },
    });
  });

  it("applies rule declared on model", async () => {
    const ui = await layoutUi(
      `a: { flag: F.flag; @UI.field(F.sub) sub: { s: Sub.s; }; };
       b: { t: F.sub::type.t; };`,
      true,
    );
    expect(rules(ui)).toEqual({ [`${P}/sub/properties/t`]: shown });
  });
});

describe("rule on object field inside placed property", () => {
  /** Form `F` with `decorator` and a condition on `Sub.inner`, laid out by `layout`. */
  const objectRuleUi = async (
    layout: string,
    decorator = "@UI.readOnly",
  ): Promise<Json> => {
    const [result, diagnostics] = await EmitTester.emit("simpler-forms")
      .compileAndDiagnose(`
      import "simpler-forms";
      import "@typespec/json-schema";
      using SimplerForms;

      @JsonSchema.jsonSchema
      namespace Forms {
        model Inner { x?: string; y?: string; }
        model Sub { s?: string; inner?: Inner; }

        @Meta.form(#{ id: "f", formName: "F" })
        model F {
          flag?: boolean;
          ${decorator}(Sub.inner, When<F.flag>)
          sub?: Sub;
        }

        @UI.layout(F)
        model L {
          ${layout}
        }
      }
    `);
    expectDiagnosticEmpty(diagnostics);
    return JSON.parse(result.outputs["forms/f/ui.json"]);
  };

  const flag = { scope: `${P}/flag`, schema: { const: true } };
  const whole = "a: { flag: F.flag; sub: F.sub; };";
  const flattened = "a: { flag: F.flag; @UI.flatten sub: F.sub; };";
  const flattenedObject =
    "a: { flag: F.flag; @UI.field(F.sub) sub: { s: Sub.s; @UI.flatten inner: Sub.inner; }; };";

  it.each([
    ["@UI.readOnly", "DISABLE", "property placed whole", whole],
    ["@UI.readOnly", "DISABLE", "flattened property", flattened],
    ["@UI.readOnly", "DISABLE", "flattened object field", flattenedObject],
    ["@UI.enabled", "ENABLE", "flattened property", flattened],
    ["@UI.visible", "SHOW", "flattened object field", flattenedObject],
  ])(
    "applies %s to each control inside the object (%s, %s)",
    async (decorator, effect, _, layout) => {
      const rule = { effect, condition: flag };
      expect(rules(await objectRuleUi(layout, decorator))).toEqual({
        [`${P}/sub/properties/inner/properties/x`]: rule,
        [`${P}/sub/properties/inner/properties/y`]: rule,
      });
    },
  );

  /** The element whose children are the Controls bound to `inner`'s fields. */
  const innerGroup = (node: Json): Json | undefined =>
    node.elements?.[0]?.scope === `${P}/sub/properties/inner/properties/x`
      ? node
      : (node.elements ?? []).map(innerGroup).find(Boolean);

  it.each([
    ["property placed whole", whole],
    ["flattened property", flattened],
  ])("applies @UI.visible to the object's Group (%s)", async (_, layout) => {
    const ui = await objectRuleUi(layout, "@UI.visible");
    expect(innerGroup(ui)).toEqual({
      type: "Group",
      rule: { effect: "SHOW", condition: flag },
      elements: [
        { type: "Control", scope: `${P}/sub/properties/inner/properties/x` },
        { type: "Control", scope: `${P}/sub/properties/inner/properties/y` },
      ],
    });
  });
});

describe("visibility and enablement rules on one nested field", () => {
  /** Form `F` with `rules` on `sub`, laid out by `layout`. */
  const ruledUi = async (rules: string, layout: string): Promise<Json> => {
    const [result, diagnostics] = await EmitTester.emit("simpler-forms")
      .compileAndDiagnose(`
      import "simpler-forms";
      import "@typespec/json-schema";
      using SimplerForms;

      @JsonSchema.jsonSchema
      namespace Forms {
        model Sub { s?: string; t?: string; }

        @Meta.form(#{ id: "f", formName: "F" })
        model F {
          flag?: boolean;
          ready?: boolean;
          ${rules}
          sub?: Sub;
        }

        @UI.layout(F)
        model L {
          ${layout}
        }
      }
    `);
    expectDiagnosticEmpty(diagnostics);
    return JSON.parse(result.outputs["forms/f/ui.json"]);
  };

  /** The element around the Control bound to `t`. */
  const wrapperOfT = (node: Json): Json | undefined =>
    node.elements?.[0]?.scope === `${P}/sub/properties/t`
      ? node
      : (node.elements ?? []).map(wrapperOfT).find(Boolean);

  const t = (rule: Json) => ({
    type: "VerticalLayout",
    rule: shown,
    elements: [{ type: "Control", scope: `${P}/sub/properties/t`, rule }],
  });
  const ready = { scope: `${P}/ready`, schema: { const: true } };

  it.each([
    [
      "both on property",
      "@UI.visible(Sub.t, When<F.flag>) @UI.enabled(Sub.t, When<F.ready>)",
      "a: { flag: F.flag; ready: F.ready; sub: F.sub; };",
      { effect: "ENABLE", condition: ready },
    ],
    [
      "enablement on flattened entry",
      "@UI.visible(Sub.t, When<F.flag>)",
      "a: { flag: F.flag; ready: F.ready; @UI.flatten @UI.readOnly(When<F.ready>) sub: F.sub; };",
      { effect: "DISABLE", condition: ready },
    ],
    [
      "visibility on entry that places nested field",
      "@UI.enabled(Sub.t, When<F.ready>)",
      `a: { flag: F.flag; ready: F.ready; @UI.field(F.sub) sub: { s: Sub.s; }; };
       b: { @UI.visible(When<F.flag>) t: F.sub::type.t; };`,
      { effect: "ENABLE", condition: ready },
    ],
  ])(
    "writes visibility on VerticalLayout and enablement on control (%s)",
    async (_, rules, layout, enablement) => {
      expect(wrapperOfT(await ruledUi(rules, layout))).toEqual(t(enablement));
    },
  );
});
