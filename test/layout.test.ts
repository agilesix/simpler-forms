import {
  type Diagnostic,
  createTester,
  expectDiagnosticEmpty,
  expectDiagnostics,
} from "@typespec/compiler/testing";
import { fileURLToPath } from "url";
import { describe, expect, it } from "vitest";
import { Tester } from "./tester.js";

/** The emitter composes `@typespec/json-schema`, so these fixtures load it as well. */
const EmitTester = createTester(fileURLToPath(new URL("..", import.meta.url)), {
  libraries: ["simpler-forms", "@typespec/json-schema"],
});

type Json = Record<string, any>;

/**
 * A person asked in two roles, and a list of contacts. `Person` is a question, so its
 * own presentation is a Group of its fields; `Address` is a question with a condition of
 * its own on `state`.
 */
const spec = (layouts: string) => `
  import "simpler-forms";
  import "@typespec/json-schema";
  using SimplerForms;
  using Bank;

  @JsonSchema.jsonSchema
  namespace Bank {
    enum Country { USA, CAN }

    /** A mailing address. */
    @Meta.question(#{ id: "generic/address" })
    model Address {
      street?: string;
      country?: Country;
      @UI.enabled(When<Is<Address.country, "eq", Country.USA>>)
      state?: string;
      county?: string;
      province?: string;
    }

    /** A person to contact. */
    @Meta.question(#{ id: "generic/person" })
    @UI.label("Contact Person")
    model Person {
      @UI.label("Name") name?: string;
      title?: string;
      address?: Address;
    }

    /** One of several contacts. */
    @Meta.question(#{ id: "generic/contact" })
    model Contact {
      role?: string;
      name?: string;
      email?: string;
    }
  }

  @JsonSchema.jsonSchema
  namespace Forms {
    @Meta.form(#{ id: "contacts", formName: "Contacts" })
    model Contacts {
      /** Individual authorized to accept payments. */
      @UI.label("Payee")
      payee?: Person;

      manager?: Person;
      contacts?: Contact[];
    }

    ${layouts}
  }
`;

const emit = async (layouts: string) => {
  const [result, diagnostics] = await EmitTester.emit(
    "simpler-forms",
  ).compileAndDiagnose(spec(layouts));
  return {
    diagnostics,
    paths: Object.keys(result.outputs).sort(),
    json: (path: string): Json => {
      const text = result.outputs[path];
      if (text === undefined)
        throw new Error(
          `no ${path}; emitted ${Object.keys(result.outputs).join(", ")}`,
        );
      return JSON.parse(text);
    },
  };
};

const diagnose = (layouts: string) => EmitTester.diagnose(spec(layouts));

/** The layout of the published form `id`. */
const ui = async (layouts: string, id = "contacts"): Promise<Json> => {
  const { diagnostics, json } = await emit(layouts);
  expectDiagnosticEmpty(
    diagnostics.filter((d: Diagnostic) => d.severity === "error"),
  );
  return json(`forms/${id}/ui.json`);
};

/** Each Control's scope, and each Group's label, as an outline. */
const outline = (node: Json): unknown =>
  node.type === "Control"
    ? node.options?.detail
      ? { [node.scope]: outline(node.options.detail) }
      : node.scope
    : { [node.label ?? "(group)"]: (node.elements ?? []).map(outline) };

/** Every top-level field, placed as its model lays it out. */
const everything = `
  people: {
    payee: Contacts.payee;
    manager: Contacts.manager;
    contacts: Contacts.contacts;
  };
`;

const P = "#/properties";

describe("@UI.layout", () => {
  describe("entries", () => {
    it("places a referenced field as its model lays it out", async () => {
      const layout = await ui(`
        @UI.layout(Contacts)
        model ContactsLayout { ${everything} }
      `);
      const [section] = layout.elements;
      expect(section.label).toEqual("people");
      const [payee, manager] = section.elements;
      // The property's label and doc comment, not the question's (#7).
      expect(payee.label).toEqual("Payee");
      expect(payee.options.description).toEqual(
        "Individual authorized to accept payments.",
      );
      expect(manager.label).toEqual("Contact Person");
      expect(outline(payee)).toEqual({
        Payee: [
          `${P}/payee/properties/name`,
          `${P}/payee/properties/title`,
          {
            "A mailing address.": [
              `${P}/payee/properties/address/properties/street`,
              `${P}/payee/properties/address/properties/country`,
              `${P}/payee/properties/address/properties/state`,
              `${P}/payee/properties/address/properties/county`,
              `${P}/payee/properties/address/properties/province`,
            ],
          },
        ],
      });
      // The question's own condition comes with it, scoped to this occurrence.
      expect(payee.elements[2].elements[2].rule).toEqual({
        effect: "ENABLE",
        condition: {
          scope: `${P}/payee/properties/address/properties/country`,
          schema: { const: "USA" },
        },
      });
    });

    it("places a referenced field with the condition its property declares", async () => {
      const layout = await ui(
        `
        @Meta.form(#{ id: "vendor", formName: "Vendor" })
        model Vendor {
          isBusiness?: boolean;

          @UI.visible(When<Is<Vendor.isBusiness, "eq", true>>)
          contact?: Person;
        }

        @UI.layout(Vendor)
        model VendorLayout {
          vendor: {
            isBusiness: Vendor.isBusiness;
            contact: Vendor.contact;
          };
        }
      `,
        "vendor",
      );
      const [, contact] = layout.elements[0].elements;
      expect(contact.type).toEqual("Group");
      expect(contact.rule).toEqual({
        effect: "SHOW",
        condition: {
          scope: `${P}/isBusiness`,
          schema: { const: true },
        },
      });
    });

    it("lays out a field with @UI.field: listed entries first, the rest after", async () => {
      const layout = await ui(`
        @UI.layout(Contacts)
        model ContactsLayout {
          people: {
            @UI.label("Who gets paid")
            @UI.field(Contacts.payee)
            payee: {
              @UI.helpText("As it appears on the bank account.")
              address: Person.address;
              @UI.omit title: Person.title;
            };
            manager: Contacts.manager;
            contacts: Contacts.contacts;
          };
        }
      `);
      const payee = layout.elements[0].elements[0];
      expect(payee.label).toEqual("Who gets paid");
      expect(outline(payee)).toEqual({
        "Who gets paid": [
          {
            "A mailing address.": expect.any(Array),
          },
          `${P}/payee/properties/name`,
        ],
      });
      expect(payee.elements[0].options.description).toEqual(
        "As it appears on the bank account.",
      );
    });

    it("makes a group of only what a model without @UI.field lists", async () => {
      const layout = await ui(`
        @UI.layout(Contacts)
        model ContactsLayout {
          /** Names first. */
          @UI.label("Names")
          names: {
            payee: Contacts.payee::type.name;
            manager: Contacts.manager::type.name;
          };
          ${everything}
        }
      `);
      expect(outline(layout.elements[0])).toEqual({
        Names: [`${P}/payee/properties/name`, `${P}/manager/properties/name`],
      });
      expect(layout.elements[0].options.description).toEqual("Names first.");
      // A field pulled out is no longer in its group.
      expect(outline(layout.elements[1].elements[0])).toEqual({
        Payee: [`${P}/payee/properties/title`, expect.any(Object)],
      });
    });

    it("pulls a deep field out to where it is listed", async () => {
      const layout = await ui(`
        @UI.layout(Contacts)
        model ContactsLayout {
          ${everything}
          @UI.label("Where to pay")
          payee: {
            county: Contacts.payee::type.address::type.county;
          };
        }
      `);
      const [people, where] = layout.elements;
      expect(outline(where)).toEqual({
        "Where to pay": [`${P}/payee/properties/address/properties/county`],
      });
      expect(JSON.stringify(people)).not.toContain(
        `${P}/payee/properties/address/properties/county`,
      );
    });

    it("resolves references relative to the @UI.field type, so one model serves both roles", async () => {
      const layout = await ui(`
        model PersonWithoutCounty {
          @UI.omit county: Person.address::type.county;
        }
        @UI.layout(Contacts)
        model ContactsLayout {
          @UI.field(Contacts.payee) payee: PersonWithoutCounty;
          @UI.field(Contacts.manager) manager: PersonWithoutCounty;
          contacts: { contacts: Contacts.contacts; };
        }
      `);
      const text = JSON.stringify(layout);
      expect(text).not.toContain("properties/county");
      expect(text).toContain(
        `${P}/payee/properties/address/properties/province`,
      );
      expect(text).toContain(
        `${P}/manager/properties/address/properties/province`,
      );
    });

    it("lays out a list's entries through @UI.field, relative to the entry", async () => {
      const layout = await ui(`
        @UI.layout(Contacts)
        model ContactsLayout {
          payee: { payee: Contacts.payee; manager: Contacts.manager; };
          @UI.field(Contacts.contacts)
          contacts: {
            @UI.label("Their name") name: Contact.name;
            @UI.omit email: Contact.email;
          };
        }
      `);
      const section = layout.elements[1];
      expect(section.label).toEqual("contacts");
      expect(outline(section)).toEqual({
        contacts: [
          {
            [`${P}/contacts`]: {
              "(group)": ["#/properties/name", "#/properties/role"],
            },
          },
        ],
      });
      expect(section.elements[0].options.detail.elements[0].label).toEqual(
        "Their name",
      );
    });

    it("gives a section that wraps a list the list's description", async () => {
      const layout = await ui(`
        @UI.layout(Contacts)
        model ContactsLayout {
          payee: { payee: Contacts.payee; manager: Contacts.manager; };
          /** Enter each contact. */
          @UI.field(Contacts.contacts)
          contacts: { name: Contact.name; };
        }
      `);
      const section = layout.elements[1];
      expect(section.options).toEqual({ description: "Enter each contact." });
      expect(section.elements[0].options.description).toBeUndefined();
    });

    it("marks list field read-only in detail that lists entries", async () => {
      const layout = await ui(`
        @@UI.readOnly(Contacts.contacts, Contact.email);
        @UI.layout(Contacts)
        model ContactsLayout {
          payee: { payee: Contacts.payee; manager: Contacts.manager; };
          @UI.field(Contacts.contacts)
          contacts: { name: Contact.name; email: Contact.email; };
        }
      `);
      const detail = layout.elements[1].elements[0].options.detail;
      expect(detail.elements).toEqual([
        { type: "Control", scope: `${P}/name` },
        {
          type: "Control",
          scope: `${P}/email`,
          options: { readonly: true },
        },
        { type: "Control", scope: `${P}/role` },
      ]);
    });

    it("marks listed and flattened fields of a read-only object read-only", async () => {
      const layout = await ui(`
        @@UI.readOnly(Contacts.payee);
        @UI.layout(Contacts)
        model ContactsLayout {
          @UI.field(Contacts.payee)
          payee: { name: Person.name; @UI.flatten address: Person.address; };
          manager: { manager: Contacts.manager; contacts: Contacts.contacts; };
        }
      `);
      const controls = (node: Json): Json[] =>
        node.type === "Control"
          ? [node]
          : (node.elements ?? []).flatMap(controls);
      const payee = controls(layout.elements[0]);
      expect(payee).toHaveLength(7);
      expect(payee.every((control) => control.options?.readonly)).toBe(true);
      expect(
        controls(layout.elements[1]).some((c) => c.options?.readonly),
      ).toBe(false);
    });

    it("marks each field of a nested read-only object read-only", async () => {
      const layout = await ui(`
        @@UI.readOnly(Contacts.payee, Person.address);
        @UI.layout(Contacts)
        model ContactsLayout {
          @UI.field(Contacts.payee)
          payee: { name: Person.name; @UI.flatten address: Person.address; };
          manager: { manager: Contacts.manager; contacts: Contacts.contacts; };
        }
      `);
      const controls = (node: Json): Json[] =>
        node.type === "Control"
          ? [node]
          : (node.elements ?? []).flatMap(controls);
      const readOnly = controls(layout.elements[0])
        .filter((control) => control.options?.readonly)
        .map((control) => control.scope);
      expect(readOnly).toEqual([
        `${P}/payee/properties/address/properties/street`,
        `${P}/payee/properties/address/properties/country`,
        `${P}/payee/properties/address/properties/state`,
        `${P}/payee/properties/address/properties/county`,
        `${P}/payee/properties/address/properties/province`,
      ]);
    });

    it.each([
      ["object", "@@UI.readOnly(Contacts.payee);"],
      ["nested object", "@@UI.readOnly(Contacts.payee, Person.address);"],
    ])(
      "marks field of read-only %s placed in another section read-only",
      async (_, readOnly) => {
        const layout = await ui(`
          ${readOnly}
          @UI.layout(Contacts)
          model ContactsLayout {
            people: {
              payee: Contacts.payee;
              manager: Contacts.manager;
              contacts: Contacts.contacts;
            };
            @UI.label("Where")
            payee: { county: Contacts.payee::type.address::type.county };
          }
        `);
        expect(layout.elements[1].elements).toEqual([
          {
            type: "Control",
            scope: `${P}/payee/properties/address/properties/county`,
            options: { readonly: true },
          },
        ]);
      },
    );

    it.each([
      ["@UI.readOnly", "DISABLE"],
      ["@UI.enabled", "ENABLE"],
      ["@UI.visible", "SHOW"],
    ])(
      "applies object's %s condition to field placed in another section",
      async (decorator, effect) => {
        const layout = await ui(`
          @${decorator}(Contacts.payee, When<Is<Path<[Contacts.manager, Person.title]>, "eq", "x">>);
          @UI.layout(Contacts)
          model ContactsLayout {
            people: {
              payee: Contacts.payee;
              manager: Contacts.manager;
              contacts: Contacts.contacts;
            };
            @UI.label("Where")
            payee: { county: Contacts.payee::type.address::type.county };
          }
        `);
        expect(layout.elements[1].elements[0].rule).toEqual({
          effect,
          condition: {
            scope: `${P}/manager/properties/title`,
            schema: { const: "x" },
          },
        });
      },
    );

    it("combines object's read-only condition with placed field's own enablement", async () => {
      const layout = await ui(`
        @@UI.readOnly(Contacts.payee, When<Is<Path<[Contacts.manager, Person.title]>, "eq", "x">>);
        @UI.layout(Contacts)
        model ContactsLayout {
          people: {
            payee: Contacts.payee;
            manager: Contacts.manager;
            contacts: Contacts.contacts;
          };
          @UI.label("Where")
          payee: { state: Contacts.payee::type.address::type.state };
        }
      `);
      expect(layout.elements[1].elements[0].rule).toEqual({
        effect: "ENABLE",
        condition: {
          type: "AND",
          conditions: [
            {
              scope: `${P}/payee/properties/address/properties/country`,
              schema: { const: "USA" },
            },
            {
              scope: `${P}/manager/properties/title`,
              schema: { not: { const: "x" } },
            },
          ],
        },
      });
    });

    it("places a field's children without their group with @UI.flatten", async () => {
      const layout = await ui(`
        @UI.layout(Contacts)
        model ContactsLayout {
          @UI.field(Contacts.payee)
          payee: { @UI.flatten address: Person.address; };
          manager: { manager: Contacts.manager; contacts: Contacts.contacts; };
        }
      `);
      expect(outline(layout.elements[0])).toEqual({
        Payee: [
          `${P}/payee/properties/address/properties/street`,
          `${P}/payee/properties/address/properties/country`,
          `${P}/payee/properties/address/properties/state`,
          `${P}/payee/properties/address/properties/county`,
          `${P}/payee/properties/address/properties/province`,
          `${P}/payee/properties/name`,
          `${P}/payee/properties/title`,
        ],
      });
    });
  });

  describe("publishing", () => {
    it("publishes a layout as its form's ui.json, beside the form's schema", async () => {
      const { paths, json } = await emit(`
        @UI.layout(Contacts)
        model ContactsLayout { ${everything} }
      `);
      expect(paths.filter((p) => p.startsWith("forms/"))).toEqual([
        "forms/contacts/index.json",
        "forms/contacts/manifest.json",
        "forms/contacts/schema.json",
        "forms/contacts/ui.json",
      ]);
      expect(json("forms/contacts/manifest.json")).toMatchObject({
        form: { id: "contacts", formName: "Contacts" },
      });
      expect(json("forms/contacts/schema.json").$id).toEqual(
        "contacts/schema.json",
      );
      expect(json("forms/contacts/ui.json").elements[0].label).toEqual(
        "people",
      );
    });

    it("keeps layout models out of JSON Schema output", async () => {
      const { paths } = await emit(`
        @UI.layout(Contacts)
        model ContactsLayout { ${everything} }
      `);
      expect(
        paths.filter((p) => /layout/i.test(p) && !p.startsWith("forms/")),
      ).toEqual([]);
      expect(paths.every((p) => !p.includes("ContactsLayout"))).toBe(true);
    });

    it("rejects two layouts of one form, and publishes neither", async () => {
      const { paths, diagnostics } = await emit(`
        @UI.layout(Contacts)
        model ContactsLayout { ${everything} }

        @UI.layout(Contacts)
        model OtherLayout { ${everything} }
      `);
      expect(
        diagnostics
          .map((d: Diagnostic) => d.code)
          .filter((c: string) => c === "simpler-forms/layout-duplicate"),
      ).toHaveLength(2);
      expect(paths.some((p) => p.startsWith("forms/"))).toBe(false);
    });

    it("rejects a layout of a model with no @Meta.form", async () => {
      expectDiagnostics(
        await diagnose(`
          @UI.layout(Person)
          model PersonLayout { person: { name: Person.name; title: Person.title; address: Person.address; }; }
        `),
        {
          code: "simpler-forms/layout-not-form",
          message: /presents Person, which has no @Meta.form/,
        },
      );
    });
  });

  describe("diagnostics", () => {
    it("accepts a complete layout", async () => {
      expectDiagnosticEmpty(
        await diagnose(`
          @UI.layout(Contacts)
          model ContactsLayout { ${everything} }
        `),
      );
    });

    it("reports a reference from the wrong model for where it sits", async () => {
      expectDiagnostics(
        await diagnose(`
          @UI.layout(Contacts)
          model ContactsLayout {
            ${everything}
            @UI.field(Contacts.manager)
            other: { role: Contact.role; };
          }
        `),
        [
          { code: "simpler-forms/layout-entry-name" },
          { code: "simpler-forms/layout-placed-twice" },
          {
            code: "simpler-forms/layout-ref-root",
            message:
              /Contact.role starts from Contact, but entries here lay out Person \(from other\)/,
          },
        ],
      );
    });

    it("reports a field that is not placed, and one only partly placed", async () => {
      expectDiagnostics(
        await diagnose(`
          @UI.layout(Contacts)
          model ContactsLayout {
            people: {
              payee: Contacts.payee;
              name: Contacts.manager::type.name;
            };
          }
        `),
        [
          {
            code: "simpler-forms/layout-unplaced",
            message: /Only manager.name of Contacts.manager is placed/,
          },
          {
            code: "simpler-forms/layout-unplaced",
            message: /Contacts.contacts is not placed in any section/,
          },
        ],
      );
    });

    it("accepts a field left out with @UI.omit", async () => {
      expectDiagnosticEmpty(
        await diagnose(`
          @UI.layout(Contacts)
          model ContactsLayout {
            people: { payee: Contacts.payee; manager: Contacts.manager; };
            @UI.omit contacts: Contacts.contacts;
          }
        `),
      );
    });

    it("rejects a section that is a field reference", async () => {
      expectDiagnostics(
        await diagnose(`
          @UI.layout(Contacts)
          model ContactsLayout {
            ${everything}
            payee: Contacts.payee;
          }
        `),
        { code: "simpler-forms/layout-section-not-group" },
      );
    });

    it("rejects validation on a layout entry", async () => {
      expectDiagnostics(
        await diagnose(`
          @UI.layout(Contacts)
          model ContactsLayout {
            people: {
              @Validation.constraints(#{ maxLength: 4 })
              payee: Contacts.payee;
              manager: Contacts.manager;
              contacts: Contacts.contacts;
            };
          }
        `),
        {
          code: "simpler-forms/layout-validation",
          message: /@Validation.constraints on layout entry payee/,
        },
      );
    });

    it("warns about siblings that render under one label", async () => {
      expectDiagnostics(
        await diagnose(`
          @UI.layout(Contacts)
          model ContactsLayout {
            ${everything}
            names: {
              @UI.flatten payee: Contacts.payee::type.address;
              @UI.flatten manager: Contacts.manager::type.address;
            };
          }
        `),
        [
          { code: "simpler-forms/layout-duplicate-label", message: /"street"/ },
          {
            code: "simpler-forms/layout-duplicate-label",
            message: /"country"/,
          },
          { code: "simpler-forms/layout-duplicate-label", message: /"state"/ },
          { code: "simpler-forms/layout-duplicate-label", message: /"county"/ },
          {
            code: "simpler-forms/layout-duplicate-label",
            message: /"province"/,
          },
        ],
      );
    });

    it("warns about flattening a field with no children", async () => {
      expectDiagnostics(
        await diagnose(`
          @UI.layout(Contacts)
          model ContactsLayout {
            ${everything}
            extra: { @UI.flatten title: Contacts.payee::type.title; };
          }
        `),
        { code: "simpler-forms/layout-flatten-leaf" },
      );
    });
  });

  describe("conditions", () => {
    it("emits a layout's condition as a rule, replacing the field's own", async () => {
      const layout = await ui(`
        @UI.layout(Contacts)
        model ContactsLayout {
          people: {
            @UI.field(Contacts.payee)
            payee: {
              @UI.field(Person.address)
              address: {
                @UI.visible(When<Is<Address.country, "eq", Country.CAN>>)
                province: Address.province;
              };
            };
            @UI.visible(When<Not<Is<Path<[Contacts.payee, Person.title]>, "eq", "none">>>)
            manager: Contacts.manager;
            contacts: Contacts.contacts;
          };
        }
      `);
      const [payee, manager] = layout.elements[0].elements;
      const address = payee.elements[0];
      expect(address.elements[0]).toMatchObject({
        scope: `${P}/payee/properties/address/properties/province`,
        rule: {
          effect: "SHOW",
          condition: {
            scope: `${P}/payee/properties/address/properties/country`,
            schema: { const: "CAN" },
          },
        },
      });
      expect(manager.rule).toEqual({
        effect: "SHOW",
        condition: {
          scope: `${P}/payee/properties/title`,
          schema: { not: { const: "none" } },
        },
      });
    });

    it("emits ENABLE rule that also holds while source is missing", async () => {
      const layout = await ui(`
        @UI.layout(Contacts)
        model ContactsLayout {
          people: {
            payee: Contacts.payee;
            @UI.enabled(
              When<Or<[
              Not<Exists<Path<[Contacts.payee, Person.title]>>>,
              Is<Path<[Contacts.payee, Person.title]>, "eq", "none">
            ]>>
            )
            manager: Contacts.manager;
            contacts: Contacts.contacts;
          };
        }
      `);
      const [, manager] = layout.elements[0].elements;
      expect(manager.rule).toEqual({
        effect: "ENABLE",
        condition: {
          scope: `${P}/payee/properties/title`,
          schema: {
            anyOf: [
              {
                not: {
                  type: [
                    "null",
                    "boolean",
                    "object",
                    "array",
                    "number",
                    "string",
                  ],
                },
              },
              { const: "none" },
            ],
          },
        },
      });
    });

    describe("a control with its own enable rule inside a conditional field", () => {
      const titleIsNotNone = {
        scope: `${P}/payee/properties/title`,
        schema: { not: { const: "none" } },
      };
      const countryIsUsa = {
        scope: `${P}/payee/properties/address/properties/country`,
        schema: { const: "USA" },
      };

      /** The Control bound to `scope`, wherever the layout places it. */
      const control = (node: Json, scope: string): Json | undefined =>
        node.scope === scope
          ? node
          : (node.elements ?? [])
              .map((child: Json) => control(child, scope))
              .find(Boolean);

      it.each([
        { field: "flattened", flatten: "@UI.flatten" },
        { field: "grouped", flatten: "" },
      ])(
        "enables the control only while both rules hold ($field)",
        async ({ flatten }) => {
          const layout = await ui(`
            @UI.layout(Contacts)
            model ContactsLayout {
              @UI.field(Contacts.payee)
              payee: {
                title: Person.title;
                ${flatten}
                @UI.enabled(When<Not<Is<Person.title, "eq", "none">>>)
                address: Person.address;
              };
              manager: { manager: Contacts.manager; contacts: Contacts.contacts; };
            }
          `);
          const scope = `${P}/payee/properties/address/properties/state`;
          expect(control(layout, scope)).toEqual({
            type: "Control",
            scope,
            rule: {
              effect: "ENABLE",
              condition: {
                type: "AND",
                conditions: [countryIsUsa, titleIsNotNone],
              },
            },
          });
        },
      );
    });

    it("emits rule on nested field inside placed field", async () => {
      const layout = await ui(`
        @UI.layout(Contacts)
        model ContactsLayout {
          people: {
            @UI.visible(
              Person.title,
              When<Is<Path<[Contacts.manager, Person.title]>, "eq", "lead">>
            )
            payee: Contacts.payee;
            manager: Contacts.manager;
            contacts: Contacts.contacts;
          };
        }
      `);
      const [payee] = layout.elements[0].elements;
      expect(payee.rule).toBeUndefined();
      expect(payee.elements[1]).toEqual({
        type: "Control",
        scope: `${P}/payee/properties/title`,
        rule: {
          effect: "SHOW",
          condition: {
            scope: `${P}/manager/properties/title`,
            schema: { const: "lead" },
          },
        },
      });
    });

    it("warns when a layout's condition replaces the field's own", async () => {
      expectDiagnostics(
        await diagnose(`
          @UI.layout(Contacts)
          model ContactsLayout {
            people: {
              @UI.field(Contacts.payee)
              payee: {
                @UI.field(Person.address)
                address: {
                  @UI.enabled(When<Is<Address.country, "eq", Country.CAN>>)
                  state: Address.state;
                };
              };
              manager: Contacts.manager;
              contacts: Contacts.contacts;
            };
          }
        `),
        {
          code: "simpler-forms/layout-condition-replaces",
          message: /state's condition replaces the one state declares itself/,
        },
      );
    });

    it.each([
      ["field", "@UI.readOnly"],
      ["nested field", "@UI.readOnly(Person.address)"],
    ])(
      "reports layout's read-only %s without condition",
      async (_, readOnly) => {
        expectDiagnostics(
          await diagnose(`
            @UI.layout(Contacts)
            model ContactsLayout {
              people: {
                ${readOnly} payee: Contacts.payee;
                manager: Contacts.manager;
                contacts: Contacts.contacts;
              };
            }
          `),
          {
            code: "simpler-forms/layout-read-only-without-condition",
            message: /payee uses @UI.readOnly without a condition in a layout/,
          },
        );
      },
    );

    it("applies field's own enablement condition with layout's visibility condition", async () => {
      const { diagnostics, json } = await emit(`
        @UI.layout(Contacts)
        model ContactsLayout {
          people: {
            @UI.field(Contacts.payee)
            payee: {
              @UI.field(Person.address)
              address: {
                @UI.visible(When<Is<Path<[Contacts.payee, Person.title]>, "eq", "x">>)
                state: Address.state;
              };
            };
            manager: Contacts.manager;
            contacts: Contacts.contacts;
          };
        }
      `);
      expectDiagnosticEmpty(diagnostics);
      const address = `${P}/payee/properties/address/properties`;
      /** The element whose only child is bound to `scope`. */
      const parent = (node: Json, scope: string): Json | undefined =>
        node.elements?.[0]?.scope === scope
          ? node
          : (node.elements ?? [])
              .map((child: Json) => parent(child, scope))
              .find(Boolean);
      expect(
        parent(json("forms/contacts/ui.json"), `${address}/state`),
      ).toEqual({
        type: "VerticalLayout",
        rule: {
          effect: "SHOW",
          condition: {
            scope: `${P}/payee/properties/title`,
            schema: { const: "x" },
          },
        },
        elements: [
          {
            type: "Control",
            scope: `${address}/state`,
            rule: {
              effect: "ENABLE",
              condition: {
                scope: `${address}/country`,
                schema: { const: "USA" },
              },
            },
          },
        ],
      });
    });

    it("writes section's visibility on section Group and enablement on its control", async () => {
      const layout = await ui(`
        @UI.layout(Contacts)
        model ContactsLayout {
          people: { payee: Contacts.payee; manager: Contacts.manager; };
          @UI.visible(When<Is<Path<[Contacts.payee, Person.title]>, "eq", "x">>)
          @UI.enabled(When<Is<Path<[Contacts.payee, Person.title]>, "eq", "y">>)
          @UI.field(Contacts.contacts)
          contacts: { role: Contact.role; };
        }
      `);
      const title = (value: string) => ({
        scope: `${P}/payee/properties/title`,
        schema: { const: value },
      });
      const [, section] = layout.elements;
      expect(section).toMatchObject({
        type: "Group",
        rule: { effect: "SHOW", condition: title("x") },
        elements: [
          {
            type: "Control",
            scope: `${P}/contacts`,
            rule: { effect: "ENABLE", condition: title("y") },
          },
        ],
      });
    });

    it("rejects a condition read from inside the field it controls", async () => {
      expectDiagnostics(
        await diagnose(`
          @UI.layout(Contacts)
          model ContactsLayout {
            people: {
              @UI.visible(When<Is<Path<[Contacts.payee, Person.title]>, "eq", "x">>)
              payee: Contacts.payee;
              manager: Contacts.manager;
              contacts: Contacts.contacts;
            };
          }
        `),
        { code: "simpler-forms/layout-condition-self" },
      );
    });

    it("writes visibility on VerticalLayout and enablement on group", async () => {
      const layout = await ui(`
        @UI.layout(Contacts)
        model ContactsLayout {
          people: {
            payee: Contacts.payee;
            @UI.visible(When<Is<Path<[Contacts.payee, Person.title]>, "eq", "x">>)
            @UI.enabled(When<Is<Path<[Contacts.payee, Person.title]>, "eq", "y">>)
            manager: Contacts.manager;
            contacts: Contacts.contacts;
          };
        }
      `);
      const title = (value: string) => ({
        scope: `${P}/payee/properties/title`,
        schema: { const: value },
      });
      const [, wrapper] = layout.elements[0].elements;
      expect(wrapper).toMatchObject({
        type: "VerticalLayout",
        rule: { effect: "SHOW", condition: title("x") },
        elements: [
          {
            type: "Group",
            rule: { effect: "ENABLE", condition: title("y") },
          },
        ],
      });
    });

    it("warns about a condition waiting on an omitted field", async () => {
      expectDiagnostics(
        await diagnose(`
          @UI.layout(Contacts)
          model ContactsLayout {
            people: {
              @UI.field(Contacts.payee)
              payee: { @UI.omit title: Person.title; };
              @UI.visible(When<Is<Path<[Contacts.payee, Person.title]>, "eq", "x">>)
              manager: Contacts.manager;
              contacts: Contacts.contacts;
            };
          }
        `),
        { code: "simpler-forms/layout-condition-source-omitted" },
      );
    });
  });
});

describe("conditions combined with And", () => {
  /** The application from the issue, with `decorators` on its revision explanation. */
  const application = (decorators: string) => `
    import "simpler-forms";
    import "@typespec/json-schema";
    using SimplerForms;

    @JsonSchema.jsonSchema
    namespace Repro {
      enum ApplicationType { New, Revision }

      @Meta.form(#{ id: "repro", formName: "Repro" })
      model Application {
        applicationType?: ApplicationType;
        revisionType?: string;
        revisionOther?: string;
      }

      @UI.layout(Application)
      model ApplicationLayout {
        @UI.label("Application")
        application: {
          applicationType: Application.applicationType;

          @UI.enabled(When<Is<Application.applicationType, "eq", ApplicationType.Revision>>)
          revisionType: Application.revisionType;

          ${decorators}
          revisionOther: Application.revisionOther;
        };
      }
    }
  `;

  const revisionType = {
    scope: `${P}/revisionType`,
    schema: { const: "E" },
  };

  it.each([
    [
      "@UI.enabled",
      "ENABLE",
      `Is<Application.applicationType, "eq", ApplicationType.Revision>`,
      { scope: `${P}/applicationType`, schema: { const: "Revision" } },
    ],
    [
      "@UI.visible",
      "SHOW",
      `Is<Application.applicationType, "eq", ApplicationType.Revision>`,
      { scope: `${P}/applicationType`, schema: { const: "Revision" } },
    ],
    [
      "@UI.readOnly",
      "DISABLE",
      `Is<Application.applicationType, "eq", ApplicationType.Revision>`,
      { scope: `${P}/applicationType`, schema: { const: "Revision" } },
    ],
    [
      "@UI.enabled",
      "ENABLE",
      `Is<Application.applicationType, "in", [ApplicationType.Revision]>`,
      { scope: `${P}/applicationType`, schema: { enum: ["Revision"] } },
    ],
  ])(
    "writes And as AND of rule conditions (%s, %s)",
    async (decorator, effect, first, applicationType) => {
      const [result, diagnostics] = await EmitTester.emit(
        "simpler-forms",
      ).compileAndDiagnose(
        application(`
          ${decorator}(When<And<[
            ${first},
            Is<Application.revisionType, "eq", "E">
          ]>>)
        `),
      );
      expectDiagnosticEmpty(diagnostics);
      const ui = JSON.parse(result.outputs["forms/repro/ui.json"]);
      const revisionOther = ui.elements[0].elements[2];
      expect(revisionOther.rule).toEqual({
        effect,
        condition: { type: "AND", conditions: [applicationType, revisionType] },
      });
    },
  );

  it("writes visibility on VerticalLayout and enablement on control", async () => {
    const [result, diagnostics] = await EmitTester.emit(
      "simpler-forms",
    ).compileAndDiagnose(
      application(`
        @UI.visible(When<Is<Application.applicationType, "eq", ApplicationType.Revision>>)
        @UI.enabled(When<Is<Application.revisionType, "eq", "E">>)
      `),
    );
    expectDiagnosticEmpty(diagnostics);
    const ui = JSON.parse(result.outputs["forms/repro/ui.json"]);
    expect(ui.elements[0].elements[2]).toEqual({
      type: "VerticalLayout",
      rule: {
        effect: "SHOW",
        condition: {
          scope: `${P}/applicationType`,
          schema: { const: "Revision" },
        },
      },
      elements: [
        {
          type: "Control",
          scope: `${P}/revisionOther`,
          rule: { effect: "ENABLE", condition: revisionType },
        },
      ],
    });
  });

  it.each(["@UI.visible", "@UI.enabled", "@UI.readOnly"])(
    "rejects same condition decorator twice on one entry (%s)",
    async (decorator) => {
      expectDiagnostics(
        await EmitTester.diagnose(
          application(`
            ${decorator}(When<Is<Application.applicationType, "eq", ApplicationType.Revision>>)
            ${decorator}(When<Is<Application.revisionType, "eq", "E">>)
          `),
        ),
        {
          code: "simpler-forms/condition-stacked",
          message: new RegExp(`${decorator} is applied to revisionOther`),
        },
      );
    },
  );
});

describe("conditions that can hide a required field", () => {
  const required = (layouts: string) => `
    import "simpler-forms";
    using SimplerForms;
    namespace Forms {
      enum YesNo { yes, no }
      model Changes { pd?: YesNo; org?: YesNo; }
      @Meta.form(#{ id: "changes", formName: "Changes" })
      model ChangeForm {
        changes?: Changes;
        @Validation.required(When<Is<Path<[ChangeForm.changes, Changes.pd]>, "eq", YesNo.yes>>)
        formerPd?: string;
        always: string;
      }
      ${layouts}
    }
  `;

  it("accepts a condition that matches when the field is required", async () => {
    expectDiagnosticEmpty(
      await Tester.diagnose(
        required(`
          @UI.layout(ChangeForm)
          model L {
            s: {
              changes: ChangeForm.changes;
              @UI.enabled(When<Is<Path<[ChangeForm.changes, Changes.pd]>, "eq", YesNo.yes>>)
              formerPd: ChangeForm.formerPd;
              always: ChangeForm.always;
            };
          }
        `),
      ),
    );
  });

  it("accepts a field enabled while missing or when it is required", async () => {
    expectDiagnosticEmpty(
      await Tester.diagnose(
        required(`
          @UI.layout(ChangeForm)
          model L {
            s: {
              changes: ChangeForm.changes;
              @UI.enabled(
                When<Or<[
                Not<Exists<Path<[ChangeForm.changes, Changes.pd]>>>,
                Is<Path<[ChangeForm.changes, Changes.pd]>, "eq", YesNo.yes>
              ]>>
              )
              formerPd: ChangeForm.formerPd;
              always: ChangeForm.always;
            };
          }
        `),
      ),
    );
  });

  it.each([
    ["on property", "", "@Validation.required(Sub.t)"],
    ["on model", "@Validation.required(Path<[F.sub, Sub.t]>)", ""],
  ])(
    "warns about condition on field that a rule always requires (%s)",
    async (_, onModel, onProperty) => {
      expectDiagnostics(
        await Tester.diagnose(`
          import "simpler-forms";
          using SimplerForms;
          namespace Forms {
            model Sub { s?: string; t?: string; }
            @Meta.form(#{ id: "f", formName: "F" })
            ${onModel}
            model F { flag?: boolean; ${onProperty} sub?: Sub; }
            @UI.layout(F)
            model L {
              main: { flag: F.flag; };
              @UI.field(F.sub)
              sub: { s: Sub.s; @UI.visible(When<F.flag>) t: Sub.t; };
            }
          }
        `),
        {
          code: "simpler-forms/layout-condition-hides-required",
          message: /^t is always required, but "shown when flag = true"/,
        },
      );
    },
  );

  it("warns about a condition that differs from when the field is required", async () => {
    expectDiagnostics(
      await Tester.diagnose(
        required(`
          @UI.layout(ChangeForm)
          model L {
            s: {
              changes: ChangeForm.changes;
              @UI.enabled(When<Is<Path<[ChangeForm.changes, Changes.org]>, "eq", YesNo.yes>>)
              formerPd: ChangeForm.formerPd;
              always: ChangeForm.always;
            };
          }
        `),
      ),
      {
        code: "simpler-forms/layout-condition-hides-required",
        message:
          /required when changes.pd = yes, but this layout makes it usable only when changes.org = yes/,
      },
    );
  });

  it("warns about an AND that narrows when the field is required", async () => {
    expectDiagnostics(
      await Tester.diagnose(
        required(`
          @UI.layout(ChangeForm)
          model L {
            s: {
              changes: ChangeForm.changes;
              @UI.enabled(
                When<And<[
                Is<Path<[ChangeForm.changes, Changes.pd]>, "eq", YesNo.yes>,
                Is<Path<[ChangeForm.changes, Changes.org]>, "eq", YesNo.yes>
              ]>>
              )
              formerPd: ChangeForm.formerPd;
              always: ChangeForm.always;
            };
          }
        `),
      ),
      {
        code: "simpler-forms/layout-condition-hides-required",
        message:
          /required when changes.pd = yes, but this layout makes it usable only when changes.org = yes/,
      },
    );
  });

  it("warns about a condition that hides a field exactly when it is required", async () => {
    expectDiagnostics(
      await Tester.diagnose(
        required(`
          @UI.layout(ChangeForm)
          model L {
            s: {
              changes: ChangeForm.changes;
              @UI.enabled(When<Not<Is<Path<[ChangeForm.changes, Changes.pd]>, "eq", YesNo.yes>>>)
              formerPd: ChangeForm.formerPd;
              always: ChangeForm.always;
            };
          }
        `),
      ),
      {
        code: "simpler-forms/layout-condition-hides-required",
        message: /exactly when this layout hides or disables it/,
      },
    );
  });

  it("warns about a condition on an always-required field", async () => {
    expectDiagnostics(
      await Tester.diagnose(
        required(`
          @UI.layout(ChangeForm)
          model L {
            s: {
              changes: ChangeForm.changes;
              formerPd: ChangeForm.formerPd;
              @UI.visible(When<Is<Path<[ChangeForm.changes, Changes.pd]>, "eq", YesNo.yes>>)
              always: ChangeForm.always;
            };
          }
        `),
      ),
      {
        code: "simpler-forms/layout-condition-hides-required",
        message: /always is always required/,
      },
    );
  });
});

describe("Path references in layouts", () => {
  /** The emitted layout and every diagnostic for one layout written two ways. */
  const both = async (route: string, path: string) => {
    const [a, b] = await Promise.all(
      [route, path].map(async (layouts) => {
        const { diagnostics, json } = await emit(layouts);
        return { diagnostics, ui: json("forms/contacts/ui.json") };
      }),
    );
    return { route: a, path: b };
  };

  it.each([
    [
      "entry",
      `names: { payee: Contacts.payee::type.name; };`,
      `names: { payee: Path<[Contacts.payee, Person.name]>; };`,
    ],
    [
      "entry three steps deep",
      `where: { county: Contacts.payee::type.address::type.county; };`,
      `where: { county: Path<[Contacts.payee, Person.address, Address.county]>; };`,
    ],
    [
      "@UI.field argument",
      `where: { @UI.field(Contacts.payee::type.address) payee: { county: Address.county; }; };`,
      `where: { @UI.field(Path<[Contacts.payee, Person.address]>) payee: { county: Address.county; }; };`,
    ],
    [
      "flattened entry",
      `extra: { @UI.flatten payee: Contacts.payee::type.address; };`,
      `extra: { @UI.flatten payee: Path<[Contacts.payee, Person.address]>; };`,
    ],
  ])(
    "emits the same layout for ::type and Path (%s)",
    async (_, route, path) => {
      const layout = (sections: string) => `
      @UI.layout(Contacts)
      model ContactsLayout {
        ${sections}
        ${everything}
      }
    `;
      const result = await both(layout(route), layout(path));
      expectDiagnosticEmpty(result.route.diagnostics);
      expectDiagnosticEmpty(result.path.diagnostics);
      expect(result.path.ui).toEqual(result.route.ui);
    },
  );

  it("emits the same layout for ::type and Path relative to @UI.field", async () => {
    const layout = (county: string) => `
      model PersonWithoutCounty { @UI.omit county: ${county}; }
      @UI.layout(Contacts)
      model ContactsLayout {
        @UI.field(Contacts.payee) payee: PersonWithoutCounty;
        @UI.field(Contacts.manager) manager: PersonWithoutCounty;
        contacts: { contacts: Contacts.contacts; };
      }
    `;
    const result = await both(
      layout("Person.address::type.county"),
      layout("Path<[Person.address, Address.county]>"),
    );
    expectDiagnosticEmpty(result.route.diagnostics);
    expectDiagnosticEmpty(result.path.diagnostics);
    expect(result.path.ui).toEqual(result.route.ui);
  });

  it("reports a Path step that isn't a property of the previous step", async () => {
    expectDiagnostics(
      await diagnose(`
        @UI.layout(Contacts)
        model ContactsLayout {
          ${everything}
          names: { payee: Path<[Contacts.payee, Contact.name]>; };
        }
      `),
      {
        code: "simpler-forms/expression-path-step-unrelated",
        message: /Contact.name isn't a property of Person/,
      },
    );
  });

  it("reports a Path that continues past a list", async () => {
    expectDiagnostics(
      await diagnose(`
        @UI.layout(Contacts)
        model ContactsLayout {
          ${everything}
          names: { name: Path<[Contacts.contacts, Contact.name]>; };
        }
      `),
      { code: "simpler-forms/expression-path-through-list" },
    );
  });

  it("reports a Path that starts outside the model laid out here", async () => {
    expectDiagnostics(
      await diagnose(`
        @UI.layout(Contacts)
        model ContactsLayout {
          ${everything}
          where: { county: Path<[Person.address, Address.county]>; };
        }
      `),
      {
        code: "simpler-forms/layout-ref-root",
        message: /Path<\[Person.address, Address.county\]> starts from Person/,
      },
    );
  });
});

describe("entry condition over fields with their own", () => {
  it("combines with field's own condition, field's first", async () => {
    const [result, diagnostics] = await EmitTester.emit("simpler-forms")
      .compileAndDiagnose(`
      import "simpler-forms";
      import "@typespec/json-schema";
      using SimplerForms;

      @JsonSchema.jsonSchema
      namespace Repro {
        enum Country { USA, CAN }
        model Addr {
          country?: Country;
          @UI.enabled(When<Or<[
            Not<Answered<Addr.country>>,
            Is<Addr.country, "eq", Country.USA>
          ]>>)
          state?: string;
        }
        model Contact { sameAsDirector?: boolean; submitting?: boolean; name?: string; address?: Addr; }

        @Meta.form(#{ id: "repro", formName: "Repro" })
        model F { contact?: Contact; }

        @UI.layout(F)
        model L {
          people: {
            @UI.field(F.contact)
            contact: {
              sameAsDirector: Contact.sameAsDirector;
              submitting: Contact.submitting;
              @UI.enabled(When<And<[
                Is<Contact.sameAsDirector, "eq", false>,
                Is<Contact.submitting, "eq", true>
              ]>>)
              name: Contact.name;
              @UI.enabled(When<Not<Is<Contact.sameAsDirector, "eq", true>>>)
              @UI.flatten
              address: Contact.address;
            };
          };
        }
      }
    `);
    expectDiagnosticEmpty(diagnostics);
    const ui = JSON.parse(result.outputs["forms/repro/ui.json"]);
    const [, , name, country, state] = ui.elements[0].elements[0].elements;
    const contact = `${P}/contact/properties`;
    const notSame = {
      scope: `${contact}/sameAsDirector`,
      schema: { not: { const: true } },
    };
    expect(name.rule).toEqual({
      effect: "ENABLE",
      condition: {
        type: "AND",
        conditions: [
          { scope: `${contact}/sameAsDirector`, schema: { const: false } },
          { scope: `${contact}/submitting`, schema: { const: true } },
        ],
      },
    });
    expect(country.rule).toEqual({ effect: "ENABLE", condition: notSame });
    expect(state.rule).toEqual({
      effect: "ENABLE",
      condition: {
        type: "AND",
        conditions: [
          {
            scope: `${contact}/address/properties/country`,
            schema: {
              anyOf: [
                {
                  anyOf: [
                    {
                      not: {
                        type: [
                          "null",
                          "boolean",
                          "object",
                          "array",
                          "number",
                          "string",
                        ],
                      },
                    },
                    { type: "null" },
                    { const: "" },
                    { type: "array", maxItems: 0 },
                  ],
                },
                { const: "USA" },
              ],
            },
          },
          notSame,
        ],
      },
    });
  });
});
