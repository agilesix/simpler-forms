import type { Model, ModelProperty, Program } from "@typespec/compiler";
import {
  expectDiagnosticEmpty,
  expectDiagnostics,
} from "@typespec/compiler/testing";
import { describe, expect, it } from "vitest";
import {
  expressionFields,
  expressionJson,
} from "../../src/expressions/index.js";
import { propReadOnly } from "../../src/model.js";
import {
  type Population,
  propPopulation,
  resolvePopulation,
} from "../../src/populate/index.js";
import { Tester, form, formMeta } from "../tester.js";

/** The program's stages and sources, and the scalars the fixtures calculate with. */
const PROGRAM = `
  enum Stage { pre, post }
  model Organization { uei?: string; name?: string; }
  model Submission { date?: string; }
  model Sources {
    @Populate.stage(Stage.pre) organization: Organization;
    @Populate.stage(Stage.post) submission: Submission;
  }
  @Populate.stages(Stage)
  @Populate.sources(Sources)
  namespace Program {}

  scalar Money extends DecimalString;
`;

/** The SF-424C's cost row: a total, the part that isn't allowable, and the allowable rest. */
const ROW = `
  model Row {
    total?: Money;
    nonAllowable?: Money;
    @Populate.value(Subtract<Row.total, [Row.nonAllowable]>) allowable?: Money;
  }
`;

const source = (body: string) => form(`${PROGRAM}\n${ROW}\n${body}`);

const compile = async (body: string) => {
  const [{ program }, diagnostics] = await Tester.compileAndDiagnose(
    source(body),
  );
  expectDiagnosticEmpty(diagnostics);
  return program;
};

const diagnose = (body: string) => Tester.diagnose(source(body));

const resolve = <T>(p: Program, ref: string) =>
  p.resolveTypeReference(`Forms.${ref}`)[0] as T;

/** The fields a value reads, written as `Input:field.field`, for comparison. */
const reads = (p: Program, ref: string) =>
  expressionFields(
    propPopulation(p, resolve<ModelProperty>(p, ref))!.expression,
  ).map((f) => `${f.input.name}:${f.path.map((x) => x.name).join(".")}`);

const json = (p: Program, ref: string) =>
  expressionJson(propPopulation(p, resolve<ModelProperty>(p, ref))!.expression);

/** A form's populations, keyed by their path from the form. */
const populations = (p: Program, name: string) => {
  const { populations, diagnostics } = resolvePopulation(
    p,
    resolve<Model>(p, name),
  );
  expect(diagnostics).toEqual([]);
  return Object.fromEntries(
    populations.map((x) => [x.path.map((f) => f.name).join("."), x]),
  ) as Record<string, Population>;
};

describe("propPopulation", () => {
  it("reads a field on the value's own model from the value's place", async () => {
    const p = await compile("");
    expect(
      propPopulation(p, resolve(p, "Row.allowable"))!.expression.kind,
    ).toBe("subtract");
    expect(reads(p, "Row.allowable")).toEqual([
      "Row:total",
      "Row:nonAllowable",
    ]);
  });

  it("reads every item of a list through Each", async () => {
    const p = await compile(`
      model Budget {
        rows?: Row[];
        @Populate.value(Sum<Each<Budget.rows, Row.total>>) total?: Money;
      }
    `);
    expect(json(p, "Budget.total")).toEqual({
      $sum: { $each: { items: { $get: "rows" }, return: { $get: "total" } } },
    });
  });

  it("starts a path on a model that contains the value", async () => {
    const p = await compile(`
      ${formMeta("funding")}
      model Funding {
        budget?: Budget;
        share?: Share;
      }
      model Budget { total?: Money; }
      model Share {
        @Populate.value(Sum<[Path<[Funding.budget, Budget.total]>]>) projectCosts?: Money;
      }
    `);
    expect(reads(p, "Share.projectCosts")).toEqual(["Funding:budget.total"]);
  });

  it("reads a copy's own fields for the value it repeats", async () => {
    const p = await compile(`
      model Copied is Row;
      model Spread { ...Row; }
    `);
    expect(reads(p, "Copied.allowable")).toEqual([
      "Copied:total",
      "Copied:nonAllowable",
    ]);
    expect(reads(p, "Spread.allowable")).toEqual([
      "Spread:total",
      "Spread:nonAllowable",
    ]);
  });

  it("keeps percent-of's amount, percentage, and scale in order", async () => {
    const p = await compile(`
      model Funding {
        costs?: Money;
        rate?: int32;
        @Populate.value(Multiply<[Funding.costs, Funding.rate, 0.01]>) share?: Money;
      }
    `);
    expect(json(p, "Funding.share")).toEqual({
      $multiply: [{ $get: "costs" }, { $get: "rate" }, 0.01],
    });
  });

  it("reads a path that starts at the sources model", async () => {
    const p = await compile(`
      model Applicant {
        @Populate.value(Path<[Sources.organization, Organization.uei]>) uei?: string;
      }
    `);
    expect(reads(p, "Applicant.uei")).toEqual(["Sources:organization.uei"]);
  });

  it("runs in latest stage of populated fields it reads", async () => {
    const p = await compile(`
      model Sig {
        @Populate.value(Path<[Sources.submission, Submission.date]>) date?: string;
        @Populate.value(Sig.date) copy?: string;
      }
    `);
    expect(propPopulation(p, resolve(p, "Sig.copy"))!.stage.name).toBe("post");
  });

  it("runs in stage of populated object on its path", async () => {
    const p = await compile(`
      model Signer {
        @Populate.value(Path<[Sources.submission]>) submitted?: Submission;
        @Populate.value(Path<[Signer.submitted, Submission.date]>) date?: string;
      }
    `);
    expect(propPopulation(p, resolve(p, "Signer.date"))!.stage.name).toBe(
      "post",
    );
  });

  it("leaves the field editable", async () => {
    const p = await compile("");
    expect(propReadOnly(p, resolve(p, "Row.allowable"))).toBe(false);
  });
});

describe("stage inference", () => {
  const stage = async (expr: string) => {
    const p = await compile(`
      model Applicant {
        name?: string;
        @Populate.value(${expr}) value?: string;
      }
    `);
    const value = propPopulation(p, resolve(p, "Applicant.value"))!;
    return {
      stage: value.stage.name,
      sources: value.sources.map((s) => s.name),
    };
  };

  it.each([
    ["form's own answers", "Applicant.name", "pre", []],
    [
      "pre source",
      "Path<[Sources.organization, Organization.name]>",
      "pre",
      ["organization"],
    ],
    [
      "post source",
      "Path<[Sources.submission, Submission.date]>",
      "post",
      ["submission"],
    ],
    [
      "post source and form's own answers",
      `If<Exists<Applicant.name>, Path<[Sources.submission, Submission.date]>>`,
      "post",
      ["submission"],
    ],
    [
      "pre and post sources",
      `If<Exists<Path<[Sources.organization, Organization.uei]>>, Path<[Sources.submission, Submission.date]>>`,
      "post",
      ["organization", "submission"],
    ],
  ])(
    "runs in the latest stage among the sources it reads (%s)",
    async (_, expr, expected, sources) => {
      expect(await stage(expr)).toEqual({ stage: expected, sources });
    },
  );

  it("reads source path, not form's field with same name", async () => {
    const p = await compile(`
      model Applicant {
        submission?: Submission;
        @Populate.value(Path<[Sources.submission, Submission.date]>) value?: string;
      }
    `);
    const value = propPopulation(p, resolve(p, "Applicant.value"))!;
    expect(value.stage.name).toBe("post");
    expect(value.sources.map((s) => s.name)).toEqual(["submission"]);
    expect(reads(p, "Applicant.value")).toEqual(["Sources:submission.date"]);
  });
});

describe("resolvePopulation", () => {
  const BUDGET = `
    ${formMeta("budget")}
    model Budget {
      rows?: Row[];
      @Populate.value(Sum<Each<Budget.rows, Row.allowable>>) allowable?: Money;
      @Populate.value(Sum<[Budget.allowable, Path<[Budget.section, Section.net]>]>) total?: Money;
      section?: Section;
      rate?: int32;
    }
    model Section {
      income?: Money;
      @Populate.value(Subtract<Section.income, [Budget.allowable]>) net?: Money;
    }
  `;

  it("returns each value at every place the form uses its model", async () => {
    const p = await compile(BUDGET);
    expect(Object.keys(populations(p, "Budget"))).toEqual([
      "rows.allowable",
      "allowable",
      "total",
      "section.net",
    ]);
  });

  it("gives the list a value runs once per item of", async () => {
    const p = await compile(BUDGET);
    const { list } = populations(p, "Budget")["rows.allowable"];
    expect(list?.path.map((f) => f.name)).toEqual(["rows"]);
    expect(list?.item.name).toBe("Row");
  });

  it("writes a list item's fields from the item", async () => {
    const p = await compile(BUDGET);
    expect(populations(p, "Budget")["rows.allowable"].json).toEqual({
      $subtract: {
        value: { $get: "total" },
        minus: [{ $get: "nonAllowable" }],
      },
    });
  });

  it("writes other fields from the form", async () => {
    const p = await compile(BUDGET);
    expect(populations(p, "Budget")["section.net"].json).toEqual({
      $subtract: {
        value: { $get: "section.income" },
        minus: [{ $get: "allowable" }],
      },
    });
  });

  it("writes form field inside each as root field", async () => {
    const p = await compile(`
      ${formMeta("budget")}
      model Budget {
        rows?: Row[];
        rate?: int32;
        @Populate.value(Sum<Each<Budget.rows, Multiply<[Row.total, Budget.rate]>>>)
        weighted?: Money;
      }
    `);
    expect(populations(p, "Budget")["weighted"].json).toEqual({
      $sum: {
        $each: {
          items: { $get: "rows" },
          return: {
            $multiply: [{ $get: "total" }, { $get: "$$INPUT.rate" }],
          },
        },
      },
    });
  });

  it("names properties with the name option", async () => {
    const p = await compile(BUDGET);
    const { populations } = resolvePopulation(p, resolve(p, "Budget"), {
      name: (f) => f.name.toUpperCase(),
    });
    expect(populations.find((x) => x.property.name === "net")!.json).toEqual({
      $subtract: {
        value: { $get: "SECTION.INCOME" },
        minus: [{ $get: "ALLOWABLE" }],
      },
    });
  });

  it("orders a value after the populated fields it reads", async () => {
    const p = await compile(BUDGET);
    const all = populations(p, "Budget");
    const order = Object.fromEntries(
      Object.entries(all).map(([key, x]) => [key, x.order]),
    );
    expect(order).toEqual({
      "rows.allowable": 1,
      allowable: 2,
      "section.net": 3,
      total: 4,
    });
    expect(
      all.total.dependsOn.map((d) => d.path.map((f) => f.name).join(".")),
    ).toEqual(["allowable", "section.net"]);
  });

  it("gives the result field's number kind", async () => {
    const p = await compile(`
      ${formMeta("counts")}
      model Counts {
        rows?: Row[];
        @Populate.value(Count<Counts.rows>) rowCount?: int32;
        @Populate.value(Sum<Each<Counts.rows, Row.total>>) total?: Money;
        @Populate.value(Counts.label) copy?: string;
        label?: string;
      }
    `);
    const all = populations(p, "Counts");
    expect([
      all.rowCount.result.number,
      all.total.result.number,
      all.copy.result.number,
    ]).toEqual(["integer", "money", undefined]);
  });

  it("gives the stage and sources of each value", async () => {
    const p = await compile(`
      ${formMeta("signature")}
      model Signature {
        @Populate.value(Path<[Sources.submission, Submission.date]>) date?: string;
      }
    `);
    const { date } = populations(p, "Signature");
    expect(date.stage.name).toBe("post");
    expect(date.sources.map((s) => s.name)).toEqual(["submission"]);
    expect(date.json).toEqual({ $get: "submission.date" });
  });

  it("reads field outside list from form in list item value", async () => {
    const p = await compile(`
      ${formMeta("outer")}
      model Outer { rate?: int32; lines?: Line[]; }
      model Line {
        amount?: Money;
        @Populate.value(Multiply<[Line.amount, Outer.rate, 0.01]>) share?: Money;
      }
    `);
    const share = populations(p, "Outer")["lines.share"];
    expect(expressionFields(share.expression).map((f) => f.input.name)).toEqual(
      ["Line", "Outer"],
    );
    expect(share.json).toEqual({
      $multiply: [{ $get: "amount" }, { $get: "$$INPUT.rate" }, 0.01],
    });
  });

  it("runs value in latest stage of populated fields it reads", async () => {
    const p = await compile(`
      ${formMeta("signature")}
      model Sig {
        @Populate.value(Path<[Sources.submission, Submission.date]>) date?: string;
        @Populate.value(Sig.date) copy?: string;
      }
    `);
    const { date, copy } = populations(p, "Sig");
    expect([date.stage.name, copy.stage.name]).toEqual(["post", "post"]);
    expect(copy.order).toBe(2);
  });

  it.each([
    ["total declared first", true],
    ["list declared first", false],
  ])(
    "orders list total before row value that reads it (%s)",
    async (_, totalFirst) => {
      const total = `@Populate.value(Sum<Each<Share.lines, ShareLine.amount>>) total?: Money;`;
      const lines = "lines?: ShareLine[];";
      const p = await compile(`
        ${formMeta("share")}
        model Share { ${totalFirst ? `${total} ${lines}` : `${lines} ${total}`} }
        model ShareLine {
          amount?: Money;
          @Populate.value(Round<Multiply<[Divide<ShareLine.amount, Share.total>, 100]>, 2>)
          percent?: float64;
        }
      `);
      const all = populations(p, "Share");
      expect([all.total.order, all["lines.percent"].order]).toEqual([1, 2]);
      expect(all.total.dependsOn).toEqual([]);
    },
  );

  it("runs list total in its own stage when a row field runs later", async () => {
    const p = await compile(`
      ${formMeta("signed")}
      model Signed {
        lines?: SignedLine[];
        @Populate.value(Sum<Each<Signed.lines, SignedLine.amount>>) total?: Money;
        @Populate.value(Count<Signed.lines>) count?: int32;
      }
      model SignedLine {
        amount?: Money;
        @Populate.value(Path<[Sources.submission, Submission.date]>) signed?: string;
      }
    `);
    const all = populations(p, "Signed");
    expect([all.total.stage.name, all.count.stage.name]).toEqual([
      "pre",
      "pre",
    ]);
  });

  it("returns values inside nullable object and nullable list", async () => {
    const p = await compile(`
      ${formMeta("nullable")}
      model Nullable { detail?: Detail | null; lines?: Row[] | null; }
      model Detail { a?: Money; @Populate.value(Detail.a) b?: Money; }
    `);
    expect(Object.keys(populations(p, "Nullable"))).toEqual([
      "detail.b",
      "lines.allowable",
    ]);
  });

  it("gives money number kind to nullable money field", async () => {
    const p = await compile(`
      ${formMeta("nullable")}
      model Nullable {
        a?: Money;
        @Populate.value(Sum<[Nullable.a]>) total?: Money | null;
      }
    `);
    expect(populations(p, "Nullable").total.result.number).toBe("money");
  });

  it("reports a path that starts at a model this place isn't inside", async () => {
    expectDiagnostics(
      await diagnose(`
        ${formMeta("funding")}
        model Funding { budget?: Budget; share?: Share; }
        ${formMeta("other")}
        model Other { share?: Share; }
        model Budget { total?: Money; }
        model Share {
          @Populate.value(Sum<[Path<[Funding.budget, Budget.total]>]>) projectCosts?: Money;
        }
      `),
      { code: "simpler-forms/expression-field-unresolved" },
    );
  });
});

describe("condition", () => {
  const CONTACT = `
    model Contact {
      @Populate.value(Exists<Path<[Sources.organization, Organization.uei]>>)
      isOrganization?: boolean;
      @Populate.value(
        Path<[Sources.organization, Organization.name]>,
        When<Is<Contact.isOrganization, "eq", true>>
      )
      organizationName?: string;
      applicantName?: string;
      @Populate.value(Contact.applicantName, When<Not<Exists<Contact.preferredName>>>)
      preferredName?: string;
      notes?: string;
    }
  `;

  it("returns the condition and its $-JSON", async () => {
    const p = await compile(CONTACT);
    const all = populations(p, "Contact");
    expect(all.organizationName.when?.json).toEqual({
      $is: { left: { $get: "isOrganization" }, operator: "eq", right: true },
    });
    expect(all.isOrganization.when).toBeUndefined();
    expect(
      propPopulation(p, resolve(p, "Contact.organizationName"))!.when?.kind,
    ).toBe("is");
  });

  it("allows a condition on the field's own answer", async () => {
    const p = await compile(CONTACT);
    const all = populations(p, "Contact");
    expect(all.preferredName.when?.json).toEqual({
      $not: { $exists: { $get: "preferredName" } },
    });
    expect(all.preferredName.dependsOn).toEqual([]);
    expect(all.preferredName.order).toBe(1);
  });

  it("orders value after populated fields in its condition", async () => {
    const p = await compile(CONTACT);
    const all = populations(p, "Contact");
    expect(all.organizationName.dependsOn).toEqual([all.isOrganization]);
    expect(all.organizationName.order).toBe(2);
  });

  it("runs in latest stage of sources in its condition", async () => {
    const p = await compile(`
      model Signature {
        name?: string;
        @Populate.value(
          Signature.name,
          When<Exists<Path<[Sources.submission, Submission.date]>>>
        )
        signedBy?: string;
      }
    `);
    const { signedBy } = populations(p, "Signature");
    expect(signedBy.stage.name).toBe("post");
    expect(signedBy.sources.map((s) => s.name)).toEqual(["submission"]);
  });

  it.each([
    [
      "condition that isn't true or false",
      `model Contact {
         name?: string;
         @Populate.value(Contact.name, When<Contact.name>) copy?: string;
       }`,
      "expression-condition-not-boolean",
      "@Populate.value's condition must be true or false, but name is a string.",
    ],
    [
      "loop through a condition",
      `model Loop {
         x?: string;
         @Populate.value(Loop.x, When<Exists<Loop.b>>) a?: string;
         @Populate.value(Loop.a) b?: string;
       }`,
      "populate-cycle",
      "a reads itself through Loop.a -> Loop.b -> Loop.a. Remove one of the values in the loop.",
    ],
  ])("reports %s", async (_, body, code, message) => {
    expectDiagnostics(await diagnose(body), {
      code: `simpler-forms/${code}`,
      message,
    });
  });
});

describe("nested field", () => {
  const PEOPLE = `
    model Profile {
      name?: string;
      title?: string;
    }
    model People {
      leadTitle?: string;
      @Populate.value(Profile.name, Path<[Sources.organization, Organization.name]>)
      @Populate.value(Profile.title, People.leadTitle, When<Exists<People.leadTitle>>)
      lead?: Profile;
      others?: Profile[];
      @Populate.value(Path<[People.lead, Profile.name]>) leadName?: string;
    }
  `;

  it("writes the field only where the property uses its model", async () => {
    const p = await compile(PEOPLE);
    expect(Object.keys(populations(p, "People"))).toEqual([
      "lead.name",
      "lead.title",
      "leadName",
    ]);
  });

  it("reads fields from the property's model and the sources", async () => {
    const p = await compile(PEOPLE);
    const all = populations(p, "People");
    expect(all["lead.name"].sources.map((s) => s.name)).toEqual([
      "organization",
    ]);
    expect(all["lead.title"].json).toEqual({ $get: "leadTitle" });
    expect(all["lead.title"].when?.json).toEqual({
      $exists: { $get: "leadTitle" },
    });
  });

  it("orders values that read the field after it", async () => {
    const p = await compile(PEOPLE);
    const all = populations(p, "People");
    expect(all.leadName.dependsOn).toEqual([all["lead.name"]]);
    expect(all.leadName.order).toBe(2);
  });

  it("copies field from another use of its model", async () => {
    const p = await compile(`
      model Profile { name?: string; }
      model People {
        @Populate.value(Profile.name, Path<[People.contact, Profile.name]>)
        lead?: Profile;
        contact?: Profile;
      }
    `);
    expect(populations(p, "People")["lead.name"].json).toEqual({
      $get: "contact.name",
    });
  });

  it("returns first value of field with two values", async () => {
    const [{ program }] = await Tester.compileAndDiagnose(
      source(`
        model Profile { name?: string; }
        model People {
          @Populate.value(Profile.name, "a")
          @Populate.value(Profile.name, "b")
          lead?: Profile;
        }
      `),
    );
    const people = program.resolveTypeReference("Forms.People")[0] as Model;
    expect(
      resolvePopulation(program, people).populations.map((x) => x.json),
    ).toEqual(["a"]);
  });

  it.each([
    [
      "field outside the property's type",
      `model Other { x?: string; }
       model Profile { name?: string; }
       model People { @Populate.value(Other.x, "a") lead?: Profile; }`,
      "populate-nested-field",
      "Other.x isn't a field of lead's type, Profile. Name a field of Profile, or a Path<[…]> from it.",
    ],
    [
      "field inside a scalar",
      `model Profile { name?: string; }
       model People { @Populate.value(Profile.name, "a") label?: string; }`,
      "populate-nested-field",
      "label isn't an object, so @Populate.value can't name a field inside it. Leave out the field to write label itself.",
    ],
    [
      "field inside a list",
      `model Profile { name?: string; }
       model People { @Populate.value(Profile.name, "a") others?: Profile[]; }`,
      "populate-nested-field",
      "others is a list, so @Populate.value can't name a field in its items. Put @Populate.value on the item's field.",
    ],
    [
      "second value for a nested field",
      `model Profile { name?: string; }
       model People {
         @Populate.value(Profile.name, "a")
         @Populate.value(Profile.name, "b")
         lead?: Profile;
       }`,
      "populate-duplicate",
      "lead.name has more than one @Populate.value. Keep one value for this field.",
    ],
    [
      "nested field with a value of its own",
      `model Profile { @Populate.value("a") name?: string; }
       model People { @Populate.value(Profile.name, "b") lead?: Profile; }`,
      "populate-duplicate",
      "lead.name has more than one @Populate.value. Keep one value for this field.",
    ],
    [
      "loop through conditions of nested fields",
      `model Profile { name?: string; }
       model People {
         x?: string;
         @Populate.value(Profile.name, People.x, When<Exists<Path<[People.contact, Profile.name]>>>)
         lead?: Profile;
         @Populate.value(Profile.name, "b", When<Exists<Path<[People.lead, Profile.name]>>>)
         contact?: Profile;
       }`,
      "populate-cycle",
      "lead.name reads itself through People.lead.name -> People.contact.name -> People.lead.name. Remove one of the values in the loop.",
    ],
    [
      "loop through value on nested field's model",
      `model Profile { @Populate.value(Profile.name) title?: string; name?: string; }
       model People {
         @Populate.value(Profile.name, Path<[People.lead, Profile.title]>)
         lead?: Profile;
       }`,
      "populate-cycle",
      "title reads itself through Profile.title -> People.lead.name -> Profile.title. Remove one of the values in the loop.",
    ],
    [
      "nested field inside object with its own value",
      `model Profile { name?: string; }
       model People {
         source?: Profile;
         @Populate.value(Profile.name, "x")
         @Populate.value(People.source)
         lead?: Profile;
       }`,
      "populate-nested-overlap",
      "lead.name and lead each have a @Populate.value, and one is inside the other. Keep one of the two values.",
    ],
    [
      "nested field inside another nested field",
      `model Address { city?: string; }
       model Profile { address?: Address; }
       model People {
         home?: Address;
         @Populate.value(Profile.address, People.home)
         @Populate.value(Path<[Profile.address, Address.city]>, "x")
         lead?: Profile;
       }`,
      "populate-nested-overlap",
      "lead.address.city and lead.address each have a @Populate.value, and one is inside the other. Keep one of the two values.",
    ],
    [
      "number for a nested money field",
      `model Profile { amount?: Money; }
       model People { @Populate.value(Profile.amount, 1.5) lead?: Profile; }`,
      "populate-money-needs-round",
      "lead.amount is money, but its value is a number. Round it to cents with Round<…, 2>.",
    ],
  ])("reports %s", async (_, body, code, message) => {
    expectDiagnostics(await diagnose(body), {
      code: `simpler-forms/${code}`,
      message,
    });
  });
});

describe("$onValidate", () => {
  it("reports populated values inside list of lists", async () => {
    expectDiagnostics(
      await diagnose(`
        ${formMeta("grid")}
        model Grid { cells?: Row[][]; }
      `),
      {
        code: "simpler-forms/populate-list-of-lists",
        message:
          "cells is a list of lists, so the populated values inside it can't be filled. Put the inner list in a model field, such as rows?: Row[] with cells?: Cell[] in Row.",
      },
    );
  });

  it("accepts list of lists without populated values", async () => {
    expectDiagnosticEmpty(
      await diagnose(`
        ${formMeta("grid")}
        model Grid { codes?: string[][]; }
      `),
    );
  });

  it.each([
    [
      "two values on one field",
      `model Budget {
         a?: Money;
         @Populate.value(Budget.a) @Populate.value(Budget.a) total?: Money;
       }`,
      "populate-duplicate",
      "total has more than one @Populate.value. Keep one value for this field.",
    ],
    [
      "list item field read from another model",
      `model Other { total?: Money; }
       model Budget {
         rows?: Row[];
         @Populate.value(Sum<Each<Budget.rows, Other.total>>) total?: Money;
       }`,
      "expression-field-unresolved",
      "Other.total isn't a field of the items of rows. Name a field below one of its fields with Path, e.g. Path<[Form.applicant, Applicant.name]>.",
    ],
    [
      "field on a model that doesn't contain the value",
      `model Other { amount?: Money; }
       model Budget {
         @Populate.value(Sum<[Other.amount]>) total?: Money;
       }`,
      "expression-field-unresolved",
      "Other.amount isn't a field of Budget or Sources. Name a field below one of its fields with Path, e.g. Path<[Form.applicant, Applicant.name]>.",
    ],
    [
      "values that read each other through populated object",
      `model X { y?: string; }
       model Loop {
         d?: X;
         e?: X;
         @Populate.value(Path<[Loop.b, X.y]>) a?: string;
         @Populate.value(Loop.c) b?: X;
         @Populate.value(If<Exists<Loop.a>, Loop.d, Loop.e>) c?: X;
       }`,
      "populate-cycle",
      "a reads itself through Loop.a -> Loop.b -> Loop.c -> Loop.a. Remove one of the values in the loop.",
    ],
    [
      "values that read each other",
      `model Budget {
         @Populate.value(Sum<[Budget.b]>) a?: Money;
         @Populate.value(Sum<[Budget.a]>) b?: Money;
       }`,
      "populate-cycle",
      "a reads itself through Budget.a -> Budget.b -> Budget.a. Remove one of the values in the loop.",
    ],
    [
      "value that reads itself",
      `model Budget {
         @Populate.value(Budget.combined) combined?: Money;
       }`,
      "populate-cycle",
      "combined reads itself through Budget.combined -> Budget.combined. Remove one of the values in the loop.",
    ],
    [
      "values added to a copy that read each other",
      `model Copied is Row;
       @@Populate.value(Copied.total, Copied.nonAllowable);
       @@Populate.value(Copied.nonAllowable, Copied.total);`,
      "populate-cycle",
      "total reads itself through Copied.total -> Copied.nonAllowable -> Copied.total. Remove one of the values in the loop.",
    ],
    [
      "value added to a copy that reads a model that doesn't contain it",
      `model Other { amount?: Money; }
       model Copied is Row;
       @@Populate.value(Copied.total, Other.amount);`,
      "expression-field-unresolved",
      "Other.amount isn't a field of Copied or Sources. Name a field below one of its fields with Path, e.g. Path<[Form.applicant, Applicant.name]>.",
    ],
    [
      "read from outside a list item through another list",
      `${formMeta("outer")}
       model Outer { groups?: Group[]; }
       model Group { rate?: int32; lines?: Line[]; }
       model Line {
         @Populate.value(Group.rate) rate?: int32;
       }`,
      "populate-read-across-list",
      "rate is inside the list groups.lines and reads groups.rate from outside it, through another list. Read it from the item, or from a model outside every list.",
    ],
    [
      "condition in When<>",
      `model Budget {
         flag?: boolean;
         a?: Money;
         @Populate.value(If<When<Budget.flag>, Budget.a>) total?: Money;
       }`,
      "expression-when-misplaced",
      "Use When<> only for a decorator's condition, such as @Mapping.from(F.name, When<F.flag>). Inside If<>, And<>, and Filter<>, write the condition without When<>.",
    ],
  ])("reports %s", async (_, body, code, message) => {
    expectDiagnostics(await diagnose(body), {
      code: `simpler-forms/${code}`,
      message,
    });
  });

  it("reports two values on one field once for its copies", async () => {
    const diagnostics = await diagnose(`
      model Twice {
        a?: Money;
        @Populate.value(Twice.a) @Populate.value(Twice.a) b?: Money;
      }
      model Copied is Twice;
      model Spread { ...Twice; }
    `);
    expect(
      diagnostics.filter((d) => d.code === "simpler-forms/populate-duplicate"),
    ).toHaveLength(1);
  });

  it("accepts stages on copy of sources model", async () => {
    expectDiagnosticEmpty(await diagnose("model MoreSources is Sources;"));
  });

  it("accepts stages on model that registered sources model copies", async () => {
    expectDiagnosticEmpty(
      await Tester.diagnose(
        form(`
          enum Stage { pre }
          model Organization { uei?: string; }
          model Base { @Populate.stage(Stage.pre) organization: Organization; }
          model Sources is Base;
          @Populate.stages(Stage) @Populate.sources(Sources) namespace Program {}
        `),
      ),
    );
  });

  it("accepts the patterns of the SF-424 budgets", async () => {
    expectDiagnosticEmpty(
      await diagnose(`
        model Section {
          land?: Money;
          site?: Money;
          @Populate.value(Sum<[Section.land, Section.site]>) subtotal?: Money;
          income?: Money;
          @Populate.value(Subtract<Section.subtotal, [Section.income]>) net?: Money;
          lines?: Row[];
          @Populate.value(Sum<Each<Section.lines, Row.allowable>>) allowable?: Money;
        }
        ${formMeta("budget")}
        model Budget {
          section?: CopiedSection;
          funding?: Funding;
        }
        model CopiedSection is Section;
        model Base { inherited?: Money; }
        model Extended extends Base {
          own?: Money;
          @Populate.value(Sum<[Extended.inherited, Extended.own]>) total?: Money;
        }
        model Funding {
          @Populate.value(Path<[Budget.section, CopiedSection.allowable]>) costs?: Money;
          rate?: int32;
          @Populate.value(Multiply<[Funding.costs, Funding.rate, 0.01]>) share?: Money;
        }
      `),
    );
  });
});

describe("registrations", () => {
  const compileProgram = (program: string, body = "") =>
    Tester.diagnose(
      form(`
        scalar Money extends DecimalString;
        ${program}
        ${body}
      `),
    );

  it.each([
    [
      "value without stages",
      `model Budget { a?: Money; @Populate.value(Budget.a) b?: Money; }`,
      "populate-stages-missing",
      "b has a @Populate.value, but the program declares no stages. Declare them once on a namespace, e.g. @Populate.stages(Stage).",
    ],
    [
      "second stages enum",
      `enum Stage { pre } enum Other { pre }
       @Populate.stages(Stage) namespace A {}
       @Populate.stages(Other) namespace B {}`,
      "populate-registration-duplicate",
      "The program already declares @Populate.stages(Stage). Declare it once.",
    ],
    [
      "source without a stage",
      `enum Stage { pre }
       model Sources { organization?: string; }
       @Populate.stages(Stage) @Populate.sources(Sources) namespace A {}`,
      "populate-stage-missing",
      "organization is a @Populate.sources source without a stage. Add @Populate.stage with a member of Stage.",
    ],
    [
      "stage from another enum",
      `enum Stage { pre } enum Other { pre }
       model Sources { @Populate.stage(Other.pre) organization?: string; }
       @Populate.stages(Stage) @Populate.sources(Sources) namespace A {}`,
      "populate-stage-unregistered",
      "@Populate.stage on organization names Other.pre, which isn't a member of the @Populate.stages enum, Stage.",
    ],
    [
      "stage outside the sources model",
      `enum Stage { pre }
       model Sources { @Populate.stage(Stage.pre) organization?: string; }
       model Elsewhere { @Populate.stage(Stage.pre) organization?: string; }
       @Populate.stages(Stage) @Populate.sources(Sources) namespace A {}`,
      "populate-stage-outside-sources",
      "@Populate.stage on organization needs a property of the @Populate.sources model, Sources.",
    ],
    [
      "unregistered source",
      `enum Stage { pre }
       model Organization { uei?: string; }
       @Populate.stages(Stage) namespace A {}
       model Applicant { @Populate.value(Organization.uei) uei?: string; }`,
      "expression-field-unresolved",
      "Organization.uei isn't a field of Applicant. Name a field below one of its fields with Path, e.g. Path<[Form.applicant, Applicant.name]>.",
    ],
  ])("reports %s", async (_, program, code, message) => {
    expectDiagnostics(await compileProgram(program), {
      code: `simpler-forms/${code}`,
      message,
    });
  });
});

describe("numbers", () => {
  const check = (type: string, expr: string) =>
    diagnose(`
      model Amounts {
        federal?: Money;
        nonFederal?: Money;
        rate?: int32;
        ratio?: float64;
        label?: string;
        lines?: Row[];
        @Populate.value(${expr}) value?: ${type};
      }`);

  it.each([
    ["money sum", "Money", "Sum<[Amounts.federal, Amounts.nonFederal]>"],
    [
      "money difference",
      "Money",
      "Subtract<Amounts.federal, [Amounts.nonFederal]>",
    ],
    [
      "percent of money",
      "Money",
      "Multiply<[Amounts.federal, Amounts.rate, 0.01]>",
    ],
    [
      "money divided by number",
      "Money",
      "Divide<Amounts.federal, Amounts.rate>",
    ],
    ["sum of a list's money", "Money", "Sum<Each<Amounts.lines, Row.total>>"],
    [
      "number rounded to cents",
      "Money",
      "Round<Multiply<[Amounts.rate, Amounts.ratio]>, 2>",
    ],
    ["copy of a money field", "Money", "Amounts.federal"],
    ["count", "int32", "Count<Amounts.lines>"],
    ["integer sum", "int32", "Sum<[Amounts.rate, 1]>"],
    ["number rounded to whole", "int32", "Round<Amounts.ratio>"],
    ["money rounded to whole", "int32", "Round<Amounts.federal, 0>"],
    ["integer rounded to cents", "Money", "Round<Amounts.rate, 2>"],
    ["nullable money sum", "Money | null", "Sum<[Amounts.federal]>"],
    ["number into number", "float64", "Divide<Amounts.rate, 3>"],
    ["string into string", "string", "Amounts.label"],
    ["money plus whole number", "Money", "Sum<[Amounts.federal, 0]>"],
    [
      "money minus integer",
      "Money",
      "Subtract<Amounts.federal, [Amounts.rate]>",
    ],
    ["money literal", "Money", '"0.00"'],
    ["list of money", "Money[]", "Each<Amounts.lines, Row.total>"],
    [
      "nullable list of money",
      "Money[] | null",
      "Each<Amounts.lines, Row.total>",
    ],
    ["copy of list of objects", "Row[]", "Amounts.lines"],
  ])("accepts a value that fits its field (%s)", async (_, type, expr) => {
    expectDiagnosticEmpty(await check(type, expr));
  });

  it.each([
    ["integer", "Amounts.rate", "populate-money-needs-round"],
    [
      "product of numbers",
      "Multiply<[Amounts.rate, Amounts.ratio]>",
      "populate-money-needs-round",
    ],
    [
      "money times money",
      "Multiply<[Amounts.federal, Amounts.nonFederal]>",
      "populate-money-needs-round",
    ],
    [
      "money plus number",
      "Sum<[Amounts.federal, Amounts.ratio]>",
      "populate-money-needs-round",
    ],
    [
      "number rounded past cents",
      "Round<Amounts.ratio, 3>",
      "populate-money-needs-round",
    ],
    ["string", "Amounts.label", "populate-not-money"],
    ["comparison", 'Is<Amounts.rate, "gt", 0>', "populate-not-money"],
  ])(
    "reports a money field whose value isn't money (%s)",
    async (_, expr, code) => {
      expectDiagnostics(await check("Money", expr), {
        code: `simpler-forms/${code}`,
      });
    },
  );

  it.each([
    [
      "single value into list",
      "Money[]",
      "Sum<Each<Amounts.lines, Row.total>>",
      "value is a list, but its value is a single value. Give it a list, such as Each<…> or a list field.",
    ],
    [
      "list into single value",
      "Money",
      "Each<Amounts.lines, Row.total>",
      "value is a single value, but its value is a list. Give it one value, such as Sum<…> or Item<…>.",
    ],
    [
      "list field into string",
      "string",
      "Amounts.lines",
      "value is a single value, but its value is a list. Give it one value, such as Sum<…> or Item<…>.",
    ],
  ])(
    "reports value whose shape doesn't fit its field (%s)",
    async (_, type, expr, message) => {
      expectDiagnostics(await check(type, expr), {
        code: "simpler-forms/populate-shape-mismatch",
        message,
      });
    },
  );

  it("reports list of money whose items aren't money", async () => {
    expectDiagnostics(
      await check("Money[]", "Each<Amounts.lines, Amounts.label>"),
      { code: "simpler-forms/populate-not-money" },
    );
  });

  it("reports nullable money field whose value isn't a number", async () => {
    expectDiagnostics(await check("Money | null", "Amounts.label"), {
      code: "simpler-forms/populate-not-money",
    });
  });

  describe("field that lists its values", () => {
    const choose = (type: string, expr: string) =>
      diagnose(`
        enum Amount { zero: "0.00", one: "25000.00" }
        enum Mixed { zero: "0.00", other: "Other" }
        enum Size { one: 1, two: 2 }
        model Period {
          amount?: Amount;
          mixed?: Mixed;
          size?: Size;
          cents?: "0.50" | "1.00";
          consortium?: Money;
          @Populate.value(${expr}) value?: ${type};
        }`);

    it.each([
      ["enum of money", "Money", "Sum<[Period.amount, Period.consortium]>"],
      ["copy of enum of money", "Money", "Period.amount"],
      ["union of money literals", "Money", "Sum<[Period.cents]>"],
      ["enum of integers", "int32", "Sum<[Period.size, 1]>"],
    ])("accepts values every choice fits (%s)", async (_, type, expr) => {
      expectDiagnosticEmpty(await choose(type, expr));
    });

    it("reports enum with choice that isn't money", async () => {
      expectDiagnostics(
        await choose("Money", "Sum<[Period.mixed, Period.consortium]>"),
        { code: "simpler-forms/populate-not-money" },
      );
    });
  });

  it.each([
    ["money", "Money", 'If<Is<Amounts.rate, "gt", 0>, Amounts.federal, null>'],
    ["integer", "int32", 'If<Is<Amounts.rate, "gt", 0>, Amounts.rate, null>'],
  ])("accepts null branch of if (%s)", async (_, type, expr) => {
    expectDiagnosticEmpty(await check(type, expr));
  });

  it.each([
    ["string into integer", "int32", "Amounts.label"],
    ["comparison into integer", "int32", 'Is<Amounts.rate, "gt", 0>'],
    ["string into number", "float64", "Amounts.label"],
  ])(
    "reports number field whose value isn't a number (%s)",
    async (_, type, expr) => {
      expectDiagnostics(await check(type, expr), {
        code: "simpler-forms/populate-not-number",
        message:
          "value is a number, but its value isn't a number. Calculate it from number fields, or read a number field.",
      });
    },
  );

  it.each([
    ["money", "Amounts.federal"],
    ["quotient", "Divide<Amounts.rate, 2>"],
    ["number", "Amounts.ratio"],
    ["number rounded to cents", "Round<Amounts.ratio, 2>"],
  ])(
    "reports an integer field whose value can have decimals (%s)",
    async (_, expr) => {
      expectDiagnostics(await check("int32", expr), {
        code: "simpler-forms/populate-not-whole",
        message:
          "value is an integer, but its value can have decimals. Round it with Round<…, 0>.",
      });
    },
  );
});
