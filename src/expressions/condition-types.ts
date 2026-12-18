import type { ModelProperty, Program, Type } from "@typespec/compiler";
import {
  RESULTS,
  valueKind,
  valueType,
  withoutNull,
} from "./comparison-types.js";
import type { Expression, FieldExpression } from "./types.js";

/** A condition that isn't true or false, for a diagnostic. */
export interface ConditionProblem {
  messageId?: "field" | "fieldCan" | "result";
  format: Record<string, string>;
}

/**
 * The problem with `expression` as a condition, or undefined when it's true or false, or its
 * type doesn't say. A boolean, a `boolean | null` field, or a word that gives a boolean, such
 * as `Is`, is a condition. A string, a number, `null`, a list, an object, `Each`, `Filter`,
 * `Count`, and `Sum` aren't. `describe` names a field in a diagnostic.
 */
export function conditionProblem(
  program: Program,
  expression: Expression,
  describe: (field: FieldExpression) => string,
): ConditionProblem | undefined {
  switch (expression.kind) {
    case "literal":
      return typeof expression.value === "boolean"
        ? undefined
        : { format: { value: JSON.stringify(expression.value) } };
    case "list":
      return { format: { value: "a list" } };
    case "each":
    case "filter":
      return {
        messageId: "result",
        format: {
          word: expression.kind === "each" ? "Each" : "Filter",
          value: "a list",
        },
      };
    case "field": {
      const type = valueType(expression, false);
      const found = type && nonBoolean(program, type, expression.property);
      if (!found) return undefined;
      return {
        messageId: found.always ? "field" : "fieldCan",
        format: { field: describe(expression), value: found.value },
      };
    }
  }
  const result = RESULTS[expression.kind];
  return result && result.kind !== "boolean"
    ? {
        messageId: "result",
        format: { word: result.word, value: `a ${result.kind}` },
      }
    : undefined;
}

/**
 * A value of `type` that isn't a boolean, such as `a string` or `"Y"`. `always` is true when
 * the value names the whole type, such as `a string` for `string`. Undefined when every value
 * is a boolean or `null`, or the type doesn't say.
 */
function nonBoolean(
  program: Program,
  type: Type,
  property: ModelProperty,
): { value: string; always: boolean } | undefined {
  switch (type.kind) {
    case "Scalar": {
      const kind = valueKind(program, type, property);
      if (!kind || kind === "boolean") return undefined;
      return {
        value: kind === "number" ? "a number" : "a string",
        always: true,
      };
    }
    case "String":
    case "Number":
      return { value: JSON.stringify(type.value), always: false };
    case "EnumMember":
      return { value: JSON.stringify(type.value ?? type.name), always: false };
    case "Enum": {
      const [member] = type.members.values();
      return member
        ? { value: JSON.stringify(member.value ?? member.name), always: false }
        : undefined;
    }
    case "Union": {
      const variants = [...type.variants.values()]
        .map((v) => withoutNull(v.type))
        .filter((t) => !(t.kind === "Intrinsic" && t.name === "null"));
      for (const variant of variants) {
        const found = nonBoolean(program, variant, property);
        if (found) return { value: found.value, always: false };
      }
      return undefined;
    }
    case "Model":
      return { value: type.indexer ? "a list" : "an object", always: true };
    case "Tuple":
      return { value: "a list", always: true };
  }
  return undefined;
}
