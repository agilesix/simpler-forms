import { describe, expect, it } from "vitest";
import { allBlocks } from "../src/model.js";
import {
  emitBlockUi,
  rescopeUi,
  type UiNode,
} from "../src/emitters/block-ui.js";
import { inheritEnablement, wrapVisibility } from "../src/emitters/rules.js";
import { Tester, formMeta } from "./tester.js";

/** Compile a specification and lay out the one form it declares. */
const formUi = async (code: string): Promise<UiNode> => {
  const { program } = await Tester.compile(code);
  const form = allBlocks(program).find((block) => block.kind === "form");
  if (!form) throw new Error("fixture declares no form");
  return emitBlockUi(program, form);
};

const scopes = (node: UiNode | undefined): string[] =>
  node
    ? [
        ...(node.scope ? [node.scope] : []),
        ...(node.elements ?? []).flatMap(scopes),
      ]
    : [];

const spec = (body: string) => `
  import "simpler-forms";
  using SimplerForms;
  using QuestionBank;
  namespace QuestionBank {
    /** A person to contact. */
    @Meta.question(#{ id: "poc/contact" })
    model QuestionContact {
      name?: string;
      email?: string;
    }

    /** An address, given its meaning by the questions that extend it. */
    @Meta.question(#{ id: "generics/place" })
    model QuestionPlace {
      city?: string;
      country?: string;
    }

    /** The applicant's address: the same shape, adding nothing of its own. */
    @Meta.question(#{ id: "primary-org/place" })
    model QuestionApplicantPlace extends QuestionPlace {}
  }
  namespace Forms {
    ${body}
  }
`;

describe("emitBlockUi", () => {
  describe("a property's label", () => {
    it("falls back to the label its question declares", async () => {
      const ui = await formUi(
        spec(`
          /** A department. */
          @Meta.question(#{ id: "organization/department" })
          @UI.label("Department")
          scalar Department extends string;
          ${formMeta("departments")}
          model Departments {
            primary?: Department;
            @UI.label("Other Department")
            other?: Department;
          }
        `),
      );

      expect(ui.elements?.map((node) => node.label)).toEqual([
        "Department",
        "Other Department",
      ]);
    });

    it("falls back to the label an enum declares", async () => {
      const ui = await formUi(
        spec(`
          @UI.label("Role")
          enum Role { lead, member }
          ${formMeta("roles")}
          model Roles {
            role?: Role;
          }
        `),
      );

      expect(ui.elements?.[0]?.label).toEqual("Role");
    });
  });

  describe("a property's widget", () => {
    it("falls back to the widget its type, or a scalar it extends, declares", async () => {
      const ui = await formUi(
        spec(`
          @UI.widgets(Widget)
          namespace Rendering {
            enum Widget { Attachment, Text }
          }
          @UI.widget(Rendering.Widget.Attachment)
          scalar File extends string;
          scalar Sketch extends File;
          ${formMeta("files")}
          model Files {
            sketch?: Sketch;
            @UI.widget(Rendering.Widget.Text)
            note?: File;
          }
        `),
      );

      expect(ui.elements?.map((node) => node.options?.widget)).toEqual([
        "Attachment",
        "Text",
      ]);
    });
  });

  describe("a model the form declares itself", () => {
    it("lays out its fields as a labelled Group, in @UI.order", async () => {
      const ui = await formUi(
        spec(`
          @UI.order(Profile.role, Profile.contact)
          model Profile {
            contact?: QuestionContact;
            role?: string;
          }
          ${formMeta("profiles")}
          model Profiles {
            /** The lead's profile. */
            @UI.label("Lead")
            lead: Profile;
          }
        `),
      );

      const lead = ui.elements?.[0];
      expect(lead).toMatchObject({
        type: "Group",
        label: "Lead",
        options: { description: "The lead's profile." },
      });
      expect(scopes(lead)).toEqual([
        "#/properties/lead/properties/role",
        "#/properties/lead/properties/contact/properties/name",
        "#/properties/lead/properties/contact/properties/email",
      ]);
    });
  });

  describe("a repeated property", () => {
    it("lays out each entry in options.detail, interleaving inherited fields in @UI.order", async () => {
      const ui = await formUi(
        spec(`
          @UI.order(Contact.name, Contact.role, Contact.email)
          model Contact extends QuestionContact {
            role?: string;
          }
          ${formMeta("contacts")}
          model Contacts {
            contacts: Contact[];
          }
        `),
      );

      const list = ui.elements?.[0];
      expect(list?.scope).toEqual("#/properties/contacts");
      expect(scopes(list?.options?.detail as UiNode)).toEqual([
        "#/properties/name",
        "#/properties/role",
        "#/properties/email",
      ]);
    });

    it("marks field read-only in each entry's detail", async () => {
      const ui = await formUi(
        spec(`
          ${formMeta("contacts")}
          model Contacts {
            @UI.readOnly(QuestionContact.email)
            contacts?: QuestionContact[];
          }
        `),
      );

      const detail = ui.elements?.[0]?.options?.detail as UiNode;
      expect(detail.elements).toEqual([
        { type: "Control", scope: "#/properties/name" },
        {
          type: "Control",
          scope: "#/properties/email",
          options: { readonly: true },
        },
      ]);
    });

    it("gives a list of scalars no detail, since an entry has no fields", async () => {
      const ui = await formUi(
        spec(`
          ${formMeta("titles")}
          model Titles {
            titles?: string[];
          }
        `),
      );

      expect(ui.elements?.[0]?.options?.detail).toBeUndefined();
    });

    it.each([
      ["of scalars", "string[]", undefined],
      [
        "of objects",
        "QuestionContact[]",
        ["#/properties/name", "#/properties/email"],
      ],
    ])(
      "lays out a list a question names (%s) as one control (#41)",
      async (_, type, detailScopes) => {
        const ui = await formUi(
          spec(`
            @UI.widgets(Widget)
            namespace Rendering { enum Widget { AttachmentArray } }
            @Meta.question(#{ id: "research/appendix" })
            @UI.label("Appendix")
            @maxItems(10)
            model Appendix is ${type};
            ${formMeta("named-list")}
            model NamedList {
              @UI.label("13. Appendix")
              @UI.widget(Rendering.Widget.AttachmentArray)
              appendix?: Appendix;
              other?: Appendix;
            }
          `),
        );

        const [labelled, plain] = ui.elements ?? [];
        expect(labelled).toMatchObject({
          type: "Control",
          scope: "#/properties/appendix",
          label: "13. Appendix",
          options: { widget: "AttachmentArray" },
        });
        expect(plain).toMatchObject({
          type: "Control",
          scope: "#/properties/other",
          label: "Appendix",
        });
        const detail = labelled?.options?.detail as UiNode | undefined;
        expect(detail && scopes(detail)).toEqual(detailScopes);
      },
    );
  });

  describe("@UI.visible with Not<Is<…>>", () => {
    it("emits SHOW rule that holds while source is missing", async () => {
      const ui = await formUi(
        spec(`
          ${formMeta("hidden")}
          model Hidden {
            country?: string;
            @UI.visible(When<Not<Is<Hidden.country, "eq", "USA">>>)
            province?: string;
          }
        `),
      );

      expect(ui.elements?.[1]).toMatchObject({
        scope: "#/properties/province",
        rule: {
          effect: "SHOW",
          condition: {
            scope: "#/properties/country",
            schema: { not: { const: "USA" } },
          },
        },
      });
    });
  });

  describe("@UI.enabled with Not<Exists<>>", () => {
    it("emits ENABLE rule that also holds while source is missing", async () => {
      const ui = await formUi(
        spec(`
          ${formMeta("while-unanswered")}
          model WhileUnanswered {
            @UI.enabled(
              When<Or<[
              Not<Exists<WhileUnanswered.country>>,
              Is<WhileUnanswered.country, "eq", "USA">
            ]>>
            )
            state?: string;
            country?: string;
          }
        `),
      );

      expect(ui.elements?.[0]).toMatchObject({
        scope: "#/properties/state",
        rule: {
          effect: "ENABLE",
          condition: {
            scope: "#/properties/country",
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
                { const: "USA" },
              ],
            },
          },
        },
      });
    });
  });

  describe("condition with nested field", () => {
    it("emits rule on nested field inside group", async () => {
      const ui = await formUi(
        spec(`
          ${formMeta("targeted")}
          model Targeted {
            isBusiness?: boolean;
            @UI.visible(
              QuestionContact.email,
              When<Is<Targeted.isBusiness, "eq", true>>
            )
            contact?: QuestionContact;
          }
        `),
      );

      expect(ui.elements?.[1]).toEqual({
        type: "Group",
        label: "A person to contact.",
        elements: [
          { type: "Control", scope: "#/properties/contact/properties/name" },
          {
            type: "Control",
            scope: "#/properties/contact/properties/email",
            rule: {
              effect: "SHOW",
              condition: {
                scope: "#/properties/isBusiness",
                schema: { const: true },
              },
            },
          },
        ],
      });
    });

    it("reads condition fields inside property's type", async () => {
      const ui = await formUi(
        spec(`
          ${formMeta("targeted")}
          model Targeted {
            @UI.enabled(
              QuestionContact.email,
              When<Is<QuestionContact.name, "eq", "Ada">>
            )
            contact?: QuestionContact;
          }
        `),
      );

      expect(ui.elements?.[0].elements?.[1].rule).toEqual({
        effect: "ENABLE",
        condition: {
          scope: "#/properties/contact/properties/name",
          schema: { const: "Ada" },
        },
      });
    });
  });

  describe("a condition on a property that lays out as a Group", () => {
    it.each([
      { decorator: "@UI.visible", effect: "SHOW", type: "QuestionContact" },
      { decorator: "@UI.enabled", effect: "ENABLE", type: "QuestionContact" },
      { decorator: "@UI.readOnly", effect: "DISABLE", type: "QuestionContact" },
      { decorator: "@UI.enabled", effect: "ENABLE", type: "Business" },
    ])(
      "emits the rule on the Group ($decorator on $type)",
      async ({ decorator, effect, type }) => {
        const ui = await formUi(
          spec(`
            model Business {
              size?: string;
            }
            ${formMeta("group-rule")}
            model GroupRule {
              isBusiness?: boolean;
              ${decorator}(When<Is<GroupRule.isBusiness, "eq", true>>)
              details?: ${type};
            }
          `),
        );

        expect(ui.elements?.[1]).toMatchObject({
          type: "Group",
          rule: {
            effect,
            condition: {
              scope: "#/properties/isBusiness",
              schema: { const: true },
            },
          },
        });
      },
    );
  });

  describe("@UI.readOnly on a property that lays out as a Group", () => {
    it("marks each control inside the Group read-only", async () => {
      const ui = await formUi(
        spec(`
          model Business {
            size?: string;
            contact?: QuestionContact;
          }
          ${formMeta("read-only-group")}
          model ReadOnlyGroup {
            @UI.readOnly details?: Business;
          }
        `),
      );

      expect(ui.elements?.[0]?.elements).toEqual([
        {
          type: "Control",
          scope: "#/properties/details/properties/size",
          options: { readonly: true },
        },
        expect.objectContaining({
          type: "Group",
          elements: [
            {
              type: "Control",
              scope: "#/properties/details/properties/contact/properties/name",
              options: { readonly: true },
            },
            {
              type: "Control",
              scope: "#/properties/details/properties/contact/properties/email",
              options: { readonly: true },
            },
          ],
        }),
      ]);
    });
  });

  describe("@UI.readOnly on a nested object", () => {
    it("marks each control inside the nested object read-only", async () => {
      const ui = await formUi(
        spec(`
          model Business {
            size?: string;
            contact?: QuestionContact;
          }
          ${formMeta("read-only-nested")}
          model ReadOnlyNested {
            @UI.readOnly(Business.contact) details?: Business;
          }
        `),
      );

      const readOnly = (node: UiNode | undefined): string[] =>
        node
          ? [
              ...(node.options?.readonly && node.scope ? [node.scope] : []),
              ...(node.elements ?? []).flatMap(readOnly),
            ]
          : [];
      expect(readOnly(ui)).toEqual([
        "#/properties/details/properties/contact/properties/name",
        "#/properties/details/properties/contact/properties/email",
      ]);
    });
  });

  describe("condition on object field inside property's type", () => {
    const objectRuleUi = (decorator: string) =>
      formUi(
        spec(`
          model Business {
            size?: string;
            contact?: QuestionContact;
          }
          ${formMeta("object-rule")}
          model ObjectRule {
            isBusiness?: boolean;
            ${decorator}(Business.contact, When<ObjectRule.isBusiness>)
            details?: Business;
          }
        `),
      );
    const condition = {
      scope: "#/properties/isBusiness",
      schema: { const: true },
    };

    it.each([
      { decorator: "@UI.enabled", effect: "ENABLE" },
      { decorator: "@UI.readOnly", effect: "DISABLE" },
    ])(
      "emits the rule on each control inside the object ($decorator)",
      async ({ decorator, effect }) => {
        const ui = await objectRuleUi(decorator);

        const ruled = (node: UiNode | undefined): string[] =>
          node
            ? [
                ...(node.rule?.effect === effect && node.scope
                  ? [node.scope]
                  : []),
                ...(node.elements ?? []).flatMap(ruled),
              ]
            : [];
        expect(ruled(ui)).toEqual([
          "#/properties/details/properties/contact/properties/name",
          "#/properties/details/properties/contact/properties/email",
        ]);
      },
    );

    it("emits a visibility rule on the object's Group", async () => {
      const ui = await objectRuleUi("@UI.visible");

      expect(ui.elements?.[1]?.elements).toEqual([
        { type: "Control", scope: "#/properties/details/properties/size" },
        {
          type: "Group",
          label: "A person to contact.",
          rule: { effect: "SHOW", condition },
          elements: [
            {
              type: "Control",
              scope: "#/properties/details/properties/contact/properties/name",
            },
            {
              type: "Control",
              scope: "#/properties/details/properties/contact/properties/email",
            },
          ],
        },
      ]);
    });
  });

  describe("@UI.widget", () => {
    const widgets = `
      @UI.widgets(Widget)
      namespace Rendering {
        enum Widget { Text, Collapsible, Attachment: "ApplicationAttachment" }
      }
    `;

    it("names the widget on a field's control", async () => {
      const ui = await formUi(
        spec(`
          ${widgets}
          ${formMeta("widget-field")}
          model WidgetField {
            @UI.widget(Rendering.Widget.Text)
            note?: string;
          }
        `),
      );

      expect(ui.elements?.[0]?.options?.widget).toEqual("Text");
    });

    it("names a widget by its string value when it has one", async () => {
      const ui = await formUi(
        spec(`
          ${widgets}
          ${formMeta("widget-value")}
          model WidgetValue {
            @UI.widget(Rendering.Widget.Attachment)
            upload?: string;
          }
        `),
      );

      expect(ui.elements?.[0]?.options?.widget).toEqual(
        "ApplicationAttachment",
      );
    });

    it("names the widget on the group a question with fields lays out as", async () => {
      const ui = await formUi(
        spec(`
          ${widgets}
          ${formMeta("widget-group")}
          model WidgetGroup {
            @UI.widget(Rendering.Widget.Collapsible)
            contact?: QuestionContact;
          }
        `),
      );

      expect(ui.elements?.[0]).toMatchObject({
        type: "Group",
        options: { widget: "Collapsible" },
      });
      expect(scopes(ui.elements?.[0])).toEqual([
        "#/properties/contact/properties/name",
        "#/properties/contact/properties/email",
      ]);
    });

    it("names the widget on a list's control beside its entry layout", async () => {
      const ui = await formUi(
        spec(`
          ${widgets}
          ${formMeta("widget-list")}
          model WidgetList {
            @UI.widget(Rendering.Widget.Collapsible)
            contacts?: QuestionContact[];
          }
        `),
      );

      const list = ui.elements?.[0];
      expect(list?.options?.widget).toEqual("Collapsible");
      expect(list?.options?.detail).toBeDefined();
    });
  });

  describe("a composed question", () => {
    it("takes the property's label and doc comment, so each role is told apart (#7)", async () => {
      const ui = await formUi(
        spec(`
          ${formMeta("roles")}
          model Roles {
            /** Individual authorized to accept payments. */
            @UI.label("Payee")
            payee?: QuestionContact;

            manager?: QuestionContact;
          }
        `),
      );

      expect(ui.elements?.[0]).toMatchObject({
        type: "Group",
        label: "Payee",
        options: { description: "Individual authorized to accept payments." },
      });
      // Without a label of its own, the property's group keeps the question's.
      expect(ui.elements?.[1]?.label).toEqual("A person to contact.");
      expect(ui.elements?.[1]?.options).toBeUndefined();
    });

    it("keeps its own label when laid out standalone", async () => {
      const { program } = await Tester.compile(spec(""));
      const question = allBlocks(program).find((b) => b.id === "poc/contact")!;
      expect(emitBlockUi(program, question).label).toEqual(
        "A person to contact.",
      );
    });
  });

  describe("a question that extends another", () => {
    it("lays out the fields it inherits rather than an empty group", async () => {
      const ui = await formUi(
        spec(`
          ${formMeta("applicant")}
          model Applicant {
            place?: QuestionApplicantPlace;
          }
        `),
      );

      expect(scopes(ui)).toEqual([
        "#/properties/place/properties/city",
        "#/properties/place/properties/country",
      ]);
    });
  });
});

describe("visibility and enablement conditions on one field", () => {
  /** The form's `ui.json` layout, after the emitter's rule passes. */
  const publishedUi = async (code: string) =>
    inheritEnablement(wrapVisibility(await formUi(code)));

  const flagged = {
    effect: "SHOW",
    condition: { scope: "#/properties/isBusiness", schema: { const: true } },
  };
  const named = {
    scope: "#/properties/contact/properties/name",
    schema: { const: "Ada" },
  };

  it.each([
    ["@UI.enabled", "ENABLE"],
    ["@UI.readOnly", "DISABLE"],
  ])(
    "writes visibility on VerticalLayout around field's control (%s)",
    async (decorator, effect) => {
      const ui = await publishedUi(
        spec(`
          ${formMeta("both")}
          model Both {
            isBusiness?: boolean;
            isLocked?: boolean;
            @UI.visible(When<Is<Both.isBusiness, "eq", true>>)
            ${decorator}(When<Is<Both.isLocked, "eq", true>>)
            title?: string;
          }
        `),
      );

      expect(ui.elements?.[2]).toEqual({
        type: "VerticalLayout",
        rule: flagged,
        elements: [
          {
            type: "Control",
            scope: "#/properties/title",
            rule: {
              effect,
              condition: {
                scope: "#/properties/isLocked",
                schema: { const: true },
              },
            },
          },
        ],
      });
    },
  );

  it("combines @UI.enabled and @UI.readOnly into one ENABLE rule", async () => {
    const ui = await publishedUi(
      spec(`
        ${formMeta("both")}
        model Both {
          isBusiness?: boolean;
          isLocked?: boolean;
          @UI.enabled(When<Is<Both.isBusiness, "eq", true>>)
          @UI.readOnly(When<Is<Both.isLocked, "eq", true>>)
          title?: string;
        }
      `),
    );

    expect(ui.elements?.[2]).toEqual({
      type: "Control",
      scope: "#/properties/title",
      rule: {
        effect: "ENABLE",
        condition: {
          type: "AND",
          conditions: [
            { scope: "#/properties/isBusiness", schema: { const: true } },
            {
              scope: "#/properties/isLocked",
              schema: { not: { const: true } },
            },
          ],
        },
      },
    });
  });

  it("writes visibility on VerticalLayout around nested field's control", async () => {
    const ui = await publishedUi(
      spec(`
        ${formMeta("targeted")}
        model Targeted {
          isBusiness?: boolean;
          @UI.visible(QuestionContact.email, When<Is<Targeted.isBusiness, "eq", true>>)
          @UI.enabled(QuestionContact.email, When<Is<QuestionContact.name, "eq", "Ada">>)
          contact?: QuestionContact;
        }
      `),
    );

    expect(ui.elements?.[1].elements?.[1]).toEqual({
      type: "VerticalLayout",
      rule: flagged,
      elements: [
        {
          type: "Control",
          scope: "#/properties/contact/properties/email",
          rule: { effect: "ENABLE", condition: named },
        },
      ],
    });
  });

  it("writes visibility on VerticalLayout inside list's detail", async () => {
    const ui = await publishedUi(
      spec(`
        model Site {
          isUS?: boolean;
          isLocked?: boolean;
          @UI.visible(When<Is<Site.isUS, "eq", true>>)
          @UI.enabled(When<Not<Is<Site.isLocked, "eq", true>>>)
          state?: string;
        }
        ${formMeta("sites")}
        model Sites {
          sites?: Site[];
        }
      `),
    );

    const detail = ui.elements?.[0].options?.detail as UiNode;
    expect(detail.elements?.[2]).toEqual({
      type: "VerticalLayout",
      rule: {
        effect: "SHOW",
        condition: { scope: "#/properties/isUS", schema: { const: true } },
      },
      elements: [
        {
          type: "Control",
          scope: "#/properties/state",
          rule: {
            effect: "ENABLE",
            condition: {
              scope: "#/properties/isLocked",
              schema: { not: { const: true } },
            },
          },
        },
      ],
    });
  });
});

describe("rescopeUi", () => {
  it("re-prefixes each condition an AND rule combines", () => {
    const control: UiNode = {
      type: "Control",
      scope: "#/properties/other",
      rule: {
        effect: "ENABLE",
        condition: {
          type: "AND",
          conditions: [
            { scope: "#/properties/kind", schema: { const: "Revision" } },
            {
              scope: "#/properties/type",
              schema: { not: { const: "E" } },
              failWhenUndefined: true,
            },
          ],
        },
      },
    };
    expect(rescopeUi(control, "revision").rule).toEqual({
      effect: "ENABLE",
      condition: {
        type: "AND",
        conditions: [
          {
            scope: "#/properties/revision/properties/kind",
            schema: { const: "Revision" },
          },
          {
            scope: "#/properties/revision/properties/type",
            schema: { not: { const: "E" } },
            failWhenUndefined: true,
          },
        ],
      },
    });
  });
});
