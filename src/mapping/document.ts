import type {
  Diagnostic,
  EnumMember,
  Model,
  ModelProperty,
  Program,
} from "@typespec/compiler";
import {
  type Expression,
  expressionJson,
  type FieldExpression,
} from "../expressions/index.js";
import { modelProperties } from "../model.js";
import {
  filledFrom,
  mappedFromRoot,
  resolveMappingProperty,
  selectedShape,
  shapeOf,
} from "./property.js";
import { resolveMappingFrom } from "./source-tree.js";

/** Options for `mappingDocument`. */
export interface MappingDocumentOptions {
  /**
   * The name each property is written under, both as a key and in field paths. Defaults to
   * its TypeSpec name.
   */
  name?: (property: ModelProperty) => string;
}

/**
 * A mapping document: an object shaped like the target, with each key a target property and
 * each value the `$`-JSON it's written from.
 *
 * - A value target is its `@Mapping.from` expression.
 * - An object target filled from an object field is an object of its own properties, with
 *   paths that continue from the field: `applicant.name`.
 * - A list of objects filled from a list is `$each`, with an object `return` whose paths are
 *   relative to the item. A field that isn't in the item is read from the form as
 *   `$$INPUT.<path>`.
 * - A target whose `@Mapping.from` has a condition is an `$if` with that condition and no
 *   `else`.
 * - An object target with no `@Mapping.from` is a wrapper: its properties read the same
 *   scope as its parent.
 */
export interface MappingDocument {
  [key: string]: unknown;
}

/** `mappingDocument`'s result. */
export interface MappingDocumentResult {
  /** The model that names the form with `@Mapping.for` in this target. */
  root?: Model;
  /** The root's mapping document. Undefined when no root names the form in this target. */
  document?: MappingDocument;
  /**
   * The problems in the form's mapping, which `$onValidate` reports too. A target property
   * with a problem is left out of the document.
   */
  diagnostics: Diagnostic[];
}

/**
 * `form`'s mapping document in `target`, read from the root that names `form` with
 * `@Mapping.for`, in the order the root declares its properties.
 */
export function mappingDocument(
  program: Program,
  form: Model,
  target: EnumMember,
  options: MappingDocumentOptions = {},
): MappingDocumentResult {
  const root = mappedFromRoot(program, form, target);
  if (!root) return { diagnostics: [] };
  const name = options.name ?? ((p: ModelProperty) => p.name);
  const structure = (
    into: Model,
    from: Model,
    prefix: string,
    stack: Model[],
    root?: Model,
  ): MappingDocument => {
    // Without `root`, a `$$INPUT` field inside `Each` reads `from`, which starts at `prefix`.
    const json = (expression: Expression, prefix: string) =>
      expressionJson(expression, {
        name,
        prefix,
        ...(root ? {} : { inputPrefix: prefix }),
      });
    const out: MappingDocument = {};
    for (const prop of modelProperties(into)) {
      const to = shapeOf(prop.type);
      const resolved = resolveMappingProperty(program, prop, from, target, {
        ...(root ? { root } : {}),
        direct: from === form,
      });
      let value: unknown;
      if (resolved.from) value = valueOf(prop, resolved.from, from, prefix);
      else if (!resolved.declared && to.object && !to.array) {
        if (stack.includes(to.object)) continue;
        const inner = structure(
          to.object,
          from,
          prefix,
          [...stack, to.object],
          root,
        );
        if (Object.keys(inner).length) value = inner;
      }
      if (value === undefined) continue;
      out[name(prop)] = resolved.when
        ? { $if: { condition: json(resolved.when, prefix), then: value } }
        : value;
    }
    return out;

    /**
     * What `prop` is written from: its expression, or for an object or a list of objects,
     * the properties of its type, read from the field the expression names. Undefined for a
     * field whose shape doesn't match the target's.
     */
    function valueOf(
      prop: ModelProperty,
      expression: Expression,
      from: Model,
      prefix: string,
    ): unknown {
      const to = shapeOf(prop.type);
      const { field, otherwise } = filledFrom(expression);
      if (!field) return json(expression, prefix);
      if (selectedShape(field).array !== to.array) return undefined;
      if (
        to.object &&
        (expression.kind === "transform" || expression.kind === "lookup")
      )
        return undefined;
      if (!to.object || stack.includes(to.object))
        return json(expression, prefix);
      const object = to.object;
      const scoped = (source: FieldExpression): unknown => {
        const shape = selectedShape(source);
        if (shape.array !== to.array) return undefined;
        if (!shape.object) return json(source, prefix);
        const path = json(source, prefix) as { $get: string };
        return to.array
          ? {
              $each: {
                items: path,
                return: structure(
                  object,
                  shape.object,
                  "",
                  [...stack, object],
                  form,
                ),
              },
            }
          : structure(
              object,
              shape.object,
              path.$get,
              [...stack, object],
              root,
            );
      };
      if (expression.kind !== "if") return scoped(field);
      const then = scoped(field);
      const otherwiseValue = otherwise
        ? scoped(otherwise)
        : expression.else && json(expression.else, prefix);
      if (
        then === undefined ||
        (expression.else && otherwiseValue === undefined)
      )
        return undefined;
      return {
        $if: {
          condition: json(expression.condition, prefix),
          then,
          ...(expression.else ? { else: otherwiseValue } : {}),
        },
      };
    }
  };

  const document = structure(root, form, "", [root]);
  const diagnostics = (
    resolveMappingFrom(program, form, target)?.problems ?? []
  ).filter((d) => d.code !== "simpler-forms/mapping-from-wrapper");
  return { root, document, diagnostics };
}
