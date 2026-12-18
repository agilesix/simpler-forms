import {
  type Diagnostic,
  type EnumMember,
  getSourceLocation,
  type Model,
  type ModelProperty,
  type Program,
} from "@typespec/compiler";
import { expectDiagnostics } from "@typespec/compiler/testing";
import { describe, expect, it } from "vitest";
import { expressionJson } from "../../src/expressions/index.js";
import { resolveMappingProperty } from "../../src/mapping/property.js";
import { Tester, formMeta } from "../tester.js";

/**
 * A form and a target whose root reads it. `root` is the target root's properties; the
 * program declares one mapping, `xml`, and two transformations.
 */
const spec = (root: string, form = "title?: string; codes?: string[];") => `
  import "simpler-forms";
  using SimplerForms;

  @Mapping.targets(Target)
  namespace Mappings { enum Target { xml } }

  @Mapping.transforms(Transformation)
  namespace Transforms {
    enum Transformation { yesNo: "boolean_to_yes_no", truncate: "truncate_string" }
  }

  namespace Forms {
    ${formMeta("example")}
    model Example { ${form} }
  }

  namespace Wire {
    alias xml = Mappings.Target.xml;
    @Mapping.for(xml, Forms.Example)
    model Root { ${root} }
  }
`;

/** A root property's `@Mapping.from` expression and condition, as `$`-JSON read from the form. */
const mapped = (program: Program, name: string) => {
  const [prop] = program.resolveTypeReference(`Wire.Root.${name}`);
  const [form] = program.resolveTypeReference("Forms.Example");
  const [xml] = program.resolveTypeReference("Mappings.Target.xml");
  const { from, when } = resolveMappingProperty(
    program,
    prop as ModelProperty,
    form as Model,
    xml as EnumMember,
  );
  return {
    from: from && expressionJson(from),
    when: when && expressionJson(when),
  };
};

describe("Transform in @Mapping.from", () => {
  it("names the transformation by its member's value, with its params", async () => {
    const [{ program }, diagnostics] = await Tester.compileAndDiagnose(
      spec(`
        @Mapping.from(Transform<
          Transforms.Transformation.truncate,
          Forms.Example.title,
          #{ max_length: 60 }
        >)
        title?: string;
      `),
    );
    expect(diagnostics).toEqual([]);
    expect(mapped(program, "title").from).toEqual({
      $transform: {
        name: "truncate_string",
        value: { $get: "title" },
        params: { max_length: 60 },
      },
    });
  });

  it("reports a transformation from an enum no namespace declares", async () => {
    const diagnostics = await Tester.diagnose(
      spec(`
        @Mapping.from(Transform<Wire.Other.upper, Forms.Example.title>)
        title?: string;
      `).replace(
        "namespace Wire {",
        "namespace Wire {\n    enum Other { upper }",
      ),
    );
    expectDiagnostics(diagnostics, {
      code: "simpler-forms/expression-transform-undeclared",
    });
  });
});

describe("Lookup in @Mapping.from", () => {
  it("spells out each value's entry, and a fixed else", async () => {
    const [{ program }, diagnostics] = await Tester.compileAndDiagnose(
      spec(
        `@Mapping.from(Lookup<
           Forms.Example.agrees,
           In = #{ \`true\`: "Y: Yes", \`false\`: "N: No" },
           Else = "N: No"
         >)
         agrees?: string;`,
        "agrees?: boolean;",
      ),
    );
    expect(diagnostics).toEqual([]);
    expect(mapped(program, "agrees").from).toEqual({
      $lookup: {
        value: { $get: "agrees" },
        in: { true: "Y: Yes", false: "N: No" },
        else: "N: No",
      },
    });
  });

  it("passes unlisted values through when else names a field", async () => {
    const [{ program }, diagnostics] = await Tester.compileAndDiagnose(
      spec(`
        @Mapping.from(Lookup<
          Forms.Example.title,
          In = #{ \`b. the state\`: "b. the State" },
          Else = Forms.Example.title
        >)
        title?: string;
      `),
    );
    expect(diagnostics).toEqual([]);
    expect(mapped(program, "title").from).toEqual({
      $lookup: {
        value: { $get: "title" },
        in: { "b. the state": "b. the State" },
        else: { $get: "title" },
      },
    });
  });

  it("has no else unless one is given", async () => {
    const { program } = await Tester.compile(
      spec(`
        @Mapping.from(Lookup<Forms.Example.title, In = #{ a: "A" }>)
        title?: string;
      `),
    );
    expect(mapped(program, "title").from).toEqual({
      $lookup: { value: { $get: "title" }, in: { a: "A" } },
    });
  });

  it("keeps numbers and booleans as values", async () => {
    const { program } = await Tester.compile(
      spec(`
        @Mapping.from(Lookup<Forms.Example.title, #{ one: 1, yes: true }, 0>)
        title?: string;
      `),
    );
    expect(mapped(program, "title").from).toEqual({
      $lookup: {
        value: { $get: "title" },
        in: { one: 1, yes: true },
        else: 0,
      },
    });
  });

  it("reads the table from a form field", async () => {
    const [{ program }, diagnostics] = await Tester.compileAndDiagnose(
      spec(
        `@Mapping.from(Lookup<Forms.Example.title, In = Forms.Example.names>)
         title?: string;`,
        "title?: string; names?: Record<string>;",
      ),
    );
    expect(diagnostics).toEqual([]);
    expect(mapped(program, "title").from).toEqual({
      $lookup: { value: { $get: "title" }, in: { $get: "names" } },
    });
  });
});

describe("If in @Mapping.from", () => {
  it("reports If without else", async () => {
    const [, diagnostics] = await Tester.compileAndDiagnose(
      spec(`
        @Mapping.from(If<Exists<Forms.Example.codes>, Forms.Example.title>)
        title?: string;
      `),
    );
    expectDiagnostics(diagnostics, {
      code: "simpler-forms/mapping-from-if-without-else",
      message:
        "Root.title is filled from an If<> with no else. Pass the condition as @Mapping.from's second argument instead, which leaves the property out while the condition fails.",
    });
  });

  it("reports If without else when another @Mapping.from resolves", async () => {
    const [, diagnostics] = await Tester.compileAndDiagnose(
      spec(`
        @Mapping.from(If<Exists<Forms.Example.codes>, Forms.Example.title>)
        @Mapping.from(Forms.Example.title)
        title?: string;
      `),
    );
    expectDiagnostics(diagnostics, {
      code: "simpler-forms/mapping-from-if-without-else",
    });
  });

  it("accepts If without else inside another expression", async () => {
    const [{ program }, diagnostics] = await Tester.compileAndDiagnose(
      spec(`
        @Mapping.from(Each<Forms.Example.codes, If<Exists<Forms.Example.title>, "Y">>)
        codes?: string[];
      `),
    );
    expect(diagnostics).toEqual([]);
    expect(mapped(program, "codes").from).toEqual({
      $each: {
        items: { $get: "codes" },
        return: {
          $if: {
            condition: { $exists: { $get: "$$INPUT.title" } },
            then: "Y",
          },
        },
      },
    });
  });
});

describe("@Mapping.from condition", () => {
  const form = "kind?: string; explanation?: string; codes?: string[];";
  const condition = async (when: string) => {
    const [{ program }, diagnostics] = await Tester.compileAndDiagnose(
      spec(
        `@Mapping.from(Forms.Example.explanation, When<${when}>)
         explanation?: string;`,
        form,
      ),
    );
    return { diagnostics, ...mapped(program, "explanation") };
  };
  const is = (left: unknown, operator: string, right: unknown) => ({
    $is: { left, operator, right },
  });

  it("keeps every condition, each with its operator and value", async () => {
    const { diagnostics, from, when } = await condition(`
      And<[
        Is<Forms.Example.kind, "eq", "Revision">,
        Not<Is<Forms.Example.kind, "eq", "New">>,
        Is<Forms.Example.kind, "in", ["Revision", "Continuation"]>,
        Is<"E", "in", Forms.Example.codes>,
        Exists<Forms.Example.kind>
      ]>
    `);
    expect(diagnostics).toEqual([]);
    expect(from).toEqual({ $get: "explanation" });
    expect(when).toEqual({
      $and: [
        is({ $get: "kind" }, "eq", "Revision"),
        { $not: is({ $get: "kind" }, "eq", "New") },
        is({ $get: "kind" }, "in", ["Revision", "Continuation"]),
        is("E", "in", { $get: "codes" }),
        { $exists: { $get: "kind" } },
      ],
    });
  });

  it("takes one item of a list field as its source", async () => {
    const { diagnostics, when } = await condition(
      `Is<Item<Forms.Example.codes, 0>, "eq", "E">`,
    );
    expect(diagnostics).toEqual([]);
    expect(when).toEqual(is({ $get: "codes[0]" }, "eq", "E"));
  });

  it.each([
    [
      "a value for exists",
      `Exists<Forms.Example.kind, "x">`,
      "invalid-template-args",
    ],
    [
      "no value for eq",
      `Is<Forms.Example.kind, "eq">`,
      "invalid-template-args",
    ],
    [
      "a single value for in",
      `Is<Forms.Example.kind, "in", "Revision">`,
      "simpler-forms/expression-in-not-a-list",
    ],
  ])("reports %s", async (_, when, code) => {
    const { diagnostics } = await condition(when);
    expectDiagnostics(diagnostics, { code });
  });
});

describe("When<> in @Mapping.from", () => {
  const form =
    "kind?: string; flag?: boolean; explanation?: string; lines?: string[];";
  const diagnose = (root: string) => Tester.diagnose(spec(root, form));
  /** The source text a diagnostic underlines. */
  const underlined = (d: Diagnostic) => {
    const { file, pos, end } = getSourceLocation(d.target as never);
    return file.text.slice(pos, end);
  };

  it("accepts condition wrapped in When<>", async () => {
    const diagnostics = await diagnose(
      `@Mapping.from(Forms.Example.explanation, When<Forms.Example.flag>)
       explanation?: string;`,
    );
    expect(diagnostics).toEqual([]);
  });

  it("rejects condition without When<>", async () => {
    const diagnostics = await diagnose(
      `@Mapping.from(Forms.Example.explanation, Forms.Example.flag)
       explanation?: string;`,
    );
    expectDiagnostics(diagnostics, { code: "invalid-argument" });
  });

  it.each([
    ["If", `If<When<Forms.Example.flag>, Forms.Example.kind, "none">`],
    ["And", `Forms.Example.kind, When<And<[When<Forms.Example.flag>]>>`],
    ["Filter", `Filter<Forms.Example.lines, When<true>>`],
    ["value", `When<Forms.Example.flag>`],
  ])("reports When<> inside expression (%s)", async (_, args) => {
    const diagnostics = await diagnose(
      `@Mapping.from(${args}) explanation?: string;`,
    );
    expectDiagnostics(diagnostics, {
      code: "simpler-forms/expression-when-misplaced",
      message:
        "Use When<> only for a decorator's condition, such as @Mapping.from(F.name, When<F.flag>). Inside If<>, And<>, and Filter<>, write the condition without When<>.",
    });
  });

  it.each([
    ["condition", "Forms.Example.kind", "Forms.Example.kind"],
    [
      "And's entry",
      "And<[Forms.Example.flag, Forms.Example.kind]>",
      "Forms.Example.kind",
    ],
  ])(
    "underlines string field inside When<> (%s)",
    async (_, condition, text) => {
      const diagnostics = await diagnose(
        `@Mapping.from(Forms.Example.explanation, When<${condition}>)
       explanation?: string;`,
      );
      expectDiagnostics(diagnostics, {
        code: "simpler-forms/expression-condition-not-boolean",
      });
      expect(diagnostics.map(underlined)).toEqual([text]);
    },
  );
});

describe("@Mapping.from per form", () => {
  const twoForms = (root: string) => `
    import "simpler-forms";
    using SimplerForms;

    @Mapping.targets(Target)
    namespace Mappings { enum Target { xml } }

    namespace Forms {
      ${formMeta("a")}
      model A { title?: string; kind?: string; }
      ${formMeta("b")}
      model B { heading?: string; flag?: boolean; }
    }

    namespace Wire {
      alias xml = Mappings.Target.xml;
      @Mapping.for(xml, Forms.A)
      @Mapping.for(xml, Forms.B)
      model Common { ${root} }
    }
  `;
  const resolve = async (root: string, form: string) => {
    const [{ program }, diagnostics] = await Tester.compileAndDiagnose(
      twoForms(root),
    );
    const [prop] = program.resolveTypeReference("Wire.Common.conditional");
    const [model] = program.resolveTypeReference(`Forms.${form}`);
    const [xml] = program.resolveTypeReference("Mappings.Target.xml");
    const { from, when } = resolveMappingProperty(
      program,
      prop as ModelProperty,
      model as Model,
      xml as EnumMember,
    );
    return {
      diagnostics,
      from: from && expressionJson(from),
      when: when && expressionJson(when),
    };
  };

  it.each([
    [
      "A",
      { $get: "title" },
      { $is: { left: { $get: "kind" }, operator: "eq", right: "x" } },
    ],
    ["B", { $get: "heading" }, undefined],
  ])("uses each form's own condition (%s)", async (form, from, when) => {
    const result = await resolve(
      `@Mapping.from(Forms.A.title, When<Is<Forms.A.kind, "eq", "x">>)
       @Mapping.from(Forms.B.heading)
       conditional?: string;`,
      form,
    );
    expect(result.diagnostics).toEqual([]);
    expect(result.from).toEqual(from);
    expect(result.when).toEqual(when);
  });

  it.each([
    ["A", { $get: "title" }],
    ["B", { $get: "heading" }],
  ])("uses topmost @Mapping.from that resolves (%s)", async (form, from) => {
    const result = await resolve(
      `@Mapping.from(Forms.A.title, When<Is<Forms.A.kind, "eq", "x">>)
       @Mapping.from(Forms.B.heading, When<Forms.B.flag>)
       @Mapping.from(Forms.A.kind)
       @Mapping.from(Forms.B.flag)
       conditional?: string;`,
      form,
    );
    expect(result.diagnostics).toEqual([]);
    expect(result.from).toEqual(from);
  });
});
