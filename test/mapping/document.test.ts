import type { EnumMember, Model, Program } from "@typespec/compiler";
import { expectDiagnosticEmpty } from "@typespec/compiler/testing";
import { describe, expect, it } from "vitest";
import { mappingDocument } from "../../src/mapping/index.js";
import { Tester, formMeta } from "../tester.js";

/** A form with a nested applicant and a list of contacts, for a root to map. */
const FORM = `
  model Address { state?: string; country?: string; }
  model Applicant { name?: string; address?: Address; }
  model Contact { name?: string; phone?: string; }
  ${formMeta("example")}
  model Example {
    title?: string;
    sameAddress?: boolean;
    applicant?: Applicant;
    mailing?: Address;
    contacts?: Contact[];
    codes?: string[];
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
        @Mapping.from(F.applicant::type.address::type.state) state?: string;
        @Mapping.from("1.0") version: string;
      }
    `);
    expect(result.root?.name).toBe("Root");
    expect(result.diagnostics).toEqual([]);
    expect(result.document).toEqual({
      title: {
        $transform: {
          name: "truncate_string",
          value: { $field: "title" },
          params: { max_length: 60 },
        },
      },
      state: { $field: "applicant.address.state" },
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
        name: { $field: "applicant.name" },
        address: { state: { $field: "applicant.address.state" } },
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
          items: { $field: "contacts" },
          map: { name: { $field: "name" }, phone: { $field: "phone" } },
        },
      },
    });
  });

  it("writes form field read inside list of objects as $$ROOT field", async () => {
    const { result } = await document(`
      model WireContact {
        @Mapping.from(Forms.Contact.name) name?: string;
        @Mapping.from(F.applicant::type.name) organization?: string;
      }
      @Mapping.for(xml, Forms.Example)
      model Root { @Mapping.from(F.contacts) contacts?: WireContact[]; }
    `);
    expect(result.diagnostics).toEqual([]);
    expect(result.document).toEqual({
      contacts: {
        $each: {
          items: { $field: "contacts" },
          map: {
            name: { $field: "name" },
            organization: { $field: "$$ROOT.applicant.name" },
          },
        },
      },
    });
  });

  it("writes form field in list item's condition as $$ROOT field", async () => {
    const { result } = await document(`
      model WireContact {
        @Mapping.when(Compare<F.sameAddress, "=", true>)
        @Mapping.from(Forms.Contact.phone)
        phone?: string;
      }
      @Mapping.for(xml, Forms.Example)
      model Root { @Mapping.from(F.contacts) contacts?: WireContact[]; }
    `);
    expect(result.diagnostics).toEqual([]);
    expect(result.document).toEqual({
      contacts: {
        $each: {
          items: { $field: "contacts" },
          map: {
            phone: {
              $when: {
                condition: {
                  $compare: {
                    value: { $field: "$$ROOT.sameAddress" },
                    op: "=",
                    to: true,
                  },
                },
                then: { $field: "phone" },
              },
            },
          },
        },
      },
    });
  });

  it("writes form field read inside list item's object as $$ROOT field", async () => {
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
          items: { $field: "contacts" },
          map: {
            name: { $field: "name" },
            organization: { title: { $field: "$$ROOT.title" } },
          },
        },
      },
    });
  });

  it("writes item of list into object with paths below item", async () => {
    const { result } = await document(`
      model WireContact { @Mapping.from(Forms.Contact.name) name?: string; }
      @Mapping.for(xml, Forms.Example)
      model Root { @Mapping.from(Mapping.Item<F.contacts, 0>) lead?: WireContact; }
    `);
    expect(result.document).toEqual({
      lead: { name: { $field: "contacts[0].name" } },
    });
  });

  it("writes wrapper's properties from parent's scope", async () => {
    const { result } = await document(`
      model Header { @Mapping.from(F.title) title?: string; }
      @Mapping.for(xml, Forms.Example)
      model Root { header: Header; }
    `);
    expect(result.document).toEqual({
      header: { title: { $field: "title" } },
    });
  });

  it("wraps property with condition in when", async () => {
    const { result } = await document(`
      @Mapping.for(xml, Forms.Example)
      model Root {
        @Mapping.when(Answered<F.title>)
        @Mapping.from(F.codes) codes?: string[];
      }
    `);
    expect(result.document).toEqual({
      codes: {
        $when: {
          condition: {
            $and: [
              { $exists: { $field: "title" } },
              {
                $not: {
                  $compare: {
                    value: { $field: "title" },
                    op: "in",
                    to: [null, "", []],
                  },
                },
              },
            ],
          },
          then: { $field: "codes" },
        },
      },
    });
  });

  it("writes object from either field of when with else", async () => {
    const { result } = await document(`
      model WireAddress { @Mapping.from(Forms.Address.state) state?: string; }
      @Mapping.for(xml, Forms.Example)
      model Root {
        @Mapping.from(When<Compare<F.sameAddress, "=", true>, F.applicant::type.address, F.mailing>)
        mailing?: WireAddress;
      }
    `);
    expect(result.document).toEqual({
      mailing: {
        $when: {
          condition: {
            $compare: { value: { $field: "sameAddress" }, op: "=", to: true },
          },
          then: { state: { $field: "applicant.address.state" } },
          else: { state: { $field: "mailing.state" } },
        },
      },
    });
  });

  it("reads @Mapping.from added with augment decorator", async () => {
    const { result } = await document(`
      @Mapping.for(xml, Forms.Example)
      model Root { name?: string; }
      @@Mapping.from(Root.name, F.applicant::type.name);
    `);
    expect(result.diagnostics).toEqual([]);
    expect(result.document).toEqual({ name: { $field: "applicant.name" } });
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
          items: { $field: "contacts" },
          map: { name: { $field: "name" } },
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
      MAILINGADDRESS: { STATE: { $field: "MAILING.STATE" } },
    });
  });

  it("returns no document for target no root maps form into", async () => {
    const { result } = await document(
      `@Mapping.for(xml, Forms.Example) model Root { @Mapping.from(F.title) title?: string; }`,
      "csv",
    );
    expect(result).toEqual({ diagnostics: [] });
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
    expect(result.document).toEqual({ title: { $field: "title" } });
    expect(result.diagnostics.map((d) => d.code)).toEqual([
      "simpler-forms/mapping-from-cardinality-mismatch",
    ]);
  });
});
