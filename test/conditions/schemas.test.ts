import {
  createTester,
  expectDiagnosticEmpty,
  expectDiagnostics,
} from "@typespec/compiler/testing";
import Ajv from "ajv/dist/2020.js";
import { fileURLToPath } from "url";
import { describe, expect, it } from "vitest";
import { evaluate } from "../expressions/runtime.js";

/** The emitter composes `@typespec/json-schema`, so these fixtures load it as well. */
const EmitTester = createTester(
  fileURLToPath(new URL("../..", import.meta.url)),
  {
    libraries: ["simpler-forms", "@typespec/json-schema"],
  },
);

type Json = Record<string, any>;

/** The artifacts of form `f`, declared by `models` beside an enum of application types. */
const compile = (models: string) =>
  EmitTester.emit("simpler-forms").compileAndDiagnose(`
    import "simpler-forms";
    import "@typespec/json-schema";
    using SimplerForms;
    @JsonSchema.jsonSchema
    namespace Forms {
      enum AppType { New, Revision, Continuation, Renewal }
      enum Country { USA, CAN }
      ${models}
    }
  `);

const emit = async (models: string) => {
  const [result, diagnostics] = await compile(models);
  expectDiagnosticEmpty(diagnostics);
  const read = (path: string): Json => {
    const text = result.outputs[path];
    if (text === undefined)
      throw new Error(`no ${path}; emitted ${Object.keys(result.outputs)}`);
    return JSON.parse(text);
  };
  return {
    read,
    ui: read("forms/f/ui.json"),
    schema: read("forms/f/schema.json"),
  };
};

/** Form `f`: an application type, a flag, a list, and `note` with `decorators`. */
const form = (decorators: string, fields = "") => `
  @Meta.form(#{ id: "f", formName: "F" })
  model F {
    kind?: AppType;
    flag?: boolean;
    kinds?: AppType[];
    items?: string[];
    ${fields}
    ${decorators}
    note?: string;
  }
`;

/** The rule on the control bound to `scope`, wherever it's laid out. */
const ruleOf = (node: Json, scope: string): Json | undefined =>
  node.scope === scope
    ? node.rule
    : (node.elements ?? [])
        .map((child: Json) => ruleOf(child, scope))
        .find(Boolean);

const P = "#/properties";
const isRevision = `Is<F.kind, "eq", AppType.Revision>`;
const kindIs = (value: string) => ({
  properties: { kind: { const: value } },
  required: ["kind"],
});
const ANY_TYPE = {
  type: ["null", "boolean", "object", "array", "number", "string"],
};
const MISSING = { not: ANY_TYPE };
const ANSWERED = {
  not: {
    anyOf: [{ type: "null" }, { const: "" }, { type: "array", maxItems: 0 }],
  },
};
const UNANSWERED = {
  anyOf: [
    { not: ANY_TYPE },
    { type: "null" },
    { const: "" },
    { type: "array", maxItems: 0 },
  ],
};

// Each row rewrites a decorator removed in 0.5.0 and gives the JSON the removed decorator wrote.
describe("rewrites of removed condition decorators", () => {
  describe("JSON Forms rules", () => {
    it.each([
      [
        "@UI.visibleWhen(source, value)",
        `@UI.visible(When<${isRevision}>)`,
        "SHOW",
        { scope: `${P}/kind`, schema: { const: "Revision" } },
      ],
      [
        "@UI.enabledWhen(source, value)",
        `@UI.enabled(When<${isRevision}>)`,
        "ENABLE",
        { scope: `${P}/kind`, schema: { const: "Revision" } },
      ],
      [
        "@UI.enabledWhen(boolean, true)",
        `@UI.enabled(When<F.flag>)`,
        "ENABLE",
        { scope: `${P}/flag`, schema: { const: true } },
      ],
      [
        "@UI.readOnlyWhen(source, value)",
        `@UI.readOnly(When<${isRevision}>)`,
        "DISABLE",
        { scope: `${P}/kind`, schema: { const: "Revision" } },
      ],
      [
        "@UI.hiddenWhen(source, value)",
        `@UI.visible(When<And<[Answered<F.kind>, Not<${isRevision}>]>>)`,
        "SHOW",
        {
          scope: `${P}/kind`,
          schema: { allOf: [ANSWERED, { not: { const: "Revision" } }] },
          failWhenUndefined: true,
        },
      ],
      [
        "@UI.disabledWhen(source, value)",
        `@UI.enabled(When<Not<Is<F.flag, "eq", true>>>)`,
        "ENABLE",
        { scope: `${P}/flag`, schema: { not: { const: true } } },
      ],
      [
        "@UI.disabledWhen(boolean, true)",
        `@UI.enabled(When<Not<F.flag>>)`,
        "ENABLE",
        { scope: `${P}/flag`, schema: { not: { const: true } } },
      ],
      [
        "@UI.enabledWhen(source, value, #{ whileUnanswered: true })",
        `@UI.enabled(When<Or<[Not<Answered<F.kind>>, ${isRevision}]>>)`,
        "ENABLE",
        {
          scope: `${P}/kind`,
          schema: { anyOf: [UNANSWERED, { const: "Revision" }] },
        },
      ],
      [
        "@UI.enabledWhenAny(source, a, b)",
        `@UI.enabled(When<Is<F.kind, "in", [AppType.Revision, AppType.Renewal]>>)`,
        "ENABLE",
        { scope: `${P}/kind`, schema: { enum: ["Revision", "Renewal"] } },
      ],
      [
        "@UI.enabledWhenCount(source, n)",
        `@UI.enabled(When<Is<Count<F.items>, "gte", 2>>)`,
        "ENABLE",
        { scope: `${P}/items`, schema: { type: "array", minItems: 2 } },
      ],
    ])("writes same rule as %s", async (_, decorator, effect, condition) => {
      const { ui } = await emit(form(decorator));
      expect(ruleOf(ui, `${P}/note`)).toEqual({ effect, condition });
    });
  });

  describe("JSON Schema if/then", () => {
    it.each([
      [
        "@Validation.requiredWhen(source, value)",
        `@Validation.required(When<${isRevision}>)`,
        [{ if: kindIs("Revision"), then: { required: ["note"] } }],
      ],
      [
        "@Validation.requiredWhen(boolean, false)",
        `@Validation.required(When<Is<F.flag, "eq", false>>)`,
        [
          {
            if: { properties: { flag: { const: false } }, required: ["flag"] },
            then: { required: ["note"] },
          },
        ],
      ],
      [
        "stacked @Validation.requiredWhen, listed last first",
        `@Validation.required(When<Or<[
          Is<F.kind, "eq", AppType.Renewal>,
          Is<F.kind, "eq", AppType.Revision>
        ]>>)`,
        [
          { if: kindIs("Renewal"), then: { required: ["note"] } },
          { if: kindIs("Revision"), then: { required: ["note"] } },
        ],
      ],
      [
        "@Validation.constraintsWhen(source, value, patch)",
        `@Validation.constraints(#{ minLength: 9 }, When<${isRevision}>)`,
        [
          {
            if: kindIs("Revision"),
            then: { properties: { note: { minLength: 9 } } },
          },
        ],
      ],
    ])("writes same if/then as %s", async (_, decorator, allOf) => {
      const { schema } = await emit(form(decorator));
      expect(schema.allOf).toEqual(allOf);
    });

    it("merges if/then of fields with same condition", async () => {
      const { schema } = await emit(
        form(
          `@Validation.required(When<${isRevision}>)`,
          `@Validation.required(When<${isRevision}>) other?: string;`,
        ),
      );
      expect(schema.allOf).toEqual([
        { if: kindIs("Revision"), then: { required: ["other", "note"] } },
      ]);
    });
  });

  describe("rules with a nested field", () => {
    const models = `
      model Review { status?: AppType; date?: string; }
      model Contact { name?: string; title?: string; email?: string; }
      model Profile { name?: string; biographicalSketch?: string; }

      @Meta.form(#{ id: "f", formName: "F" })
      model F {
        @Validation.required(Review.date, When<Is<Review.status, "eq", AppType.Revision>>)
        review?: Review;

        @Validation.required(Contact.email)
        @Validation.required(Contact.title)
        authorizedRepresentative?: Contact;

        @Validation.required(Contact.email)
        contacts?: Contact[];

        @Validation.required(Profile.biographicalSketch)
        principalInvestigator: Profile;
      }
    `;

    it("writes same if/then as @Validation.requiredPathWhen on property", async () => {
      const { schema } = await emit(models);
      expect(schema.properties.review.allOf).toEqual([
        {
          if: {
            properties: { status: { const: "Revision" } },
            required: ["status"],
          },
          then: { required: ["date"] },
        },
      ]);
    });

    it("writes same required list as @Validation.requiredPaths", async () => {
      const { schema } = await emit(models);
      expect(schema.properties.authorizedRepresentative.required).toEqual([
        "title",
        "email",
      ]);
      expect(schema.properties.contacts.items.required).toEqual(["email"]);
      expect(schema.properties.principalInvestigator.required).toEqual([
        "biographicalSketch",
      ]);
    });

    const address = `
      /** An address. */
      @Meta.question(#{ id: "types/address" })
      @Validation.required(Address.state, When<Is<Address.country, "eq", Country.USA>>)
      @Validation.required(Address.zip, When<Is<Address.country, "eq", Country.USA>>)
      model Address {
        country: Country;
        state?: string;
        zip?: string;
      }
    `;
    const usa = {
      properties: { country: { const: "USA" } },
      required: ["country"],
    };

    it("writes same if/then as stacked @Validation.requiredPathWhen on model", async () => {
      const { read } = await emit(`
        ${address}
        @Meta.form(#{ id: "f", formName: "F" })
        model F { address?: Address; }
      `);
      expect(read("question-bank/types/address/schema.json").allOf).toEqual([
        { if: usa, then: { required: ["zip"] } },
        { if: usa, then: { required: ["state"] } },
      ]);
    });

    it("writes same if/then on `is` copy as @@Validation.constraintsWhen", async () => {
      const { read } = await emit(`
        ${address}
        /** An address with a nine-digit ZIP. */
        @Meta.question(#{ id: "types/address/zip" })
        model AddressZip is Address;
        @@Validation.constraints(
          AddressZip.zip,
          #{ minLength: 9 },
          When<Is<AddressZip.country, "eq", Country.USA>>
        );
        @Meta.form(#{ id: "f", formName: "F" })
        model F { address?: Address; zip?: AddressZip; }
      `);
      expect(read("question-bank/types/address/zip/schema.json").allOf).toEqual(
        [
          { if: usa, then: { properties: { zip: { minLength: 9 } } } },
          { if: usa, then: { required: ["zip"] } },
          { if: usa, then: { required: ["state"] } },
        ],
      );
    });

    it("reads condition on spread copy's field by its source's name", async () => {
      const { ui } = await emit(`
        /** An address. */
        @Meta.question(#{ id: "types/address" })
        model Address { country?: Country; province?: string; }
        model SiteAddress {
          @UI.enabled(When<Or<[
            Not<Answered<Address.country>>,
            Is<Address.country, "eq", Country.USA>
          ]>>)
          state?: string;
          ...OptionalProperties<PickProperties<Address, "province" | "country">>;
        }
        @Meta.form(#{ id: "f", formName: "F" })
        model F { address?: SiteAddress; }
      `);
      expect(ruleOf(ui, `${P}/address/properties/state`)).toEqual({
        effect: "ENABLE",
        condition: {
          scope: `${P}/address/properties/country`,
          schema: { anyOf: [UNANSWERED, { const: "USA" }] },
        },
      });
    });
  });

  describe("rewrites that change the JSON", () => {
    it("writes OR of field conditions, for @UI.enabledWhenCountOrPresent", async () => {
      const { ui } = await emit(
        form(
          `@UI.enabled(When<Or<[Is<Count<F.items>, "gte", 3>, Answered<F.note>]>>)`,
        ),
      );
      expect(ruleOf(ui, `${P}/note`)).toEqual({
        effect: "ENABLE",
        condition: {
          type: "OR",
          conditions: [
            { scope: `${P}/items`, schema: { type: "array", minItems: 3 } },
            { scope: `${P}/note`, schema: ANSWERED, failWhenUndefined: true },
          ],
        },
      });
    });

    it("requires array for @Validation.requiredWhen(list, value)", async () => {
      const { schema } = await emit(
        form(`@Validation.required(When<Is<AppType.Revision, "in", F.kinds>>)`),
      );
      expect(schema.allOf).toEqual([
        {
          if: {
            properties: {
              kinds: { type: "array", contains: { const: "Revision" } },
            },
            required: ["kinds"],
          },
          then: { required: ["note"] },
        },
      ]);
    });

    it("requires object above field for @Validation.requiredWhenPath", async () => {
      const { schema } = await emit(
        form(
          `@Validation.required(When<Is<Path<[F.app, App.kind]>, "eq", AppType.Revision>>)`,
          "app?: App;",
        ) + "model App { kind?: AppType; }",
      );
      expect(schema.allOf).toEqual([
        {
          if: {
            properties: { app: { type: "object", ...kindIs("Revision") } },
            required: ["app"],
          },
          then: { required: ["note"] },
        },
      ]);
    });

    describe("@Validation.requiredPathWhen with nested path", () => {
      const application = (decorators: string) => `
        model Revision { type?: string; }
        model Application { applicationType?: AppType; revision?: Revision; }
        @Meta.form(#{ id: "f", formName: "F" })
        model F {
          ${decorators}
          application: Application;
        }
      `;
      const isRevisionApplication = `Is<Application.applicationType, "eq", AppType.Revision>`;
      const revisionApplication = {
        properties: { applicationType: { const: "Revision" } },
        required: ["applicationType"],
      };

      it("requires nested field only, not its parent", async () => {
        const { schema } = await emit(
          application(
            `@Validation.required(Path<[Application.revision, Revision.type]>, When<${isRevisionApplication}>)`,
          ),
        );
        expect(schema.properties.application.allOf).toEqual([
          {
            if: revisionApplication,
            then: { properties: { revision: { required: ["type"] } } },
          },
        ]);
      });

      it("requires parent and nested field in one block with second rule", async () => {
        const { schema } = await emit(
          application(`
            @Validation.required(Application.revision, When<${isRevisionApplication}>)
            @Validation.required(Path<[Application.revision, Revision.type]>, When<${isRevisionApplication}>)
          `),
        );
        expect(schema.properties.application.allOf).toEqual([
          {
            if: revisionApplication,
            then: {
              required: ["revision"],
              properties: { revision: { required: ["type"] } },
            },
          },
        ]);
      });
    });
  });
});

describe("@Validation.required with nested field and outer condition", () => {
  const sub = (decorator: string) => `
    model Inner { t?: string; }
    model Sub { s?: string; t?: string; inner?: Inner; }
    @Meta.form(#{ id: "f", formName: "F" })
    model F {
      flag?: boolean;
      ${decorator}
      sub?: Sub;
    }
  `;
  const flagNotSet = {
    not: { properties: { flag: { const: true } }, required: ["flag"] },
  };

  it("requires nested field only while its parent exists", async () => {
    const { schema } = await emit(
      sub(`@Validation.required(Sub.t, When<Not<Is<F.flag, "eq", true>>>)`),
    );
    expect(schema.allOf).toEqual([
      {
        if: flagNotSet,
        then: { properties: { sub: { required: ["t"] } } },
      },
    ]);
  });

  it.each([
    ["parent missing", {}, true],
    ["parent empty", { sub: {} }, false],
    ["nested field answered", { sub: { t: "a" } }, true],
    ["condition fails", { flag: true, sub: {} }, true],
  ])("validates data with outer condition (%s)", async (_, data, valid) => {
    const { schema } = await emit(
      sub(`@Validation.required(Sub.t, When<Not<Is<F.flag, "eq", true>>>)`),
    );
    expect(new Ajv({ strict: false }).validate(schema, data)).toBe(valid);
  });

  it.each([
    ["parent null", { sub: null }, true],
    ["parent empty", { sub: {} }, false],
    ["nested field answered", { sub: { t: "a" } }, true],
  ])(
    "validates data with nullable parent as with optional parent (%s)",
    async (_, data, valid) => {
      const decorator = `@Validation.required(Sub.t, When<Not<Is<F.flag, "eq", true>>>)`;
      const { schema } = await emit(
        sub(decorator).replace("sub?: Sub;", "sub?: Sub | null;"),
      );
      expect(schema.allOf).toEqual([
        {
          if: flagNotSet,
          then: { properties: { sub: { required: ["t"] } } },
        },
      ]);
      expect(new Ajv({ strict: false }).validate(schema, data)).toBe(valid);
    },
  );

  it("accepts missing parent with condition inside it", async () => {
    const { schema } = await emit(
      sub(`@Validation.required(Sub.t, When<Not<Is<Sub.s, "eq", "x">>>)`),
    );
    const validate = new Ajv({ strict: false }).compile(schema);
    expect(validate({})).toBe(true);
    expect(validate({ sub: {} })).toBe(false);
  });

  it("requires deeper nested field without requiring objects above it", async () => {
    const { schema } = await emit(
      sub(`@Validation.required(Path<[Sub.inner, Inner.t]>, When<F.flag>)`),
    );
    expect(schema.allOf).toEqual([
      {
        if: { properties: { flag: { const: true } }, required: ["flag"] },
        then: {
          properties: {
            sub: { properties: { inner: { required: ["t"] } } },
          },
        },
      },
    ]);
  });

  it("writes same if/then for nested field given as path", async () => {
    const route = await emit(
      sub(
        `@Validation.required(Path<[F.sub, Sub.t]>, When<Not<Is<F.flag, "eq", true>>>)`,
      ),
    );
    const short = await emit(
      sub(`@Validation.required(Sub.t, When<Not<Is<F.flag, "eq", true>>>)`),
    );
    expect(route.schema.allOf).toEqual(short.schema.allOf);
  });

  it("writes same if/then for rule on model with nested field given as path", async () => {
    const onModel = await emit(`
      model Sub { s?: string; t?: string; }
      @Meta.form(#{ id: "f", formName: "F" })
      @Validation.required(Path<[F.sub, Sub.t]>, When<Not<Is<F.flag, "eq", true>>>)
      model F {
        flag?: boolean;
        sub?: Sub;
      }
    `);
    expect(onModel.schema.allOf).toEqual([
      {
        if: flagNotSet,
        then: { properties: { sub: { required: ["t"] } } },
      },
    ]);
  });
});

describe("one argument on a property", () => {
  it("reads field inside property's type as nested field", async () => {
    const { schema } = await emit(`
      model Name { first?: string; suffix?: string; }
      @Meta.form(#{ id: "f", formName: "F" })
      model F {
        @Validation.required(Name.suffix)
        name?: Name;
      }
    `);
    expect(schema.properties.name.required).toEqual(["suffix"]);
  });

  it("reads boolean field in When<> as condition", async () => {
    const { schema } = await emit(`
      model Name { first?: string; suffix?: string; }
      @Meta.form(#{ id: "f", formName: "F" })
      model F {
        flag?: boolean;
        @Validation.required(When<F.flag>)
        name?: Name;
      }
    `);
    expect(schema.allOf).toEqual([
      {
        if: { properties: { flag: { const: true } }, required: ["flag"] },
        then: { required: ["name"] },
      },
    ]);
  });
});

describe("JSON Forms rule conditions", () => {
  it.each([
    [
      "OR of one field",
      `Or<[${isRevision}, Is<F.kind, "eq", AppType.Renewal>]>`,
      {
        scope: `${P}/kind`,
        schema: { anyOf: [{ const: "Revision" }, { const: "Renewal" }] },
      },
    ],
    [
      "NOT of AND",
      `Not<And<[${isRevision}, Not<Is<F.flag, "eq", true>>]>>`,
      {
        type: "OR",
        conditions: [
          { scope: `${P}/kind`, schema: { not: { const: "Revision" } } },
          { scope: `${P}/flag`, schema: { const: true } },
        ],
      },
    ],
    [
      "missing field",
      `Not<Exists<F.kind>>`,
      { scope: `${P}/kind`, schema: MISSING },
    ],
    [
      "list containing value",
      `Is<AppType.New, "in", F.kinds>`,
      {
        scope: `${P}/kinds`,
        schema: { type: "array", contains: { const: "New" } },
        failWhenUndefined: true,
      },
    ],
    [
      "number above bound",
      `Is<F.amount, "gt", 5>`,
      { scope: `${P}/amount`, schema: { type: "number", exclusiveMinimum: 5 } },
    ],
    [
      "count above number",
      `Is<Count<F.items>, "gt", 1>`,
      { scope: `${P}/items`, schema: { type: "array", minItems: 2 } },
    ],
  ])("writes %s", async (_, condition, expected) => {
    const { ui } = await emit(
      form(`@UI.visible(When<${condition}>)`, "amount?: float64;"),
    );
    expect(ruleOf(ui, `${P}/note`)).toEqual({
      effect: "SHOW",
      condition: expected,
    });
  });
});

describe("field read-only without condition", () => {
  /** The element bound to `scope`, wherever it's laid out. */
  const controlOf = (node: Json, scope: string): Json | undefined =>
    node.scope === scope
      ? node
      : (node.elements ?? [])
          .map((child: Json) => controlOf(child, scope))
          .find(Boolean);

  it.each([
    ["@UI.enabled", "@UI.readOnly @UI.enabled(When<F.flag>)", "", `${P}/note`],
    [
      "conditional @UI.readOnly",
      "@UI.readOnly @UI.readOnly(When<F.flag>)",
      "",
      `${P}/note`,
    ],
    [
      "nested field",
      "",
      `model Contact { email?: string; }`,
      `${P}/contact/properties/email`,
    ],
  ])(
    "stays read-only with enablement rule (%s)",
    async (_, decorators, models, scope) => {
      const contact =
        "@UI.readOnly(Contact.email) @UI.enabled(Contact.email, When<F.flag>) contact?: Contact;";
      const { ui } = await emit(
        form(decorators, models ? contact : "") + models,
      );
      const control = controlOf(ui, scope);
      expect(control?.options?.readonly).toBe(true);
      expect(control?.rule).toBeUndefined();
    },
  );
});

describe("list read-only without condition", () => {
  /** The element bound to a scope ending in `end`, looking inside each list's detail. */
  const find = (node: Json, end: string): Json | undefined =>
    node.scope?.endsWith(end)
      ? node
      : [
          ...(node.elements ?? []),
          ...(node.options?.detail ? [node.options.detail] : []),
        ]
          .map((child: Json) => find(child, end))
          .find(Boolean);
  const models = `
    model Member {
      role?: string;
      @UI.enabled(When<Is<Member.role, "eq", "x">>) name?: string;
    }
    model Org { title?: string; members?: Member[]; }
  `;

  it.each([
    ["list inside object", "@UI.readOnly org?: Org;"],
    ["nested list", "@UI.readOnly(Org.members) org?: Org;"],
    ["list", "@UI.readOnly members?: Member[];"],
  ])(
    "makes item field with enablement rule read-only (%s)",
    async (_, field) => {
      const { ui } = await emit(form("", field) + models);
      const list = find(ui, "/members");
      const name = find(list?.options?.detail, `${P}/name`);
      expect(name?.options?.readonly).toBe(true);
      expect(name?.rule).toBeUndefined();
    },
  );
});

/**
 * Whether a JSON Forms rule condition holds for `data`: false while a `failWhenUndefined`
 * field is missing, and otherwise whether the field's value matches the schema.
 */
function holds(condition: Json, data: Json): boolean {
  if (condition.type === "AND")
    return condition.conditions.every((c: Json) => holds(c, data));
  if (condition.type === "OR")
    return condition.conditions.some((c: Json) => holds(c, data));
  const path = (condition.scope as string)
    .split("/")
    .filter((step) => step !== "#" && step !== "properties");
  const value = path.reduce<any>((at, step) => at?.[step], data);
  if (condition.failWhenUndefined && value === undefined) return false;
  return new Ajv({ strict: false }).validate(condition.schema, value);
}

describe("rule for value in list field", () => {
  it.each([
    ["missing list", {}],
    ["null list", { kinds: null }],
    ["empty list", { kinds: [] }],
    ["list with value", { kinds: ["Revision"] }],
    ["list without value", { kinds: ["New"] }],
  ])("holds when expression runtime does (%s)", async (_, data) => {
    const contains = {
      $is: { left: "Revision", operator: "in", right: { $get: "kinds" } },
    };
    const { ui } = await emit(
      form(`
        @UI.visible(When<Is<AppType.Revision, "in", F.kinds>>)
        shown?: string;
        @UI.visible(When<Not<Is<AppType.Revision, "in", F.kinds>>>)
        hidden?: string;
      `),
    );
    expect(holds(ruleOf(ui, `${P}/shown`)!.condition, data)).toBe(
      evaluate(contains, data),
    );
    expect(holds(ruleOf(ui, `${P}/hidden`)!.condition, data)).toBe(
      evaluate({ $not: contains }, data),
    );
  });
});

describe("decimal string compared with 0", () => {
  const money = "scalar Money extends DecimalString;";
  const positive = `Is<F.amount, "gt", 0>`;

  it.each([
    ["missing amount", {}],
    ["zero with cents", { amount: "0.00" }],
    ["zero", { amount: "0" }],
    ["one cent", { amount: "0.01" }],
    ["negative amount", { amount: "-5.00" }],
    ["whole amount", { amount: "100.00" }],
  ])("holds when expression runtime does (%s)", async (_, data) => {
    const { ui, schema } = await emit(
      form(
        `@UI.visible(When<${positive}>) @Validation.required(When<${positive}>)`,
        "amount?: Money;",
      ) + money,
    );
    const expected = evaluate(
      {
        $is: {
          left: { $get: "amount" },
          operator: "gt",
          right: 0,
          as: "decimal",
        },
      },
      data,
    );
    expect(holds(ruleOf(ui, `${P}/note`)!.condition, data)).toBe(expected);
    const ifHolds = new Ajv({ strict: false }).compile(schema.allOf[0].if);
    expect(ifHolds(data)).toBe(expected);
  });

  it.each([
    ["no whole part", ".5"],
    ["no whole part, two places", ".50"],
    ["half", "0.5"],
    ["one cent", "0.01"],
    ["no fraction after point", "5."],
    ["point only", "."],
    ["zero", "0"],
    ["zero with cents", "0.00"],
    ["negative, no whole part", "-.5"],
  ])("schema agrees with expression runtime (%s)", async (_, amount) => {
    const { schema } = await emit(
      form(`@Validation.required(When<${positive}>)`, "amount?: Money;") +
        money,
    );
    const data = { amount };
    // Count text the runtime can't read as a decimal as not above zero.
    const expected = (() => {
      try {
        return evaluate(
          {
            $is: {
              left: { $get: "amount" },
              operator: "gt",
              right: 0,
              as: "decimal",
            },
          },
          data,
        );
      } catch {
        return false;
      }
    })();
    const ifHolds = new Ajv({ strict: false }).compile(schema.allOf[0].if);
    expect(ifHolds(data)).toBe(expected);
  });

  it.each([
    ["gte 0", `Is<F.amount, "gte", 0>`],
    ["eq decimal string", `Is<F.amount, "eq", "100.00">`],
    ["string As", `Is<F.text, "eq", "a", As.string>`],
  ])("rejects other comparison with As (%s)", async (_, condition) => {
    const [, diagnostics] = await compile(
      form(
        `@UI.visible(When<${condition}>)`,
        "amount?: Money; text?: string;",
      ) + money,
    );
    expectDiagnostics(diagnostics, {
      code: "simpler-forms/condition-unsupported",
      message: /As\.(decimal|string)/,
    });
  });
});

describe("JSON Schema if conditions", () => {
  it.each([
    [
      "AND",
      `And<[${isRevision}, Is<F.flag, "eq", true>]>`,
      {
        allOf: [
          kindIs("Revision"),
          { properties: { flag: { const: true } }, required: ["flag"] },
        ],
      },
    ],
    ["NOT", `Not<${isRevision}>`, { not: kindIs("Revision") }],
    [
      "field present",
      `Exists<Path<[F.app, App.kind]>>`,
      {
        required: ["app"],
        properties: { app: { type: "object", required: ["kind"] } },
      },
    ],
    [
      "value in tuple",
      `Is<F.kind, "in", [AppType.New, AppType.Renewal]>`,
      {
        properties: { kind: { enum: ["New", "Renewal"] } },
        required: ["kind"],
      },
    ],
    [
      "answered field",
      `Answered<F.kind>`,
      { properties: { kind: ANSWERED }, required: ["kind"] },
    ],
    [
      "bare boolean field",
      `F.flag`,
      { properties: { flag: { const: true } }, required: ["flag"] },
    ],
  ])("writes %s", async (_, condition, expected) => {
    const { schema } = await emit(
      form(`@Validation.required(When<${condition}>)`, "app?: App;") +
        "model App { kind?: AppType; }",
    );
    expect(schema.allOf).toEqual([
      { if: expected, then: { required: ["note"] } },
    ]);
  });

  it.each([
    ["comparison", `Is<Path<[F.sub, Sub.s]>, "eq", "x">`],
    ["presence", `Exists<Path<[F.sub, Sub.s]>>`],
  ])("fails %s through null parent", async (_, condition) => {
    const { schema } = await emit(
      form(`@Validation.required(When<${condition}>)`, "sub?: Sub;") +
        "model Sub { s?: string; }",
    );
    const ajv = new Ajv({ strict: false });
    const ifHolds = ajv.compile(schema.allOf[0].if);
    expect(ifHolds({ sub: null })).toBe(false);
    expect(ifHolds({ sub: { s: "x" } })).toBe(true);
  });

  it("applies constraints to nested field inside property's type", async () => {
    const { schema } = await emit(`
      model Review { status?: AppType; date?: string; }
      @Meta.form(#{ id: "f", formName: "F" })
      model F {
        @Validation.constraints(
          Review.date,
          #{ minLength: 8 },
          When<Is<Review.status, "eq", AppType.Revision>>
        )
        review?: Review;
      }
    `);
    expect(schema.allOf).toEqual([
      {
        if: {
          properties: {
            review: {
              type: "object",
              properties: { status: { const: "Revision" } },
              required: ["status"],
            },
          },
          required: ["review"],
        },
        then: {
          properties: { review: { properties: { date: { minLength: 8 } } } },
        },
      },
    ]);
  });
  it("applies constraints to nested field given as path on model", async () => {
    const onModel = await emit(`
      model Review { status?: AppType; date?: string; }
      @Meta.form(#{ id: "f", formName: "F" })
      @Validation.constraints(
        Path<[F.review, Review.date]>,
        #{ minLength: 8 },
        When<Is<Path<[F.review, Review.status]>, "eq", AppType.Revision>>
      )
      model F { review?: Review; }
    `);
    const onProperty = await emit(`
      model Review { status?: AppType; date?: string; }
      @Meta.form(#{ id: "f", formName: "F" })
      model F {
        @Validation.constraints(
          Review.date,
          #{ minLength: 8 },
          When<Is<Review.status, "eq", AppType.Revision>>
        )
        review?: Review;
      }
    `);
    expect(onModel.schema.allOf).toEqual(onProperty.schema.allOf);
  });
});

describe("And and Or without conditions", () => {
  it.each([
    ["And", "@Validation.required(When<And<[]>>)"],
    ["Or", "@Validation.required(When<Or<[]>>)"],
    ["And", "@UI.visible(When<And<[]>>)"],
    ["Or", "@UI.visible(When<Or<[]>>)"],
  ])("rejects empty %s (%s)", async (_, decorator) => {
    const [, diagnostics] = await compile(form(decorator));
    expectDiagnostics(diagnostics, {
      code: "simpler-forms/condition-unsupported",
      message: /needs at least one condition/,
    });
  });
});

describe("condition named with alias", () => {
  const rule = {
    effect: "SHOW",
    condition: { scope: `${P}/flag`, schema: { const: true } },
  };

  it.each([
    [
      "alias after model",
      `${form("@UI.visible(When<Flagged>)")} alias Flagged = Is<F.flag, "eq", true>;`,
    ],
    [
      "templated alias before model",
      `alias Flag<C extends Expression> = Is<C, "eq", true>;
       ${form("@UI.visible(When<Flag<F.flag>>)")}`,
    ],
  ])("writes same rule as condition written out (%s)", async (_, models) => {
    const { ui } = await emit(models);
    expect(ruleOf(ui, `${P}/note`)).toEqual(rule);
  });

  it("rejects alias of field declared before its model", async () => {
    const [, diagnostics] = await compile(
      `alias Flagged = Is<F.flag, "eq", true>; ${form("@UI.visible(Flagged)")}`,
    );
    expectDiagnostics(diagnostics, { code: "circular-alias-type" });
  });
});

describe("condition decorator with condition that can't be true or false", () => {
  it.each([
    [
      "@UI.visible",
      "@UI.visible(When<F.items>)",
      "@UI.visible's condition must be true or false, but items is a list.",
    ],
    [
      "@Validation.required",
      "@Validation.required(When<F.kind>)",
      `@Validation.required's condition must be true or false, but kind can be "New".`,
    ],
    [
      "And entry",
      "@UI.enabled(When<And<[F.flag, F.kind]>>)",
      `Each condition of And must be true or false, but kind can be "New".`,
    ],
  ])("reports compile error (%s)", async (_, decorator, message) => {
    const [, diagnostics] = await compile(form(decorator));
    expectDiagnostics(diagnostics, {
      code: "simpler-forms/expression-condition-not-boolean",
      message,
    });
  });
});
