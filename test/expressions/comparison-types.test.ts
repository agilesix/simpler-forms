import type { Model, Namespace, Program } from "@typespec/compiler";
import { expectDiagnostics } from "@typespec/compiler/testing";
import { describe, expect, it } from "vitest";
import {
  expressionJson,
  resolveExpression,
} from "../../src/expressions/index.js";
import { Tester, form } from "../tester.js";
import { evaluate } from "./runtime.js";

/** A form with a field of each kind of type `Is` can compare with `As`. */
const FORM = `
  enum Status { yes: "Y", no: "N" }
  enum Level { one: 1, two: 2 }
  model Line { amount?: string; }
  model Form {
    text?: string;
    count?: int32;
    ratio?: float64;
    price?: decimal;
    flag?: boolean;
    day?: plainDate;
    at?: utcDateTime;
    offset?: offsetDateTime;
    time?: plainTime;
    status?: Status;
    level?: Level;
    choice?: "1.5" | "2";
    mixed?: "1" | "x";
    line?: Line;
    codes?: string[];
    counts?: int32[];
    flags?: boolean[];
    nullable?: decimal | null;
    @encode("unixTimestamp", int32) stamp?: utcDateTime;
    @encode("rfc7231") httpDate?: utcDateTime;
    @encode(string) countText?: int32;
  }
`;

async function compile(probe: string, declarations = "") {
  const [result] = await Tester.compileAndDiagnose(
    form(`${FORM} ${declarations} model Probe { ${probe} }`),
  );
  const program = result.program as Program;
  const forms = program.getGlobalNamespaceType().namespaces.get("Forms")!;
  const model = (name: string) =>
    (forms as Namespace).models.get(name) as Model;
  const prop = model("Probe").properties.get("e")!;
  const node = prop.node && "value" in prop.node ? prop.node.value : undefined;
  const { expression, diagnostics } = resolveExpression(
    program,
    { value: prop.type, jsValue: prop.type, node },
    model("Form"),
  );
  return {
    diagnostics,
    json: () => {
      expect(diagnostics).toEqual([]);
      return expressionJson(expression!) as { $is: Record<string, unknown> };
    },
  };
}

const UNREADABLE = "simpler-forms/expression-unreadable-as";

describe("Is literal that As can't read", () => {
  it.each([
    ["text as decimal", `"abc"`, "decimal"],
    ["exponent as decimal", `"1e3"`, "decimal"],
    ["surrounding spaces as numeric", `" 5"`, "numeric"],
    ["empty string as numeric", `""`, "numeric"],
    ["date that doesn't exist", `"2026-02-30"`, "date"],
    ["unpadded date", `"2026-2-3"`, "date"],
    ["datetime without offset", `"2026-12-17T09:30:00"`, "datetime"],
    ["datetime without seconds", `"2026-12-17T09:30-05:00"`, "datetime"],
    ["date as datetime", `"2026-12-17"`, "datetime"],
    ["number as string", "5", "string"],
    ["boolean as decimal", "true", "decimal"],
    ["null as decimal", "null", "decimal"],
  ])("reports compile error (%s)", async (_label, literal, as) => {
    const { diagnostics } = await compile(
      `e: Is<Form.text, "eq", ${literal}, As.${as}>;`,
    );
    expectDiagnostics(diagnostics, { code: UNREADABLE });
  });

  it.each([
    ["decimal without whole digits", `".50"`, "decimal"],
    ["negative decimal", `"-12.5"`, "numeric"],
    ["number as decimal", "5", "decimal"],
    ["leap day", `"2024-02-29"`, "date"],
    ["datetime with offset", `"2026-12-17T09:30:00-05:00"`, "datetime"],
    ["datetime in UTC", `"2026-12-17T09:30:00.5Z"`, "datetime"],
    ["string as string", `"abc"`, "string"],
  ])("compiles readable literal (%s)", async (_label, literal, as) => {
    const { json } = await compile(
      `e: Is<Form.text, "eq", ${literal}, As.${as}>;`,
    );
    expect(json().$is.as).toEqual(as);
  });

  it("checks each item of in list", async () => {
    const { diagnostics } = await compile(
      `e: Is<Form.price, "in", ["1.00", "abc"], As.decimal>;`,
    );
    expectDiagnostics(diagnostics, {
      code: UNREADABLE,
      message: `Is reads both sides as decimal, but "abc" can't be read as decimal.`,
    });
  });

  it("skips literals when Is has no As", async () => {
    const { json } = await compile(`e: Is<Form.flag, "eq", "abc">;`);
    expect(json().$is.as).toBeUndefined();
  });
});

describe("Is field whose type As can't read", () => {
  it.each([
    ["boolean as decimal", "Form.flag", "decimal"],
    ["boolean as string", "Form.flag", "string"],
    ["model as decimal", "Form.line", "decimal"],
    ["list as string", "Form.codes", "string"],
    ["integer as date", "Form.count", "date"],
    ["decimal as string", "Form.price", "string"],
    ["plainDate as datetime", "Form.day", "datetime"],
    ["utcDateTime as date", "Form.at", "date"],
    ["plainTime as date", "Form.time", "date"],
    ["string enum as decimal", "Form.status", "decimal"],
    ["union with non-number member as decimal", "Form.mixed", "decimal"],
    ["unix timestamp as datetime", "Form.stamp", "datetime"],
    ["RFC 7231 date as datetime", "Form.httpDate", "datetime"],
  ])("reports compile error (%s)", async (_label, field, as) => {
    const { diagnostics } = await compile(
      `e: Is<${field}, "eq", Form.text, As.${as}>;`,
    );
    expectDiagnostics(diagnostics, { code: UNREADABLE });
  });

  it.each([
    ["string as decimal", "Form.text", "decimal"],
    ["string as datetime", "Form.text", "datetime"],
    ["int32 as numeric", "Form.count", "numeric"],
    ["float64 as decimal", "Form.ratio", "decimal"],
    ["decimal as decimal", "Form.price", "decimal"],
    ["plainDate as date", "Form.day", "date"],
    ["plainDate as string", "Form.day", "string"],
    ["utcDateTime as datetime", "Form.at", "datetime"],
    ["offsetDateTime as datetime", "Form.offset", "datetime"],
    ["string enum as string", "Form.status", "string"],
    ["number enum as decimal", "Form.level", "decimal"],
    ["union of decimal strings as decimal", "Form.choice", "decimal"],
    ["nullable decimal as decimal", "Form.nullable", "decimal"],
    ["unix timestamp as numeric", "Form.stamp", "numeric"],
    ["number encoded as string as decimal", "Form.countText", "decimal"],
    ["item of number list as decimal", "Item<Form.counts, 0>", "decimal"],
  ])("compiles readable field (%s)", async (_label, field, as) => {
    const { json } = await compile(
      `e: Is<${field}, "eq", Form.text, As.${as}>;`,
    );
    expect(json().$is.as).toEqual(as);
  });

  it("names field and its unreadable value", async () => {
    const { diagnostics } = await compile(
      `e: Is<Form.status, "lt", "5", As.decimal>;`,
    );
    expectDiagnostics(diagnostics, {
      code: UNREADABLE,
      message: `Is reads both sides as decimal, but status can be "Y", which can't be read as decimal.`,
    });
  });

  it("checks items of in list field", async () => {
    const { diagnostics } = await compile(
      `e: Is<Form.price, "in", Form.flags, As.decimal>;`,
    );
    expectDiagnostics(diagnostics, {
      code: UNREADABLE,
      message:
        "Is reads both sides as decimal, but an item of flags can be boolean, which can't be read as decimal.",
    });
  });

  it("compiles in list field of numbers as decimal", async () => {
    const { json } = await compile(
      `e: Is<Form.price, "in", Form.counts, As.decimal>;`,
    );
    expect(json().$is.as).toEqual("decimal");
  });
});

describe("Is word whose result As can't read", () => {
  it("reports Count compared as date", async () => {
    const { diagnostics } = await compile(
      `e: Is<Count<Form.codes>, "lt", "2026-01-01", As.date>;`,
    );
    expectDiagnostics(diagnostics, {
      code: UNREADABLE,
      message:
        "Is reads both sides as date, but Count gives a number, which can't be read as date.",
    });
  });

  it("compiles Sum compared as decimal", async () => {
    const { json } = await compile(
      `e: Is<Sum<[Form.price, Form.count]>, "gt", "0", As.decimal>;`,
    );
    expect(json().$is.as).toEqual("decimal");
  });
});

/** A money scalar, and fields of it, for the `DecimalString` tests. */
const MONEY = `
  scalar Money extends DecimalString;
  model Budget {
    amount?: Money;
    limit?: Money | null;
    amounts?: Money[];
    note?: string;
    flag?: boolean;
    lines?: BudgetLine[];
  }
  model BudgetLine {
    amount?: Money;
  }
`;

async function compileBudget(probe: string) {
  const [result] = await Tester.compileAndDiagnose(
    form(`${MONEY} model Probe { ${probe} }`),
  );
  const program = result.program as Program;
  const forms = program.getGlobalNamespaceType().namespaces.get("Forms")!;
  const model = (name: string) =>
    (forms as Namespace).models.get(name) as Model;
  const prop = model("Probe").properties.get("e")!;
  const node = prop.node && "value" in prop.node ? prop.node.value : undefined;
  const { expression, diagnostics } = resolveExpression(
    program,
    { value: prop.type, jsValue: prop.type, node },
    model("Budget"),
  );
  return {
    diagnostics,
    json: () => {
      expect(diagnostics).toEqual([]);
      return expressionJson(expression!) as { $is: Record<string, unknown> };
    },
  };
}

describe("Is with DecimalString field", () => {
  it.each([
    ["field and literal", `Is<Budget.amount, "gt", "0">`],
    ["literal and field", `Is<"100.00", "lte", Budget.amount>`],
    ["two fields", `Is<Budget.amount, "lt", Budget.limit>`],
    ["string field", `Is<Budget.note, "eq", Budget.amount>`],
    ["in list of literals", `Is<Budget.amount, "in", ["1.00", "2.00"]>`],
    ["in list field", `Is<"5.00", "in", Budget.amounts>`],
    ["item of list", `Is<Item<Budget.amounts, 0>, "gt", 0>`],
    ["in each of list field", `Is<"5.0", "in", Each<Budget.amounts>>`],
    [
      "in each with return",
      `Is<"5.0", "in", Each<Budget.lines, BudgetLine.amount>>`,
    ],
    ["in filter", `Is<"5.0", "in", Filter<Budget.amounts, true>>`],
    ["if branch", `Is<If<Budget.flag, Budget.amount, "0">, "eq", "5.0">`],
    ["else branch", `Is<If<Budget.flag, "0", Budget.amount>, "eq", "5.0">`],
  ])("writes as decimal without As (%s)", async (_label, e) => {
    const { json } = await compileBudget(`e: ${e};`);
    expect(json().$is.as).toEqual("decimal");
  });

  it("writes explicit As.decimal", async () => {
    const { json } = await compileBudget(
      `e: Is<Budget.amount, "gt", "0", As.decimal>;`,
    );
    expect(json().$is.as).toEqual("decimal");
  });

  it("omits as for fields that aren't DecimalString", async () => {
    const { json } = await compileBudget(`e: Is<Budget.note, "eq", "0">;`);
    expect(json().$is.as).toBeUndefined();
  });

  it.each(["string", "numeric", "date", "datetime"])(
    "reports conflict for As other than decimal (%s)",
    async (as) => {
      const { diagnostics } = await compileBudget(
        `e: Is<Budget.amount, "gt", "0", As.${as}>;`,
      );
      expectDiagnostics(diagnostics, {
        code: "simpler-forms/expression-as-conflict",
        message: `amount is a DecimalString, which Is compares as decimal, but it's given As.${as}. Remove As, or use As.decimal.`,
      });
    },
  );

  it.each([
    ["null", `Is<Budget.amount, "eq", null>`],
    ["empty string", `Is<Budget.amount, "eq", "">`],
    ["blank values", `Is<Budget.amount, "in", [null, "", []]>`],
  ])("omits as for blank test (%s)", async (_label, e) => {
    const { json } = await compileBudget(`e: ${e};`);
    expect(json().$is.as).toBeUndefined();
  });

  it("reports null literal under explicit As.decimal", async () => {
    const { diagnostics } = await compileBudget(
      `e: Is<Budget.amount, "eq", null, As.decimal>;`,
    );
    expectDiagnostics(diagnostics, { code: UNREADABLE });
  });

  it.each([
    ["5.00", true],
    ["", false],
    [null, false],
    [undefined, false],
  ])(
    "evaluates Answered on DecimalString field (%s)",
    async (amount, answered) => {
      const { json } = await compileBudget(`e: Answered<Budget.amount>;`);
      const answers = amount === undefined ? {} : { amount };
      expect(evaluate(json(), answers)).toBe(answered);
    },
  );

  it.each([
    ["100.00", true],
    ["100.1", false],
  ])("evaluates in Each as decimal (%s)", async (amount, found) => {
    const { json } = await compileBudget(
      `e: Is<"100.0", "in", Each<Budget.lines, BudgetLine.amount>>;`,
    );
    expect(evaluate(json(), { lines: [{}, { amount }] })).toBe(found);
  });

  it.each([
    ["text literal", `Is<Budget.amount, "gt", "abc">`],
    ["exponent literal", `Is<Budget.amount, "gt", "1e3">`],
    ["boolean field", `Is<Budget.amount, "eq", Budget.flag>`],
  ])("reports unreadable side under inferred decimal (%s)", async (_l, e) => {
    const { diagnostics } = await compileBudget(`e: ${e};`);
    expectDiagnostics(diagnostics, { code: UNREADABLE });
  });
});
