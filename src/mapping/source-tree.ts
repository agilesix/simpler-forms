import type {
  Diagnostic,
  EnumMember,
  Model,
  ModelProperty,
  Program,
} from "@typespec/compiler";
import type { Expression } from "../expressions/index.js";
import { createDiagnostic } from "../lib.js";
import { type MappingSelection, modelProperties } from "../model.js";
import {
  filledFrom,
  mappedFromRoot,
  resolveMappingProperty,
  selectedShape,
  shapeOf,
} from "./property.js";

/**
 * How a filled source property relates to its target:
 *
 *   leaf    a value, filling a value
 *   object  an object, filling an object; its children are filled within that object
 *   array   a list, filling a list; for a list of objects, its children are filled within
 *           the target's item
 *   group   an object with no element of its own whose descendants fill elements: flattened,
 *           its children landing in the parent's target
 */
export type MappingNodeKind = "leaf" | "object" | "array" | "group";

export interface MappingNode {
  /** Property names from the form to this one, this one last. */
  sourcePath: string[];
  source: ModelProperty;
  /** The target property this node fills. A group has none. */
  target?: ModelProperty;
  kind: MappingNodeKind;
  /** The filled properties below an object, a list of objects, or a group, in source order. */
  children: MappingNode[];
  /**
   * The target's `@Mapping.from` expression, with field paths relative to the field its
   * parent is filled from. `source` is the field it reads: the expression itself, the value
   * inside a `Transform` or `Lookup`, or the `then` of an `If`. A group has none.
   */
  expression?: Expression;
  /** The condition of the target's `@Mapping.from`, with paths relative to its parent's field. */
  condition?: Expression;
  /**
   * Which items of the list at `sourcePath` fill the target, when the expression names them
   * with `Item` or `Slice`. `kind` describes what's selected: one item of a list of objects
   * is an `object`.
   */
  select?: MappingSelection;
  /**
   * The field the target is filled from while the condition of an `If<cond, then, else>`
   * expression fails: its `else`, when that's a field. It's the same kind of field as
   * `source`.
   */
  otherwise?: {
    sourcePath: string[];
    source: ModelProperty;
    select?: MappingSelection;
  };
}

/** A form's mapping in one target: the root, the form it reads, and the filled tree. */
export interface ResolvedMapping {
  mapping: EnumMember;
  source: Model;
  target: Model;
  children: MappingNode[];
}

/**
 * `form`'s mapping in `mapping`, read from the root that names `form` with `@Mapping.for`,
 * or undefined if no root does.
 *
 * Each target property is filled from the field its `@Mapping.from` expression reads, found
 * among the fields of the one its parent is filled from; one found below a field with no
 * element of its own lands in a group. A target property with no `@Mapping.from` whose own
 * properties are filled is a wrapper element, which a tree keyed by the form's properties
 * can't hold: it's left out, with a `mapping-from-wrapper` problem for an emitter whose
 * output can't hold it either to report. A target filled from an expression that reads no
 * field, such as a literal or a `Sum`, is left out too, as is one inside a list of objects
 * that reads the form instead of the item. `problems` has every diagnostic the
 * expressions raise, in this form.
 */
export function resolveMappingFrom(
  program: Program,
  form: Model,
  mapping: EnumMember,
): { resolved: ResolvedMapping; problems: Diagnostic[] } | undefined {
  const target = mappedFromRoot(program, form, mapping);
  if (!target) return undefined;
  const problems: Diagnostic[] = [];

  const walk = (
    into: Model,
    from: Model,
    prefix: string[],
    stack: Model[],
    root?: Model,
  ): MappingNode[] => {
    const nodes: MappingNode[] = [];
    for (const element of modelProperties(into)) {
      const to = shapeOf(element.type);
      const resolved = resolveMappingProperty(program, element, from, mapping, {
        ...(root ? { root } : {}),
        direct: from === form,
      });
      problems.push(...resolved.diagnostics);
      if (!resolved.declared) {
        if (!to.object || to.array || stack.includes(to.object)) continue;
        // Structure: its own elements are filled from the same field as its parent.
        const inner = walk(
          to.object,
          from,
          prefix,
          [...stack, to.object],
          root,
        );
        if (inner.length)
          problems.push(
            createDiagnostic({
              code: "mapping-from-wrapper",
              target: element,
              format: {
                mapping: mapping.name,
                target: describe(element),
                context: from.name || "an anonymous model",
              },
            }),
          );
        continue;
      }
      if (!resolved.from) continue;
      const { field, otherwise } = filledFrom(resolved.from);
      if (!field) continue;
      const sourcePath = [
        ...(field.root ? [] : prefix),
        ...field.path.map((p) => p.name),
      ];
      const shape = selectedShape(field);
      if (shape.array !== to.array) {
        problems.push(
          createDiagnostic({
            code: "mapping-from-cardinality-mismatch",
            target: element,
            format: {
              mapping: mapping.name,
              target: describe(element),
              source: sourcePath.join("."),
              targetShape: to.array ? "a list" : "a single value",
              sourceShape: shape.array ? "a list" : "a single value",
            },
          }),
        );
        continue;
      }
      if (
        to.object &&
        (resolved.from.kind === "transform" || resolved.from.kind === "lookup")
      ) {
        problems.push(
          createDiagnostic({
            code: "mapping-from-object-value",
            target: element,
            format: {
              mapping: mapping.name,
              target: describe(element),
              template:
                resolved.from.kind === "transform" ? "Transform" : "Lookup",
            },
          }),
        );
        continue;
      }
      // A tree keyed by the item's properties can't contain a field of the form.
      if (field.root) continue;
      const alternative = otherwise && selectedShape(otherwise);
      const sameShape =
        alternative?.array === shape.array &&
        !alternative?.object === !shape.object;
      if (otherwise && !sameShape)
        problems.push(
          createDiagnostic({
            code: "mapping-else-shape-mismatch",
            target: element,
            format: {
              mapping: mapping.name,
              target: describe(element),
              source: sourcePath.join("."),
              otherwise: [...prefix, ...otherwise.path.map((p) => p.name)].join(
                ".",
              ),
            },
          }),
        );
      const children =
        shape.object && to.object && !stack.includes(to.object)
          ? walk(
              to.object,
              shape.object,
              sourcePath,
              [...stack, to.object],
              shape.array ? form : root,
            )
          : [];
      insert(nodes, field.path, prefix, {
        sourcePath,
        source: field.property,
        target: element,
        kind: shape.array ? "array" : shape.object ? "object" : "leaf",
        children,
        expression: resolved.from,
        ...(resolved.when ? { condition: resolved.when } : {}),
        ...(field.select ? { select: field.select } : {}),
        ...(otherwise && sameShape
          ? {
              otherwise: {
                sourcePath: [...prefix, ...otherwise.path.map((p) => p.name)],
                source: otherwise.property,
                ...(otherwise.select ? { select: otherwise.select } : {}),
              },
            }
          : {}),
      });
    }
    return nodes;
  };

  const children = walk(target, form, [], [target]);
  return {
    resolved: { mapping, source: form, target, children },
    problems,
  };
}

/** Adds `node` under group nodes for each property `path` passes through on the way to it. */
function insert(
  nodes: MappingNode[],
  path: ModelProperty[],
  prefix: string[],
  node: MappingNode,
): void {
  let level = nodes;
  const steps = [...prefix];
  for (const prop of path.slice(0, -1)) {
    steps.push(prop.name);
    let group = level.find((n) => n.kind === "group" && n.source === prop);
    if (!group) {
      group = {
        sourcePath: [...steps],
        source: prop,
        kind: "group",
        children: [],
      };
      level.push(group);
    }
    level = group.children;
  }
  level.push(node);
}

const describe = (prop: ModelProperty) =>
  prop.model?.name ? `${prop.model.name}.${prop.name}` : prop.name;
