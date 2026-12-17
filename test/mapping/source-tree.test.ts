import type {
  EnumMember,
  Model,
  ModelProperty,
  Program,
} from "@typespec/compiler";
import {
  expectDiagnosticEmpty,
  expectDiagnostics,
} from "@typespec/compiler/testing";
import { describe, expect, it } from "vitest";
import { resolveMappingProperty } from "../../src/mapping/property.js";
import {
  type MappingNode,
  resolveMappingFrom,
} from "../../src/mapping/source-tree.js";
import { Tester, formMeta } from "../tester.js";

/** A form with a list of nested contacts, to map into `WIRE`. */
const FORM = `
  @Meta.question(#{ id: "person/name" })
  model PersonName { firstName: string; lastName: string; }
  model ContactInfo { phone?: string; email?: string; }
  model KeyContact { name: PersonName; contact: ContactInfo; }
  ${formMeta("contacts")}
  model ContactsForm { applicant: string; contacts: KeyContact[]; }
`;

/** The same form with no contacts, for targets of a different shape. */
const PLAIN_FORM = `
  @Meta.question(#{ id: "person/name" })
  model PersonName { firstName: string; lastName: string; }
  ${formMeta("contacts")}
  model ContactsForm { applicant: string; }
`;

const WIRE = `
  model Name {
    @Mapping.from(Forms.PersonName.firstName) first: string;
    @Mapping.from(Forms.PersonName.lastName) last: string;
  }
  model Contact {
    @Mapping.from(Forms.KeyContact.name) contactName: Name;
    @Mapping.from(Path<[Forms.KeyContact.contact, Forms.ContactInfo.phone]>)
    phone?: string;
    @Mapping.from(Path<[Forms.KeyContact.contact, Forms.ContactInfo.email]>)
    email?: string;
  }
  @Mapping.for(Mappings.Target.xml, Forms.ContactsForm)
  model Root {
    @Mapping.from(Forms.ContactsForm.applicant) applicant: string;
    @Mapping.from(Forms.ContactsForm.contacts) contacts: Contact[];
  }
`;

const spec = (wire = WIRE, form = FORM, { declare = true } = {}) => `
  import "simpler-forms";
  using SimplerForms;

  ${declare ? "@Mapping.targets(Target)" : ""}
  namespace Mappings {
    enum Target { xml, csv }
  }

  namespace Wire { ${wire} }
  namespace Forms { ${form} }
`;

const members = (program: Program) => {
  const [form] = program.resolveTypeReference("Forms.ContactsForm");
  const [xml] = program.resolveTypeReference("Mappings.Target.xml");
  return { form: form as Model, xml: xml as EnumMember };
};

/** Each node as `source -> target (kind)`, children indented below it. */
const outline = (nodes: MappingNode[], depth = 0): string[] =>
  nodes.flatMap((node) => [
    `${"  ".repeat(depth)}${node.sourcePath.join(".")} -> ${
      node.target ? `${node.target.model?.name}.${node.target.name}` : "-"
    } (${node.kind})`,
    ...outline(node.children, depth + 1),
  ]);

describe("resolveMappingFrom", () => {
  it("resolves fields below each parent's field, groups included", async () => {
    const [{ program }, diagnostics] = await Tester.compileAndDiagnose(spec());
    expectDiagnosticEmpty(diagnostics);
    const { form, xml } = members(program);
    const from = resolveMappingFrom(program, form, xml);
    expect(from?.problems).toEqual([]);
    expect(from?.resolved.target.name).toBe("Root");
    expect(outline(from!.resolved.children)).toEqual([
      "applicant -> Root.applicant (leaf)",
      "contacts -> Root.contacts (array)",
      "  contacts.name -> Contact.contactName (object)",
      "    contacts.name.firstName -> Name.first (leaf)",
      "    contacts.name.lastName -> Name.last (leaf)",
      "  contacts.contact -> - (group)",
      "    contacts.contact.phone -> Contact.phone (leaf)",
      "    contacts.contact.email -> Contact.email (leaf)",
    ]);
  });

  it("is undefined for unmapped form", async () => {
    const { program } = await Tester.compile(
      spec(
        WIRE.replace(
          "@Mapping.for(Mappings.Target.xml, Forms.ContactsForm)",
          "",
        ),
      ),
    );
    const { form, xml } = members(program);
    expect(resolveMappingFrom(program, form, xml)).toBeUndefined();
  });

  it("reports a wrapper element, which rules keyed by the form's properties cannot write", async () => {
    const [{ program }, diagnostics] = await Tester.compileAndDiagnose(
      spec(
        `
        model Profile {
          @Mapping.from(Forms.ContactsForm.applicant) applicant: string;
        }
        @Mapping.for(Mappings.Target.xml, Forms.ContactsForm)
        model Root { profile: Profile; }
      `,
        PLAIN_FORM,
      ),
    );
    const { form, xml } = members(program);
    const from = resolveMappingFrom(program, form, xml)!;
    expect(from.resolved.children).toEqual([]);
    expect(from.problems.map((p) => p.code)).toEqual([
      "simpler-forms/mapping-from-wrapper",
    ]);
    // An emitter whose output cannot hold a wrapper reports it; compiling does not.
    expect(diagnostics).toEqual([]);
  });

  it("reports a field that is not below the parent's", async () => {
    const [{ program }, diagnostics] = await Tester.compileAndDiagnose(
      spec(
        `
        model Other { name: string; }
        @Mapping.for(Mappings.Target.xml, Forms.ContactsForm)
        model Root {
          @Mapping.from(Wire.Other.name) first: string;
        }
      `,
        PLAIN_FORM,
      ),
    );
    const { form, xml } = members(program);
    expect(
      resolveMappingFrom(program, form, xml)!.problems.map((p) => p.code),
    ).toEqual(["simpler-forms/mapping-from-unresolved"]);
    expectDiagnostics(diagnostics, {
      code: "simpler-forms/mapping-from-unresolved",
    });
  });

  it("takes, of several sources, the one below the parent's field", async () => {
    const { program } = await Tester.compile(
      spec(
        WIRE.replace(
          "@Mapping.from(Forms.PersonName.firstName) first",
          "@Mapping.from(Forms.OtherName.given)\n    @Mapping.from(Forms.PersonName.firstName) first",
        ),
        `${FORM} model OtherName { given: string; }`,
      ),
    );
    const { form, xml } = members(program);
    const from = resolveMappingFrom(program, form, xml)!;
    expect(from.problems).toEqual([]);
    expect(outline(from.resolved.children)).toContain(
      "    contacts.name.firstName -> Name.first (leaf)",
    );
  });

  it("reads paths into nested fields", async () => {
    const [{ program }, diagnostics] = await Tester.compileAndDiagnose(
      spec(
        `
        @Mapping.for(Mappings.Target.xml, Forms.ContactsForm)
        model Root {
          @Mapping.from(Path<[Forms.ContactsForm.lead, Forms.Lead.name, Forms.PersonName.firstName]>) leadFirst: string;
        }
      `,
        `${FORM} model Lead { name: PersonName; }`.replace(
          "contacts: KeyContact[];",
          "contacts: KeyContact[]; lead: Lead;",
        ),
      ),
    );
    expectDiagnosticEmpty(diagnostics);
    const { form, xml } = members(program);
    expect(
      outline(resolveMappingFrom(program, form, xml)!.resolved.children),
    ).toEqual([
      "lead -> - (group)",
      "  lead.name -> - (group)",
      "    lead.name.firstName -> Root.leadFirst (leaf)",
    ]);
  });
});

describe("@Mapping.for", () => {
  it("reports mapping no namespace declares", async () => {
    const diagnostics = await Tester.diagnose(
      spec(WIRE, FORM, { declare: false }),
    );
    expectDiagnostics(diagnostics, {
      code: "simpler-forms/mapping-target-undeclared",
    });
  });

  it("accepts declared mapping", async () => {
    expectDiagnosticEmpty(await Tester.diagnose(spec()));
  });

  it("maps nested model the same way in each mapping that uses it", async () => {
    const [{ program }, diagnostics] = await Tester.compileAndDiagnose(
      spec(
        `${WIRE}
        @Mapping.for(Mappings.Target.csv, Forms.ContactsForm)
        model Row { @Mapping.from(Forms.ContactsForm.contacts) contacts: Contact[]; }`,
      ),
    );
    expectDiagnosticEmpty(diagnostics);
    const [form] = program.resolveTypeReference("Forms.ContactsForm");
    const outlines = ["xml", "csv"].map((name) => {
      const [member] = program.resolveTypeReference(`Mappings.Target.${name}`);
      return outline(
        resolveMappingFrom(program, form as Model, member as EnumMember)!
          .resolved.children,
      ).filter((line) => line.startsWith("  "));
    });
    expect(outlines[1]).toEqual(outlines[0]);
    expect(outlines[0]).toContain(
      "    contacts.name.firstName -> Name.first (leaf)",
    );
  });

  it("reports second root for same form and mapping", async () => {
    const diagnostics = await Tester.diagnose(
      spec(
        `${WIRE}
        @Mapping.for(Mappings.Target.xml, Forms.ContactsForm)
        model OtherRoot { @Mapping.from(Forms.ContactsForm.applicant) name: string; }`,
      ),
    );
    expectDiagnostics(diagnostics, {
      code: "simpler-forms/mapping-root-duplicate",
      message:
        "OtherRoot is a root of ContactsForm's mapping xml, but Root already is. Keep one @Mapping.for(xml, ContactsForm).",
    });
  });

  it("accepts roots of two forms that share a name", async () => {
    const diagnostics = await Tester.diagnose(
      spec(
        `${WIRE}
        @Mapping.for(Mappings.Target.xml, Forms.Other.ContactsForm)
        model OtherRoot { @Mapping.from(Forms.Other.ContactsForm.title) title: string; }`,
        `${FORM}
        namespace Other {
          ${formMeta("other")}
          model ContactsForm { title: string; }
        }`,
      ),
    );
    expectDiagnosticEmpty(diagnostics);
  });

  it("accepts nested model used by two roots of one mapping", async () => {
    const diagnostics = await Tester.diagnose(
      spec(
        `${WIRE}
        @Mapping.for(Mappings.Target.xml, Forms.OtherForm)
        model OtherRoot { @Mapping.from(Forms.OtherForm.contacts) contacts: Contact[]; }`,
        `${FORM}
        ${formMeta("other")}
        model OtherForm { contacts: KeyContact[]; }`,
      ),
    );
    expectDiagnosticEmpty(diagnostics);
  });
});

describe("Item and Slice in @Mapping.from", () => {
  const LIST_FORM = `
    @Meta.question(#{ id: "person/name" })
    model PersonName { firstName: string; lastName: string; }
    model Site { name: string; }
    ${formMeta("contacts")}
    model ContactsForm { applicant: string; types?: string[]; sites?: Site[]; }
  `;
  const root = (elements: string) => `
    model WireSite {
      @Mapping.from(Forms.Site.name) name: string;
    }
    @Mapping.for(Mappings.Target.xml, Forms.ContactsForm)
    model Root { ${elements} }
  `;
  const resolve = async (elements: string) => {
    const [{ program }, diagnostics] = await Tester.compileAndDiagnose(
      spec(root(elements), LIST_FORM),
    );
    const { form, xml } = members(program);
    return {
      program,
      diagnostics,
      from: resolveMappingFrom(program, form, xml)!,
    };
  };

  it("fills targets from one item, or a slice, of a list field", async () => {
    const { diagnostics, from } = await resolve(`
      @Mapping.from(Item<Forms.ContactsForm.types, 0>) code1?: string;
      @Mapping.from(Item<Forms.ContactsForm.types, -1>) last?: string;
      @Mapping.from(Slice<Forms.ContactsForm.types, 0, 2>) firstTwo?: string[];
      @Mapping.from(Item<Forms.ContactsForm.sites, 0>) primary?: WireSite;
      @Mapping.from(Slice<Forms.ContactsForm.sites, 1>) others?: WireSite[];
    `);
    expect(diagnostics).toEqual([]);
    expect(from.problems).toEqual([]);
    expect(outline(from.resolved.children)).toEqual([
      "types -> Root.code1 (leaf)",
      "types -> Root.last (leaf)",
      "types -> Root.firstTwo (array)",
      "sites -> Root.primary (object)",
      "  sites.name -> WireSite.name (leaf)",
      "sites -> Root.others (array)",
      "  sites.name -> WireSite.name (leaf)",
    ]);
    expect(from.resolved.children.map((node) => node.select)).toEqual([
      { index: 0 },
      { index: -1 },
      { start: 0, stop: 2 },
      { index: 0 },
      { start: 1 },
    ]);
  });

  it("resolves each property's field and selection", async () => {
    const { program } = await resolve(`
      @Mapping.from(Item<Forms.ContactsForm.types, 1>) code2?: string;
    `);
    const [code2] = program.resolveTypeReference("Wire.Root.code2");
    const { form, xml } = members(program);
    const { from } = resolveMappingProperty(
      program,
      code2 as ModelProperty,
      form,
      xml,
    );
    expect(from?.kind === "field" && [from.property.name, from.select]).toEqual(
      ["types", { index: 1 }],
    );
  });

  it.each([
    [
      "an item of a field that isn't a list",
      "@Mapping.from(Item<Forms.ContactsForm.applicant, 0>) code?: string;",
      "simpler-forms/expression-not-a-list",
    ],
    [
      "a slice filling a single element",
      "@Mapping.from(Slice<Forms.ContactsForm.types, 1>) code?: string;",
      "simpler-forms/mapping-from-cardinality-mismatch",
    ],
    [
      "an item filling a list",
      "@Mapping.from(Item<Forms.ContactsForm.types, 0>) codes?: string[];",
      "simpler-forms/mapping-from-cardinality-mismatch",
    ],
  ])("reports %s", async (_, elements, code) => {
    const { diagnostics } = await resolve(elements);
    expectDiagnostics(diagnostics, { code });
  });

  it("rejects @Mapping.from on a target model", async () => {
    const [, diagnostics] = await Tester.compileAndDiagnose(
      spec(
        `@Mapping.from(Item<Forms.ContactsForm.types, 0>)
         model Root {}`,
        LIST_FORM,
      ),
    );
    expectDiagnostics(diagnostics, { code: "decorator-wrong-target" });
  });

  it("rejects an index that isn't a whole number", async () => {
    const { diagnostics } = await resolve(`
      @Mapping.from(Item<Forms.ContactsForm.types, "first">) code?: string;
    `);
    expectDiagnostics(diagnostics, { code: "invalid-argument" });
  });
});

describe("If with else in @Mapping.from", () => {
  const SAME_AS_FORM = `
    model Person { name?: string; }
    model Contact { name?: string; }
    ${formMeta("contacts")}
    model ContactsForm {
      applicant: string;
      nickname?: string;
      same?: boolean;
      director?: Person;
      contact?: Person;
      liaison?: Contact;
      names?: string[];
    }
  `;
  const ifElse = (form: string, then: string, otherwise: string) =>
    `If<Is<Forms.${form}.same, "eq", true>, ${then}, ${otherwise}>`;
  const root = (elements: string) => `
    model WirePerson { @Mapping.from(Forms.Person.name) name?: string; }
    @Mapping.for(Mappings.Target.xml, Forms.ContactsForm)
    model Root { ${elements} }
  `;
  const compile = (elements: string) =>
    Tester.compileAndDiagnose(spec(root(elements), SAME_AS_FORM));

  it.each([
    {
      property: "a scalar property",
      from: "applicant",
      otherwise: "nickname",
      type: "string",
    },
    {
      property: "a model-typed property",
      from: "director",
      otherwise: "contact",
      type: "WirePerson",
    },
    {
      property: "a property typed as another model",
      from: "director",
      otherwise: "liaison",
      type: "WirePerson",
    },
  ])(
    "returns the field $property is filled from while its condition fails",
    async ({ from, otherwise, type }) => {
      const [{ program }, diagnostics] = await compile(`
        @Mapping.from(${ifElse(
          "ContactsForm",
          `Forms.ContactsForm.${from}`,
          `Forms.ContactsForm.${otherwise}`,
        )})
        target?: ${type};
      `);
      expectDiagnosticEmpty(diagnostics);
      const { form, xml } = members(program);
      const [node] = resolveMappingFrom(program, form, xml)!.resolved.children;
      expect(node.sourcePath).toEqual([from]);
      expect(node.otherwise?.sourcePath).toEqual([otherwise]);
    },
  );

  it("returns the item Item names as the field's selection", async () => {
    const [{ program }, diagnostics] = await compile(`
      @Mapping.from(${ifElse(
        "ContactsForm",
        "Forms.ContactsForm.applicant",
        "Item<Forms.ContactsForm.names, 0>",
      )})
      target?: string;
    `);
    expectDiagnosticEmpty(diagnostics);
    const { form, xml } = members(program);
    const [node] = resolveMappingFrom(program, form, xml)!.resolved.children;
    expect(node.otherwise).toMatchObject({
      sourcePath: ["names"],
      select: { index: 0 },
    });
  });

  it("returns the field from each form when forms share the target", async () => {
    const [{ program }, diagnostics] = await Tester.compileAndDiagnose(
      spec(
        `@Mapping.for(Mappings.Target.xml, Forms.ContactsForm)
         @Mapping.for(Mappings.Target.xml, Forms.OtherForm)
         model Root {
           @Mapping.from(${ifElse(
             "ContactsForm",
             "Forms.ContactsForm.applicant",
             "Forms.ContactsForm.nickname",
           )})
           @Mapping.from(${ifElse(
             "OtherForm",
             "Forms.OtherForm.applicant",
             "Forms.OtherForm.preferredName",
           )})
           target?: string;
         }`,
        `${SAME_AS_FORM}
         ${formMeta("other")}
         model OtherForm { applicant: string; same?: boolean; preferredName?: string; }`,
      ),
    );
    expectDiagnosticEmpty(diagnostics);
    const { xml } = members(program);
    const otherwise = (name: string) => {
      const [form] = program.resolveTypeReference(`Forms.${name}`);
      return resolveMappingFrom(program, form as Model, xml)!.resolved
        .children[0].otherwise?.sourcePath;
    };
    expect(otherwise("ContactsForm")).toEqual(["nickname"]);
    expect(otherwise("OtherForm")).toEqual(["preferredName"]);
  });

  it.each([
    {
      source: "an item of a field that isn't a list",
      otherwise: "Item<Forms.ContactsForm.nickname, 0>",
      code: "simpler-forms/expression-not-a-list",
    },
    {
      source: "a list",
      otherwise: "Forms.ContactsForm.names",
      code: "simpler-forms/mapping-else-shape-mismatch",
    },
    {
      source: "a model",
      otherwise: "Forms.ContactsForm.contact",
      code: "simpler-forms/mapping-else-shape-mismatch",
    },
    {
      source: "a field of another form",
      otherwise: "Forms.OtherForm.preferredName",
      code: "simpler-forms/mapping-from-unresolved",
    },
  ])(
    "reports else naming $source for a single value",
    async ({ otherwise, code }) => {
      const [, diagnostics] = await Tester.compileAndDiagnose(
        spec(
          root(`
          @Mapping.from(${ifElse(
            "ContactsForm",
            "Forms.ContactsForm.applicant",
            otherwise,
          )})
          target?: string;
        `),
          `${SAME_AS_FORM}
         ${formMeta("other")}
         model OtherForm { preferredName?: string; }`,
        ),
      );
      expectDiagnostics(diagnostics, { code });
    },
  );
});
