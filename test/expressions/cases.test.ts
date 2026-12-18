import Ajv from "ajv/dist/2020.js";
import { readdirSync, readFileSync } from "fs";
import { describe, expect, it } from "vitest";
import { evaluate } from "./runtime.js";

interface Case {
  name: string;
  input: unknown;
  expression: unknown;
  output?: unknown;
  error?: true;
}

const folder = new URL("../../cases/expressions/", import.meta.url);
const load = (file: string) =>
  JSON.parse(readFileSync(new URL(file, folder), "utf8"));
const files = readdirSync(folder).filter(
  (file) => file.endsWith(".json") && file !== "case.schema.json",
);
const validate = new Ajv({ allErrors: true }).compile(load("case.schema.json"));

describe.each(files)("expression cases in %s", (file) => {
  const { cases } = load(file) as { cases: Case[] };

  it("match case schema", () => {
    expect(validate(load(file)), JSON.stringify(validate.errors)).toBe(true);
  });

  it("have unique names", () => {
    const names = cases.map((c) => c.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it.each(cases.map((c) => [c.name, c] as const))(
    "evaluate to expected output (%s)",
    (_name, c) => {
      if (c.error) {
        expect(() => evaluate(c.expression, c.input)).toThrow();
        return;
      }
      expect(evaluate(c.expression, c.input)).toEqual(c.output);
    },
  );
});
