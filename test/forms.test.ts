import {
  createTester,
  expectDiagnosticEmpty,
  expectDiagnostics,
} from "@typespec/compiler/testing";
import { fileURLToPath } from "url";
import { describe, expect, it } from "vitest";
import { Tester, form, formMeta } from "./tester.js";

/** The emitter composes `@typespec/json-schema`, so these fixtures load it as well. */
const EmitTester = createTester(fileURLToPath(new URL("..", import.meta.url)), {
  libraries: ["simpler-forms", "@typespec/json-schema"],
});

type Json = Record<string, any>;

const emit = async (code: string) => {
  const { outputs } = await EmitTester.emit("simpler-forms").compile(code);
  return {
    paths: Object.keys(outputs).sort(),
    json: (path: string): Json => {
      const text = outputs[path];
      if (text === undefined)
        throw new Error(
          `no ${path}; emitted ${Object.keys(outputs).join(", ")}`,
        );
      return JSON.parse(text);
    },
  };
};

const emitted = (body: string) => `
  import "simpler-forms";
  import "@typespec/json-schema";
  using SimplerForms;
  @JsonSchema.jsonSchema
  namespace Forms {
    ${body}
  }
`;

describe("@Meta.form", () => {
  it("accepts a form that lays itself out", async () => {
    expectDiagnosticEmpty(
      await Tester.diagnose(
        form(`
          ${formMeta("contact-form")}
          model ContactForm { name?: string; }
        `),
      ),
    );
  });

  it("rejects a platform's identity for the form, as a type error", async () => {
    const diagnostics = await Tester.diagnose(
      form(`
        @Meta.form(#{ id: "contact-form", formName: "Contact", formVersion: "1.0" })
        model ContactForm { name?: string; }
      `),
    );
    expect(diagnostics.map((d) => d.code)).toContain("invalid-argument");
  });

  it("reports two forms with one id", async () => {
    expectDiagnostics(
      await Tester.diagnose(
        form(`
          ${formMeta("contact-form")}
          model ContactForm { name?: string; }

          @Meta.form(#{ id: "contact-form", formName: "Other" })
          model OtherForm { name?: string; }
        `),
      ),
      { code: "simpler-forms/duplicate-block-id" },
    );
  });

  it("writes the form's identity in the manifest", async () => {
    const { json } = await emit(
      emitted(`
        @Meta.form(#{ id: "contact-form", formName: "CONTACT FORM", revision: "b" })
        model ContactForm { name?: string; }
      `),
    );
    expect(json("forms/contact-form/manifest.json")).toEqual({
      contract: "resolved-form-package/v1",
      form: { id: "contact-form", formName: "CONTACT FORM", revision: "b" },
      artifacts: {
        "schema.json": "generated",
        "ui.json": "generated",
        "index.json": "generated",
      },
    });
    expect(json("forms/contact-form/index.json").kind).toEqual("form");
  });

  it("leaves the form's label out of its schema", async () => {
    const { json } = await emit(
      emitted(`
        ${formMeta("contact-form")}
        @UI.label("CONTACT FORM")
        model ContactForm { @UI.label("Name") name?: string; }
      `),
    );
    const schema = json("forms/contact-form/schema.json");
    expect(schema.title).toBeUndefined();
    expect(schema.properties.name.title).toEqual("Name");
  });
});

describe("form schema $defs", () => {
  it("includes scalars from namespaces without @jsonSchema with inlined models", async () => {
    const { json } = await emit(`
      import "simpler-forms";
      import "@typespec/json-schema";
      using SimplerForms;
      namespace Codes { scalar Code extends string; }
      @JsonSchema.jsonSchema
      namespace Forms {
        model Address { street?: string; }
        ${formMeta("contact-form")}
        model ContactForm { code?: Codes.Code; address?: Address; }
      }
    `);
    const schema = json("forms/contact-form/schema.json");
    expect(schema.properties).toEqual({
      code: { $ref: "#/$defs/Code" },
      address: { $ref: "#/$defs/Address" },
    });
    expect(Object.keys(schema.$defs).sort()).toEqual(["Address", "Code"]);
  });
});

describe("money scalar that extends DecimalString", () => {
  it("emits same JSON Schema as one that extends string", async () => {
    const schemaFor = async (base: string) => {
      const { json } = await emit(
        emitted(`
          /** Enter the amount in dollars. */
          @pattern("^\\\\d{1,12}([.]\\\\d{2})?$")
          @maxLength(15)
          scalar BudgetAmount extends ${base};

          scalar Amount extends ${base};

          ${formMeta("budget")}
          model Budget { requested?: BudgetAmount; other?: Amount; }
        `),
      );
      return json("forms/budget/schema.json");
    };
    const schema = await schemaFor("DecimalString");
    expect(schema.properties).toEqual({
      requested: { $ref: "#/$defs/BudgetAmount" },
      other: { $ref: "#/$defs/Amount" },
    });
    expect(JSON.stringify(schema.$defs)).toEqual(
      JSON.stringify({
        BudgetAmount: {
          type: "string",
          maxLength: 15,
          pattern: "^\\d{1,12}([.]\\d{2})?$",
          description: "Enter the amount in dollars.",
        },
        Amount: { type: "string" },
      }),
    );
    expect(JSON.stringify(schema)).toEqual(
      JSON.stringify(await schemaFor("string")),
    );
  });
});
