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
import { type MappingNode, resolveMapping } from "../src/mapping.js";
import { resolveMappingFrom } from "../src/mapping-from.js";
import { propMappedFromLinks } from "../src/model.js";
import { Tester, formMeta } from "./tester.js";

/**
 * One form linked to one XML shape both ways: `@Mapping.to` on the form, and `@Mapping.from`
 * on the XML shape. `wire` replaces the XML shape where a test needs a different one.
 */
const FORM = `
  @Meta.question(#{ id: "person/name" })
  @Mapping.to(Mappings.Target.xml, Wire.Name)
  model PersonName {
    @Mapping.to(Mappings.Target.xml, Wire.Name.first) firstName: string;
    @Mapping.to(Mappings.Target.xml, Wire.Name.last) lastName: string;
  }
  model ContactInfo { phone?: string; email?: string; }

  @Mapping.to(Mappings.Target.xml, Wire.Contact)
  @Mapping.path(Mappings.Target.xml, "contact.phone", Wire.Contact.phone)
  @Mapping.path(Mappings.Target.xml, "contact.email", Wire.Contact.email)
  model KeyContact {
    @Mapping.to(Mappings.Target.xml, Wire.Contact.contactName) name: PersonName;
    contact: ContactInfo;
  }

  ${formMeta("contacts")}
  @Mapping.to(Mappings.Target.xml, Wire.Root)
  model ContactsForm {
    @Mapping.to(Mappings.Target.xml, Wire.Root.applicant) applicant: string;
    @Mapping.to(Mappings.Target.xml, Wire.Root.contacts) contacts: KeyContact[];
  }
`;

/** The same form with no `@Mapping.to`, for targets of a different shape. */
const PLAIN_FORM = `
  @Meta.question(#{ id: "person/name" })
  model PersonName { firstName: string; lastName: string; }
  ${formMeta("contacts")}
  model ContactsForm { applicant: string; }
`;

const WIRE = `
  model Name {
    @Mapping.from(Mappings.Target.xml, Forms.PersonName.firstName) first: string;
    @Mapping.from(Mappings.Target.xml, Forms.PersonName.lastName) last: string;
  }
  model Contact {
    @Mapping.from(Mappings.Target.xml, Forms.KeyContact.name) contactName: Name;
    @Mapping.from(Mappings.Target.xml, Forms.ContactInfo.phone) phone?: string;
    @Mapping.from(Mappings.Target.xml, Forms.ContactInfo.email) email?: string;
  }
  @Mapping.from(Mappings.Target.xml, Forms.ContactsForm)
  model Root {
    @Mapping.from(Mappings.Target.xml, Forms.ContactsForm.applicant) applicant: string;
    @Mapping.from(Mappings.Target.xml, Forms.ContactsForm.contacts) contacts: Contact[];
  }
`;

const spec = (wire = WIRE, form = FORM) => `
  import "simpler-forms";
  using SimplerForms;

  @Mapping.targets(Target)
  namespace Mappings {
    enum Target { xml }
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
  it("resolves to the tree @Mapping.to gives, groups included", async () => {
    const { program } = await Tester.compile(spec());
    const { form, xml } = members(program);
    const from = resolveMappingFrom(program, form, xml);
    expect(from?.problems).toEqual([]);
    expect(from?.resolved.target.name).toBe("Root");
    expect(outline(from!.resolved.children)).toEqual(
      outline(resolveMapping(program, form, xml)!.children),
    );
    expect(outline(from!.resolved.children)).toContain(
      "  contacts.contact -> - (group)",
    );
  });

  it("is undefined for a form no target names", async () => {
    const { program } = await Tester.compile(
      spec(
        WIRE.replace(
          "@Mapping.from(Mappings.Target.xml, Forms.ContactsForm)",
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
          @Mapping.from(Mappings.Target.xml, Forms.ContactsForm.applicant) applicant: string;
        }
        @Mapping.from(Mappings.Target.xml, Forms.ContactsForm)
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
    const [{ program }] = await Tester.compileAndDiagnose(
      spec(
        `
        @Mapping.from(Mappings.Target.xml, Forms.ContactsForm)
        model Root {
          @Mapping.from(Mappings.Target.xml, Forms.PersonName.firstName) first: string;
        }
      `,
        PLAIN_FORM,
      ),
    );
    const { form, xml } = members(program);
    expect(
      resolveMappingFrom(program, form, xml)!.problems.map((p) => p.code),
    ).toEqual(["simpler-forms/mapping-from-unresolved"]);
  });

  it("takes, of several sources, the one below the parent's field", async () => {
    const { program } = await Tester.compile(
      spec(
        WIRE.replace(
          "@Mapping.from(Mappings.Target.xml, Forms.PersonName.firstName) first",
          "@Mapping.from(Mappings.Target.xml, Forms.OtherName.given)\n    @Mapping.from(Mappings.Target.xml, Forms.PersonName.firstName) first",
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
      @Mapping.from(Mappings.Target.xml, Forms.Site.name) name: string;
    }
    @Mapping.from(Mappings.Target.xml, Forms.ContactsForm)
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
      @Mapping.from(Mappings.Target.xml, Mapping.Item<Forms.ContactsForm.types, 0>) code1?: string;
      @Mapping.from(Mappings.Target.xml, Mapping.Item<Forms.ContactsForm.types, -1>) last?: string;
      @Mapping.from(Mappings.Target.xml, Mapping.Slice<Forms.ContactsForm.types, 0, 2>) firstTwo?: string[];
      @Mapping.from(Mappings.Target.xml, Mapping.Item<Forms.ContactsForm.sites, 0>) primary?: WireSite;
      @Mapping.from(Mappings.Target.xml, Mapping.Slice<Forms.ContactsForm.sites, 1>) others?: WireSite[];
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

  it("lists each link's field and selection", async () => {
    const { program } = await resolve(`
      @Mapping.from(Mappings.Target.xml, Mapping.Item<Forms.ContactsForm.types, 1>) code2?: string;
    `);
    const [code2] = program.resolveTypeReference("Wire.Root.code2");
    const { xml } = members(program);
    const links = propMappedFromLinks(program, code2 as ModelProperty, xml);
    expect(links.map((l) => [l.source.name, l.select])).toEqual([
      ["types", { index: 1 }],
    ]);
  });

  it.each([
    [
      "an item of a field that isn't a list",
      "@Mapping.from(Mappings.Target.xml, Mapping.Item<Forms.ContactsForm.applicant, 0>) code?: string;",
      "simpler-forms/mapping-from-select-not-a-list",
    ],
    [
      "a slice filling a single element",
      "@Mapping.from(Mappings.Target.xml, Mapping.Slice<Forms.ContactsForm.types, 1>) code?: string;",
      "simpler-forms/mapping-from-cardinality-mismatch",
    ],
    [
      "an item filling a list",
      "@Mapping.from(Mappings.Target.xml, Mapping.Item<Forms.ContactsForm.types, 0>) codes?: string[];",
      "simpler-forms/mapping-from-cardinality-mismatch",
    ],
  ])("reports %s", async (_, elements, code) => {
    const { diagnostics } = await resolve(elements);
    expectDiagnostics(diagnostics, { code });
  });

  it("reports an item or slice naming a form for a target model", async () => {
    const [, diagnostics] = await Tester.compileAndDiagnose(
      spec(
        `@Mapping.from(Mappings.Target.xml, Mapping.Item<Forms.ContactsForm.types, 0>)
         model Root {}`,
        LIST_FORM,
      ),
    );
    expectDiagnostics(diagnostics, {
      code: "simpler-forms/mapping-from-select-on-model",
    });
  });

  it("rejects an index that isn't a whole number", async () => {
    const { diagnostics } = await resolve(`
      @Mapping.from(Mappings.Target.xml, Mapping.Item<Forms.ContactsForm.types, "first">) code?: string;
    `);
    expectDiagnostics(diagnostics, { code: "invalid-argument" });
  });
});

describe("@Mapping.otherwise", () => {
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
  const XML = "Mappings.Target.xml";
  const WHEN = "@Mapping.when(Forms.ContactsForm.same, Operator.equals, true)";
  const root = (elements: string) => `
    model WirePerson { @Mapping.from(${XML}, Forms.Person.name) name?: string; }
    @Mapping.from(${XML}, Forms.ContactsForm)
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
    "returns the field $property is filled from while its conditions fail",
    async ({ from, otherwise, type }) => {
      const [{ program }, diagnostics] = await compile(`
        @Mapping.from(${XML}, Forms.ContactsForm.${from})
        ${WHEN}
        @Mapping.otherwise(${XML}, Forms.ContactsForm.${otherwise})
        target?: ${type};
      `);
      expectDiagnosticEmpty(diagnostics);
      const { form, xml } = members(program);
      const [node] = resolveMappingFrom(program, form, xml)!.resolved.children;
      expect(node.otherwise?.sourcePath).toEqual([otherwise]);
    },
  );

  it("returns the item Item names as the field's selection", async () => {
    const [{ program }, diagnostics] = await compile(`
      @Mapping.from(${XML}, Forms.ContactsForm.applicant)
      ${WHEN}
      @Mapping.otherwise(${XML}, Mapping.Item<Forms.ContactsForm.names, 0>)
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
        `@Mapping.from(${XML}, Forms.ContactsForm)
         @Mapping.from(${XML}, Forms.OtherForm)
         model Root {
           @Mapping.from(${XML}, Forms.ContactsForm.applicant)
           @Mapping.from(${XML}, Forms.OtherForm.applicant)
           ${WHEN}
           @Mapping.otherwise(${XML}, Forms.ContactsForm.nickname)
           @Mapping.otherwise(${XML}, Forms.OtherForm.preferredName)
           target?: string;
         }`,
        `${SAME_AS_FORM}
         ${formMeta("other")}
         model OtherForm { applicant: string; preferredName?: string; }`,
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
      otherwise: "Mapping.Item<Forms.ContactsForm.nickname, 0>",
      code: "simpler-forms/mapping-from-select-not-a-list",
    },
    {
      source: "a list",
      otherwise: "Forms.ContactsForm.names",
      code: "simpler-forms/mapping-otherwise-shape-mismatch",
    },
    {
      source: "a model",
      otherwise: "Forms.ContactsForm.contact",
      code: "simpler-forms/mapping-otherwise-shape-mismatch",
    },
    {
      source: "a field of another form",
      otherwise: "Forms.OtherForm.preferredName",
      code: "simpler-forms/mapping-from-unresolved",
    },
  ])(
    "reports @Mapping.otherwise naming $source for a single value",
    async ({ otherwise, code }) => {
      const [, diagnostics] = await Tester.compileAndDiagnose(
        spec(
          root(`
            @Mapping.from(${XML}, Forms.ContactsForm.applicant)
            ${WHEN}
            @Mapping.otherwise(${XML}, ${otherwise})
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

  it.each([
    {
      missing: "@Mapping.when",
      decorators: `@Mapping.from(${XML}, Forms.ContactsForm.applicant)`,
      code: "simpler-forms/mapping-otherwise-without-when",
    },
    {
      missing: "@Mapping.from",
      decorators: WHEN,
      code: "simpler-forms/mapping-otherwise-without-from",
    },
  ])(
    "reports @Mapping.otherwise without $missing",
    async ({ decorators, code }) => {
      const [, diagnostics] = await compile(`
        ${decorators}
        @Mapping.otherwise(${XML}, Forms.ContactsForm.nickname)
        target?: string;
      `);
      expectDiagnostics(diagnostics, { code });
    },
  );
});
