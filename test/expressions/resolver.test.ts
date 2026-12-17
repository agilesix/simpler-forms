import type { Model, Namespace, Program } from "@typespec/compiler";
import {
  expectDiagnosticEmpty,
  expectDiagnostics,
} from "@typespec/compiler/testing";
import { describe, expect, it } from "vitest";
import {
  expressionFields,
  expressionJson,
  resolveExpression,
} from "../../src/expressions/index.js";
import { Tester, form } from "../tester.js";

/**
 * A form to read expressions from. Each test declares its expressions as property types on
 * `Probe`, so the resolver reads their syntax from the property node.
 */
const FORM = `
  enum Transforms { trim, yesNo: "boolean_to_yes_no" }
  @Mapping.transforms(Transforms)
  namespace Program {}

  enum Status { yes: "Y", no: "N" }
  model Address { state?: string; }
  model Applicant { name?: string; address?: Address; }
  model Line { amount?: numeric; quantity?: numeric; }
  model Review { status?: Status; date?: string; }
  model Details { title?: string; }
  model Form {
    country?: string;
    codes?: string[];
    lines?: Line[];
    applicant?: Applicant;
    contact?: Applicant;
    review?: Review;
    details?: Details;
    federal?: numeric;
    nonFederal?: numeric;
  }
`;

async function compile(probe: string, declarations = "") {
  const [result, diagnostics] = await Tester.compileAndDiagnose(
    form(`${FORM} ${declarations} model Probe { ${probe} }`),
  );
  const program = result.program as Program;
  const forms = program.getGlobalNamespaceType().namespaces.get("Forms")!;
  const model = (name: string) =>
    (forms as Namespace).models.get(name) as Model;
  const resolve = (name: string, inputs: Model | Model[] = model("Form")) => {
    const prop = model("Probe").properties.get(name)!;
    const node =
      prop.node && "value" in prop.node ? prop.node.value : undefined;
    return resolveExpression(
      program,
      { value: prop.type, jsValue: prop.type, node },
      inputs,
    );
  };
  const json = (name: string, inputs?: Model | Model[]) => {
    const { expression, diagnostics } = resolve(name, inputs);
    expect(diagnostics).toEqual([]);
    return expressionJson(expression!);
  };
  return { diagnostics, model, resolve, json };
}

describe("expression templates", () => {
  it.each([
    ["field", "Form.country", { $field: "country" }],
    [
      "route",
      "Form.applicant::type.address::type.state",
      { $field: "applicant.address.state" },
    ],
    ["field below input", "Applicant.name", { $field: "applicant.name" }],
    ["item", "Mapping.Item<Form.codes, 0>", { $field: "codes[0]" }],
    ["item from end", "Mapping.Item<Form.codes, -1>", { $field: "codes[-1]" }],
    ["slice", "Mapping.Slice<Form.lines, 1>", { $field: "lines[1:]" }],
    [
      "slice with stop",
      "Mapping.Slice<Form.lines, 1, 3>",
      { $field: "lines[1:3]" },
    ],
    [
      "slice from start",
      "Mapping.Slice<Form.lines, 0, 2>",
      { $field: "lines[:2]" },
    ],
    ["string literal", `"USA"`, "USA"],
    ["number literal", "5", 5],
    ["boolean literal", "true", true],
    ["null literal", "null", null],
    ["enum member", "Status.yes", "Y"],
    ["tuple", `["A", "B"]`, ["A", "B"]],
    [
      "each with map",
      "Each<Form.lines, Line.amount>",
      { $each: { items: { $field: "lines" }, map: { $field: "amount" } } },
    ],
    [
      "each without map",
      "Each<Form.codes>",
      { $each: { items: { $field: "codes" } } },
    ],
    [
      "filter",
      "Filter<Form.lines, Exists<Line.amount>>",
      {
        $filter: {
          items: { $field: "lines" },
          where: { $exists: { $field: "amount" } },
        },
      },
    ],
    ["count", "Count<Form.lines>", { $count: { $field: "lines" } }],
    [
      "is",
      `Is<Form.country, "eq", "USA">`,
      { $is: { left: { $field: "country" }, op: "eq", right: "USA" } },
    ],
    [
      "is with in",
      `Is<Form.country, "in", ["USA", "CAN"]>`,
      {
        $is: {
          left: { $field: "country" },
          op: "in",
          right: ["USA", "CAN"],
        },
      },
    ],
    [
      "is with in list field",
      `Is<"USA", "in", Form.codes>`,
      { $is: { left: "USA", op: "in", right: { $field: "codes" } } },
    ],
    [
      "is with named arguments",
      `Is<Right = Form.country, Op = "lte", Left = Form.federal>`,
      {
        $is: {
          left: { $field: "federal" },
          op: "lte",
          right: { $field: "country" },
        },
      },
    ],
    ["exists", "Exists<Form.country>", { $exists: { $field: "country" } }],
    [
      "answered",
      "Answered<Form.country>",
      {
        $and: [
          { $exists: { $field: "country" } },
          {
            $not: {
              $is: {
                left: { $field: "country" },
                op: "in",
                right: [null, "", []],
              },
            },
          },
        ],
      },
    ],
    [
      "and",
      `And<[Exists<Form.country>, Is<Form.applicant::type.name, "eq", "Ada">]>`,
      {
        $and: [
          { $exists: { $field: "country" } },
          {
            $is: {
              left: { $field: "applicant.name" },
              op: "eq",
              right: "Ada",
            },
          },
        ],
      },
    ],
    [
      "or",
      "Or<[Exists<Form.country>]>",
      { $or: [{ $exists: { $field: "country" } }] },
    ],
    [
      "not",
      "Not<Exists<Form.country>>",
      { $not: { $exists: { $field: "country" } } },
    ],
    [
      "if",
      `If<Exists<Form.country>, Form.country, "none">`,
      {
        $if: {
          condition: { $exists: { $field: "country" } },
          then: { $field: "country" },
          else: "none",
        },
      },
    ],
    [
      "if with named then and else",
      `If<Exists<Form.country>, Else = "none", Then = Form.country>`,
      {
        $if: {
          condition: { $exists: { $field: "country" } },
          then: { $field: "country" },
          else: "none",
        },
      },
    ],
    [
      "if without else",
      "If<Exists<Form.country>, Form.country>",
      {
        $if: {
          condition: { $exists: { $field: "country" } },
          then: { $field: "country" },
        },
      },
    ],
    [
      "match",
      `Match<Form.country, #{ USA: "United States", \`true\`: "Yes" }, Form.applicant::type.name>`,
      {
        $match: {
          value: { $field: "country" },
          case: { USA: "United States", true: "Yes" },
          default: { $field: "applicant.name" },
        },
      },
    ],
    [
      "sum of tuple",
      "Sum<[Form.federal, Form.nonFederal]>",
      { $sum: [{ $field: "federal" }, { $field: "nonFederal" }] },
    ],
    [
      "sum of list",
      "Sum<Each<Form.lines, Line.amount>>",
      {
        $sum: {
          $each: { items: { $field: "lines" }, map: { $field: "amount" } },
        },
      },
    ],
    [
      "subtract",
      "Subtract<Form.federal, [Form.nonFederal]>",
      {
        $subtract: {
          value: { $field: "federal" },
          minus: [{ $field: "nonFederal" }],
        },
      },
    ],
    [
      "multiply",
      "Multiply<[Form.federal, 0.01]>",
      { $multiply: [{ $field: "federal" }, 0.01] },
    ],
    [
      "divide",
      "Divide<Form.federal, Form.nonFederal>",
      {
        $divide: { value: { $field: "federal" }, by: { $field: "nonFederal" } },
      },
    ],
    [
      "round",
      "Round<Form.federal>",
      { $round: { value: { $field: "federal" } } },
    ],
    [
      "round to places",
      "Round<Form.federal, 2>",
      { $round: { value: { $field: "federal" }, places: 2 } },
    ],
    [
      "transform",
      "Transform<Transforms.yesNo, Form.country>",
      {
        $transform: { name: "boolean_to_yes_no", value: { $field: "country" } },
      },
    ],
    [
      "transform with params",
      "Transform<Transforms.trim, Form.country, #{ max_length: 60 }>",
      {
        $transform: {
          name: "trim",
          value: { $field: "country" },
          params: { max_length: 60 },
        },
      },
    ],
  ])("write $-JSON (%s)", async (_name, expr, expected) => {
    const { diagnostics, json } = await compile(`e: ${expr};`);
    expectDiagnosticEmpty(diagnostics);
    expect(json("e")).toEqual(expected);
  });

  it("reject comparison operator outside its set", async () => {
    const { diagnostics } = await compile(`e: Is<Form.country, "!=", "USA">;`);
    expectDiagnostics(diagnostics, { code: "invalid-argument" });
  });
});

describe("expression field paths", () => {
  it("start at decorated property's type for relative routes", async () => {
    const { json, model } = await compile(
      `e: Is<Review.status, "eq", Status.yes>;`,
    );
    expect(json("e", model("Review"))).toEqual({
      $is: { left: { $field: "status" }, op: "eq", right: "Y" },
    });
  });

  it("start at first input that contains field", async () => {
    const { resolve, model } = await compile(
      `e: And<[Exists<Review.status>, Exists<Form.country>]>;`,
    );
    const { expression } = resolve("e", [model("Review"), model("Form")]);
    expect(
      expressionFields(expression!).map((f) => [
        f.input.name,
        f.path.map((p) => p.name).join("."),
      ]),
    ).toEqual([
      ["Review", "status"],
      ["Form", "country"],
    ]);
  });

  it("read fields inside each from item model", async () => {
    const { resolve } = await compile(`e: Each<Form.lines, Line.amount>;`);
    const { expression } = resolve("e");
    expect(expressionFields(expression!).map((f) => f.input.name)).toEqual([
      "Form",
      "Line",
    ]);
  });

  it("read form fields inside each as root fields", async () => {
    const { json } = await compile(
      `e: Each<Form.lines, Multiply<[Line.amount, Form.federal]>>;`,
    );
    expect(json("e")).toEqual({
      $each: {
        items: { $field: "lines" },
        map: {
          $multiply: [{ $field: "amount" }, { $field: "$$ROOT.federal" }],
        },
      },
    });
  });

  it("read form fields inside filter as root fields", async () => {
    const { json } = await compile(
      `e: Filter<Form.lines, Is<Line.amount, "gt", Form.applicant::type.address::type.state>>;`,
    );
    expect(json("e")).toEqual({
      $filter: {
        items: { $field: "lines" },
        where: {
          $is: {
            left: { $field: "amount" },
            op: "gt",
            right: { $field: "$$ROOT.applicant.address.state" },
          },
        },
      },
    });
  });

  it("read form fields inside nested each from form, not outer item", async () => {
    const { json } = await compile(
      `e: Each<Form.lines, Each<Form.codes, Form.country>>;`,
    );
    expect(json("e")).toEqual({
      $each: {
        items: { $field: "lines" },
        map: {
          $each: {
            items: { $field: "$$ROOT.codes" },
            map: { $field: "$$ROOT.country" },
          },
        },
      },
    });
  });

  it("use name option for each step", async () => {
    const { resolve } = await compile(
      `e: Form.applicant::type.address::type.state;`,
    );
    const { expression } = resolve("e");
    expect(
      expressionJson(expression!, { name: (p) => p.name.toUpperCase() }),
    ).toEqual({ $field: "APPLICANT.ADDRESS.STATE" });
  });
});

describe("malformed expressions", () => {
  it.each([
    ["model that isn't a template", "e: Form;", "expression-invalid"],
    ["scalar", "e: string;", "expression-invalid"],
    ["field outside input", "e: Line.amount;", "expression-field-unresolved"],
    [
      "each map outside item model",
      "e: Each<Form.codes, Line.amount>;",
      "expression-field-unresolved",
    ],
    [
      "item of single value",
      "e: Mapping.Item<Form.country, 0>;",
      "expression-not-a-list",
    ],
    [
      "each over single value",
      "e: Each<Form.country>;",
      "expression-not-a-list",
    ],
    ["sum of single value", "e: Sum<Form.federal>;", "expression-not-a-list"],
    [
      "multiply of single value",
      "e: Multiply<Form.federal>;",
      "expression-not-a-list",
    ],
    [
      "count of item",
      "e: Count<Mapping.Item<Form.codes, 0>>;",
      "expression-not-a-list",
    ],
    [
      "subtract nothing",
      "e: Subtract<Form.federal, []>;",
      "expression-too-few-values",
    ],
    [
      "undeclared transform",
      "e: Transform<Status.yes, Form.country>;",
      "expression-transform-undeclared",
    ],
  ])("report diagnostic (%s)", async (_name, probe, code) => {
    const { resolve } = await compile(probe);
    const { expression, diagnostics } = resolve("e");
    expect(expression).toBeUndefined();
    expectDiagnostics(diagnostics, { code: `simpler-forms/${code}` });
  });
});

describe("expression-not-a-list message", () => {
  it.each([
    [
      "field",
      "e: Each<Form.country>;",
      "Each reads a list, but country isn't one.",
    ],
    [
      "item of list",
      "e: Each<Mapping.Item<Form.codes, 0>>;",
      "Each reads a list, but Item<codes, 0> isn't one.",
    ],
  ])(
    "names expression that isn't a list (%s)",
    async (_name, probe, message) => {
      const { resolve } = await compile(probe);
      expectDiagnostics(resolve("e").diagnostics, {
        code: "simpler-forms/expression-not-a-list",
        message,
      });
    },
  );
});

describe("expression routes through aliases", () => {
  it.each([
    [
      "alias of route",
      "alias contactName = Form.contact::type.name;",
      "Exists<contactName>",
    ],
    [
      "alias of route start",
      "alias contact = Form.contact;",
      "Exists<contact::type.name>",
    ],
    [
      "alias of alias",
      "alias contact = Form.contact; alias contactName = contact::type.name;",
      "Exists<contactName>",
    ],
    [
      "alias template",
      "alias Has<Value extends Expression> = Exists<Value>;",
      "Has<Form.contact::type.name>",
    ],
    [
      "alias template with alias argument",
      "alias contact = Form.contact; alias Has<Value extends Expression> = Exists<Value>;",
      "Has<contact::type.name>",
    ],
  ])("keep full route (%s)", async (_name, declarations, expr) => {
    const { diagnostics, json } = await compile(`e: ${expr};`, declarations);
    expectDiagnosticEmpty(diagnostics);
    expect(json("e")).toEqual({ $exists: { $field: "contact.name" } });
  });

  it("keep full route inside answered", async () => {
    const { json } = await compile(`e: Answered<Form.contact::type.name>;`);
    const field = { $field: "contact.name" };
    expect(json("e")).toEqual({
      $and: [
        { $exists: field },
        { $not: { $is: { left: field, op: "in", right: [null, "", []] } } },
      ],
    });
  });
});
