import type { Diagnostic, Model, Program } from "@typespec/compiler";
import { getDoc } from "@typespec/compiler";
import { createDiagnostic } from "../lib.js";
import {
  type FieldNode,
  type LayoutNode,
  type ResolvedLayout,
  behind,
  isList,
} from "../layout.js";
import {
  addElementRule,
  dropReadOnlyEnablement,
  inheritEnablement,
  replaceElementRules,
  sectionRules,
  unwrap,
  wrapVisibility,
} from "./rules.js";
import {
  modelLabel,
  modelProperties,
  propHelpText,
  propLabel,
  propReadOnly,
  propWidget,
  readBlock,
} from "../model.js";
import {
  type NestedFieldRule,
  type UiNode,
  type UiOptions,
  addRule,
  applyNestedFieldRules,
  emitBlockUi,
  itemReadOnly,
  layoutSource,
  markAllReadOnly,
  markReadOnly,
  propRules,
  propertyUi,
  rescopeUi,
} from "./block-ui.js";

const key = (path: string[]) => path.join(".");

const emitted = new WeakMap<
  ResolvedLayout,
  { ui: UiNode; diagnostics: Diagnostic[] }
>();

/**
 * The JSON Forms UI for a layout. Each section is a top-level labelled Group. A field is laid
 * out as its model lays it out, less whatever the layout places elsewhere or omits, with the
 * entry's label, help text, widget and condition on top.
 */
export function emitLayoutUi(
  program: Program,
  layout: ResolvedLayout,
): { ui: UiNode; diagnostics: Diagnostic[] } {
  let result = emitted.get(layout);
  if (!result) emitted.set(layout, (result = build(program, layout)));
  return result;
}

function build(
  program: Program,
  layout: ResolvedLayout,
): { ui: UiNode; diagnostics: Diagnostic[] } {
  const excluded = [...layout.placed, ...layout.omitted];
  /** What is placed elsewhere or omitted from inside the field at `path`. */
  const excludedUnder = (path: string[]) =>
    excluded.filter((k) => k.startsWith(`${key(path)}.`));

  const placedRules = nestedFieldRules(program, layout.presented);
  /**
   * Outside a list, a layout adds the rules properties and models set on fields inside them
   * itself, wherever it places each field. Inside a list, the item's own layout adds them.
   */
  const placesNestedFields = (node: FieldNode) =>
    !node.scopeBase.length && !isList(node.prop.type);
  const uiOptions = (node: FieldNode): UiOptions =>
    placesNestedFields(node) ? { nestedFieldRules: false } : {};
  /** The rules on fields in `node`'s subtree, except the subtrees of entries it lists. */
  const rulesFor = (node: FieldNode) => {
    const listed = fieldPaths(node.listed ?? []);
    const inside = (path: string[]) =>
      startsWith(path, node.path) &&
      !listed.some((child) => startsWith(path, child));
    return {
      nestedFields: placedRules.nestedFields.filter((r) =>
        inside(dataPath(r.scope)),
      ),
      // Include read-only objects that contain the field, which a layout can place elsewhere.
      readOnly: placedRules.readOnly.filter(
        (scope) =>
          inside(dataPath(scope)) || startsWith(node.path, dataPath(scope)),
      ),
    };
  };

  /** Each node's enclosing field entry path, or `[]` at the top level. */
  const enclosing = new Map<LayoutNode, string[]>();
  const mark = (nodes: LayoutNode[], path: string[]) => {
    for (const node of nodes) {
      enclosing.set(node, path);
      if (node.kind === "field") mark(node.listed ?? [], node.path);
      else mark(node.children, path);
    }
  };
  mark(layout.sections, []);
  /**
   * Rules on the objects between `node` and its enclosing field entry. The layout renders no
   * element for these objects, so add their rules to `node`.
   */
  const skippedRules = (node: FieldNode) => {
    const outer = enclosing.get(node) ?? [];
    const base = startsWith(node.path, outer) ? outer.length : 0;
    const skipped = (scope: string) => {
      const path = dataPath(scope);
      return (
        path.length > base &&
        path.length < node.path.length &&
        startsWith(node.path, path)
      );
    };
    return [...placedRules.own, ...placedRules.nestedFields]
      .filter((r) => skipped(r.scope))
      .map((r) => r.rule as Parameters<typeof addElementRule>[1]);
  };

  const help = (entry: FieldNode["entry"]) =>
    propHelpText(program, entry) ?? getDoc(program, entry);

  /** Apply what an entry says about how its field is presented. */
  const present = (
    ui: UiNode,
    node: LayoutNode,
    fallbackLabel?: string,
  ): UiNode => {
    const out: UiNode = { ...ui };
    const label = propLabel(program, node.entry) ?? fallbackLabel;
    if (label) out.label = label;
    const description = help(node.entry);
    const widget = propWidget(program, node.entry);
    if (description || widget)
      out.options = {
        ...(out.options ?? {}),
        ...(description ? { description } : {}),
        ...(widget ? { widget } : {}),
      };
    // A layout's condition replaces the field's own of the same kind for this occurrence.
    return replaceElementRules(out, node.conditions ?? []);
  };

  /** The fields of `node`'s type that no entry lists, in their model's order. */
  const remaining = (node: FieldNode): UiNode[] => {
    const inner = behind(node.prop.type);
    if (!inner) return [];
    const list = isList(node.prop.type);
    const base = list ? node.path : node.scopeBase;
    const steps = list ? [] : node.path.slice(node.scopeBase.length);
    const own = emitBlockUi(
      program,
      layoutSource(program, inner),
      uiOptions(node),
    );
    // A single-value question has no fields to lay out.
    if (!own.elements) return [];
    return own.elements
      .map((child) => rescopeAll(child, steps))
      .map((child) => prune(child, base, excludedUnder(node.path)))
      .filter((child): child is UiNode => !!child);
  };

  const fieldUi = (node: FieldNode): UiNode[] => {
    const own = rescopeAll(
      propertyUi(program, node.prop, uiOptions(node)),
      node.path.slice(node.scopeBase.length, -1),
    );
    let ui: UiNode | undefined;
    if (node.listed) {
      const elements = [...node.listed.flatMap(nodeUi), ...remaining(node)];
      if (isList(node.prop.type)) {
        ui = {
          ...own,
          options: {
            ...(own.options ?? {}),
            detail: itemReadOnly(program, node.prop).reduce(markReadOnly, {
              type: "Group",
              elements,
            } as UiNode),
          },
        };
      } else if (own.type === "Group") {
        ui = { ...own, elements };
      } else {
        // A field that lays out as one Control becomes a Group once a layout lists entries in it.
        const inner = behind(node.prop.type);
        const label =
          propLabel(program, node.prop) ??
          (inner ? modelLabel(program, inner) : undefined);
        const description = getDoc(program, node.prop);
        ui = {
          type: "Group",
          ...(label ? { label } : {}),
          elements,
          ...(description ? { options: { description } } : {}),
        };
      }
    } else {
      ui = prune(own, node.scopeBase, excludedUnder(node.path));
    }
    if (!ui) return [];
    ui = present(ui, node);
    if (
      ui.type !== "Control" &&
      !isList(node.prop.type) &&
      propReadOnly(program, node.prop)
    )
      ui = markAllReadOnly(ui);
    if (placesNestedFields(node)) {
      ui = applyNestedFieldRules(ui, rulesFor(node));
      ui = skippedRules(node).reduce(addElementRule, ui);
    }
    for (const { scope, effect, condition } of node.targets ?? [])
      ui = addRule(ui, scope, { effect, condition });
    if (node.flatten && ui.type === "Group" && !isList(node.prop.type)) {
      // Add the field's rules to each child's own.
      const rules = [ui.showRule, ui.rule].filter(Boolean) as Parameters<
        typeof addElementRule
      >[1][];
      return (ui.elements ?? []).map((child) =>
        rules.reduce(addElementRule, child),
      );
    }
    return [ui];
  };

  const nodeUi = (node: LayoutNode): UiNode[] =>
    node.kind === "field"
      ? fieldUi(node)
      : [
          present(
            { type: "Group", elements: node.children.flatMap(nodeUi) },
            node,
            node.entry.name,
          ),
        ];

  /** A section is always a labelled Group, so a renderer shows it as one. */
  const sectionUi = (node: LayoutNode): UiNode[] => {
    const flat = node.kind === "field" ? { ...node, flatten: false } : node;
    return nodeUi(flat).map((ui) => {
      if (ui.type === "Group" && ui.label) return ui;
      if (ui.type === "Group") return { ...ui, label: node.entry.name };
      // Give the section the control's visibility rule and description, which are about the
      // section. Leave the enablement rule on a control that has both.
      const { section: rule, control } = sectionRules(ui);
      const { description, ...options } = control.options ?? {};
      if (control.options)
        if (Object.keys(options).length) control.options = options;
        else delete control.options;
      const label =
        propLabel(program, node.entry) ??
        (node.kind === "field"
          ? (propLabel(program, node.prop) ?? node.prop.name)
          : node.entry.name);
      return {
        type: "Group",
        label,
        elements: [control],
        ...(rule ? { rule } : {}),
        ...(description ? { options: { description } } : {}),
      };
    });
  };

  const block = readBlock(program, layout.presented);
  const label =
    modelLabel(program, layout.layout) ?? block?.label ?? block?.doc;
  const ui: UiNode = {
    type: "Group",
    elements: layout.sections.flatMap(sectionUi),
    ...(label ? { label } : {}),
  };

  // JSON Forms ignores a layout's enablement for a control with its own enable rule.
  const combined = inheritEnablement(
    wrapVisibility(dropReadOnlyEnablement(ui)),
  );
  return { ui: combined, diagnostics: duplicateLabels(layout, combined) };
}

/**
 * The rules every property and model in `form` sets on fields inside it, scoped from the form:
 * each rule with its field's scope, and the scopes of fields made read-only without a
 * condition. Stops at lists, whose items lay out their own.
 */
function nestedFieldRules(
  program: Program,
  form: Model,
): {
  nestedFields: NestedFieldRule[];
  readOnly: string[];
  own: NestedFieldRule[];
} {
  const nestedFields: NestedFieldRule[] = [];
  const readOnly: string[] = [];
  const own: NestedFieldRule[] = [];
  const add = (rules: ReturnType<typeof propRules>, path: string[]) => {
    for (const { scope, rule } of rules.nestedFields) {
      const node = rescopeAll({ type: "Control", scope, rule }, path);
      nestedFields.push({
        scope: node.scope!,
        rule: node.rule as NestedFieldRule["rule"],
      });
    }
    for (const scope of rules.readOnly)
      readOnly.push(rescopeAll({ type: "Control", scope }, path).scope!);
  };
  const visit = (model: Model, path: string[], seen: Set<Model>) => {
    if (seen.has(model)) return;
    add(propRules(program, model), path);
    for (const prop of modelProperties(model)) {
      const rules = propRules(program, prop);
      add(rules, path);
      for (const rule of rules.own) {
        const node = rescopeAll(
          { type: "Control", scope: `#/properties/${prop.name}`, rule },
          path,
        );
        own.push({
          scope: node.scope!,
          rule: node.rule as NestedFieldRule["rule"],
        });
      }
      if (propReadOnly(program, prop))
        readOnly.push(
          rescopeAll(
            { type: "Control", scope: `#/properties/${prop.name}` },
            path,
          ).scope!,
        );
      const inner = behind(prop.type);
      if (inner && !isList(prop.type))
        visit(inner, [...path, prop.name], new Set([...seen, model]));
    }
  };
  visit(form, [], new Set());
  return { nestedFields, readOnly, own };
}

/** The paths of the fields `nodes` place, looking through groups but not into fields. */
function fieldPaths(nodes: LayoutNode[]): string[][] {
  return nodes.flatMap((node) =>
    node.kind === "field" ? [node.path] : fieldPaths(node.children),
  );
}

const startsWith = (path: string[], prefix: string[]) =>
  prefix.every((step, i) => path[i] === step);

/** Re-prefix a node's scopes with each of `steps`, outermost first. */
function rescopeAll(node: UiNode, steps: string[]): UiNode {
  return [...steps].reverse().reduce(rescopeUi, node);
}

/** The data path a Control's scope addresses, relative to its root. */
function dataPath(scope: string): string[] {
  const tokens = scope.replace(/^#\/?/, "").split("/").filter(Boolean);
  const path: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i] === "properties" && tokens[i + 1]) path.push(tokens[++i]);
  }
  return path;
}

/**
 * Drop every Control whose path is excluded, and any Group left empty by that. `base` is the
 * path the node's scopes are relative to.
 */
function prune(
  node: UiNode,
  base: string[],
  excluded: string[],
): UiNode | undefined {
  if (!excluded.length) return node;
  const out: UiNode = { ...node };
  if (node.scope) {
    const path = key([...base, ...dataPath(node.scope)]);
    if (excluded.some((e) => path === e || path.startsWith(`${e}.`)))
      return undefined;
    const detail = node.options?.detail as UiNode | undefined;
    if (detail) {
      const pruned = prune(detail, path ? path.split(".") : base, excluded);
      out.options = {
        ...node.options,
        detail: pruned ?? { ...detail, elements: [] },
      };
    }
  }
  if (node.elements) {
    out.elements = node.elements
      .map((child) => prune(child, base, excluded))
      .filter((child): child is UiNode => !!child);
    if (node.elements.length && !out.elements.length) return undefined;
  }
  return out;
}

/** Sibling entries that render under one label, which an applicant cannot tell apart. */
function duplicateLabels(layout: ResolvedLayout, ui: UiNode): Diagnostic[] {
  const out: Diagnostic[] = [];
  const name = (node: UiNode) =>
    node.label ?? (node.scope ? dataPath(node.scope).slice(-1)[0] : undefined);
  const visit = (node: UiNode, where: string) => {
    const seen = new Map<string, UiNode>();
    for (const child of (node.elements ?? []).map(unwrap)) {
      const label = name(child);
      const first = label === undefined ? undefined : seen.get(label);
      if (label !== undefined && first)
        out.push(
          createDiagnostic({
            code: "layout-duplicate-label",
            target: layout.layout,
            format: {
              where,
              label,
              first: describe(first),
              second: describe(child),
            },
          }),
        );
      else if (label !== undefined) seen.set(label, child);
      visit(child, child.label ?? where);
      const detail = child.options?.detail as UiNode | undefined;
      if (detail) visit(detail, label ?? where);
    }
  };
  visit(ui, layout.layout.name);
  return out;
}

const describe = (node: UiNode) =>
  node.scope ?? (node.label ? `the group "${node.label}"` : "a group");
