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
  model Applicant { name?: string; address?: Address; phones?: string[]; }
  model Line { amount?: numeric; quantity?: numeric; }
  model Review { status?: Status; date?: string; }
  model Details { title?: string; }
  model Form {
    country?: string;
    codes?: string[];
    lines?: Line[];
    applicant?: Applicant;
    contact?: Applicant;
    sponsor?: Applicant | null;
    review?: Review;
    details?: Details;
    federal?: numeric;
    nonFederal?: numeric;
    names?: Record<string>;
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

/** The `where` of a `$filter` for items at `start` or later. */
const atLeast = (start: number) => ({
  $is: { left: { $get: "$$INDEX" }, operator: "gte", right: start },
});

/** The `where` of a `$filter` for items before `stop`. */
const below = (stop: number) => ({
  $is: { left: { $get: "$$INDEX" }, operator: "lt", right: stop },
});

describe("expression templates", () => {
  it.each([
    ["field", "Form.country", { $get: "country" }],
    [
      "route",
      "Path<[Form.applicant, Applicant.address, Address.state]>",
      { $get: "applicant.address.state" },
    ],
    [
      "path through null union",
      "Path<[Form.sponsor, Applicant.name]>",
      { $get: "sponsor.name" },
    ],
    ["path of one step", "Path<[Form.country]>", { $get: "country" }],
    [
      "item of path",
      "Item<Path<[Form.applicant, Applicant.phones]>, 0>",
      { $get: "applicant.phones[0]" },
    ],
    ["item", "Item<Form.codes, 0>", { $get: "codes[0]" }],
    ["item from end", "Item<Form.codes, -1>", { $get: "codes[-1]" }],
    [
      "slice",
      "Slice<Form.lines, 1>",
      { $filter: { items: { $get: "lines" }, where: atLeast(1) } },
    ],
    [
      "slice with stop",
      "Slice<Form.lines, 1, 3>",
      {
        $filter: {
          items: { $get: "lines" },
          where: { $and: [atLeast(1), below(3)] },
        },
      },
    ],
    ["string literal", `"USA"`, "USA"],
    ["number literal", "5", 5],
    ["boolean literal", "true", true],
    ["null literal", "null", null],
    ["enum member", "Status.yes", "Y"],
    ["tuple", `["A", "B"]`, ["A", "B"]],
    [
      "each with return",
      "Each<Form.lines, Line.amount>",
      { $each: { items: { $get: "lines" }, return: { $get: "amount" } } },
    ],
    [
      "each without return",
      "Each<Form.codes>",
      { $each: { items: { $get: "codes" } } },
    ],
    [
      "filter",
      "Filter<Form.lines, Exists<Line.amount>>",
      {
        $filter: {
          items: { $get: "lines" },
          where: { $exists: { $get: "amount" } },
        },
      },
    ],
    ["count", "Count<Form.lines>", { $count: { $get: "lines" } }],
    [
      "is",
      `Is<Form.country, "eq", "USA">`,
      { $is: { left: { $get: "country" }, operator: "eq", right: "USA" } },
    ],
    [
      "is with in",
      `Is<Form.country, "in", ["USA", "CAN"]>`,
      {
        $is: {
          left: { $get: "country" },
          operator: "in",
          right: ["USA", "CAN"],
        },
      },
    ],
    [
      "is with in list field",
      `Is<"USA", "in", Form.codes>`,
      { $is: { left: "USA", operator: "in", right: { $get: "codes" } } },
    ],
    [
      "is with named arguments",
      `Is<Right = Form.country, Operator = "lte", Left = Form.federal>`,
      {
        $is: {
          left: { $get: "federal" },
          operator: "lte",
          right: { $get: "country" },
        },
      },
    ],
    ["exists", "Exists<Form.country>", { $exists: { $get: "country" } }],
    [
      "answered",
      "Answered<Form.country>",
      {
        $and: [
          { $exists: { $get: "country" } },
          {
            $not: {
              $is: {
                left: { $get: "country" },
                operator: "in",
                right: [null, "", []],
              },
            },
          },
        ],
      },
    ],
    [
      "and",
      `And<[Exists<Form.country>, Is<Path<[Form.applicant, Applicant.name]>, "eq", "Ada">]>`,
      {
        $and: [
          { $exists: { $get: "country" } },
          {
            $is: {
              left: { $get: "applicant.name" },
              operator: "eq",
              right: "Ada",
            },
          },
        ],
      },
    ],
    [
      "or",
      "Or<[Exists<Form.country>]>",
      { $or: [{ $exists: { $get: "country" } }] },
    ],
    [
      "not",
      "Not<Exists<Form.country>>",
      { $not: { $exists: { $get: "country" } } },
    ],
    [
      "if",
      `If<Exists<Form.country>, Form.country, "none">`,
      {
        $if: {
          condition: { $exists: { $get: "country" } },
          then: { $get: "country" },
          else: "none",
        },
      },
    ],
    [
      "if with named then and else",
      `If<Exists<Form.country>, Else = "none", Then = Form.country>`,
      {
        $if: {
          condition: { $exists: { $get: "country" } },
          then: { $get: "country" },
          else: "none",
        },
      },
    ],
    [
      "if without else",
      "If<Exists<Form.country>, Form.country>",
      {
        $if: {
          condition: { $exists: { $get: "country" } },
          then: { $get: "country" },
        },
      },
    ],
    [
      "lookup",
      `Lookup<Form.country, #{ USA: "United States", \`true\`: "Yes" }, Path<[Form.applicant, Applicant.name]>>`,
      {
        $lookup: {
          value: { $get: "country" },
          in: { USA: "United States", true: "Yes" },
          else: { $get: "applicant.name" },
        },
      },
    ],
    [
      "lookup with named in and else",
      `Lookup<Form.country, In = #{ USA: "United States" }, Else = Form.country>`,
      {
        $lookup: {
          value: { $get: "country" },
          in: { USA: "United States" },
          else: { $get: "country" },
        },
      },
    ],
    [
      "lookup in field",
      "Lookup<Form.country, In = Form.names>",
      { $lookup: { value: { $get: "country" }, in: { $get: "names" } } },
    ],
    [
      "lookup in model field",
      "Lookup<Form.country, In = Form.details>",
      { $lookup: { value: { $get: "country" }, in: { $get: "details" } } },
    ],
    [
      "sum of tuple",
      "Sum<[Form.federal, Form.nonFederal]>",
      { $sum: [{ $get: "federal" }, { $get: "nonFederal" }] },
    ],
    [
      "sum of list",
      "Sum<Each<Form.lines, Line.amount>>",
      {
        $sum: {
          $each: { items: { $get: "lines" }, return: { $get: "amount" } },
        },
      },
    ],
    [
      "subtract",
      "Subtract<Form.federal, [Form.nonFederal]>",
      {
        $subtract: {
          value: { $get: "federal" },
          minus: [{ $get: "nonFederal" }],
        },
      },
    ],
    [
      "multiply",
      "Multiply<[Form.federal, 0.01]>",
      { $multiply: [{ $get: "federal" }, 0.01] },
    ],
    [
      "divide",
      "Divide<Form.federal, Form.nonFederal>",
      {
        $divide: { value: { $get: "federal" }, by: { $get: "nonFederal" } },
      },
    ],
    [
      "round",
      "Round<Form.federal>",
      { $round: { value: { $get: "federal" } } },
    ],
    [
      "round to places",
      "Round<Form.federal, 2>",
      { $round: { value: { $get: "federal" }, places: 2 } },
    ],
    [
      "transform",
      "Transform<Transforms.yesNo, Form.country>",
      {
        $transform: { name: "boolean_to_yes_no", value: { $get: "country" } },
      },
    ],
    [
      "transform with params",
      "Transform<Transforms.trim, Form.country, #{ max_length: 60 }>",
      {
        $transform: {
          name: "trim",
          value: { $get: "country" },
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
      $is: { left: { $get: "status" }, operator: "eq", right: "Y" },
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
        items: { $get: "lines" },
        return: {
          $multiply: [{ $get: "amount" }, { $get: "$$INPUT.federal" }],
        },
      },
    });
  });

  it("read form fields inside filter as root fields", async () => {
    const { json } = await compile(
      `e: Filter<Form.lines, Is<Line.amount, "gt", Path<[Form.applicant, Applicant.address, Address.state]>>>;`,
    );
    expect(json("e")).toEqual({
      $filter: {
        items: { $get: "lines" },
        where: {
          $is: {
            left: { $get: "amount" },
            operator: "gt",
            right: { $get: "$$INPUT.applicant.address.state" },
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
        items: { $get: "lines" },
        return: {
          $each: {
            items: { $get: "$$INPUT.codes" },
            return: { $get: "$$INPUT.country" },
          },
        },
      },
    });
  });

  it("use name option for each step", async () => {
    const { resolve } = await compile(
      `e: Path<[Form.applicant, Applicant.address, Address.state]>;`,
    );
    const { expression } = resolve("e");
    expect(
      expressionJson(expression!, { name: (p) => p.name.toUpperCase() }),
    ).toEqual({ $get: "APPLICANT.ADDRESS.STATE" });
  });
});

describe("malformed expressions", () => {
  it.each([
    ["model that isn't a template", "e: Form;", "expression-invalid"],
    ["scalar", "e: string;", "expression-invalid"],
    ["field outside input", "e: Line.amount;", "expression-field-unresolved"],
    [
      "field below input without Path",
      "e: Applicant.name;",
      "expression-field-unresolved",
    ],
    [
      "each map outside item model",
      "e: Each<Form.codes, Line.amount>;",
      "expression-field-unresolved",
    ],
    [
      "item of single value",
      "e: Item<Form.country, 0>;",
      "expression-not-a-list",
    ],
    [
      "each over single value",
      "e: Each<Form.country>;",
      "expression-not-a-list",
    ],
    ["sum of single value", "e: Sum<Form.federal>;", "expression-not-a-list"],
    ["sum of literal", `e: Sum<"5">;`, "expression-not-a-list"],
    ["count of literal", `e: Count<"abc">;`, "expression-not-a-list"],
    ["sum of count", "e: Sum<Count<Form.lines>>;", "expression-not-a-list"],
    [
      "in single-value field",
      `e: Is<"abc", "in", Form.country>;`,
      "expression-in-not-a-list",
    ],
    [
      "if on each",
      `e: If<Each<Form.codes>, "y", "n">;`,
      "expression-condition-not-boolean",
    ],
    [
      "if on filter",
      `e: If<Filter<Form.lines, Is<Line.amount, "gt", 0>>, "y", "n">;`,
      "expression-condition-not-boolean",
    ],
    [
      "multiply of single value",
      "e: Multiply<Form.federal>;",
      "expression-not-a-list",
    ],
    [
      "count of item",
      "e: Count<Item<Form.codes, 0>>;",
      "expression-not-a-list",
    ],
    ["type route", "e: Form.applicant::type.name;", "expression-type-route"],
    [
      "type route in template",
      "e: Exists<Form.applicant::type.name>;",
      "expression-type-route",
    ],
    ["empty path", "e: Path<[]>;", "expression-path-invalid"],
    [
      "path step outside previous model",
      "e: Path<[Form.applicant, Line.amount]>;",
      "expression-path-step-unrelated",
    ],
    [
      "path step after scalar",
      "e: Path<[Form.country, Applicant.name]>;",
      "expression-path-step-unrelated",
    ],
    [
      "path through list",
      "e: Path<[Form.lines, Line.amount]>;",
      "expression-path-through-list",
    ],
    [
      "slice with negative start",
      "e: Slice<Form.codes, -2>;",
      "expression-slice-negative",
    ],
    [
      "slice with negative stop",
      "e: Slice<Form.codes, 0, -1>;",
      "expression-slice-negative",
    ],
    [
      "round to negative places",
      "e: Round<Form.federal, -2>;",
      "expression-round-places-negative",
    ],
    [
      "subtract nothing",
      "e: Subtract<Form.federal, []>;",
      "expression-too-few-values",
    ],
    [
      "lookup in string field",
      "e: Lookup<Form.country, In = Form.country>;",
      "expression-lookup-not-a-table",
    ],
    [
      "lookup in list field",
      "e: Lookup<Form.country, In = Form.codes>;",
      "expression-lookup-not-a-table",
    ],
    [
      "lookup in tuple",
      `e: Lookup<Form.country, In = ["a"]>;`,
      "expression-lookup-not-a-table",
    ],
    [
      "lookup in string",
      `e: Lookup<Form.country, In = "a">;`,
      "expression-lookup-not-a-table",
    ],
    [
      "lookup table entry with $ key",
      `e: Lookup<Form.country, In = #{ USA: #{ \`$get\`: "country" } }>;`,
      "expression-lookup-entry-word",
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
      "e: Each<Item<Form.codes, 0>>;",
      "Each reads a list, but Item<codes, 0> isn't one.",
    ],
    ["literal", `e: Sum<"5">;`, `Sum reads a list, but "5" isn't one.`],
    [
      "word",
      "e: Sum<Count<Form.lines>>;",
      "Sum reads a list, but Count isn't one.",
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

describe("expression-path-step-unrelated message", () => {
  it("names step and previous step's type", async () => {
    const { resolve } = await compile(
      "e: Path<[Form.applicant, Address.state]>;",
    );
    expectDiagnostics(resolve("e").diagnostics, {
      code: "simpler-forms/expression-path-step-unrelated",
      message:
        "Address.state isn't a property of Applicant, the type of Form.applicant. Each step of a Path is a property of the step before it.",
    });
  });
});

describe("expression type routes", () => {
  it("report route through alias", async () => {
    const { resolve } = await compile(
      "e: Exists<contactName>;",
      "alias contactName = Form.contact::type.name;",
    );
    expectDiagnostics(resolve("e").diagnostics, {
      code: "simpler-forms/expression-type-route",
      message:
        "Form.contact::type.name uses ::type, which expressions don't read. Name each property with Path, e.g. Path<[Form.applicant, Applicant.name]>.",
    });
  });
});

describe("expression paths through aliases", () => {
  it.each([
    [
      "alias of path",
      "alias contactName = Path<[Form.contact, Applicant.name]>;",
      "Exists<contactName>",
    ],
    [
      "alias of path start",
      "alias contact = Form.contact;",
      "Exists<Path<[contact, Applicant.name]>>",
    ],
    [
      "alias of alias",
      "alias contact = Form.contact; alias contactName = Path<[contact, Applicant.name]>;",
      "Exists<contactName>",
    ],
    [
      "alias template",
      "alias Has<Value extends Expression> = Exists<Value>;",
      "Has<Path<[Form.contact, Applicant.name]>>",
    ],
    [
      "alias template with alias argument",
      "alias contactName = Path<[Form.contact, Applicant.name]>; alias Has<Value extends Expression> = Exists<Value>;",
      "Has<contactName>",
    ],
  ])("keep full path (%s)", async (_name, declarations, expr) => {
    const { diagnostics, json } = await compile(`e: ${expr};`, declarations);
    expectDiagnosticEmpty(diagnostics);
    expect(json("e")).toEqual({ $exists: { $get: "contact.name" } });
  });

  it("keep full path inside answered", async () => {
    const { json } = await compile(
      `e: Answered<Path<[Form.contact, Applicant.name]>>;`,
    );
    const field = { $get: "contact.name" };
    expect(json("e")).toEqual({
      $and: [
        { $exists: field },
        {
          $not: { $is: { left: field, operator: "in", right: [null, "", []] } },
        },
      ],
    });
  });
});

describe("Is with As", () => {
  it.each(["string", "numeric", "decimal", "date", "datetime"])(
    "writes as for each As member (%s)",
    async (type) => {
      const { json } = await compile(
        `e: Is<Form.country, "lt", Path<[Form.applicant, Applicant.name]>, As.${type}>;`,
      );
      expect(json("e")).toEqual({
        $is: {
          left: { $get: "country" },
          operator: "lt",
          right: { $get: "applicant.name" },
          as: type,
        },
      });
    },
  );

  it("reads As as named argument", async () => {
    const { json } = await compile(
      `e: Is<Form.country, "in", ["USA", "CAN"], As = As.string>;`,
    );
    expect(json("e")).toEqual({
      $is: {
        left: { $get: "country" },
        operator: "in",
        right: ["USA", "CAN"],
        as: "string",
      },
    });
  });

  it("rejects As argument that isn't As member", async () => {
    const { diagnostics } = await compile(
      `e: Is<Form.federal, "lt", Form.nonFederal, "decimal">;`,
    );
    expectDiagnostics(diagnostics, { code: "invalid-argument" });
  });
});
