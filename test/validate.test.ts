import { type Diagnostic, getSourceLocation } from "@typespec/compiler";
import {
  expectDiagnosticEmpty,
  expectDiagnostics,
} from "@typespec/compiler/testing";
import { describe, expect, it } from "vitest";
import { Tester, bank, form, formMeta } from "./tester.js";

/**
 * Each check gets a fixture that must fail and one that must not. A check that cannot fire
 * is worse than no check: it reads as coverage and provides none.
 */
describe("$onValidate", () => {
  describe("at-least-one-invalid", () => {
    it("rejects fewer than two distinct alternatives", async () => {
      const diagnostics = await Tester.diagnose(
        form(`
          ${formMeta("alternative-check")}
          @Validation.atLeastOneOf(AlternativeCheck.first)
          model AlternativeCheck { first?: string; second?: string; }
        `),
      );
      expectDiagnostics(diagnostics, {
        code: "simpler-forms/at-least-one-invalid",
      });
    });

    it("accepts two sibling alternatives", async () => {
      expectDiagnosticEmpty(
        await Tester.diagnose(
          form(`
            ${formMeta("alternative-check")}
            @Validation.atLeastOneOf(AlternativeCheck.first, AlternativeCheck.second)
            model AlternativeCheck { first?: string; second?: string; }
          `),
        ),
      );
    });
  });

  describe("cardinality-model-not-emitted", () => {
    it("rejects cardinality on a non-block model whose annotation would not emit", async () => {
      const diagnostics = await Tester.diagnose(
        form(`
          @Validation.required(LocalDetails.name)
          model LocalDetails { name?: string; }
          ${formMeta("cardinality-model-check")}
          model CardinalityModelCheck { details?: LocalDetails; }
        `),
      );
      expectDiagnostics(diagnostics, {
        code: "simpler-forms/cardinality-model-not-emitted",
      });
    });

    it("accepts cardinality on an emitted semantic question block", async () => {
      expectDiagnosticEmpty(
        await Tester.diagnose(
          bank(`
            /** A reusable person's name. */
            @Meta.question(#{ id: "person/name" })
            @Meta.tag(TagName.name)
            @Validation.required(PersonName.lastName)
            @Validation.required(PersonName.firstName)
            model PersonName { firstName?: string; lastName?: string; }
          `),
        ),
      );
    });

    it("accepts nested required and conditional paths on one occurrence", async () => {
      expectDiagnosticEmpty(
        await Tester.diagnose(
          form(`
            enum Country { usa: "USA", other: "Other" }
            model Address { country?: Country; state?: string; }
            model SharedDetails { address?: Address; }
            ${formMeta("cardinality-check")}
            model CardinalityCheck {
              @Validation.required(Path<[SharedDetails.address, Address.country]>)
              @Validation.required(
                Path<[SharedDetails.address, Address.state]>,
                When<Is<Path<[SharedDetails.address, Address.country]>, "eq", Country.usa>>
              )
              details: SharedDetails;
            }
          `),
        ),
      );
    });
  });

  describe("date-order-source-invalid", () => {
    it("rejects a date-order source outside the target model", async () => {
      const diagnostics = await Tester.diagnose(
        form(`
          model OtherPeriod { start: plainDate; }
          model Period {
            @Validation.notBefore(OtherPeriod.start)
            end: plainDate;
          }
          ${formMeta("date-order-check")}
          model DateOrderCheck { period: Period; }
        `),
      );

      expectDiagnostics(diagnostics, {
        code: "simpler-forms/date-order-source-invalid",
      });
    });

    it("accepts a different sibling date", async () => {
      expectDiagnosticEmpty(
        await Tester.diagnose(
          form(`
            model Period {
              start: plainDate;
              @Validation.notBefore(Period.start)
              end: plainDate;
            }
            ${formMeta("date-order-check")}
            model DateOrderCheck { period: Period; }
          `),
        ),
      );
    });

    const period = `
      model Period {
        start?: plainDate;
        @Validation.notBefore(Period.start)
        end?: plainDate;
      }
    `;

    it.each([
      ["a spread", "...Period;"],
      ["an OptionalProperties<> copy", "...OptionalProperties<Period>;"],
    ])(
      "accepts a date copied with its sibling source (%s)",
      async (_copy, body) => {
        expectDiagnosticEmpty(
          await Tester.diagnose(
            form(`
            ${period}
            model OtherPeriod { ${body} }
            ${formMeta("date-order-check")}
            model DateOrderCheck { period?: Period; other?: OtherPeriod; }
          `),
          ),
        );
      },
    );

    it("rejects a copy whose model has no property named by the source, at the copy", async () => {
      const diagnostics = await Tester.diagnose(
        form(`
          ${period}
          model EndOnly { ...OmitProperties<Period, "start">; }
          ${formMeta("date-order-check")}
          model DateOrderCheck { period?: Period; endOnly?: EndOnly; }
        `),
      );

      expectDiagnostics(diagnostics, {
        code: "simpler-forms/date-order-source-invalid",
        message:
          "@Validation.notBefore on EndOnly.end must reference a different sibling property; received start.",
      });
    });
  });

  describe("encoded-checkbox-contract-invalid", () => {
    it("rejects a contract that does not cover every wire value", async () => {
      const diagnostics = await Tester.diagnose(
        form(`
          enum RevisionCode { A: "A", B: "B", AB: "AB" }
          ${formMeta("encoded-checkbox-check")}
          model EncodedCheckboxCheck {
            @UI.encodedCheckboxGroup(#{
              choices: #[
                #{ code: "A", label: "Increase award" },
                #{ code: "B", label: "Decrease award" },
              ],
              combinations: #[
                #{ value: "A", members: #["A"] },
                #{ value: "B", members: #["B"] },
              ],
            })
            revision?: RevisionCode;
          }
        `),
      );

      expectDiagnostics(diagnostics, {
        code: "simpler-forms/encoded-checkbox-contract-invalid",
      });
    });

    it("accepts a contract exactly matching the wire enum", async () => {
      expectDiagnosticEmpty(
        await Tester.diagnose(
          form(`
            enum RevisionCode { A: "A", B: "B", AB: "AB" }
            ${formMeta("encoded-checkbox-check")}
            model EncodedCheckboxCheck {
              @UI.encodedCheckboxGroup(#{
                choices: #[
                  #{ code: "A", label: "Increase award" },
                  #{ code: "B", label: "Decrease award" },
                ],
                combinations: #[
                  #{ value: "A", members: #["A"] },
                  #{ value: "B", members: #["B"] },
                  #{ value: "AB", members: #["A", "B"] },
                ],
              })
              revision?: RevisionCode;
            }
          `),
        ),
      );
    });
  });

  describe("form-scoped-question-id", () => {
    it("rejects a question named after a form", async () => {
      const diagnostics = await Tester.diagnose(
        bank(`
          /** Named for a form. */
          @Meta.question(#{ id: "sf424/applicant-profile" })
          @Meta.tag(TagName.name)
          scalar FormScoped extends string;
        `),
      );
      expectDiagnostics(diagnostics, {
        code: "simpler-forms/form-scoped-question-id",
      });
    });

    it("accepts a question named for what it means", async () => {
      expectDiagnosticEmpty(
        await Tester.diagnose(
          bank(`
            /** The organization's legal name. */
            @Meta.question(#{ id: "primary-org/legal-name" })
            @Meta.tag(TagName.name)
            scalar LegalName extends string;
          `),
        ),
      );
    });

    it("does not confuse letters inside a semantic word with a form abbreviation", async () => {
      expectDiagnosticEmpty(
        await Tester.diagnose(
          bank(`
            /** A narrative supplied by the applicant. */
            @Meta.question(#{ id: "project/narrative" })
            @Meta.tag(TagName.narrative)
            scalar ProjectNarrative extends string;
          `),
        ),
      );
    });
  });

  describe("duplicate-block-id", () => {
    it("rejects two blocks claiming one id", async () => {
      const diagnostics = await Tester.diagnose(
        bank(`
          /** First. */
          @Meta.question(#{ id: "generics/clash" })
          @Meta.tag(TagName.name)
          scalar ClashA extends string;

          /** Second. */
          @Meta.question(#{ id: "generics/clash" })
          @Meta.tag(TagName.name)
          scalar ClashB extends string;
        `),
      );
      expectDiagnostics(diagnostics, {
        code: "simpler-forms/duplicate-block-id",
      });
    });

    it("rejects `is`, which copies the base's identity", async () => {
      const diagnostics = await Tester.diagnose(
        bank(`
          /** A point of contact. */
          @Meta.question(#{ id: "poc/details" })
          @Meta.tag(TagName.person)
          model Poc {
            name: string;
          }

          model FormLocal is Poc {}
        `),
      );
      expectDiagnostics(diagnostics, {
        code: "simpler-forms/duplicate-block-id",
      });
    });

    it("accepts `extends`, which carries no identity", async () => {
      expectDiagnosticEmpty(
        await Tester.diagnose(
          bank(`
            /** A point of contact. */
            @Meta.question(#{ id: "poc/details" })
            @Meta.tag(TagName.person)
            model Poc {
              name: string;
            }

            model FormLocal extends Poc {
              role: string;
            }
          `),
        ),
      );
    });
  });

  describe("condition-value-not-in-enum", () => {
    it("rejects a comparison against a value the source cannot hold", async () => {
      const diagnostics = await Tester.diagnose(
        bank(`
          enum Country {
            usa: "USA: UNITED STATES",
          }

          /** An address. */
          @Meta.question(#{ id: "generics/address" })
          @Meta.tag(TagName.address)
          model Address {
            country: Country;

            @Validation.required(When<Is<Address.country, "eq", "USA: UNITED STATE">>)
            state?: string;
          }
        `),
      );
      expectDiagnostics(diagnostics, {
        code: "simpler-forms/condition-value-not-in-enum",
      });
    });

    it("accepts a comparison against a member", async () => {
      expectDiagnosticEmpty(
        await Tester.diagnose(
          bank(`
            enum Country {
              usa: "USA: UNITED STATES",
            }

            /** An address. */
            @Meta.question(#{ id: "generics/address" })
            @Meta.tag(TagName.address)
            model Address {
              country: Country;

              @Validation.required(When<Is<Address.country, "eq", Country.usa>>)
              state?: string;
            }
          `),
        ),
      );
    });

    it("checks every member of a multi-value condition", async () => {
      const diagnostics = await Tester.diagnose(
        bank(`
          enum Role {
            professional: "Other Professional",
            other: "Other (Specify)",
          }

          /** Research person details. */
          @Meta.question(#{ id: "research-person/details" })
          @Meta.tag(TagName.person)
          model Person {
            role: Role;

            @UI.enabled(
              When<Is<Person.role, "in", [Role.professional, "Unknown Role"]>>
            )
            otherRole?: string;
          }
        `),
      );
      expectDiagnostics(diagnostics, {
        code: "simpler-forms/condition-value-not-in-enum",
      });
    });

    it("checks the value a negated condition names", async () => {
      const diagnostics = await Tester.diagnose(
        bank(`
          enum Country {
            usa: "USA: UNITED STATES",
          }

          /** An address. */
          @Meta.question(#{ id: "generics/address" })
          @Meta.tag(TagName.address)
          model Address {
            country: Country;

            @UI.enabled(When<Not<Is<Address.country, "eq", "USA: UNITED STATE">>>)
            province?: string;
          }
        `),
      );
      expectDiagnostics(diagnostics, {
        code: "simpler-forms/condition-value-not-in-enum",
      });
    });

    it("accepts a negated comparison against a member", async () => {
      expectDiagnosticEmpty(
        await Tester.diagnose(
          bank(`
            enum Country {
              usa: "USA: UNITED STATES",
            }

            /** An address. */
            @Meta.question(#{ id: "generics/address" })
            @Meta.tag(TagName.address)
            model Address {
              country: Country;

              @UI.enabled(When<Not<Is<Address.country, "eq", Country.usa>>>)
              province?: string;
            }
          `),
        ),
      );
    });
  });

  describe("condition paths", () => {
    it("rejects misspelled field in nested path", async () => {
      const diagnostics = await Tester.diagnose(
        form(`
          enum Choice { yes: "Yes", no: "No" }
          model Details { choice: Choice; }

          ${formMeta("nested-condition")}
          model NestedCondition {
            details: Details;

            @Validation.required(
              When<Is<Path<[NestedCondition.details, Details.choce]>, "eq", Choice.yes>>
            )
            explanation?: string;
          }
        `),
      );
      expectDiagnostics(diagnostics, [
        { code: "invalid-ref", message: /member choce/ },
        { code: "invalid-argument" },
      ]);
    });

    it("accepts an existing nested route and enum member", async () => {
      expectDiagnosticEmpty(
        await Tester.diagnose(
          form(`
            enum Choice { yes: "Yes", no: "No" }
            model Details { choice: Choice; }

            ${formMeta("nested-condition")}
            model NestedCondition {
              details: Details;

              @Validation.required(
                When<Is<Path<[NestedCondition.details, Details.choice]>, "eq", Choice.yes>>
              )
              explanation?: string;
            }
          `),
        ),
      );
    });
  });

  describe("condition-field-not-nested", () => {
    it("rejects nested field outside property's type", async () => {
      const diagnostics = await Tester.diagnose(
        form(`
          model SharedDetails { name?: string; }
          model OtherDetails { missing?: string; }
          ${formMeta("cardinality-check")}
          model CardinalityCheck {
            flag?: boolean;
            @Validation.required(OtherDetails.missing, When<CardinalityCheck.flag>)
            details: SharedDetails;
          }
        `),
      );
      expectDiagnostics(diagnostics, {
        code: "simpler-forms/condition-field-not-nested",
        message: /OtherDetails.missing, which isn't a field in SharedDetails/,
      });
    });

    it("rejects nested field on property with no fields", async () => {
      const diagnostics = await Tester.diagnose(
        form(`
          model SharedDetails { name?: string; }
          ${formMeta("cardinality-check")}
          model CardinalityCheck {
            @UI.visible(SharedDetails.name, When<Is<CardinalityCheck.flag, "eq", true>>)
            note?: string;
            flag?: boolean;
          }
        `),
      );
      expectDiagnostics(diagnostics, {
        code: "simpler-forms/condition-field-not-nested",
        message: /note is a string with no nested fields/,
      });
    });

    it("rejects rule on model without nested field", async () => {
      const diagnostics = await Tester.diagnose(
        bank(`
          /** A name. */
          @Meta.question(#{ id: "person/name" })
          @Meta.tag(TagName.name)
          @Validation.required(When<Is<PersonName.first, "eq", "Ada">>)
          model PersonName { first?: string; last?: string; }
        `),
      );
      expectDiagnostics(diagnostics, {
        code: "simpler-forms/condition-field-not-nested",
        message: /needs a nested field/,
      });
    });
  });

  describe("condition decorator arguments", () => {
    const diagnose = (property: string) =>
      Tester.diagnose(
        form(`
          enum Kind { New, Old }
          model Contact { email?: string; }
          ${formMeta("f")}
          model F {
            flag?: boolean;
            kind?: Kind;
            name?: string;
            ${property}
          }
        `),
      );
    /** The source text a diagnostic underlines. */
    const underlined = (d: Diagnostic) => {
      const { file, pos, end } = getSourceLocation(d.target as never);
      return file.text.slice(pos, end);
    };

    it.each([
      ["@UI.visible(F.flag)", "show amount only", "@UI.visible(When<F.flag>)"],
      [
        "@UI.enabled(F.flag)",
        "enable amount only",
        "@UI.enabled(When<F.flag>)",
      ],
      [
        "@UI.readOnly(F.flag)",
        "make amount read-only",
        "@UI.readOnly(When<F.flag>)",
      ],
      [
        "@Validation.required(F.flag)",
        "require amount only",
        "@Validation.required(When<F.flag>)",
      ],
      [
        "@Validation.constraints(F.flag, #{ minLength: 9 })",
        "constrain amount only",
        "@Validation.constraints(#{ minLength: 9 }, When<F.flag>)",
      ],
    ])(
      "suggests When<> for boolean field on property with no nested fields (%s)",
      async (decorator, action, fix) => {
        const diagnostics = await diagnose(`${decorator} amount?: string;`);
        const name = decorator.slice(0, decorator.indexOf("("));
        expectDiagnostics(diagnostics, {
          code: "simpler-forms/condition-field-not-nested",
          message: `${name} on amount names F.flag, but amount is a string with no nested fields. To ${action} when F.flag is true, write ${fix}.`,
        });
      },
    );

    it("suggests When<> for boolean field outside property's type", async () => {
      const diagnostics = await diagnose(
        "@UI.visible(F.flag) contact?: Contact;",
      );
      expectDiagnostics(diagnostics, {
        code: "simpler-forms/condition-field-not-nested",
        message:
          "@UI.visible on contact names F.flag, which isn't a field in Contact. To show contact only when F.flag is true, write @UI.visible(When<F.flag>).",
      });
    });

    it("leaves out suggestion for field that isn't boolean", async () => {
      const diagnostics = await diagnose(
        "@UI.visible(F.name) contact?: Contact;",
      );
      expectDiagnostics(diagnostics, {
        code: "simpler-forms/condition-field-not-nested",
        message:
          "@UI.visible on contact names F.name, which isn't a field in Contact.",
      });
    });

    it.each([
      [
        `@UI.visible(Is<F.kind, "eq", Kind.New>)`,
        `Wrap @UI.visible's condition in When<>, as in @UI.visible(When<Is<F.kind, "eq", Kind.New>>).`,
      ],
      [
        `@Validation.constraints(#{ minLength: 9 }, Is<F.kind, "eq", Kind.New>)`,
        `Wrap @Validation.constraints's condition in When<>, as in @Validation.constraints(#{ minLength: 9 }, When<Is<F.kind, "eq", Kind.New>>).`,
      ],
    ])("rejects condition without When<> (%s)", async (decorator, message) => {
      const diagnostics = await diagnose(`${decorator} amount?: string;`);
      expectDiagnostics(diagnostics, {
        code: "simpler-forms/condition-not-wrapped",
        message,
      });
    });

    it.each([
      ["@UI.visible", "@UI.visible(When<F.flag>, When<F.name>)", "condition"],
      [
        "@Validation.required",
        "@Validation.required(When<F.flag>, When<F.name>)",
        "condition",
      ],
      [
        "@Validation.constraints",
        "@Validation.constraints(#{ minLength: 3 }, #{ maxLength: 5 })",
        "patch",
      ],
    ])(
      "rejects second argument of one kind (%s)",
      async (name, decorator, kind) => {
        const diagnostics = await diagnose(`${decorator} amount?: string;`);
        expectDiagnostics(diagnostics, {
          code: "simpler-forms/condition-argument-extra",
          message: new RegExp(`^${name} takes one ${kind}\\.`),
        });
      },
    );

    it("rejects @Validation.constraints without patch", async () => {
      const diagnostics = await diagnose(
        "@Validation.constraints(Contact.email, When<F.flag>) contact?: Contact;",
      );
      expectDiagnostics(diagnostics, {
        code: "simpler-forms/condition-patch-missing",
        message: /^@Validation.constraints on contact has no constraints\./,
      });
    });

    it("rejects When<> inside condition", async () => {
      const diagnostics = await diagnose(
        "@UI.visible(When<Not<When<F.flag>>>) amount?: string;",
      );
      expectDiagnostics(diagnostics, {
        code: "simpler-forms/expression-when-misplaced",
      });
    });

    it.each([
      ["string field in When<>", "@UI.visible(When<F.name>)", "F.name"],
      [
        "And's entry in When<>",
        "@UI.enabled(When<And<[F.flag, F.name]>>)",
        "F.name",
      ],
      [
        "condition without When<>",
        `@Validation.required(Is<F.kind, "eq", Kind.New>)`,
        `Is<F.kind, "eq", Kind.New>`,
      ],
      ["field outside property's type", "@UI.readOnly(F.flag)", "F.flag"],
    ])("underlines argument at fault (%s)", async (_, decorator, text) => {
      const diagnostics = await diagnose(`${decorator} amount?: string;`);
      expect(diagnostics.map(underlined)).toEqual([text]);
    });
  });

  describe("nested field paths", () => {
    it.each([
      [
        "property",
        "",
        "@Validation.required(Path<[Nested.details, Details.address, Address.state]>)",
      ],
      [
        "model",
        "@Validation.required(Path<[Nested.details, Details.address, Address.state]>)",
        "",
      ],
    ])(
      "accepts multi-step path as nested field on %s",
      async (_, onModel, onProperty) => {
        expectDiagnosticEmpty(
          await Tester.diagnose(
            form(`
            model Address { state?: string; }
            model Details { address?: Address; }
            ${formMeta("nested")}
            ${onModel}
            model Nested {
              ${onProperty}
              details?: Details;
            }
          `),
          ),
        );
      },
    );

    it.each([
      [
        "type route",
        "Nested.details::type.name",
        "simpler-forms/expression-type-route",
      ],
      [
        "step outside previous step's model",
        "Path<[Nested.details, Other.name]>",
        "simpler-forms/expression-path-step-unrelated",
      ],
      [
        "step past list",
        "Path<[Nested.list, Details.name]>",
        "simpler-forms/expression-path-through-list",
      ],
    ])("rejects nested field written as %s", async (_, field, code) => {
      const diagnostics = await Tester.diagnose(
        form(`
          model Details { name?: string; }
          model Other { name?: string; }
          ${formMeta("nested")}
          @Validation.required(${field}, When<Nested.flag>)
          model Nested {
            flag?: boolean;
            details?: Details;
            list?: Details[];
          }
        `),
      );
      expectDiagnostics(diagnostics, { code });
    });
  });

  describe("condition-stacked", () => {
    it.each([
      ["@UI.enabled", ""],
      ["@Validation.required", ""],
      ["@Validation.required", "Details.name, "],
      ["@Validation.required", "Path<[Stacked.details, Details.name]>, "],
    ])(
      "rejects same decorator twice on one nested field (%s, %s)",
      async (decorator, field) => {
        const diagnostics = await Tester.diagnose(
          form(`
            model Details { name?: string; }
            ${formMeta("stacked")}
            model Stacked {
              flag?: boolean;
              other?: boolean;
              ${decorator}(${field}When<Is<Stacked.flag, "eq", true>>)
              ${decorator}(${field}When<Is<Stacked.other, "eq", true>>)
              details?: Details;
            }
          `),
        );
        expectDiagnostics(diagnostics, {
          code: "simpler-forms/condition-stacked",
          message: new RegExp(
            `${decorator} is applied to details more than once for the same nested field`,
          ),
        });
      },
    );

    it.each(["@Validation.required", "@UI.visible"])(
      "rejects same decorator on field and one-step path to it (%s)",
      async (decorator) => {
        const diagnostics = await Tester.diagnose(
          form(`
            model Details { name?: string; }
            ${formMeta("stacked")}
            model Stacked {
              flag?: boolean;
              other?: boolean;
              ${decorator}(Details.name, When<Is<Stacked.flag, "eq", true>>)
              ${decorator}(Path<[Details.name]>, When<Is<Stacked.other, "eq", true>>)
              details?: Details;
            }
          `),
        );
        expectDiagnostics(diagnostics, {
          code: "simpler-forms/condition-stacked",
          message: new RegExp(
            `${decorator} is applied to details more than once for the same nested field`,
          ),
        });
      },
    );

    it.each([
      [
        "field and path from property",
        "Details.name",
        "Path<[Stacked.details, Details.name]>",
        "Details",
      ],
      ["field of model and of its copy", "Details.name", "Copy.name", "Copy"],
    ])(
      "reports stacked rules named two ways (%s)",
      async (_, first, second, type) => {
        const diagnostics = await Tester.diagnose(
          form(`
            model Details { name?: string; }
            model Copy is Details;
            ${formMeta("stacked")}
            model Stacked {
              flag?: boolean;
              other?: boolean;
              @Validation.required(${first}, When<Stacked.flag>)
              @Validation.required(${second}, When<Stacked.other>)
              details?: ${type};
            }
          `),
        );
        expectDiagnostics(diagnostics, {
          code: "simpler-forms/condition-stacked",
          message: /^@Validation.required is applied to details more than once/,
        });
      },
    );

    it.each(["@Validation.required", "@UI.visible"])(
      "reports rule on property stacked with path on model (%s)",
      async (decorator) => {
        const diagnostics = await Tester.diagnose(
          form(`
            model Details { name?: string; }
            ${formMeta("stacked")}
            ${decorator}(Path<[Stacked.details, Details.name]>, When<Stacked.flag>)
            model Stacked {
              flag?: boolean;
              other?: boolean;
              ${decorator}(Details.name, When<Stacked.other>)
              details?: Details;
            }
          `),
        );
        expectDiagnostics(diagnostics, {
          code: "simpler-forms/condition-stacked",
          message: `${decorator} on Stacked.details names a field that ${decorator} on its model also names. Combine the conditions in one expression with And<[…]> or Or<[…]>.`,
        });
      },
    );

    it("accepts same decorator on different nested fields", async () => {
      expectDiagnosticEmpty(
        await Tester.diagnose(
          form(`
            model Details { name?: string; email?: string; }
            ${formMeta("stacked")}
            model Stacked {
              @Validation.required(Details.name)
              @Validation.required(Details.email)
              details?: Details;
            }
          `),
        ),
      );
    });
  });

  describe("condition-unsupported", () => {
    it.each([
      ["comparison of two fields", 'Is<Unsupported.a, "eq", Unsupported.b>'],
      ["count below a number", 'Is<Count<Unsupported.list>, "lt", 2>'],
      ["ordering against a string", 'Is<Unsupported.a, "gt", "x">'],
      ["one item of a list", 'Is<Item<Unsupported.list, 0>, "eq", "x">'],
      ["condition that's always true", "true"],
    ])("rejects condition no rule can write (%s)", async (_, condition) => {
      const diagnostics = await Tester.diagnose(
        form(`
          ${formMeta("unsupported")}
          model Unsupported {
            a?: string;
            b?: string;
            list?: string[];
            @UI.enabled(When<${condition}>)
            note?: string;
          }
        `),
      );
      expectDiagnostics(diagnostics, {
        code: "simpler-forms/condition-unsupported",
      });
    });
  });

  describe("condition-self", () => {
    const diagnose = (property: string) =>
      Tester.diagnose(
        form(`
          model Contact { isUS?: boolean; email?: string; }
          ${formMeta("own")}
          model Own {
            ${property}
            contact?: Contact;
          }
        `),
      );

    it.each([
      ["@UI.visible(When<Contact.isUS>)", "contact"],
      ["@UI.enabled(When<Contact.isUS>)", "contact"],
      ["@UI.readOnly(When<Contact.isUS>)", "contact"],
      ["@UI.visible(Contact.isUS, When<Contact.isUS>)", "contact.isUS"],
    ])(
      "rejects UI condition on field inside element it controls (%s)",
      async (decorator, name) => {
        expectDiagnostics(await diagnose(decorator), {
          code: "simpler-forms/condition-self",
          message: new RegExp(`on ${name} reads contact\\.isUS,`),
        });
      },
    );

    it.each([
      "@Validation.required(When<Contact.isUS>)",
      "@UI.visible(Contact.email, When<Contact.isUS>)",
    ])(
      "accepts condition outside element it controls (%s)",
      async (decorator) => {
        expectDiagnosticEmpty(await diagnose(decorator));
      },
    );
  });

  describe("condition-self through nested And and Or", () => {
    const diagnose = (condition: string) =>
      Tester.diagnose(
        form(`
          ${formMeta("registry")}
          model Registry {
            stemCells?: boolean;
            numbers?: string[];
            @UI.enabled(When<${condition}>)
            unavailable?: boolean;
          }
        `),
      );
    const empty = 'Not<Is<Count<Registry.numbers>, "gte", 1>>';

    it.each([
      [
        "And of Or",
        `And<[Registry.stemCells, Or<[Registry.unavailable, ${empty}]>]>`,
      ],
      [
        "Or of And",
        `Or<[And<[Registry.stemCells, Registry.unavailable]>, And<[Registry.stemCells, ${empty}]>]>`,
      ],
    ])(
      "accepts condition other fields can make true (%s)",
      async (_, condition) => {
        expectDiagnosticEmpty(await diagnose(condition));
      },
    );

    it.each([
      ["And", "And<[Registry.stemCells, Registry.unavailable]>"],
      [
        "And of Or",
        `And<[${empty}, Or<[Registry.unavailable, And<[Registry.stemCells, Registry.unavailable]>]>]>`,
      ],
    ])(
      "rejects condition only field itself can make true (%s)",
      async (_, condition) => {
        expectDiagnostics(await diagnose(condition), {
          code: "simpler-forms/condition-self",
          message: /on unavailable reads unavailable,/,
        });
      },
    );
  });

  describe("required-but-unreachable", () => {
    it("rejects a field that is always required but only sometimes visible", async () => {
      const diagnostics = await Tester.diagnose(
        form(`
          enum Choice { yes: "Yes", no: "No" }

          /** A form. */
          ${formMeta("contradiction")}
          model Contradiction {
            choice: Choice;

            @UI.visible(When<Is<Contradiction.choice, "eq", Choice.yes>>)
            explanation: string;
          }
        `),
      );
      expectDiagnostics(diagnostics, {
        code: "simpler-forms/required-but-unreachable",
      });
    });

    it.each([
      [
        "on property",
        "",
        '@UI.visible(Sub.t, When<Is<Hidden.flag, "eq", true>>)',
      ],
      [
        "on model",
        '@UI.visible(Path<[Hidden.sub, Sub.t]>, When<Is<Hidden.flag, "eq", true>>)',
        "",
      ],
    ])(
      "rejects a required nested field that is only sometimes visible (%s)",
      async (_, onModel, onProperty) => {
        const diagnostics = await Tester.diagnose(
          form(`
            model Sub { s?: string; t: string; }

            /** A form. */
            ${formMeta("hidden")}
            ${onModel}
            model Hidden {
              flag?: boolean;

              ${onProperty}
              sub?: Sub;
            }
          `),
        );
        expectDiagnostics(diagnostics, {
          code: "simpler-forms/required-but-unreachable",
        });
      },
    );

    it.each([
      ["on property", "", "@Validation.required(Sub.t)"],
      ["on model", "@Validation.required(Path<[Hidden.sub, Sub.t]>)", ""],
    ])(
      "rejects sometimes visible nested field that a rule always requires (%s)",
      async (_, onModel, onProperty) => {
        const diagnostics = await Tester.diagnose(
          form(`
            model Sub { s?: string; t?: string; }

            /** A form. */
            ${formMeta("hidden")}
            ${onModel}
            model Hidden {
              flag?: boolean;

              ${onProperty}
              @UI.visible(Sub.t, When<Hidden.flag>)
              sub: Sub;
            }
          `),
        );
        expectDiagnostics(diagnostics, {
          code: "simpler-forms/required-but-unreachable",
          message: /^t is always required/,
        });
      },
    );

    it("accepts the same field made conditionally required", async () => {
      expectDiagnosticEmpty(
        await Tester.diagnose(
          form(`
            enum Choice { yes: "Yes", no: "No" }

            /** A form. */
            ${formMeta("consistent")}
            model Consistent {
              choice: Choice;

              @UI.visible(When<Is<Consistent.choice, "eq", Choice.yes>>)
              @Validation.required(When<Is<Consistent.choice, "eq", Choice.yes>>)
              explanation?: string;
            }
          `),
        ),
      );
    });
  });

  describe("widget-not-declared", () => {
    it("rejects a widget from an enum no namespace declares with @UI.widgets", async () => {
      const diagnostics = await Tester.diagnose(
        form(`
          enum Widget { Collapsible }

          ${formMeta("undeclared-widget")}
          model UndeclaredWidget {
            @UI.widget(Widget.Collapsible)
            note?: string;
          }
        `),
      );
      expectDiagnostics(diagnostics, {
        code: "simpler-forms/widget-not-declared",
      });
    });

    it("accepts a widget from the program's declared set", async () => {
      expectDiagnosticEmpty(
        await Tester.diagnose(
          form(`
            @UI.widgets(Widget)
            namespace Rendering {
              enum Widget { Collapsible }
            }

            ${formMeta("declared-widget")}
            model DeclaredWidget {
              @UI.widget(Rendering.Widget.Collapsible)
              note?: string;
            }
          `),
        ),
      );
    });
  });
});
