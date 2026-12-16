import type {
  Enum,
  EnumMember,
  Model,
  ModelProperty,
  Namespace,
  Program,
  Scalar,
  Type,
} from "@typespec/compiler";
import { reportDiagnostic } from "./lib.js";
import {
  Block,
  allBlocks,
  cardinalityAtLeastOnePathWhenPresent,
  cardinalityPositiveDecimalStringWhenPathPresent,
  cardinalityRequiredPathWhenPositiveDecimalString,
  childBlock,
  readBlock,
  propEncodedCheckboxGroup,
  hasNotBefore,
  notBeforeSourceName,
  propNotBefore,
  scalarType,
  declaredWidgetSets,
  widgetMembers,
  declaredTagSets,
  tagMembers,
  declaredEntitySets,
  entityMembers,
  declaredMappingSets,
  allLayouts,
  allMappingRoots,
} from "./model.js";
import { resolveMappingFrom } from "./mapping/source-tree.js";
import { resolveForms } from "./forms.js";
import { resolveLayout, stacked } from "./layout.js";
import {
  type ConditionDeclaration,
  type ConditionDecorator,
  ConditionProblem,
  conditionDeclarations,
  answeredField,
  always,
  disjuncts,
  isListType,
  jsonFormsCondition,
  ownCondition,
  pathInInput,
  schemaCondition,
  subjectModel,
  subjectPath,
  propVisibleRules,
  propRequiredRules,
} from "./conditions/index.js";
import type { Expression } from "./expressions/index.js";
import { emitLayoutUi } from "./emitters/layout-ui.js";
import { checkFormulas } from "./formula.js";

/**
 * Whole-program checks whose failure means the emitted artifacts would be wrong.
 *
 * These are errors, so they run here rather than in the linter, which may only warn. Each
 * one exists because the defect it catches is currently invisible: a question named after a
 * form, two blocks colliding on one output path, a condition comparing against a value the
 * source enum does not have, a formula that reads itself, a field that is required
 * but can be hidden, a widget no renderer was declared to provide, a form that cannot be
 * published, and a layout that misplaces a field.
 */
export function $onValidate(program: Program): void {
  const blocks = allBlocks(program);

  checkQuestionIds(program, blocks);
  checkDuplicateIds(program, blocks);
  program.reportDiagnostics(resolveForms(program).problems);
  checkLayouts(program);

  for (const block of blocks) {
    if (block.model.kind !== "Model") continue;
    checkRequiredButHidden(program, block.model);
    for (const prop of block.model.properties.values()) {
      checkRequiredButHidden(program, prop);
      checkEncodedCheckboxGroup(program, prop);
    }
  }

  checkConditions(program);
  checkWidgets(program);
  checkCatalogue(program);
  checkMappings(program);
  checkDateOrders(program);
  checkCardinalityPaths(program);
  checkFormulas(program);
}

function checkCardinalityPaths(program: Program): void {
  const visit = (namespace: Namespace): void => {
    for (const model of namespace.models.values()) {
      const modelConditions = propRequiredRules(program, model);
      const modelAlternatives = cardinalityAtLeastOnePathWhenPresent(
        program,
        model,
      );
      const modelPositiveConditions = [
        ...cardinalityRequiredPathWhenPositiveDecimalString(program, model),
        ...cardinalityPositiveDecimalStringWhenPathPresent(program, model),
      ];
      if (
        (modelConditions.length ||
          modelAlternatives.length ||
          modelPositiveConditions.length) &&
        !readBlock(program, model)
      ) {
        reportDiagnostic(program, {
          code: "cardinality-model-not-emitted",
          target: model,
          format: { model: model.name || "an anonymous model" },
        });
      } else {
        checkCardinalityTarget(program, model, model);
      }
      for (const property of model.properties.values()) {
        const root = objectBehind(program, property);
        if (!root) {
          for (const path of [
            ...cardinalityAtLeastOnePathWhenPresent(program, property).flatMap(
              (entry) => [entry.sourcePath, ...entry.targetPaths],
            ),
            ...cardinalityRequiredPathWhenPositiveDecimalString(
              program,
              property,
            ).flatMap((entry) => [entry.targetPath, entry.sourcePath]),
            ...cardinalityPositiveDecimalStringWhenPathPresent(
              program,
              property,
            ).flatMap((entry) => [entry.targetPath, entry.sourcePath]),
          ]) {
            reportDiagnostic(program, {
              code: "cardinality-path-unresolved",
              target: property,
              format: {
                path,
                model: property.name,
                reason: "the decorated value is not an object",
              },
            });
          }
          continue;
        }
        checkCardinalityTarget(program, property, root);
      }
    }
    for (const child of namespace.namespaces.values()) visit(child);
  };
  visit(program.getGlobalNamespaceType());
}

function checkCardinalityTarget(
  program: Program,
  target: Model | ModelProperty,
  root: Model,
): void {
  const modelName =
    root.name || (target.kind === "ModelProperty" ? target.name : "the model");
  for (const entry of cardinalityAtLeastOnePathWhenPresent(program, target)) {
    reportCardinalityPath(program, target, root, modelName, entry.sourcePath);
    for (const path of entry.targetPaths) {
      reportCardinalityPath(program, target, root, modelName, path);
    }
  }
  for (const entry of cardinalityRequiredPathWhenPositiveDecimalString(
    program,
    target,
  )) {
    reportCardinalityPath(program, target, root, modelName, entry.targetPath);
    reportCardinalityPath(program, target, root, modelName, entry.sourcePath);
    reportPositiveDecimalStringTarget(
      program,
      target,
      root,
      modelName,
      entry.sourcePath,
    );
  }
  for (const entry of cardinalityPositiveDecimalStringWhenPathPresent(
    program,
    target,
  )) {
    reportCardinalityPath(program, target, root, modelName, entry.targetPath);
    reportCardinalityPath(program, target, root, modelName, entry.sourcePath);
    reportPositiveDecimalStringTarget(
      program,
      target,
      root,
      modelName,
      entry.targetPath,
    );
  }
}

function reportPositiveDecimalStringTarget(
  program: Program,
  target: Model | ModelProperty,
  root: Model,
  modelName: string,
  path: string,
): void {
  const property = resolvedProperty(root, path.split("."));
  if (
    !property ||
    (property.type.kind === "Scalar" && scalarType(property.type) === "string")
  ) {
    return;
  }
  reportDiagnostic(program, {
    code: "positive-decimal-string-target-invalid",
    target,
    format: { path, model: modelName, type: property.type.kind },
  });
}

function reportCardinalityPath(
  program: Program,
  target: Model | ModelProperty,
  root: Model,
  modelName: string,
  path: string,
): void {
  const reason = resolvePath(program, root, path.split("."));
  if (!reason) return;
  reportDiagnostic(program, {
    code: "cardinality-path-unresolved",
    target,
    format: { path, model: modelName, reason },
  });
}

function resolvedProperty(
  model: Model,
  steps: string[],
): ModelProperty | undefined {
  let current: Model = model;
  let property: ModelProperty | undefined;
  for (const [index, step] of steps.entries()) {
    property = allProperties(current).get(step);
    if (!property) return undefined;
    if (index === steps.length - 1) return property;
    const next = property.type;
    if (next.kind !== "Model" || next.indexer) return undefined;
    current = next;
  }
  return property;
}

function checkDateOrders(program: Program): void {
  const visit = (namespace: Namespace): void => {
    for (const model of namespace.models.values()) {
      for (const prop of model.properties.values()) {
        if (!hasNotBefore(program, prop) || propNotBefore(program, prop))
          continue;
        reportDiagnostic(program, {
          code: "date-order-source-invalid",
          // A copy shares its original's declaration, so point at the model that copied it.
          target: prop.sourceProperty ? model : prop,
          format: {
            target: prop.sourceProperty
              ? `${model.name}.${prop.name}`
              : prop.name,
            source: notBeforeSourceName(program, prop),
          },
        });
      }
    }
    for (const child of namespace.namespaces.values()) visit(child);
  };
  visit(program.getGlobalNamespaceType());
}

/**
 * A widget is a contract with the program's renderers, which this library knows nothing about,
 * so the program declares the set it provides with `@UI.widgets`. A member of any other enum
 * would be emitted under a name no renderer has promised to handle.
 */
function checkWidgets(program: Program): void {
  const declared = declaredWidgetSets(program);
  for (const [prop, member] of widgetMembers(program)) {
    if (declared.has(member.enum)) continue;
    reportDiagnostic(program, {
      code: "widget-not-declared",
      target: prop,
      format: {
        name: prop.name,
        widget: member.name,
        enumName: member.enum.name,
      },
    });
  }
}

/**
 * Tags and entities are the program's catalogue vocabulary, declared with `@Meta.tags` and
 * `@Meta.entities` as widgets are with `@UI.widgets`. A member of any other enum would be
 * catalogued under a heading the program never named.
 */
function checkCatalogue(program: Program): void {
  const tagSets = declaredTagSets(program);
  for (const [type, members] of tagMembers(program)) {
    for (const member of members) {
      if (tagSets.has(member.enum)) continue;
      reportDiagnostic(program, {
        code: "tag-not-declared",
        target: type,
        format: {
          name: type.name,
          tag: member.name,
          enumName: member.enum.name,
        },
      });
    }
  }
  const entitySets = declaredEntitySets(program);
  for (const [type, member] of entityMembers(program)) {
    if (entitySets.has(member.enum)) continue;
    reportDiagnostic(program, {
      code: "entity-not-declared",
      target: type,
      format: {
        name: type.name,
        entity: member.name,
        enumName: member.enum.name,
      },
    });
  }
}

/**
 * A mapping is a contract with one of the program's emitters, declared with
 * `@Mapping.targets` as a widget is with `@UI.widgets`. Each root is resolved once per form it
 * names, and every problem is reported once, however many forms reach the model it's on.
 */
function checkMappings(program: Program): void {
  const declared = declaredMappingSets(program);
  const roots = allMappingRoots(program);
  // Key by the problem's target and message, and roots by mapping and form, so models that
  // share a name in different namespaces stay apart.
  const reported = new Map<unknown, Set<string>>();
  const first = new Map<EnumMember, Map<Model, Model>>();

  for (const { root, mapping, form } of roots) {
    const byForm = first.get(mapping) ?? new Map<Model, Model>();
    first.set(mapping, byForm);
    const earlier = byForm.get(form);
    if (earlier && earlier !== root) {
      reportDiagnostic(program, {
        code: "mapping-root-duplicate",
        target: root,
        format: {
          name: root.name || "an anonymous model",
          other: earlier.name || "an anonymous model",
          mapping: mapping.name,
          form: form.name,
        },
      });
      continue;
    }
    byForm.set(form, root);
    if (!declared.has(mapping.enum))
      reportDiagnostic(program, {
        code: "mapping-target-undeclared",
        target: root,
        format: {
          name: root.name || "an anonymous model",
          mapping: mapping.name,
          enumName: mapping.enum.name,
        },
      });
    for (const problem of resolveMappingFrom(program, form, mapping)
      ?.problems ?? []) {
      // A wrapper element is a limit of what an emitter writes, not a broken link: the
      // emitter whose output can't hold one reports it.
      if (problem.code === "simpler-forms/mapping-from-wrapper") continue;
      const messages = reported.get(problem.target) ?? new Set<string>();
      if (messages.has(problem.message)) continue;
      reported.set(problem.target, messages.add(problem.message));
      program.reportDiagnostic(problem);
    }
  }
}

function checkEncodedCheckboxGroup(
  program: Program,
  prop: ModelProperty,
): void {
  const contract = propEncodedCheckboxGroup(program, prop);
  if (!contract) return;

  const fail = (reason: string): void =>
    reportDiagnostic(program, {
      code: "encoded-checkbox-contract-invalid",
      target: prop,
      format: { name: prop.name, reason },
    });
  const enumeration = enumOf(prop.type);
  if (!enumeration) {
    fail("the field type is not an enum");
    return;
  }
  if (Object.keys(contract).sort().join(",") !== "choices,combinations") {
    fail("exactly choices and combinations must be declared");
    return;
  }
  const choices = contract.choices;
  const combinations = contract.combinations;
  if (
    !Array.isArray(choices) ||
    !Array.isArray(combinations) ||
    !choices.length
  ) {
    fail("choices and combinations must be non-empty arrays");
    return;
  }
  const typedChoices = choices as Record<string, unknown>[];
  if (
    typedChoices.some(
      (choice) =>
        !choice ||
        typeof choice !== "object" ||
        Array.isArray(choice) ||
        Object.keys(choice).sort().join(",") !== "code,label" ||
        typeof choice.code !== "string" ||
        !choice.code ||
        typeof choice.label !== "string" ||
        !choice.label,
    )
  ) {
    fail("each choice must contain one non-empty code and label");
    return;
  }
  const codes = typedChoices.map((choice) => choice.code as string);
  const labels = typedChoices.map((choice) => choice.label as string);
  if (
    new Set(codes).size !== codes.length ||
    new Set(labels).size !== labels.length
  ) {
    fail("choice codes and labels must be unique");
    return;
  }

  const values = new Set<string>();
  for (const raw of combinations as Record<string, unknown>[]) {
    if (
      !raw ||
      typeof raw !== "object" ||
      Array.isArray(raw) ||
      Object.keys(raw).sort().join(",") !== "members,value" ||
      typeof raw.value !== "string" ||
      !raw.value ||
      !Array.isArray(raw.members) ||
      !raw.members.length ||
      raw.members.some(
        (member) => typeof member !== "string" || !codes.includes(member),
      ) ||
      new Set(raw.members).size !== raw.members.length ||
      values.has(raw.value)
    ) {
      fail(
        "every combination must have a unique value and unique known members",
      );
      return;
    }
    values.add(raw.value);
  }
  const enumValues = [...enumeration.members.values()].map((member) =>
    String(member.value ?? member.name),
  );
  if (
    enumValues.length !== values.size ||
    enumValues.some((value) => !values.has(value))
  ) {
    fail("combination values must exactly match the field enum");
  }
}

// ---------------------------------------------------------------------------
// layouts

/**
 * Every layout is resolved and laid out here, published or not, so a preview-only layout
 * is checked as strictly as a form's.
 */
function checkLayouts(program: Program): void {
  for (const [layout, presented] of allLayouts(program)) {
    const resolved = resolveLayout(program, layout, presented);
    program.reportDiagnostics(resolved.diagnostics);
    program.reportDiagnostics(emitLayoutUi(program, resolved).diagnostics);
  }
}

// ---------------------------------------------------------------------------
// identity

/** Words that name a form rather than a meaning. */
const FORM_WORDS = [
  "sf424",
  "sf-424",
  "sf424a",
  "sf424b",
  "sf424c",
  "sf424d",
  "rr",
  "sflll",
  "cd511",
  "epa",
  "neh",
  "phs",
  "key-contacts",
  "key_contacts",
  "lobbying",
  "profile",
  "short",
];

function checkQuestionIds(program: Program, blocks: Block[]): void {
  for (const block of blocks) {
    if (block.kind !== "question") continue;
    const id = block.id.toLowerCase();
    const pathSegments = id.split("/");
    const wordSegments = id.split(/[/\-_]/);
    const offender = FORM_WORDS.find(
      (word) => pathSegments.includes(word) || wordSegments.includes(word),
    );
    if (offender) {
      reportDiagnostic(program, {
        code: "form-scoped-question-id",
        target: block.model,
        format: { id: block.id },
      });
    }
  }
}

/**
 * Two blocks claiming one id would write to one output path, and the second would win
 * silently. The usual cause is `model X is Y`, which copies the base's decorators --
 * including its identity -- where `extends` would not.
 */
function checkDuplicateIds(program: Program, blocks: Block[]): void {
  const byId = new Map<string, Block>();
  for (const block of blocks) {
    const first = byId.get(block.id);
    if (first) {
      reportDiagnostic(program, {
        code: "duplicate-block-id",
        target: block.model,
        format: {
          id: block.id,
          first: name(first.model),
          second: name(block.model),
        },
      });
      continue;
    }
    byId.set(block.id, block);
  }
}

const name = (type: Model | Scalar | Enum) => type.name || "an anonymous model";

// ---------------------------------------------------------------------------
// conditions

/** The condition decorators, and what each writes. */
const CONDITION_KINDS = [
  { decorator: "@UI.visible", artifact: "a JSON Forms rule" },
  { decorator: "@UI.enabled", artifact: "a JSON Forms rule" },
  { decorator: "@UI.readOnly", artifact: "a JSON Forms rule" },
  { decorator: "@Validation.required", artifact: "a JSON Schema if" },
  { decorator: "@Validation.constraints", artifact: "a JSON Schema if" },
] as const satisfies { decorator: ConditionDecorator; artifact: string }[];

/**
 * Check every rule declared in the program, except a layout's, which `resolveLayout` checks:
 * that it resolves, that it fits the artifact it's written to, that its subject is inside the
 * property's type or the model, that it isn't stacked, and that it compares an enumerated
 * field with one of its members.
 */
function checkConditions(program: Program): void {
  const layouts = new Set(allLayouts(program).keys());
  const visit = (namespace: Namespace): void => {
    for (const model of namespace.models.values()) {
      if (layouts.has(model)) continue;
      for (const { decorator, artifact } of CONDITION_KINDS) {
        const declarations = conditionDeclarations(program, model, decorator);
        checkStacked(program, model, declarations);
        for (const declaration of declarations) {
          if (!declaration.subject)
            reportDiagnostic(program, {
              code: "condition-subject-invalid",
              messageId: "missing",
              target: model,
              format: {
                decorator: declaration.decorator,
                name: model.name || "an anonymous model",
              },
            });
          else checkCondition(program, model, declaration, artifact);
        }
      }
      for (const prop of model.properties.values())
        for (const { decorator, artifact } of CONDITION_KINDS) {
          const declarations = conditionDeclarations(program, prop, decorator);
          checkStacked(program, prop, declarations);
          for (const declaration of declarations)
            checkCondition(program, prop, declaration, artifact);
        }
    }
    for (const child of namespace.namespaces.values()) visit(child);
  };
  visit(program.getGlobalNamespaceType());
}

function checkStacked(
  program: Program,
  owner: Model | ModelProperty,
  declarations: ConditionDeclaration[],
): void {
  for (const declaration of stacked(declarations))
    reportDiagnostic(program, {
      code: "condition-stacked",
      target: owner,
      format: {
        decorator: declaration.decorator,
        name: owner.name || "an anonymous model",
      },
    });
}

function checkCondition(
  program: Program,
  owner: Model | ModelProperty,
  declaration: ConditionDeclaration,
  artifact: string,
): void {
  const { condition, diagnostics, pathOf } = ownCondition(
    program,
    owner,
    declaration,
  );
  program.reportDiagnostics(diagnostics);
  if (!condition) return;
  const name = owner.name || "an anonymous model";
  const unsupported = (reason: string) =>
    reportDiagnostic(program, {
      code: "condition-unsupported",
      target: owner,
      format: { decorator: declaration.decorator, name, artifact, reason },
    });
  const required = declaration.decorator === "@Validation.required";
  // `@UI.readOnly` and `@Validation.constraints` without a condition always apply.
  const unconditional =
    declaration.decorator === "@UI.readOnly" ||
    declaration.decorator === "@Validation.constraints";
  if (!declaration.condition) {
    if (required && !condition.subject)
      unsupported("without a condition, make the property required");
    else if (!required && !unconditional) unsupported("it needs a condition");
    return;
  }
  if (always(condition.expression))
    return unsupported("true always holds, so leave out the condition");
  const list = owner.kind === "ModelProperty" && isListType(owner.type);
  const nested =
    required &&
    !!condition.subject &&
    (condition.insideInner || owner.kind === "Model");
  if (condition.subject && list && !nested)
    return unsupported(
      "a subject inside a list item takes a condition on that item's fields",
    );
  try {
    if (artifact === "a JSON Forms rule")
      jsonFormsCondition(condition.expression, pathOf);
    else {
      // An empty Or<[]> has no disjuncts, so check it whole.
      const parts = disjuncts(condition.expression);
      for (const expression of parts.length ? parts : [condition.expression])
        schemaCondition(expression, nested ? pathInInput : pathOf);
    }
  } catch (error) {
    if (!(error instanceof ConditionProblem)) throw error;
    unsupported(error.message);
  }
  checkEnumValues(program, owner, condition.expression);
}

/**
 * A comparison of an enumerated field with a value that isn't one of its members never holds,
 * so the field it governs is permanently hidden, read-only, or never required.
 */
function checkEnumValues(
  program: Program,
  owner: Model | ModelProperty,
  expression: Expression,
): void {
  const visit = (e: Expression): void => {
    // Answered<x> compares with null, "", and [], which no enum lists.
    if (answeredField(e)) return;
    if (e.kind === "not") return visit(e.condition);
    if (e.kind === "and" || e.kind === "or") return e.conditions.forEach(visit);
    if (e.kind !== "is") return;
    // `Is<value, "in", Form.list>` compares the list's items with a literal on the left.
    const contains = e.operator === "in" && e.right.kind === "field";
    const [field, other] = contains ? [e.right, e.left] : [e.left, e.right];
    if (field.kind !== "field") return;
    const enumeration = enumOf(field.property.type);
    if (!enumeration) return;
    const members = [...enumeration.members.values()].map(
      (m) => m.value ?? m.name,
    );
    const values =
      other.kind === "list"
        ? other.items.map((item) =>
            item.kind === "literal" ? item.value : undefined,
          )
        : other.kind === "literal"
          ? [other.value]
          : [];
    for (const value of values) {
      if (value === undefined || members.includes(value as string | number))
        continue;
      reportDiagnostic(program, {
        code: "condition-value-not-in-enum",
        target: owner,
        format: {
          value: String(value),
          enumName: enumeration.name,
          members:
            members.slice(0, 6).join(", ") +
            (members.length > 6 ? ", ..." : ""),
        },
      });
    }
  };
  visit(expression);
}

/** The enum behind a property's type, looking through an array. */
function enumOf(type: Type): Enum | undefined {
  if (type.kind === "Enum") return type;
  if (type.kind === "Model" && type.indexer) return enumOf(type.indexer.value);
  return undefined;
}

/**
 * A field that is always required but only sometimes visible is a dead end: the applicant
 * cannot submit and cannot see why. This is the check that is impossible in the shipping
 * architecture, where requiredness lives in the JSON Schema and visibility in the UI
 * schema, in different languages. Checks the property's own `@UI.visible`, and each one with
 * a subject on the property or model.
 */
function checkRequiredButHidden(
  program: Program,
  owner: Model | ModelProperty,
): void {
  for (const declaration of propVisibleRules(program, owner)) {
    if (!declaration.condition) continue;
    let field: ModelProperty | undefined;
    let fieldName: string;
    if (!declaration.subject) {
      if (owner.kind !== "ModelProperty") continue;
      field = owner;
      fieldName = owner.name;
    } else {
      const path = subjectPath(program, declaration.subject, owner);
      const start =
        owner.kind === "Model" ? owner : subjectModel(program, owner);
      field = path && start && walkPath(program, start, path);
      fieldName = path ? path.join(".") : "";
    }
    if (field && !field.optional)
      reportDiagnostic(program, {
        code: "required-but-unreachable",
        target: owner,
        format: { name: fieldName },
      });
  }
}

/** Follow `path` from `model` through objects and list items to its last property. */
function walkPath(
  program: Program,
  model: Model,
  path: string[],
): ModelProperty | undefined {
  let current: Model | undefined = model;
  let prop: ModelProperty | undefined;
  for (const step of path) {
    prop = current && allProperties(current).get(step);
    if (!prop) return undefined;
    current = objectBehind(program, prop);
  }
  return prop;
}

// ---------------------------------------------------------------------------
// paths

/** Undefined when the path resolves; otherwise why it did not. */
function resolvePath(
  program: Program,
  model: Model,
  steps: string[],
): string | undefined {
  let current: Model | undefined = model;
  for (const [index, step] of steps.entries()) {
    if (!current) return `${steps.slice(0, index).join(".")} is not an object`;
    const prop = allProperties(current).get(step);
    if (!prop) {
      const known = [...allProperties(current).keys()].slice(0, 8).join(", ");
      return `${current.name || "the model"} has no property "${step}" (has ${known})`;
    }
    if (index === steps.length - 1) return undefined;
    current = objectBehind(program, prop);
  }
  return undefined;
}

/** Own and inherited properties, the derived declaration winning. */
function allProperties(model: Model): Map<string, ModelProperty> {
  const out = new Map<string, ModelProperty>();
  const chain: Model[] = [];
  for (let m: Model | undefined = model; m; m = m.baseModel) chain.unshift(m);
  for (const m of chain)
    for (const prop of m.properties.values()) out.set(prop.name, prop);
  return out;
}

/** The object a property holds, whether directly or as the entries of a list. */
function objectBehind(
  program: Program,
  prop: ModelProperty,
): Model | undefined {
  const type = prop.type;
  if (type.kind !== "Model") return undefined;
  if (type.indexer) {
    const item = type.indexer.value;
    return item.kind === "Model" ? item : undefined;
  }
  const block = childBlock(program, prop);
  if (block && block.scalar) return undefined;
  return type;
}

/** The emitter needs the same notion of "all properties", derived declaration winning. */
export { allProperties as inheritedProperties };
