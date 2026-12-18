import type { EnumMember, Model, Program } from "@typespec/compiler";
import {
  expectDiagnosticEmpty,
  expectDiagnostics,
} from "@typespec/compiler/testing";
import { describe, expect, it } from "vitest";
import { mappingDocument } from "../../src/mapping/index.js";
import { Tester, formMeta } from "../tester.js";

/** A form with a nested applicant and a list of contacts, for a root to map. */
const FORM = `
  model Address { state?: string; country?: string; }
  model Applicant { name?: string; address?: Address; contacts?: Contact[]; }
  model Contact { name?: string; phone?: string; }
  ${formMeta("example")}
  model Example {
    title?: string;
    sameAddress?: boolean;
    applicant?: Applicant;
    mailing?: Address;
    contacts?: Contact[];
    codes?: string[];
    matrix?: string[][];
    extra?: Record<string>;
    sponsor?: Applicant | null;
  }
`;

/** A program whose `Wire` namespace declares `wire`, a root and the models it uses. */
const spec = (wire: string) => `
  import "simpler-forms";
  using SimplerForms;

  @Mapping.targets(Target)
  namespace Mappings { enum Target { xml, csv } }

  @Mapping.transforms(Transformation)
  namespace Transforms { enum Transformation { truncate: "truncate_string" } }

  namespace Forms { ${FORM} }

  namespace Wire {
    alias xml = Mappings.Target.xml;
    alias F = Forms.Example;
    ${wire}
  }
`;

async function document(wire: string, target = "xml") {
  const [{ program }, diagnostics] = await Tester.compileAndDiagnose(
    spec(wire),
  );
  expectDiagnosticEmpty(diagnostics);
  const [form] = program.resolveTypeReference("Forms.Example");
  const [member] = program.resolveTypeReference(`Mappings.Target.${target}`);
  return {
    program: program as Program,
    result: mappingDocument(
      program as Program,
      form as Model,
      member as EnumMember,
    ),
  };
}

describe("mappingDocument", () => {
  it("writes each target property's expression in root order", async () => {
    const { result } = await document(`
      @Mapping.for(xml, Forms.Example)
      model Root {
        @Mapping.from(Transform<Transforms.Transformation.truncate, F.title, #{ max_length: 60 }>)
        title?: string;
        @Mapping.from(Path<[F.applicant, Forms.Applicant.address, Forms.Address.state]>) state?: string;
        @Mapping.from("1.0") version: string;
      }
    `);
    expect(result.root?.name).toBe("Root");
    expect(result.diagnostics).toEqual([]);
    expect(result.document).toEqual({
      title: {
        $transform: {
          name: "truncate_string",
          value: { $get: "title" },
          params: { max_length: 60 },
        },
      },
      state: { $get: "applicant.address.state" },
      version: "1.0",
    });
  });

  it("writes object filled from object field with paths below that field", async () => {
    const { result } = await document(`
      model WireAddress { @Mapping.from(Forms.Address.state) state?: string; }
      model WireApplicant {
        @Mapping.from(Forms.Applicant.name) name?: string;
        @Mapping.from(Forms.Applicant.address) address?: WireAddress;
      }
      @Mapping.for(xml, Forms.Example)
      model Root { @Mapping.from(F.applicant) applicant?: WireApplicant; }
    `);
    expect(result.document).toEqual({
      applicant: {
        name: { $get: "applicant.name" },
        address: { state: { $get: "applicant.address.state" } },
      },
    });
  });

  it("writes list of objects as each with item-relative paths", async () => {
    const { result } = await document(`
      model WireContact {
        @Mapping.from(Forms.Contact.name) name?: string;
        @Mapping.from(Forms.Contact.phone) phone?: string;
      }
      @Mapping.for(xml, Forms.Example)
      model Root { @Mapping.from(F.contacts) contacts?: WireContact[]; }
    `);
    expect(result.document).toEqual({
      contacts: {
        $each: {
          items: { $get: "contacts" },
          return: { name: { $get: "name" }, phone: { $get: "phone" } },
        },
      },
    });
  });

  it("writes form field read inside list of objects as $$INPUT field", async () => {
    const { result } = await document(`
      model WireContact {
        @Mapping.from(Forms.Contact.name) name?: string;
        @Mapping.from(Path<[F.applicant, Forms.Applicant.name]>) organization?: string;
      }
      @Mapping.for(xml, Forms.Example)
      model Root { @Mapping.from(F.contacts) contacts?: WireContact[]; }
    `);
    expect(result.diagnostics).toEqual([]);
    expect(result.document).toEqual({
      contacts: {
        $each: {
          items: { $get: "contacts" },
          return: {
            name: { $get: "name" },
            organization: { $get: "$$INPUT.applicant.name" },
          },
        },
      },
    });
  });

  it.each([
    ["form field first", "F.title", "Forms.Contact.name"],
    ["item field first", "Forms.Contact.name", "F.title"],
  ])(
    "prefers link that reads list item over one that reads form (%s)",
    async (_, first, second) => {
      const { result } = await document(`
        model WireName {
          @Mapping.from(${first})
          @Mapping.from(${second})
          name?: string;
        }
        @Mapping.for(xml, Forms.Example)
        model Root {
          form?: WireName;
          @Mapping.from(F.contacts) contacts?: WireName[];
        }
      `);
      expect(result.diagnostics).toEqual([]);
      expect(result.document).toEqual({
        form: { name: { $get: "title" } },
        contacts: {
          $each: {
            items: { $get: "contacts" },
            return: { name: { $get: "name" } },
          },
        },
      });
    },
  );

  it("writes form field in list item's condition as $$INPUT field", async () => {
    const { result } = await document(`
      model WireContact {
        @Mapping.from(Forms.Contact.phone, When<Is<F.sameAddress, "eq", true>>)
        phone?: string;
      }
      @Mapping.for(xml, Forms.Example)
      model Root { @Mapping.from(F.contacts) contacts?: WireContact[]; }
    `);
    expect(result.diagnostics).toEqual([]);
    expect(result.document).toEqual({
      contacts: {
        $each: {
          items: { $get: "contacts" },
          return: {
            phone: {
              $if: {
                condition: {
                  $is: {
                    left: { $get: "$$INPUT.sameAddress" },
                    operator: "eq",
                    right: true,
                  },
                },
                then: { $get: "phone" },
              },
            },
          },
        },
      },
    });
  });

  it("writes form field read inside list item's object as $$INPUT field", async () => {
    const { result } = await document(`
      model WireOrganization { @Mapping.from(F.title) title?: string; }
      model WireContact {
        @Mapping.from(Forms.Contact.name) name?: string;
        organization?: WireOrganization;
      }
      @Mapping.for(xml, Forms.Example)
      model Root { @Mapping.from(F.contacts) contacts?: WireContact[]; }
    `);
    expect(result.document).toEqual({
      contacts: {
        $each: {
          items: { $get: "contacts" },
          return: {
            name: { $get: "name" },
            organization: { title: { $get: "$$INPUT.title" } },
          },
        },
      },
    });
  });

  it("writes form field inside each in object as $$INPUT path from form", async () => {
    const { result } = await document(`
      model WireApplicant {
        @Mapping.from(Each<Forms.Applicant.contacts, Forms.Applicant.name>)
        names?: string[];
      }
      @Mapping.for(xml, Forms.Example)
      model Root { @Mapping.from(F.applicant) applicant?: WireApplicant; }
    `);
    expect(result.document).toEqual({
      applicant: {
        names: {
          $each: {
            items: { $get: "applicant.contacts" },
            return: { $get: "$$INPUT.applicant.name" },
          },
        },
      },
    });
  });

  it("writes item of list into object with paths below item", async () => {
    const { result } = await document(`
      model WireContact { @Mapping.from(Forms.Contact.name) name?: string; }
      @Mapping.for(xml, Forms.Example)
      model Root { @Mapping.from(Item<F.contacts, 0>) lead?: WireContact; }
    `);
    expect(result.document).toEqual({
      lead: { name: { $get: "contacts[0].name" } },
    });
  });

  it("writes slice of list of objects as each over filter on index", async () => {
    const { result } = await document(`
      model WireContact { @Mapping.from(Forms.Contact.name) name?: string; }
      @Mapping.for(xml, Forms.Example)
      model Root { @Mapping.from(Slice<F.contacts, 1>) others?: WireContact[]; }
    `);
    expect(result.document).toEqual({
      others: {
        $each: {
          items: {
            $filter: {
              items: { $get: "contacts" },
              where: {
                $is: {
                  left: { $get: "$$INDEX" },
                  operator: "gte",
                  right: 1,
                },
              },
            },
          },
          return: { name: { $get: "name" } },
        },
      },
    });
  });

  it("writes wrapper's properties from parent's scope", async () => {
    const { result } = await document(`
      model Header { @Mapping.from(F.title) title?: string; }
      @Mapping.for(xml, Forms.Example)
      model Root { header: Header; }
    `);
    expect(result.document).toEqual({
      header: { title: { $get: "title" } },
    });
  });

  it("wraps property with condition in if", async () => {
    const { result } = await document(`
      @Mapping.for(xml, Forms.Example)
      model Root {
        @Mapping.from(F.codes, When<Answered<F.title>>) codes?: string[];
      }
    `);
    expect(result.document).toEqual({
      codes: {
        $if: {
          condition: {
            $and: [
              { $exists: { $get: "title" } },
              {
                $not: {
                  $is: {
                    left: { $get: "title" },
                    operator: "in",
                    right: [null, "", []],
                  },
                },
              },
            ],
          },
          then: { $get: "codes" },
        },
      },
    });
  });

  it("writes object from either field of if with else", async () => {
    const { result } = await document(`
      model WireAddress { @Mapping.from(Forms.Address.state) state?: string; }
      @Mapping.for(xml, Forms.Example)
      model Root {
        @Mapping.from(If<Is<F.sameAddress, "eq", true>, Path<[F.applicant, Forms.Applicant.address]>, F.mailing>)
        mailing?: WireAddress;
      }
    `);
    expect(result.document).toEqual({
      mailing: {
        $if: {
          condition: {
            $is: { left: { $get: "sameAddress" }, operator: "eq", right: true },
          },
          then: { state: { $get: "applicant.address.state" } },
          else: { state: { $get: "mailing.state" } },
        },
      },
    });
  });

  it.each([
    [
      "nested in then",
      `If<F.sameAddress, If<Is<F.title, "eq", "x">, F.mailing, Path<[F.applicant, Forms.Applicant.address]>>, null>`,
      (inner: unknown) => ({ then: inner, else: null }),
    ],
    [
      "nested in else",
      `If<F.sameAddress, null, If<Is<F.title, "eq", "x">, F.mailing, Path<[F.applicant, Forms.Applicant.address]>>>`,
      (inner: unknown) => ({ then: null, else: inner }),
    ],
  ])(
    "writes object from each branch of nested if (%s)",
    async (_, expression, branches) => {
      const { result } = await document(`
        model WireAddress { @Mapping.from(Forms.Address.state) state?: string; }
        @Mapping.for(xml, Forms.Example)
        model Root { @Mapping.from(${expression}) mailing?: WireAddress; }
      `);
      expect(result.document).toEqual({
        mailing: {
          $if: {
            condition: { $get: "sameAddress" },
            ...branches({
              $if: {
                condition: {
                  $is: { left: { $get: "title" }, operator: "eq", right: "x" },
                },
                then: { state: { $get: "mailing.state" } },
                else: { state: { $get: "applicant.address.state" } },
              },
            }),
          },
        },
      });
    },
  );

  it("writes literal else of if on object target", async () => {
    const { result } = await document(`
      model WireAddress { @Mapping.from(Forms.Address.state) state?: string; }
      @Mapping.for(xml, Forms.Example)
      model Root {
        @Mapping.from(If<Is<F.sameAddress, "eq", true>, Then = F.mailing, Else = null>)
        mailing?: WireAddress;
      }
    `);
    expect(result.document).toEqual({
      mailing: {
        $if: {
          condition: {
            $is: { left: { $get: "sameAddress" }, operator: "eq", right: true },
          },
          then: { state: { $get: "mailing.state" } },
          else: null,
        },
      },
    });
  });

  it.each([
    ["Transform", "Transform<Transforms.Transformation.truncate, F.mailing>"],
    ["Lookup", `Lookup<F.mailing, In = #{ a: "b" }>`],
  ])("reports %s on object target", async (template, expression) => {
    const [{ program }, diagnostics] = await Tester.compileAndDiagnose(
      spec(`
        model WireAddress { @Mapping.from(Forms.Address.state) state?: string; }
        @Mapping.for(xml, Forms.Example)
        model Root { @Mapping.from(${expression}) addr?: WireAddress; }
      `),
    );
    expectDiagnostics(diagnostics, {
      code: "simpler-forms/mapping-from-object-value",
      message: `In mapping xml, Root.addr is an object, so it can't be filled from a ${template}. Fill it from a field, and apply the ${template} to its properties.`,
    });
    const [form] = program.resolveTypeReference("Forms.Example");
    const [xml] = program.resolveTypeReference("Mappings.Target.xml");
    expect(
      mappingDocument(program, form as Model, xml as EnumMember).document,
    ).toEqual({});
  });

  it("reads @Mapping.from added with augment decorator", async () => {
    const { result } = await document(`
      @Mapping.for(xml, Forms.Example)
      model Root { name?: string; }
      @@Mapping.from(Root.name, Path<[F.applicant, Forms.Applicant.name]>);
    `);
    expect(result.diagnostics).toEqual([]);
    expect(result.document).toEqual({ name: { $get: "applicant.name" } });
  });

  it("reads @Mapping.from on templated model's instance", async () => {
    const { result } = await document(`
      model WireContact<T> { @Mapping.from(Forms.Contact.name) name?: T; }
      @Mapping.for(xml, Forms.Example)
      model Root { @Mapping.from(F.contacts) contacts?: WireContact<string>[]; }
    `);
    expect(result.document).toEqual({
      contacts: {
        $each: {
          items: { $get: "contacts" },
          return: { name: { $get: "name" } },
        },
      },
    });
  });

  it("names keys and field paths with name option", async () => {
    const [{ program }] = await Tester.compileAndDiagnose(
      spec(`
        model WireAddress { @Mapping.from(Forms.Address.state) state?: string; }
        @Mapping.for(xml, Forms.Example)
        model Root { @Mapping.from(F.mailing) mailingAddress?: WireAddress; }
      `),
    );
    const [form] = program.resolveTypeReference("Forms.Example");
    const [xml] = program.resolveTypeReference("Mappings.Target.xml");
    const { document } = mappingDocument(
      program,
      form as Model,
      xml as EnumMember,
      { name: (p) => p.name.toUpperCase() },
    );
    expect(document).toEqual({
      MAILINGADDRESS: { STATE: { $get: "MAILING.STATE" } },
    });
  });

  it("returns no document for target no root maps form into", async () => {
    const { result } = await document(
      `@Mapping.for(xml, Forms.Example) model Root { @Mapping.from(F.title) title?: string; }`,
      "csv",
    );
    expect(result).toEqual({ diagnostics: [] });
  });

  it("reports list field mapped to single value in list item", async () => {
    const [{ program }] = await Tester.compileAndDiagnose(
      spec(`
        model WireContact {
          @Mapping.from(Forms.Contact.name) name?: string;
          @Mapping.from(F.codes) code?: string;
        }
        @Mapping.for(xml, Forms.Example)
        model Root { @Mapping.from(F.contacts) contacts?: WireContact[]; }
      `),
    );
    const [form] = program.resolveTypeReference("Forms.Example");
    const [xml] = program.resolveTypeReference("Mappings.Target.xml");
    const result = mappingDocument(program, form as Model, xml as EnumMember);
    expect(result.document).toEqual({
      contacts: {
        $each: {
          items: { $get: "contacts" },
          return: { name: { $get: "name" } },
        },
      },
    });
    expect(result.diagnostics.map((d) => d.message)).toEqual([
      "In mapping xml, WireContact.code is a single value but codes, which fills it, is a list.",
    ]);
  });

  it("leaves out property whose field shape doesn't match", async () => {
    const [{ program }] = await Tester.compileAndDiagnose(
      spec(`
        @Mapping.for(xml, Forms.Example)
        model Root {
          @Mapping.from(F.codes) code?: string;
          @Mapping.from(F.title) title?: string;
        }
      `),
    );
    const [form] = program.resolveTypeReference("Forms.Example");
    const [xml] = program.resolveTypeReference("Mappings.Target.xml");
    const result = mappingDocument(program, form as Model, xml as EnumMember);
    expect(result.document).toEqual({ title: { $get: "title" } });
    expect(result.diagnostics.map((d) => d.code)).toEqual([
      "simpler-forms/mapping-from-cardinality-mismatch",
    ]);
  });

  it.each([
    ["list of lists", "F.matrix", "string[][]", { $get: "matrix" }],
    ["record", "F.extra", "Record<string>", { $get: "extra" }],
    [
      "item of list of lists",
      "Item<F.matrix, 0>",
      "string[]",
      { $get: "matrix[0]" },
    ],
  ])("writes %s as value", async (_, from, type, expected) => {
    const { result } = await document(`
      @Mapping.for(xml, Forms.Example)
      model Root { @Mapping.from(${from}) value?: ${type}; }
    `);
    expect(result.diagnostics).toEqual([]);
    expect(result.document).toEqual({ value: expected });
  });

  it.each([
    [
      "object field on value",
      "@Mapping.from(F.applicant) value?: string;",
      "mapping-from-object-mismatch",
    ],
    [
      "value field on object",
      "@Mapping.from(F.title) value?: WireAddress;",
      "mapping-from-object-mismatch",
    ],
    [
      "Transform in If on object",
      "@Mapping.from(If<F.sameAddress, Then = Transform<Transforms.Transformation.truncate, F.mailing>, Else = F.mailing>) value?: WireAddress;",
      "mapping-from-object-value",
    ],
    [
      "else of other shape",
      "@Mapping.from(If<F.sameAddress, Then = F.mailing, Else = F.title>) value?: WireAddress;",
      "mapping-else-shape-mismatch",
    ],
    [
      "nested if of other shapes",
      '@Mapping.from(If<F.sameAddress, If<Is<F.title, "eq", "x">, F.mailing, F.title>, F.mailing>) value?: WireAddress;',
      "mapping-else-shape-mismatch",
    ],
    [
      "value field after literal then",
      "@Mapping.from(If<F.sameAddress, null, F.title>) value?: WireAddress;",
      "mapping-from-object-mismatch",
    ],
  ])("leaves out and reports %s", async (_, property, code) => {
    const [{ program }, diagnostics] = await Tester.compileAndDiagnose(
      spec(`
        model WireAddress { @Mapping.from(Forms.Address.state) state?: string; }
        @Mapping.for(xml, Forms.Example)
        model Root { ${property} }
      `),
    );
    expectDiagnostics(diagnostics, { code: `simpler-forms/${code}` });
    const [form] = program.resolveTypeReference("Forms.Example");
    const [xml] = program.resolveTypeReference("Mappings.Target.xml");
    expect(
      mappingDocument(program, form as Model, xml as EnumMember).document,
    ).toEqual({});
  });

  it.each([
    [
      "list of values filled from list of objects",
      "@Mapping.from(F.contacts) value?: string[];",
      "Root.value is a list of values but contacts, which fills it, is a list of objects.",
    ],
    [
      "list of objects filled from list of values",
      "@Mapping.from(F.codes) value?: WireAddress[];",
      "Root.value is a list of objects but codes, which fills it, is a list of values.",
    ],
  ])("names what each list contains (%s)", async (_, property, message) => {
    const [, diagnostics] = await Tester.compileAndDiagnose(
      spec(`
        model WireAddress { @Mapping.from(Forms.Address.state) state?: string; }
        @Mapping.for(xml, Forms.Example)
        model Root { ${property} }
      `),
    );
    expectDiagnostics(diagnostics, {
      code: "simpler-forms/mapping-from-object-mismatch",
      message: `In mapping xml, ${message}`,
    });
  });

  it("writes object from field that allows null with paths below it", async () => {
    const { result } = await document(`
      model WireSponsor { @Mapping.from(Forms.Applicant.name) name?: string; }
      @Mapping.for(xml, Forms.Example)
      model Root { @Mapping.from(F.sponsor) sponsor?: WireSponsor; }
    `);
    expect(result.document).toEqual({
      sponsor: { name: { $get: "sponsor.name" } },
    });
  });

  it("reports error in @Mapping.from before one that resolves", async () => {
    const [, diagnostics] = await Tester.compileAndDiagnose(
      spec(`
        @Mapping.for(xml, Forms.Example)
        model Root {
          @Mapping.from(F.title, When<F.title>)
          @Mapping.from(F.title)
          title?: string;
        }
      `),
    );
    expectDiagnostics(diagnostics, {
      code: "simpler-forms/expression-condition-not-boolean",
    });
  });
});

describe("mappingDocument for target several forms fill", () => {
  const program = async (wire: string) => {
    const [{ program }, diagnostics] = await Tester.compileAndDiagnose(`
      import "simpler-forms";
      using SimplerForms;

      @Mapping.targets(Target)
      namespace Mappings { enum Target { xml } }

      namespace Forms {
        model Person { name?: string; }
        ${formMeta("a")}
        model A { title?: string; person?: Person; }
        ${formMeta("b")}
        model B { heading?: string; person?: Person; }
      }

      namespace Wire {
        alias xml = Mappings.Target.xml;
        ${wire}
      }
    `);
    return { program: program as Program, diagnostics };
  };
  const documentOf = (p: Program, form: string) => {
    const [model] = p.resolveTypeReference(`Forms.${form}`);
    const [xml] = p.resolveTypeReference("Mappings.Target.xml");
    return mappingDocument(p, model as Model, xml as EnumMember);
  };

  it.each([
    ["A", { who: { $get: "person.name" } }],
    ["B", { who: { $get: "heading" } }],
  ])("reads route only in form it starts from (%s)", async (form, expected) => {
    const { program: p, diagnostics } = await program(`
      @Mapping.for(xml, Forms.A)
      @Mapping.for(xml, Forms.B)
      model Common {
        @Mapping.from(Path<[Forms.A.person, Forms.Person.name]>)
        @Mapping.from(Forms.B.heading)
        who?: string;
      }
    `);
    expectDiagnosticEmpty(diagnostics);
    expect(documentOf(p, form).document).toEqual(expected);
  });
});

describe("mappingDocument root reading form", () => {
  const compile = (wire: string) =>
    Tester.compileAndDiagnose(spec(`@Mapping.for(xml, Forms.Example) ${wire}`));

  it.each([
    [
      "root",
      "model Root { @Mapping.from(Forms.Applicant.name) name?: string; }",
    ],
    [
      "wrapper",
      `model Header { @Mapping.from(Forms.Applicant.name) name?: string; }
       model Root { header: Header; }`,
    ],
  ])("reports nested model's field (%s)", async (_, wire) => {
    const [, diagnostics] = await compile(wire);
    expectDiagnostics(diagnostics, {
      code: "simpler-forms/mapping-from-unresolved",
    });
  });

  it.each([
    [
      "step outside previous model",
      "Path<[F.applicant, Forms.Contact.name]>",
      "expression-path-step-unrelated",
    ],
    ["type route", "F.applicant::type.name", "expression-type-route"],
  ])(
    "reports path that doesn't name nested field (%s)",
    async (_, from, code) => {
      const [, diagnostics] = await compile(
        `model Root { @Mapping.from(${from}) name?: string; }`,
      );
      expectDiagnostics(diagnostics, { code: `simpler-forms/${code}` });
    },
  );

  it.each([
    [
      "object's field",
      `model WireApplicant { @Mapping.from(Forms.Address.state) state?: string; }
       model Root { @Mapping.from(F.applicant) applicant?: WireApplicant; }`,
    ],
    [
      "form's field inside list item",
      `model WireContact { @Mapping.from(Forms.Applicant.name) name?: string; }
       model Root { @Mapping.from(F.contacts) contacts?: WireContact[]; }`,
    ],
  ])("reports field below scope without Path (%s)", async (_, wire) => {
    const [, diagnostics] = await compile(wire);
    expectDiagnostics(diagnostics, {
      code: "simpler-forms/mapping-from-unresolved",
    });
  });

  it("reads path from form's own field", async () => {
    const { result } = await document(`
      @Mapping.for(xml, Forms.Example)
      model Root { @Mapping.from(Path<[F.applicant, Forms.Applicant.name]>) name?: string; }
    `);
    expect(result.document).toEqual({ name: { $get: "applicant.name" } });
  });
});

describe("Mapping.Item and Mapping.Slice", () => {
  /** The mapping document and compiler diagnostics for one `@Mapping.from` expression. */
  const map = async (from: string) => {
    const target = from.includes("Item")
      ? "lead?: WireContact"
      : "others?: WireContact[]";
    const [{ program }, diagnostics] = await Tester.compileAndDiagnose(
      spec(`
        model WireContact { @Mapping.from(Forms.Contact.name) name?: string; }
        @Mapping.for(xml, Forms.Example)
        model Root { @Mapping.from(${from}) ${target}; }
      `),
    );
    const [form] = program.resolveTypeReference("Forms.Example");
    const [member] = program.resolveTypeReference("Mappings.Target.xml");
    const result = mappingDocument(
      program as Program,
      form as Model,
      member as EnumMember,
    );
    return { diagnostics, result };
  };

  it.each([
    ["Mapping.Item", "Mapping.Item<F.contacts, 0>", "Item<F.contacts, 0>"],
    ["Mapping.Slice", "Mapping.Slice<F.contacts, 1>", "Slice<F.contacts, 1>"],
    [
      "Mapping.Slice with stop",
      "Mapping.Slice<F.contacts, 1, 3>",
      "Slice<F.contacts, 1, 3>",
    ],
  ])(
    "writes same document as expression template (%s)",
    async (_, alias, template) => {
      const [deprecated, current] = await Promise.all([
        map(alias),
        map(template),
      ]);
      expectDiagnosticEmpty(current.diagnostics);
      expect(deprecated.result.diagnostics).toEqual([]);
      expect(deprecated.result.document).toEqual(current.result.document);
    },
  );

  it.each([
    ["Mapping.Item", "Mapping.Item<F.contacts, 0>", /Use Item<…> instead/],
    ["Mapping.Slice", "Mapping.Slice<F.contacts, 1>", /Use Slice<…> instead/],
  ])("warns that alias is deprecated (%s)", async (_, from, message) => {
    const { diagnostics } = await map(from);
    expectDiagnostics(diagnostics, { code: "deprecated", message });
  });
});
