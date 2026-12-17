import type { EnumMember, Model, Namespace, Program } from "@typespec/compiler";
import { describe, expect, it } from "vitest";
import { resolveExpression } from "../../src/expressions/index.js";
import { mappingDocument } from "../../src/mapping/index.js";
import { Tester, form, formMeta } from "../tester.js";

/** A form with a field of each type that a condition reads. */
const FORM = `
  enum Status { yes: "Y", no: "N" }
  model Line { amount?: string; paid?: boolean; }
  model Form {
    flag?: boolean;
    maybe?: boolean | null;
    text?: string;
    count?: int32;
    day?: plainDate;
    status?: Status;
    either?: boolean | string;
    line?: Line;
    lines?: Line[];
    flags?: boolean[];
  }
`;

/** Resolve property `e` of `model Probe { … }` against `Form`. */
async function resolve(probe: string) {
  const [result] = await Tester.compileAndDiagnose(
    form(`${FORM} model Probe { ${probe} }`),
  );
  const program = result.program as Program;
  const forms = program.getGlobalNamespaceType().namespaces.get("Forms")!;
  const model = (name: string) =>
    (forms as Namespace).models.get(name) as Model;
  const prop = model("Probe").properties.get("e")!;
  const node = prop.node && "value" in prop.node ? prop.node.value : undefined;
  return resolveExpression(
    program,
    { value: prop.type, jsValue: prop.type, node },
    model("Form"),
  );
}

const NOT_BOOLEAN = "simpler-forms/expression-condition-not-boolean";

const messages = (diagnostics: { code: string; message: string }[]) =>
  diagnostics.map(({ code, message }) => ({ code, message }));

describe("condition that can't be true or false", () => {
  it.each([
    [
      "string field",
      "If<Form.text, 1, 2>",
      "If's condition must be true or false, but text is a string.",
    ],
    [
      "number field",
      "If<Form.count, 1, 2>",
      "If's condition must be true or false, but count is a number.",
    ],
    [
      "date field",
      "If<Form.day, 1, 2>",
      "If's condition must be true or false, but day is a string.",
    ],
    [
      "enum field",
      "If<Form.status, 1, 2>",
      `If's condition must be true or false, but status can be "Y".`,
    ],
    [
      "union with string",
      "If<Form.either, 1, 2>",
      "If's condition must be true or false, but either can be a string.",
    ],
    [
      "object field",
      "If<Form.line, 1, 2>",
      "If's condition must be true or false, but line is an object.",
    ],
    [
      "list field",
      "If<Form.flags, 1, 2>",
      "If's condition must be true or false, but flags is a list.",
    ],
    [
      "string literal",
      `If<"yes", 1, 2>`,
      `If's condition must be true or false, but it's "yes".`,
    ],
    [
      "null literal",
      "If<null, 1, 2>",
      "If's condition must be true or false, but it's null.",
    ],
    [
      "Count",
      "If<Count<Form.lines>, 1, 2>",
      "If's condition must be true or false, but Count gives a number.",
    ],
    [
      "Filter's Where",
      "Filter<Form.lines, Line.amount>",
      "Filter's Where must be true or false, but amount is a string.",
    ],
    [
      "And entry",
      "And<[Form.flag, Form.text]>",
      "Each condition of And must be true or false, but text is a string.",
    ],
    [
      "Or entry",
      "Or<[Form.count, Form.flag]>",
      "Each condition of Or must be true or false, but count is a number.",
    ],
    [
      "Not's condition",
      "Not<Form.text>",
      "Not's condition must be true or false, but text is a string.",
    ],
  ])("reports compile error (%s)", async (_label, expression, message) => {
    const { expression: resolved, diagnostics } = await resolve(
      `e: ${expression};`,
    );
    expect(resolved).toBeUndefined();
    expect(messages(diagnostics)).toEqual([{ code: NOT_BOOLEAN, message }]);
  });
});

describe("condition that's true or false", () => {
  it.each([
    ["boolean field", "If<Form.flag, 1, 2>"],
    ["nullable boolean field", "If<Form.maybe, 1, 2>"],
    ["boolean literal", "If<true, 1, 2>"],
    ["boolean list item", "If<Item<Form.flags, 0>, 1, 2>"],
    ["Is", `If<Is<Form.text, "eq", "x">, 1, 2>`],
    ["Exists", "If<Exists<Form.text>, 1, 2>"],
    ["And", "If<And<[Form.flag, Form.maybe]>, 1, 2>"],
    ["Or", "If<Or<[Form.flag, Not<Form.maybe>]>, 1, 2>"],
    ["nested If", "If<If<Form.flag, Form.maybe, false>, 1, 2>"],
    ["Filter's Where", "Filter<Form.lines, Line.paid>"],
  ])("compiles (%s)", async (_label, expression) => {
    const { expression: resolved, diagnostics } = await resolve(
      `e: ${expression};`,
    );
    expect(diagnostics).toEqual([]);
    expect(resolved).toBeDefined();
  });
});

describe("@Mapping.from condition that can't be true or false", () => {
  const spec = (condition: string) => `
    import "simpler-forms";
    using SimplerForms;

    @Mapping.targets(Target)
    namespace Mappings { enum Target { xml } }

    namespace Forms {
      ${formMeta("example")}
      model Example { title?: string; agrees?: boolean; }
    }

    namespace Wire {
      @Mapping.for(Mappings.Target.xml, Forms.Example)
      model Root {
        @Mapping.from(Forms.Example.title, When<${condition}>) title?: string;
      }
    }
  `;

  async function document(condition: string) {
    const [{ program }] = await Tester.compileAndDiagnose(spec(condition));
    const [model] = program.resolveTypeReference("Forms.Example");
    const [member] = program.resolveTypeReference("Mappings.Target.xml");
    return mappingDocument(
      program as Program,
      model as Model,
      member as EnumMember,
    );
  }

  it("reports compile error for string field", async () => {
    const { diagnostics } = await document("Forms.Example.title");
    expect(messages(diagnostics)).toEqual([
      {
        code: NOT_BOOLEAN,
        message:
          "@Mapping.from's condition must be true or false, but title is a string.",
      },
    ]);
  });

  it("writes boolean field as condition", async () => {
    const { diagnostics, document: written } = await document(
      "Forms.Example.agrees",
    );
    expect(diagnostics).toEqual([]);
    expect(written).toEqual({
      title: {
        $if: { condition: { $get: "agrees" }, then: { $get: "title" } },
      },
    });
  });
});
