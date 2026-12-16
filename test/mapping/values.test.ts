import type {
  EnumMember,
  Model,
  ModelProperty,
  Program,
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

/** A root property's `@Mapping.from` and `@Mapping.when`, as `$`-JSON read from the form. */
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
        value: { $field: "title" },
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

describe("Match in @Mapping.from", () => {
  it("spells out each value's entry, and a fixed default", async () => {
    const [{ program }, diagnostics] = await Tester.compileAndDiagnose(
      spec(
        `@Mapping.from(Match<
           Forms.Example.agrees,
           #{ \`true\`: "Y: Yes", \`false\`: "N: No" },
           "N: No"
         >)
         agrees?: string;`,
        "agrees?: boolean;",
      ),
    );
    expect(diagnostics).toEqual([]);
    expect(mapped(program, "agrees").from).toEqual({
      $match: {
        value: { $field: "agrees" },
        case: { true: "Y: Yes", false: "N: No" },
        default: "N: No",
      },
    });
  });

  it("passes unlisted values through when the default names a field", async () => {
    const [{ program }, diagnostics] = await Tester.compileAndDiagnose(
      spec(`
        @Mapping.from(Match<
          Forms.Example.title,
          #{ \`b. the state\`: "b. the State" },
          Forms.Example.title
        >)
        title?: string;
      `),
    );
    expect(diagnostics).toEqual([]);
    expect(mapped(program, "title").from).toEqual({
      $match: {
        value: { $field: "title" },
        case: { "b. the state": "b. the State" },
        default: { $field: "title" },
      },
    });
  });

  it("has no default unless one is given", async () => {
    const { program } = await Tester.compile(
      spec(`
        @Mapping.from(Match<Forms.Example.title, #{ a: "A" }>)
        title?: string;
      `),
    );
    expect(mapped(program, "title").from).toEqual({
      $match: { value: { $field: "title" }, case: { a: "A" } },
    });
  });

  it("keeps numbers and booleans as values", async () => {
    const { program } = await Tester.compile(
      spec(`
        @Mapping.from(Match<Forms.Example.title, #{ one: 1, yes: true }, 0>)
        title?: string;
      `),
    );
    expect(mapped(program, "title").from).toEqual({
      $match: {
        value: { $field: "title" },
        case: { one: 1, yes: true },
        default: 0,
      },
    });
  });
});

describe("When in @Mapping.from", () => {
  it("reports When without else", async () => {
    const [, diagnostics] = await Tester.compileAndDiagnose(
      spec(`
        @Mapping.from(When<Exists<Forms.Example.codes>, Forms.Example.title>)
        title?: string;
      `),
    );
    expectDiagnostics(diagnostics, {
      code: "simpler-forms/mapping-from-when-without-else",
    });
  });

  it("accepts When without else inside another expression", async () => {
    const [{ program }, diagnostics] = await Tester.compileAndDiagnose(
      spec(`
        @Mapping.from(Each<Forms.Example.codes, When<Exists<Forms.Example.title>, "Y">>)
        codes?: string[];
      `),
    );
    expect(diagnostics).toEqual([]);
    expect(mapped(program, "codes").from).toEqual({
      $each: {
        items: { $field: "codes" },
        map: {
          $when: {
            condition: { $exists: { $field: "$$ROOT.title" } },
            then: "Y",
          },
        },
      },
    });
  });
});

describe("@Mapping.when", () => {
  const form = "kind?: string; explanation?: string; codes?: string[];";
  const condition = async (decorators: string) => {
    const [{ program }, diagnostics] = await Tester.compileAndDiagnose(
      spec(
        `@Mapping.from(Forms.Example.explanation)
         ${decorators}
         explanation?: string;`,
        form,
      ),
    );
    return { diagnostics, when: mapped(program, "explanation").when };
  };
  const compare = (field: string, op: string, to: unknown) => ({
    $compare: { value: { $field: field }, op, to },
  });

  it("keeps every condition, each with its operator and value", async () => {
    const { diagnostics, when } = await condition(`
      @Mapping.when(And<[
        Compare<Forms.Example.kind, "=", "Revision">,
        Compare<Forms.Example.kind, "!=", "New">,
        Compare<Forms.Example.kind, "in", ["Revision", "Continuation"]>,
        Compare<Forms.Example.codes, "contains", "E">,
        Exists<Forms.Example.kind>
      ]>)
    `);
    expect(diagnostics).toEqual([]);
    expect(when).toEqual({
      $and: [
        compare("kind", "=", "Revision"),
        compare("kind", "!=", "New"),
        compare("kind", "in", ["Revision", "Continuation"]),
        compare("codes", "contains", "E"),
        { $exists: { $field: "kind" } },
      ],
    });
  });

  it("takes one item of a list field as its source", async () => {
    const { diagnostics, when } = await condition(
      `@Mapping.when(Compare<Mapping.Item<Forms.Example.codes, 0>, "=", "E">)`,
    );
    expect(diagnostics).toEqual([]);
    expect(when).toEqual(compare("codes[0]", "=", "E"));
  });

  it.each([
    [
      "a value for exists",
      `@Mapping.when(Exists<Forms.Example.kind, "x">)`,
      "invalid-template-args",
    ],
    [
      "no value for equals",
      `@Mapping.when(Compare<Forms.Example.kind, "=">)`,
      "invalid-template-args",
    ],
    [
      "a single value for in",
      `@Mapping.when(Compare<Forms.Example.kind, "in", "Revision">)`,
      "simpler-forms/expression-in-not-a-list",
    ],
    [
      "a second @Mapping.when",
      `@Mapping.when(Exists<Forms.Example.kind>)
       @Mapping.when(Exists<Forms.Example.codes>)`,
      "simpler-forms/mapping-when-repeated",
    ],
  ])("reports %s", async (_, decorator, code) => {
    const { diagnostics } = await condition(decorator);
    expectDiagnostics(diagnostics, { code });
  });
});
