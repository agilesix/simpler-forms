import {
  expectDiagnosticEmpty,
  expectDiagnostics,
} from "@typespec/compiler/testing";
import { describe, it } from "vitest";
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

  describe("cardinality-path-unresolved", () => {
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
                Is<Path<[SharedDetails.address, Address.country]>, "eq", Country.usa>
              )
              details: SharedDetails;
            }
          `),
        ),
      );
    });

    it("rejects an unresolved conditional alternative path", async () => {
      const diagnostics = await Tester.diagnose(
        form(`
          ${formMeta("conditional-alternative-check")}
          @Validation.atLeastOnePathWhenPresent("trigger", "first", "missing")
          model ConditionalAlternativeCheck {
            trigger?: string;
            first?: string;
            second?: string;
          }
        `),
      );
      expectDiagnostics(diagnostics, {
        code: "simpler-forms/cardinality-path-unresolved",
      });
    });
  });

  describe("conditional-at-least-one-path-invalid", () => {
    it("rejects fewer than two distinct target paths", async () => {
      const diagnostics = await Tester.diagnose(
        form(`
          ${formMeta("conditional-alternative-check")}
          @Validation.atLeastOnePathWhenPresent("trigger", "first", "first")
          model ConditionalAlternativeCheck { trigger?: string; first?: string; }
        `),
      );
      expectDiagnostics(diagnostics, {
        code: "simpler-forms/conditional-at-least-one-path-invalid",
      });
    });
  });

  describe("positive-decimal-string-target-invalid", () => {
    it("rejects a numeric target because the portable comparison contract is lexical", async () => {
      const diagnostics = await Tester.diagnose(
        form(`
          ${formMeta("positive-decimal-string-check")}
          @Validation.positiveDecimalStringWhenPathPresent("total", "attachment")
          model PositiveDecimalStringCheck { attachment?: string; total?: decimal; }
        `),
      );
      expectDiagnostics(diagnostics, {
        code: "simpler-forms/positive-decimal-string-target-invalid",
      });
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

            @Validation.required(Is<Address.country, "eq", "USA: UNITED STATE">)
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

              @Validation.required(Is<Address.country, "eq", Country.usa>)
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
              Is<Person.role, "in", [Role.professional, "Unknown Role"]>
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

            @UI.enabled(Not<Is<Address.country, "eq", "USA: UNITED STATE">>)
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

              @UI.enabled(Not<Is<Address.country, "eq", Country.usa>>)
              province?: string;
            }
          `),
        ),
      );
    });
  });

  describe("condition routes", () => {
    it("rejects a misspelled nested route", async () => {
      const diagnostics = await Tester.diagnose(
        form(`
          enum Choice { yes: "Yes", no: "No" }
          model Details { choice: Choice; }

          ${formMeta("nested-condition")}
          model NestedCondition {
            details: Details;

            @Validation.required(
              Is<Path<[NestedCondition.details, Details.choce]>, "eq", Choice.yes>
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
                Is<Path<[NestedCondition.details, Details.choice]>, "eq", Choice.yes>
              )
              explanation?: string;
            }
          `),
        ),
      );
    });
  });

  describe("condition-subject-invalid", () => {
    it("rejects subject outside property's type", async () => {
      const diagnostics = await Tester.diagnose(
        form(`
          model SharedDetails { name?: string; }
          model OtherDetails { missing?: string; }
          ${formMeta("cardinality-check")}
          model CardinalityCheck {
            flag?: boolean;
            @Validation.required(OtherDetails.missing, CardinalityCheck.flag)
            details: SharedDetails;
          }
        `),
      );
      expectDiagnostics(diagnostics, {
        code: "simpler-forms/condition-subject-invalid",
        message:
          /OtherDetails.missing, which isn't a field inside SharedDetails/,
      });
    });

    it("rejects subject on property with no fields", async () => {
      const diagnostics = await Tester.diagnose(
        form(`
          model SharedDetails { name?: string; }
          ${formMeta("cardinality-check")}
          model CardinalityCheck {
            @UI.visible(SharedDetails.name, Is<CardinalityCheck.flag, "eq", true>)
            note?: string;
            flag?: boolean;
          }
        `),
      );
      expectDiagnostics(diagnostics, {
        code: "simpler-forms/condition-subject-invalid",
        message: /note has no fields inside it/,
      });
    });

    it("rejects rule on model without subject", async () => {
      const diagnostics = await Tester.diagnose(
        bank(`
          /** A name. */
          @Meta.question(#{ id: "person/name" })
          @Meta.tag(TagName.name)
          @Validation.required(Is<PersonName.first, "eq", "Ada">)
          model PersonName { first?: string; last?: string; }
        `),
      );
      expectDiagnostics(diagnostics, {
        code: "simpler-forms/condition-subject-invalid",
        message: /needs a subject/,
      });
    });
  });

  describe("condition subject paths", () => {
    it.each([
      [
        "property",
        "",
        "@Validation.required(Path<[Subjects.details, Details.address, Address.state]>)",
      ],
      [
        "model",
        "@Validation.required(Path<[Subjects.details, Details.address, Address.state]>)",
        "",
      ],
    ])(
      "accepts multi-step path subject on %s",
      async (_, onModel, onProperty) => {
        expectDiagnosticEmpty(
          await Tester.diagnose(
            form(`
            model Address { state?: string; }
            model Details { address?: Address; }
            ${formMeta("subjects")}
            ${onModel}
            model Subjects {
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
        "Subjects.details::type.name",
        "simpler-forms/expression-type-route",
      ],
      [
        "step outside previous step's model",
        "Path<[Subjects.details, Other.name]>",
        "simpler-forms/expression-path-step-unrelated",
      ],
      [
        "step past list",
        "Path<[Subjects.list, Details.name]>",
        "simpler-forms/expression-path-through-list",
      ],
    ])("rejects subject written as %s", async (_, subject, code) => {
      const diagnostics = await Tester.diagnose(
        form(`
          model Details { name?: string; }
          model Other { name?: string; }
          ${formMeta("subjects")}
          @Validation.required(${subject}, Subjects.flag)
          model Subjects {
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
      "rejects same decorator twice on one subject (%s, %s)",
      async (decorator, subject) => {
        const diagnostics = await Tester.diagnose(
          form(`
            model Details { name?: string; }
            ${formMeta("stacked")}
            model Stacked {
              flag?: boolean;
              other?: boolean;
              ${decorator}(${subject}Is<Stacked.flag, "eq", true>)
              ${decorator}(${subject}Is<Stacked.other, "eq", true>)
              details?: Details;
            }
          `),
        );
        expectDiagnostics(diagnostics, {
          code: "simpler-forms/condition-stacked",
          message: new RegExp(
            `${decorator} is applied to details more than once for the same subject`,
          ),
        });
      },
    );

    it("accepts same decorator on different subjects", async () => {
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
            @UI.enabled(${condition})
            note?: string;
          }
        `),
      );
      expectDiagnostics(diagnostics, {
        code: "simpler-forms/condition-unsupported",
      });
    });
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

            @UI.visible(Is<Contradiction.choice, "eq", Choice.yes>)
            explanation: string;
          }
        `),
      );
      expectDiagnostics(diagnostics, {
        code: "simpler-forms/required-but-unreachable",
      });
    });

    it.each([
      ["on property", "", '@UI.visible(Sub.t, Is<Hidden.flag, "eq", true>)'],
      [
        "on model",
        '@UI.visible(Path<[Hidden.sub, Sub.t]>, Is<Hidden.flag, "eq", true>)',
        "",
      ],
    ])(
      "rejects a required subject that is only sometimes visible (%s)",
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

    it("accepts the same field made conditionally required", async () => {
      expectDiagnosticEmpty(
        await Tester.diagnose(
          form(`
            enum Choice { yes: "Yes", no: "No" }

            /** A form. */
            ${formMeta("consistent")}
            model Consistent {
              choice: Choice;

              @UI.visible(Is<Consistent.choice, "eq", Choice.yes>)
              @Validation.required(Is<Consistent.choice, "eq", Choice.yes>)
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
