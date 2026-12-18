import type {
  Diagnostic,
  DiagnosticTarget,
  Model,
  ModelProperty,
  Program,
  Type,
} from "@typespec/compiler";
import { type Node, SyntaxKind } from "@typespec/compiler/ast";
import { describePath, isPath, pathSteps } from "./expressions/resolver.js";
import { createDiagnostic } from "./lib.js";
import {
  ConditionProblem,
  conditionFields,
  answeredField,
  disjuncts,
  jsonFormsCondition,
  ownCondition,
  resolveCondition,
  conditionDeclarations,
  propVisibleRules,
  propEnabledRules,
  propReadOnlyRules,
  propRequiredRules,
  resolveNestedField,
  argumentText,
} from "./conditions/index.js";
import type { ConditionDeclaration } from "./conditions/index.js";
import type { Expression, FieldExpression } from "./expressions/index.js";
import { entryField, modelProperties, propFlatten, propOmit } from "./model.js";

/** A rule JSON Forms applies to one entry, or to a field inside it. */
export interface LayoutCondition {
  effect: "SHOW" | "ENABLE" | "DISABLE";
  /** The JSON Forms condition, scoped like the entry's own scope. */
  condition: Record<string, unknown>;
}

/** A rule an entry sets on a field inside the one it places, with `target`. */
export interface TargetCondition extends LayoutCondition {
  /** The field's scope. */
  scope: string;
}

/** One field placed by a layout. */
export interface FieldNode {
  kind: "field";
  entry: ModelProperty;
  /** The field's data path from the presented model, through list entries. */
  path: string[];
  /** The field at that occurrence. */
  prop: ModelProperty;
  /** The path of the list whose entries this field sits in; scopes are relative to it. */
  scopeBase: string[];
  /** The entries `@UI.field` lists for this field's contents, laid out before the rest. */
  listed?: LayoutNode[];
  flatten: boolean;
  /** At most one visibility rule, and any number of enablement rules. */
  conditions?: LayoutCondition[];
  targets?: TargetCondition[];
}

/** A group a layout makes up, holding only what it lists. */
export interface GroupNode {
  kind: "group";
  entry: ModelProperty;
  children: LayoutNode[];
  conditions?: LayoutCondition[];
}

export type LayoutNode = FieldNode | GroupNode;

export interface ResolvedLayout {
  layout: Model;
  presented: Model;
  /** One node per section, in order. */
  sections: LayoutNode[];
  /** Every path placed by an entry or omitted by one, as `a.b.c`. */
  placed: Set<string>;
  omitted: Set<string>;
  diagnostics: Diagnostic[];
}

/** Where the entries of one model of entries are resolved. */
interface Context {
  /** The type of the `@UI.field` being laid out, which relative references start from. */
  model?: Model;
  /** That field's path from the presented model. */
  path: string[];
  /** The entry laying it out, for messages. */
  label: string;
  /** The path of the enclosing list, which scopes are relative to. */
  scopeBase: string[];
}

/** The display conditions an entry can set, and what each does while it's true. */
const CONDITIONS = [
  {
    effect: "SHOW",
    decorator: "@UI.visible",
    verbs: ["shown when", "hidden when"],
  },
  {
    effect: "ENABLE",
    decorator: "@UI.enabled",
    verbs: ["enabled when", "disabled when"],
  },
  {
    effect: "DISABLE",
    decorator: "@UI.readOnly",
    verbs: ["read-only when", "editable when"],
  },
] as const;

const key = (path: string[]) => path.join(".");

const resolved = new WeakMap<Program, Map<Model, ResolvedLayout>>();

/**
 * Resolve a `@UI.layout` model: every reference to the occurrence it means, what each
 * entry places or omits, and the conditions entries set. Resolved once per program, so
 * validation and emission share one result.
 */
export function resolveLayout(
  program: Program,
  layout: Model,
  presented: Model,
): ResolvedLayout {
  let cache = resolved.get(program);
  if (!cache) resolved.set(program, (cache = new Map()));
  let result = cache.get(layout);
  if (!result)
    cache.set(layout, (result = resolve(program, layout, presented)));
  return result;
}

function resolve(
  program: Program,
  layout: Model,
  presented: Model,
): ResolvedLayout {
  const diagnostics: Diagnostic[] = [];
  const report = (
    code: Parameters<typeof createDiagnostic>[0]["code"],
    target: DiagnosticTarget,
    format: Record<string, string>,
    messageId?: string,
  ) =>
    diagnostics.push(
      createDiagnostic({ code, target, format, messageId } as Parameters<
        typeof createDiagnostic
      >[0]),
    );

  const placed = new Map<string, ModelProperty>();
  const omitted = new Set<string>();
  const sourcesRead: { entry: ModelProperty; source: string[] }[] = [];

  const place = (path: string[], entry: ModelProperty) => {
    if (placed.has(key(path)))
      report("layout-placed-twice", entry, {
        path: key(path),
        layout: layout.name,
      });
    placed.set(key(path), entry);
  };

  /**
   * The occurrence a reference means. The compiler has resolved it to a property; this
   * finds which occurrence of that property: relative to the field being laid out here,
   * or absolute from the presented model.
   */
  const resolveRef = (
    node: Node | undefined,
    property: Type,
    ctx: Context,
    target: ModelProperty,
  ): { path: string[]; prop: ModelProperty } | undefined => {
    let ref: Ref | undefined;
    if (property.kind === "Model" && isPath(property)) {
      const result = pathSteps(program, property, undefined);
      if ("code" in result) {
        report(result.code, target, result.format);
        return undefined;
      }
      ref = pathRef(result.steps);
    } else if (property.kind === "ModelProperty" && node) {
      ref = parseRef(node, property);
    }
    // A reference the compiler could not resolve is already an error of its own.
    if (!ref) return undefined;
    if (ctx.model) {
      const found = walk(ctx.model, ref.steps);
      if (found && ref.matches(found))
        return { path: [...ctx.path, ...ref.steps], prop: found };
    }
    const found = walk(presented, ref.steps);
    if (found && ref.matches(found)) {
      if (!startsWith(ref.steps, ctx.scopeBase)) {
        report(
          "layout-ref-root",
          target,
          { ref: ref.text, list: key(ctx.scopeBase) },
          "list",
        );
        return undefined;
      }
      return { path: ref.steps, prop: found };
    }
    report("layout-ref-root", target, {
      ref: ref.text,
      root: ref.root,
      here: ctx.model
        ? `${ctx.model.name || "the field's type"} (from ${ctx.label})`
        : presented.name,
      start: ctx.model?.name || presented.name,
      presented: presented.name,
    });
    return undefined;
  };

  /** A placing entry is named for its field, or for a step on the way to it. */
  const checkName = (entry: ModelProperty, path: string[]) => {
    if (path.includes(entry.name)) return;
    report("layout-entry-name", entry, {
      name: entry.name,
      path: key(path),
      field: path[path.length - 1],
    });
  };

  /** Validity belongs to the form, not to the layout presenting it. */
  const checkNoValidation = (entry: ModelProperty) => {
    for (const app of entry.decorators) {
      const definition = app.definition;
      if (definition?.namespace.name !== "Validation") continue;
      report("layout-validation", entry, {
        decorator: definition.name.slice(1),
        name: entry.name,
        presented: presented.name,
      });
    }
  };

  /**
   * The display conditions an entry sets, if any, with each field read like a reference: from
   * the placed field's type, the field being laid out, or the presented model.
   */
  const conditionOf = (
    entry: ModelProperty,
    ctx: Context,
    target?: { path: string[]; prop: ModelProperty },
  ): { conditions: LayoutCondition[]; targets: TargetCondition[] } => {
    const targets: TargetCondition[] = [];
    const own: {
      kind: (typeof CONDITIONS)[number];
      expression: Expression;
      paths: string[][];
      condition: Record<string, unknown>;
    }[] = [];
    const inner = target ? behind(target.prop.type) : undefined;
    for (const kind of CONDITIONS) {
      const all = conditionDeclarations(program, entry, kind.decorator);
      // Report an always read-only entry. A layout can't change the JSON Schema.
      if (kind.effect === "DISABLE" && all.some((d) => !d.condition))
        report("layout-read-only-without-condition", entry, {
          name: entry.name,
        });
      const declarations = all.filter((declaration) => declaration.condition);
      for (const declaration of stacked(program, entry, declarations))
        report("condition-stacked", entry, {
          decorator: declaration.decorator,
          name: entry.name,
        });
      for (const declaration of declarations) {
        const inputs = [
          ...(inner ? [inner] : []),
          ...(ctx.model && ctx.model !== inner ? [ctx.model] : []),
          presented,
        ];
        const resolved = resolveCondition(
          program,
          declaration,
          entry,
          inner,
          inputs.slice(inner ? 1 : 0),
        );
        diagnostics.push(...resolved.diagnostics);
        const condition = resolved.condition;
        if (!condition) continue;
        // Each field's path from the presented model.
        const fullPath = (field: FieldExpression) => {
          const steps = field.path.map((p) => p.name);
          if (field.input === inner && target)
            return [...target.path, ...steps];
          if (field.input === ctx.model) return [...ctx.path, ...steps];
          return steps;
        };
        const paths = conditionFields(condition.expression).map(fullPath);
        const outside = paths.find((p) => !startsWith(p, ctx.scopeBase));
        if (outside) {
          report(
            "layout-ref-root",
            entry,
            { ref: key(outside), list: key(ctx.scopeBase) },
            "list",
          );
          continue;
        }
        for (const path of paths) sourcesRead.push({ entry, source: path });
        let json: Record<string, unknown>;
        try {
          json = jsonFormsCondition(condition.expression, (field) =>
            fullPath(field).slice(ctx.scopeBase.length),
          );
        } catch (error) {
          if (!(error instanceof ConditionProblem)) throw error;
          report("condition-unsupported", entry, {
            decorator: declaration.decorator,
            name: entry.name,
            artifact: "a JSON Forms rule",
            reason: error.message,
          });
          continue;
        }
        if (condition.nestedField && target)
          targets.push({
            effect: kind.effect,
            condition: json,
            scope: `#/${[...target.path, ...condition.nestedField]
              .slice(ctx.scopeBase.length)
              .map((step) => `properties/${step}`)
              .join("/")}`,
          });
        else if (!condition.nestedField)
          own.push({
            kind,
            expression: condition.expression,
            paths,
            condition: json,
          });
      }
    }
    const conditions = own.map(({ kind, condition }) => ({
      effect: kind.effect,
      condition,
    }));
    if (!target) return { conditions, targets };

    const t = key(target.path);
    const declared = ownConditionKinds(program, target.prop);
    if (own.some(({ kind }) => declared.has(ruleKind(kind.effect))))
      report("layout-condition-replaces", entry, {
        name: entry.name,
        field: target.prop.name,
      });

    for (const chosen of own) {
      for (const s of chosen.paths.map(key))
        if (s === t || s.startsWith(`${t}.`))
          report("layout-condition-self", entry, {
            name: entry.name,
            source: s,
          });

      const predicates = conditionPredicates(chosen.expression, (field) =>
        key(
          field.input === inner
            ? [...target.path, ...field.path.map((p) => p.name)]
            : field.input === ctx.model
              ? [...ctx.path, ...field.path.map((p) => p.name)]
              : field.path.map((p) => p.name),
        ),
      );
      const verb = (negated: boolean) => chosen.kind.verbs[negated ? 1 : 0];
      const required = requiredness(
        program,
        presented,
        target.prop,
        target.path,
      );
      if (required === "always")
        report(
          "layout-condition-hides-required",
          entry,
          {
            name: entry.name,
            condition: predicates
              .map(
                ({ negated, source, values }) =>
                  `${verb(negated)} ${source} = ${values.map(String).join(" or ")}`,
              )
              .join(" and "),
          },
          "always",
        );
      else
        for (const { negated, source: s, values } of predicates) {
          const whileTrue = (chosen.kind.effect !== "DISABLE") !== negated;
          const shown = `${s} = ${values.map(String).join(" or ")}`;
          const same = (r: { source: string; value: unknown }) =>
            r.source === s && values.includes(r.value);
          if (whileTrue && required.some((r) => !same(r)))
            report(
              "layout-condition-hides-required",
              entry,
              {
                name: entry.name,
                required: required
                  .map((r) => `${r.source} = ${String(r.value)}`)
                  .join(" or "),
                condition: shown,
              },
              "narrower",
            );
          else if (!whileTrue && required.some(same))
            report(
              "layout-condition-hides-required",
              entry,
              { name: entry.name, condition: shown },
              "inverted",
            );
        }
    }

    return { conditions, targets };
  };

  /** One entry of a model of entries. */
  const entryNode = (
    entry: ModelProperty,
    ctx: Context,
  ): LayoutNode | undefined => {
    checkNoValidation(entry);
    const bound = entryField(program, entry);
    const type = entry.type;

    if (
      type.kind === "ModelProperty" ||
      (type.kind === "Model" && isPath(type))
    ) {
      const r = resolveRef(refNode(entry), type, ctx, entry);
      if (!r) return undefined;
      checkName(entry, r.path);
      if (propOmit(program, entry)) {
        omitted.add(key(r.path));
        return undefined;
      }
      place(r.path, entry);
      return fieldNode(entry, r, ctx);
    }

    if (type.kind !== "Model") {
      if (type.kind !== "Intrinsic")
        report("layout-entry-invalid", entry, { name: entry.name });
      return undefined;
    }

    if (!bound) {
      const children = entries(type, ctx);
      const { conditions, targets } = conditionOf(entry, ctx);
      if (targets.length)
        report(
          "condition-field-not-nested",
          entry,
          {
            decorator: "A display condition",
            name: entry.name,
          },
          "section",
        );
      return {
        kind: "group",
        entry,
        children,
        ...(conditions.length ? { conditions } : {}),
      };
    }

    const r = resolveRef(bound.node, bound.field, ctx, entry);
    if (!r) return undefined;
    checkName(entry, r.path);
    if (propOmit(program, entry)) {
      omitted.add(key(r.path));
      return undefined;
    }
    place(r.path, entry);
    const inner = behind(r.prop.type);
    const listed = inner
      ? entries(type, {
          model: inner,
          path: r.path,
          label: entry.name,
          scopeBase: isList(r.prop.type) ? r.path : ctx.scopeBase,
        })
      : [];
    return { ...fieldNode(entry, r, ctx), listed };
  };

  const fieldNode = (
    entry: ModelProperty,
    r: { path: string[]; prop: ModelProperty },
    ctx: Context,
  ): FieldNode => {
    const flatten = propFlatten(program, entry);
    if (flatten && (!behind(r.prop.type) || isList(r.prop.type)))
      report("layout-flatten-leaf", entry, { name: entry.name });
    const { conditions, targets } = conditionOf(entry, ctx, r);
    return {
      kind: "field",
      entry,
      path: r.path,
      prop: r.prop,
      scopeBase: ctx.scopeBase,
      flatten,
      ...(conditions.length ? { conditions } : {}),
      ...(targets.length ? { targets } : {}),
    };
  };

  const entries = (container: Model, ctx: Context): LayoutNode[] =>
    [...container.properties.values()]
      .map((entry) => entryNode(entry, ctx))
      .filter((node): node is LayoutNode => !!node);

  const sections: LayoutNode[] = [];
  const root: Context = { path: [], label: layout.name, scopeBase: [] };
  for (const section of layout.properties.values()) {
    // A field left out of every section is the one reference a layout may make at the top.
    const reference =
      section.type.kind === "ModelProperty" ||
      (section.type.kind === "Model" && isPath(section.type));
    const omittedField = reference && propOmit(program, section);
    if ((section.type.kind !== "Model" || reference) && !omittedField) {
      checkNoValidation(section);
      report("layout-section-not-group", section, {
        layout: layout.name,
        name: section.name,
      });
      continue;
    }
    const node = entryNode(section, root);
    if (node) sections.push(node);
  }

  for (const prop of modelProperties(presented)) {
    if (propOmit(program, prop)) continue;
    if (placed.has(prop.name) || omitted.has(prop.name)) continue;
    const parts = [...placed.keys()].filter((k) =>
      k.startsWith(`${prop.name}.`),
    );
    report(
      "layout-unplaced",
      layout,
      {
        presented: presented.name,
        field: prop.name,
        layout: layout.name,
        parts: parts.join(", "),
      },
      parts.length ? "partial" : undefined,
    );
  }

  for (const { entry, source } of sourcesRead) {
    const s = key(source);
    if ([...omitted].some((o) => s === o || s.startsWith(`${o}.`)))
      report("layout-condition-source-omitted", entry, {
        name: entry.name,
        source: s,
      });
  }

  return {
    layout,
    presented,
    sections,
    placed: new Set(placed.keys()),
    omitted,
    diagnostics,
  };
}

// --- references -----------------------------------------------------------

/** The syntax of a field reference used as an entry's type. */
const refNode = (entry: ModelProperty): Node | undefined => {
  const node = entry.node;
  return node?.kind === SyntaxKind.ModelProperty ? node.value : undefined;
};

interface Segment {
  selector: "" | "." | "::";
  name: string;
}

function segments(node: Node): Segment[] | undefined {
  switch (node.kind) {
    case SyntaxKind.TypeReference:
      return segments(node.target);
    case SyntaxKind.MemberExpression: {
      const base = segments(node.base);
      return base && [...base, { selector: node.selector, name: node.id.sv }];
    }
    case SyntaxKind.Identifier:
      return [{ selector: "", name: node.sv }];
    default:
      return undefined;
  }
}

/** A field reference: its property steps, the text of what they start from, and its text. */
interface Ref {
  steps: string[];
  root: string;
  text: string;
  /** Whether the property a walk of `steps` ends at is the one the reference names. */
  matches: (found: ModelProperty) => boolean;
}

/** A `Path<[A.b, B.c]>` reference, which names the property at its last step. */
const pathRef = (props: ModelProperty[]): Ref => ({
  steps: props.map((p) => p.name),
  root: props[0].model?.name ?? "",
  text: describePath(props),
  matches: (found) => sameProperty(found, props[props.length - 1]),
});

/**
 * The property steps of `A.b::type.c`, and the text of what they start from. `::type`
 * navigates to a property's type; it is not a step of its own.
 */
function parseRef(node: Node, property: ModelProperty): Ref | undefined {
  const segs = segments(node);
  if (!segs) return undefined;
  const first = segs.findIndex(
    (s, i) =>
      i > 0 &&
      s.selector === "." &&
      (segs[i + 1]?.selector === "::" || i === segs.length - 1),
  );
  if (first < 0) return undefined;
  const text = (list: Segment[]) =>
    list.map((s) => s.selector + s.name).join("");
  return {
    steps: segs
      .slice(first)
      .filter((s) => s.selector === ".")
      .map((s) => s.name),
    root: text(segs.slice(0, first)),
    text: text(segs),
    matches: (found) => sameProperty(found, property),
  };
}

/** The same property, or one copied from the other by a spread, `is` or `OmitProperties`. */
function sameProperty(found: ModelProperty, wanted: ModelProperty): boolean {
  for (let p: ModelProperty | undefined = found; p; p = p.sourceProperty)
    if (p === wanted) return true;
  for (let p: ModelProperty | undefined = wanted; p; p = p.sourceProperty)
    if (p === found) return true;
  return false;
}

/** Follow property names from `model`, through list entries, to where they end. */
function walk(model: Model, steps: string[]): ModelProperty | undefined {
  let current: Model | undefined = model;
  let prop: ModelProperty | undefined;
  for (const step of steps) {
    prop = current && modelProperties(current).find((p) => p.name === step);
    if (!prop) return undefined;
    current = behind(prop.type);
  }
  return prop;
}

/** The object a field holds, directly or as a list's entries. */
export function behind(type: Type): Model | undefined {
  if (type.kind !== "Model") return undefined;
  if (!type.indexer) return type;
  return type.indexer.value.kind === "Model" ? type.indexer.value : undefined;
}

export const isList = (type: Type) => type.kind === "Model" && !!type.indexer;

const startsWith = (path: string[], prefix: string[]) =>
  prefix.every((step, i) => path[i] === step);

// --- what the form says about a field -------------------------------------

/** A rule's kind: visibility (SHOW) or enablement (ENABLE, DISABLE). */
const ruleKind = (effect: LayoutCondition["effect"]) =>
  effect === "SHOW" ? "visibility" : "enablement";

/** The kinds of the conditions a field declares about itself. */
const ownConditionKinds = (program: Program, prop: ModelProperty) => {
  const own = (
    declarations: { condition?: unknown; nestedField?: unknown }[],
  ) => declarations.some((d) => d.condition && !d.nestedField);
  const kinds = new Set<ReturnType<typeof ruleKind>>();
  if (own(propVisibleRules(program, prop))) kinds.add("visibility");
  if (
    own(propEnabledRules(program, prop)) ||
    own(propReadOnlyRules(program, prop))
  )
    kinds.add("enablement");
  return kinds;
};

/**
 * The declarations after the first for each nested field, which give one field a rule twice.
 * A rule without a condition and one with a condition don't stack.
 */
export function stacked<T extends ConditionDeclaration>(
  program: Program,
  owner: Model | ModelProperty,
  declarations: T[],
): T[] {
  const seen = new Set<string>();
  return declarations.filter((declaration) => {
    const id = stackKey(program, owner, declaration);
    if (seen.has(id)) return true;
    seen.add(id);
    return false;
  });
}

/**
 * A key that is the same for two rules that stack: the nested field's resolved path after
 * `prefix`, and whether the rule has a condition. Uses the argument's text for a nested field
 * that doesn't resolve.
 */
export function stackKey(
  program: Program,
  owner: Model | ModelProperty,
  declaration: ConditionDeclaration,
  prefix: string[] = [],
): string {
  const nestedField = declaration.nestedField;
  const path = nestedField
    ? (resolveNestedField(program, nestedField, owner).path ?? [
        `?${argumentText(nestedField)}`,
      ])
    : [];
  return `${[...prefix, ...path].join(".")}${declaration.condition ? "" : " always"}`;
}

/** When the form requires a field: always, or under each of these conditions. */
function requiredness(
  program: Program,
  presented: Model,
  prop: ModelProperty,
  path: string[],
): "always" | { source: string; value: unknown }[] {
  if (!prop.optional || requiredByRule(program, presented, path))
    return "always";
  return propRequiredRules(program, prop).flatMap((declaration) => {
    if (declaration.nestedField || !declaration.condition) return [];
    const { condition, pathOf } = ownCondition(program, prop, declaration);
    if (!condition) return [];
    return disjuncts(condition.expression).flatMap((expression) =>
      conditionPredicates(expression, (field) =>
        key([...path.slice(0, -1), ...(pathOf(field) ?? [])]),
      ).flatMap(({ negated, source, values }) =>
        negated ? [] : values.map((value) => ({ source, value })),
      ),
    );
  });
}

/**
 * Whether `@Validation.required` without a condition requires the field at `path` from `model`
 * as a nested field of a model or property along the path: `@Validation.required(Sub.t)` on
 * `sub` for `["sub", "t"]`.
 */
export function requiredByRule(
  program: Program,
  model: Model,
  path: string[],
): boolean {
  const names = (owner: Model | ModelProperty, rest: string[]) =>
    propRequiredRules(program, owner).some(
      (declaration) =>
        !declaration.condition &&
        declaration.nestedField &&
        key(
          resolveNestedField(program, declaration.nestedField, owner).path ??
            [],
        ) === key(rest),
    );
  let current: Model | undefined = model;
  for (let i = 0; i < path.length && current; i++) {
    if (names(current, path.slice(i))) return true;
    const prop = modelProperties(current).find((p) => p.name === path[i]);
    if (!prop) return false;
    if (i + 1 < path.length && names(prop, path.slice(i + 1))) return true;
    current = behind(prop.type);
  }
  return false;
}

/** A condition on one field's value: it is one of `values`, or with `negated`, none of them. */
interface Predicate {
  negated: boolean;
  source: string;
  values: unknown[];
}

/**
 * The conditions an expression ANDs together, each as a predicate on one field. Skips a
 * condition that isn't one: a count, a comparison with `As`, or an OR of different fields.
 */
function conditionPredicates(
  expression: Expression,
  sourceOf: (field: FieldExpression) => string,
): Predicate[] {
  const atom = (e: Expression): Predicate | undefined => {
    if (e.kind === "not") {
      const inner = atom(e.condition);
      return inner && !inner.negated ? { ...inner, negated: true } : undefined;
    }
    if (e.kind === "or") {
      // Ignore `Not<Exists<…>>` and `Not<Answered<…>>` beside a comparison of the same field:
      // they widen the condition.
      const atoms = e.conditions
        .filter(
          (c) =>
            !(
              c.kind === "not" &&
              (c.condition.kind === "exists" || answeredField(c.condition))
            ),
        )
        .map(atom);
      const [first] = atoms;
      if (
        !first ||
        atoms.some((a) => !a || a.negated || a.source !== first.source)
      )
        return undefined;
      return {
        negated: false,
        source: first.source,
        values: atoms.flatMap((a) => a!.values),
      };
    }
    if (e.kind !== "is" || e.left.kind !== "field" || e.as) return undefined;
    const right = e.right;
    const values =
      e.operator === "in" && right.kind === "list"
        ? right.items.map((item) =>
            item.kind === "literal" ? item.value : undefined,
          )
        : right.kind === "literal" && e.operator === "eq"
          ? [right.value]
          : undefined;
    if (!values) return undefined;
    return { negated: false, source: sourceOf(e.left), values };
  };
  return (expression.kind === "and" ? expression.conditions : [expression])
    .map(atom)
    .filter((p): p is Predicate => !!p);
}
