# simpler-forms

A [TypeSpec](https://typespec.io) library for specifying forms once and emitting portable form
artifacts: a JSON Schema for the data, a UI schema for the layout, and an index describing how
the two relate.

The library holds no form content and no vocabulary of its own. Your program supplies the
questions, the forms, and the widgets, tags and mapping targets they use.

## Install

```bash
pnpm add -D simpler-forms @typespec/compiler @typespec/json-schema
```

`@typespec/compiler` and `@typespec/json-schema` are peer dependencies, so you control the
compiler version.

## Quick start

`tspconfig.yaml`:

```yaml
emit:
  - simpler-forms
options:
  simpler-forms:
    property-casing: snake
linter:
  extends:
    - simpler-forms/recommended
```

`main.tsp`:

```tsp
import "@typespec/json-schema";
import "simpler-forms";

using SimplerForms;

@Meta.tags(Tag)
@Meta.entities(Entity)
namespace Catalogue {
  enum Tag { name, contact }
  enum Entity { poc }
}

@UI.widgets(Widget)
namespace Rendering {
  enum Widget { Text, TextArea }
}

@JsonSchema.jsonSchema
namespace Questions {
  /** The name of the person to contact. */
  @Meta.question(#{ id: "poc/name", entity: Catalogue.Entity.poc })
  @Meta.tag(Catalogue.Tag.name, Catalogue.Tag.contact)
  model PersonName {
    @UI.label("First Name") firstName: string;
    @UI.label("Last Name") lastName: string;
  }
}

@JsonSchema.jsonSchema
namespace Forms {
  /** Who to contact about this application. */
  @Meta.form(#{ id: "point-of-contact", formName: "POINT OF CONTACT" })
  model PointOfContact {
    @UI.label("Contact Name")
    name: Questions.PersonName;

    @UI.label("Notes")
    @UI.widget(Rendering.Widget.TextArea)
    notes?: string;
  }
}
```

`tsp compile main.tsp` writes:

```
tsp-output/simpler-forms/
  question-bank/poc/name/      schema.json  ui.json  index.json
  forms/point-of-contact/      schema.json  ui.json  index.json  manifest.json
```

| Artifact        | What it holds                                                                                                                       |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `schema.json`   | The JSON Schema for the data, with its validation                                                                                   |
| `ui.json`       | A [JSON Forms](https://jsonforms.io) UI schema laying the data out                                                                  |
| `index.json`    | A catalogue entry: name, description and tags; for a question, its entity and what it composes; for a form, where each field occurs |
| `manifest.json` | The form's identity and the artifacts in its package                                                                                |

Where the artifacts go from there is up to you: the emitter writes the same layout to
`emitter-output-dir` regardless of where your application installs them.

## Questions

A question is a reusable block of a form, given a stable id with `@Meta.question`. It is
published under `question-bank/<id>/`, and a form that composes it refers to its schema.

- `entity` names what the question is asked about, and is the first segment of its id.
- `@Meta.tag` files it under headings in a question catalogue.
- Its doc comment is its description; `@UI.label` and `@UI.helpText` are how it reads in a form.
- A property whose type is a question takes the question's label unless it sets its own.

A question can be an object (a model), a single value (a scalar) or a code list (an enum). A
code list published as a question, such as a list of states, is written once, and the
questions that use it refer to it. An enum without `@Meta.question` is copied into each
schema that uses it, as before.

## Forms

`@Meta.form` goes on the model holding the data an applicant submits, and publishes it under
`forms/<id>/`. Its fields' `@UI.*` decorators lay it out, and each object field becomes a
labeled group.

Validation lives on the form and its questions, in the `@Validation.*` decorators:
requiredness (`@Validation.required`), constraints (`@Validation.constraints`), and more. See
`lib/validation.tsp` for the full set.

### Conditions

`@UI.visible`, `@UI.enabled`, `@UI.readOnly`, `@Validation.required`, and
`@Validation.constraints` each take an optional condition in `When<…>`, written with the
expression templates in `lib/expressions.tsp`: `Is`, `Exists`, `Answered`, `Count`, `And`, `Or`,
and `Not`. A boolean field is a condition on its own: `When<Form.isUS>`.

```tsp
model Application {
  applicationType?: ApplicationType;

  @Validation.required(When<Or<[
    Is<Application.applicationType, "eq", ApplicationType.Revision>,
    Is<Application.applicationType, "eq", ApplicationType.Continuation>
  ]>>)
  @UI.enabled(When<Is<Application.applicationType, "in", [
    ApplicationType.Revision,
    ApplicationType.Continuation
  ]>>)
  revision?: Revision;

  // Applies to a field inside a shared model, in this form only.
  @Validation.required(StateReview.date, When<Is<StateReview.status, "eq", Yes>>)
  stateReview?: StateReview;
}
```

- On a property, a decorator takes `(When<condition>?)` for the property itself, or
  `(field, When<condition>?)` for a nested field: a field inside the property's type. On a model
  it takes `(field, When<condition>?)`, where the field is a field of the model or a path such
  as `Path<[Form.applicant, Applicant.name]>`. An argument in `When<…>` is the condition, and
  any other argument is the nested field, so `@UI.visible(Form.isUS)` on a string property is an
  error that suggests `@UI.visible(When<Form.isUS>)`.
- A rule on a nested field applies to that field here only, and leaves its shared model unchanged.
- A nested field can't be a field inside a list's items: `Path<[F.contacts, Contact.email]>` is
  `expression-path-through-list`. Put `@Validation.required` on the list property instead
  (`@Validation.required(Contact.email, When<…>) contacts?: Contact[]`), and a UI rule on the item
  model. Either way, the condition reads only the item's fields.
- A condition reads fields from the decorated property's type first, then from the model that
  declares the property.
- Without a condition, `@Validation.required` requires its nested field, `@UI.readOnly` makes the
  field read-only, and `@Validation.constraints` applies its constraints. `@UI.visible` and
  `@UI.enabled` need a condition.
- A required nested field is required only while the object that contains it is present:
  `@Validation.required(Sub.t, When<…>)` requires `sub.t`, and leaves `sub` optional.
- One rule per decorator and nested field, counting a model's rule on a path to the field. Each
  decorator takes one condition, and `@Validation.constraints` one patch. Combine several
  conditions with `And<[…]>` or `Or<[…]>`.
- A UI condition can't depend only on fields inside the element it hides or disables:
  `@UI.visible(When<Contact.isUS>) contact?: Contact` is `condition-self`.
- A field can have a `@UI.visible` rule and an enablement rule. It's hidden while the first
  fails, and shown but disabled while only the second fails. `@UI.enabled` and `@UI.readOnly`
  rules on one field combine with AND. `@UI.readOnly` without a condition makes a field read-only
  even with an enablement rule.
- A comparison with a missing field is false, and `Not<>` of one is true. `null`, `""`, and `[]`
  are values, so `Exists<>` is true for them; `Answered<>` isn't.
- `Is<value, "in", list>` with a list field on the right is true when the list contains the
  value.
- Name a condition you use more than once with an alias. Declare it after the models it reads:
  TypeSpec checks an alias where it is declared, so an alias above a model whose properties use
  it is `circular-alias-type`. A templated alias, such as
  `alias Flag<F extends Expression> = Is<F, "eq", true>;`, works anywhere.
- The UI conditions are written as JSON Forms rules, and the validation ones as JSON Schema
  `if`/`then`. A condition that neither can express, such as a comparison of two fields, is a
  compile error.
- A comparison with `As` is a compile error, except a decimal compared `"gt"` 0, such as
  `Is<Budget.requested, "gt", 0>` on a `DecimalString` field. It's written as a pattern.

### Populated values

A value written into a field, like a budget's total, a value copied from another form, or the
submission date, has `@Populate.value(expr)`. The expression uses the templates in
`lib/expressions.tsp`, such as `Sum`, `Subtract`, `Multiply`, `Each`, and `If`. A field or
`Path` starts at the field's own model, so each place the model is used reads its own answers,
at a model that contains it, or at the program's sources:

```tsp
enum Stage { pre, post }

model Sources {
  @Populate.stage(Stage.pre) organization: Organization;
  @Populate.stage(Stage.post) submission: Submission;
}

@Populate.stages(Stage)
@Populate.sources(Sources)
namespace Forms;

model CostRow {
  total?: Money;
  nonAllowable?: Money;
  @Populate.value(Subtract<CostRow.total, [CostRow.nonAllowable]>) allowable?: Money;
}

model Budget {
  rows?: CostRow[];
  @Populate.value(Sum<Each<Budget.rows, CostRow.allowable>>) allowableTotal?: Money;
  rate?: int32;

  // 5 means 5%
  @Populate.value(Multiply<[Budget.allowableTotal, Budget.rate, 0.01]>) share?: Money;

  @UI.readOnly
  @Populate.value(Path<[Sources.submission, Submission.date]>) dateSigned?: string;
}
```

- **The stages and sources apply to the whole program.** Declare `@Populate.stages` and
  `@Populate.sources` once, on any namespace. Every form uses them, whatever namespace it's in.
- **The stage follows from what the value reads.** A value runs in the latest stage among the
  sources and populated fields it reads, or in the first stage when it reads only the form's
  answers. A program
  names its stages and their order; simpler-forms doesn't fix a set.
- **The order follows from what it reads.** A value that reads another populated field runs
  after it, and values that read each other in a loop are an error.
- **The field's type decides how a number is written.** A money field, whose scalar extends
  `DecimalString`, takes money, whole numbers added to money, or a number rounded to cents with
  `Round<…, 2>`. An integer field takes a whole number, never text. A field whose enum or
  literal values are all money, such as a menu of amounts, counts as money. A list field takes
  a list, such as `Each<…>`, and each item follows the same rules.
- **Editability is the author's choice.** `@Populate.value` writes nothing to the JSON Schema
  or the UI schema. Add `@UI.readOnly` to keep the applicant from editing a value.
- **A condition decides when the value is written.** `@Populate.value(expr, When<…>)` writes
  the value only when the condition is true, and leaves the answer unchanged otherwise. Give
  `@UI.readOnly` the same condition to lock a copied answer only when it's copied, or use
  `When<Not<Exists<…>>>` for a default the applicant can change.
- **A nested field limits the value to one use of a model.**
  `@Populate.value(Profile.name, expr) director: Profile` writes `director.name`, and leaves
  `name` in other `Profile`s alone. Its expression reads fields from the model that declares `director`, a model that contains
  it, or the sources. simpler-forms reports a nested value inside an object with its own value, or
  inside another nested value, since the two run in either order.

An emitter reads a form's values with `resolvePopulation`, which gives each one's path, the
list it runs once per item of, its expression and `$`-JSON, its condition, its stage, the
sources it reads, and its order. Read the expression to tell a form field from a source: each field's `input` is
the form, the list's item, or the sources model. The `$`-JSON writes a source field and a form
field with the same path the same way, such as `submission.date`.

A platform's own identity for a form, such as the name and version a submission system knows it
by, belongs in that platform's TypeSpec library, as a decorator of its own on the same model.

## Layouts

A `@UI.layout` model presents a form differently from how its data is shaped, and is published
as the form's `ui.json`. It points at the form's fields with typed references, so a misspelled
field is a compiler error.

```tsp
@UI.layout(PointOfContact)
model PointOfContactLayout {
  /** Enter the contact's name. */
  @UI.label("Contact")
  contact: {
    name: PointOfContact.name;
  };

  @UI.label("Other")
  other: {
    notes: PointOfContact.notes;
  };
}
```

- Its top-level properties are sections, in order, and a doc comment is a section's description.
- A field reference places that field as its own model lays it out. A reference to a nested
  field names each step with `Path<[PointOfContact.address, Address.city]>`, or with
  `PointOfContact.address::type.city`; both place the same field.
- An entry typed as a model with `@UI.field(ref)` lays out that field's contents, listing only
  what changes and keeping the rest in their declared order. References inside it are relative
  to the field, so one entry model can serve several fields.
- An entry can set a label, help text, a widget, `@UI.omit`, `@UI.flatten` (place a field's
  children without their group), and display conditions. Its fields are read from the
  placed field's type, then the field being laid out, then the form.
- An entry's condition replaces the placed field's own condition of the same kind: visibility
  (`@UI.visible`) or enablement (`@UI.enabled`, `@UI.readOnly`).
  `@UI.readOnly` in a layout needs a condition. A field that's always read-only says so on the
  form, which also marks it read-only in the JSON Schema.
- An entry's condition also combines with AND with the conditions of the same kind on the
  fields under it. Fields inside a list's items keep only their own conditions, because their
  rules can only refer to the item.
- An object's conditions also apply to each of its fields that a layout places in another
  section, combined with AND with the field's own.
- A field with both kinds is hidden while its visibility condition fails, and shown but
  disabled while only its enablement condition fails. JSON Forms gives an element one rule, so
  the visibility rule goes on a `VerticalLayout` around the field, and the enablement rule stays
  on the field.
- Validation stays on the form, so a `@Validation.*` decorator on a layout entry is an error.

A form has at most one layout.

## Your program's vocabulary

Which widgets your renderers provide, which tags and entities your question bank uses, and
which representations your forms map to are yours to declare. Declare each set on any
namespace, and the decorators that use them take its members in every form in the program:

| Declare                  | Used by                     |
| ------------------------ | --------------------------- |
| `@UI.widgets(Enum)`      | `@UI.widget`                |
| `@Meta.tags(Enum)`       | `@Meta.tag`                 |
| `@Meta.entities(Enum)`   | `@Meta.question`'s `entity` |
| `@Mapping.targets(Enum)` | `@Mapping.for`              |

A member of an enum no namespace declares is an error. Where a member is emitted, its string
value is used when it has one, and its name otherwise.

## Mappings

A response often has to be written in another shape too, such as an XML document or a CSV row.
A mapping links a form to a TypeSpec model of that shape, the mapping target. Wire details
such as element names and namespaces stay on the target, in whatever vocabulary its
representation uses.

Declare the mapping on the target. `@Mapping.for` on the target's root names the mapping and
the form, and each property's `@Mapping.from` names what it's filled from: a field, read
relative to the field its parent is filled from, or an expression. A root reads the form
itself, so its `@Mapping.from` names a field of the form or a path from one. A target type
shared by many forms or mappings is annotated once, against the questions that fill it, and
maps the same way wherever it's used:

```tsp
@Mapping.targets(Target)
namespace Mappings {
  enum Target { xml }
}

model Name {
  @Mapping.from(Questions.PersonName.firstName) first: string;
  @Mapping.from(Questions.PersonName.lastName) last: string;
}

@Mapping.for(Mappings.Target.xml, Forms.PointOfContact)
model Root {
  @Mapping.from(Forms.PointOfContact.name) contactName: Name;
  @Mapping.from(Forms.PointOfContact.notes) notes?: string;
  @Mapping.from(Path<[Forms.PointOfContact.address, Questions.Address.state]>) state?: string;
}
```

`Path<[…]>` reads a field inside a nested one. Each step is a property of the model of the step
before it, and no step but the last is a list.
A target that several forms fill repeats `@Mapping.for` once per form, and each property
repeats `@Mapping.from` once per form: the one whose fields are in the form is used.

A target can be filled from some of a list field's items. Name the field with `Item` for one
item, counting from 0 (`-1` is the last), or `Slice` for a range, its end excluded. That fits
a target that numbers its elements instead of repeating one:

```tsp
model Root {
  @Mapping.from(Item<Forms.Application.types, 0>) typeCode1: string;
  @Mapping.from(Item<Forms.Application.types, 1>) typeCode2?: string;
  @Mapping.from(Item<Forms.Application.sites, 0>) primarySite: Site;
  @Mapping.from(Slice<Forms.Application.sites, 1>) otherSites?: Site[];
}
```

`Mapping.Item` and `Mapping.Slice` still compile to the same output, with a deprecation warning.

### Expressions

`@Mapping.from` takes any expression template: `Transform`, `Lookup`, `If`, `Is`,
`Sum`, and the others in `lib/expressions.tsp`. Each writes one word of the `$`-JSON an
emitter's runtime evaluates. The cases in `cases/expressions` show what each one does.

`Transform` names a transformation the target emitter's runtime implements. The program
declares the ones it uses in an enum, as it does its mappings, with the name the runtime
implements each under as its value:

```tsp
@Mapping.transforms(Transformation)
namespace Transforms {
  enum Transformation { yesNo: "boolean_to_yes_no", truncate: "truncate_string" }
}

model Root {
  @Mapping.from(Transform<Transforms.Transformation.truncate, Forms.Application.title, #{ max_length: 60 }>)
  title: string;
}
```

`Lookup` spells a table out, so every emitter applies it the same way. A value the table
doesn't list is written as `Else`: a fixed value, or a field. Naming the field the property is
filled from passes other values through unchanged. Without `Else`, the property is left out.
`In` can also name a field whose value is an object, to look the value up in a table from the
answers:

```tsp
model Root {
  @Mapping.from(Lookup<Forms.Application.agrees, In = #{ `true`: "Y: Yes", `false`: "N: No" }>)
  agrees: string;

  @Mapping.from(Lookup<
    Forms.Application.review,
    In = #{ `b. … by the state`: "b. … by the State" },
    Else = Forms.Application.review
  >)
  stateReview: string;

  @Mapping.from(Lookup<Forms.Application.sku, In = Forms.Application.catalogNames>)
  productName?: string;
}
```

`If` fills the property from one field while a condition is true, and from another while it
isn't. An `If` with no else is an error here; pass the condition in `When<…>` as
`@Mapping.from`'s second argument to leave the property out instead. A model-typed property's own properties are read relative to whichever field
applies:

```tsp
model Root {
  @Mapping.from(If<
    Forms.Contacts.sameAsProjectDirector,
    Then = Forms.Contacts.projectDirector,
    Else = Forms.Contacts.pointOfContact
  >)
  contactPerson?: ContactPerson;
}
```

### Conditions

`@Mapping.from` takes a condition in `When<…>` as its second argument and writes the target
property only while the condition is true, so an answer the form keeps after it stops applying,
such as an explanation for an option the applicant has since changed, isn't written. Combine
conditions with `When<And<[…]>>`. A target that several forms fill gives each form's
`@Mapping.from` its own condition:

```tsp
model Root {
  @Mapping.from(
    Forms.Application.revisionExplanation,
    When<And<[
      Is<Forms.Application.applicationType, "eq", "Revision">,
      Is<"E", "in", Forms.Application.revisionCodes>
    ]>>
  )
  revisionOtherExplanation?: string;
}
```

`When<>` is only for a decorator's condition. Inside an expression, such as `If<>` or `And<>`,
write the condition without it.

`Is` compares values of the same JSON type, so `"100.00"` isn't `100`. Pass `As` to read both
sides as one type first: `string`, `numeric`, `decimal`, `date`, or `datetime`. Compare money,
which is a decimal string, with `As.decimal`, so `"100.0"` equals `"100.00"` and `"100.00"`
isn't less than `"50.00"`. The comparison is false when either answer is `null` or missing.
Any other value that can't be read as that type is an error. When that's known at compile
time, such as a literal `"abc"` or a `boolean` field read `As.decimal`, it's reported as
`expression-unreadable-as`:

```tsp
Is<Forms.Budget.requested, "lte", Forms.Budget.ceiling, As.decimal>
```

A money scalar that extends `DecimalString` makes this the default. `Is` compares a field of
that type `As.decimal` without being told, and does the same for an `Each`, `Filter`, or `If`
that reads that field. Any other `As` is reported as `expression-as-conflict`. A test against
`null`, `""`, or `[]`, such as `Answered<>`, compares the answer as JSON instead.
`DecimalString` has no `@pattern` or description, so a scalar that extends it emits the same
JSON Schema as one that extends `string`:

```tsp
@pattern("^\\d{1,12}([.]\\d{2})?$")
scalar BudgetAmount extends DecimalString;

// { "$is": { "left": …, "operator": "lte", "right": …, "as": "decimal" } }
Is<Forms.Budget.requested, "lte", Forms.Budget.ceiling>
```

simpler-forms emits no mapping artifact itself: an emitter for the target format reads each
root and its properties' expressions (see [Writing a target emitter](#writing-a-target-emitter)).

## Options

Set under `options: simpler-forms:` in `tspconfig.yaml`.

| Option            | Default    | Effect                                                       |
| ----------------- | ---------- | ------------------------------------------------------------ |
| `base-uri`        | none       | Makes every `$id` and cross-block `$ref` absolute            |
| `property-casing` | `preserve` | `snake` writes `firstName` as `first_name` in every artifact |

With `snake`, specifications are still written in TypeSpec names. A run of capitals is one word
(`OMBNumber` becomes `omb_number`), and digits stay with the word before them (`street1` is
unchanged). For a name the rule converts badly, set `@encodedName("application/json", "...")`
on every property with that name.

## Diagnostics

Checks run as you type in an editor with the TypeSpec extension, as well as on compile. Extend
`simpler-forms/recommended` in `tspconfig.yaml` for the lint rules, and suppress a diagnostic by
its code:

```tsp
#suppress "simpler-forms/no-orphan-question" "Asked only by forms in another repository"
```

## Writing a target emitter

An emitter for another format, such as the XML a mapping target describes, is a TypeSpec
library of its own, listed beside this one in `tspconfig.yaml`. It reads forms, layouts and
mappings through the package's JavaScript API:

```ts
import { mappingDocument, resolveForms } from "simpler-forms";
```

`mappingDocument(program, form, target)` returns a form's mapping in one target as a document
shaped like the target, each property written as `$`-JSON.

That API, from `src/public.ts`, is the supported surface. Anything else in the package is
internal and can change in any release.

## Versioning

simpler-forms is below 1.0. A breaking change bumps the minor version (0.1.0 to 0.2.0), so
treat every minor release as potentially breaking. The changelog lists breaking changes first.

## Contributing

See [CONTRIBUTING.md](./CONTRIBUTING.md).

## License

[MIT](./LICENSE.md). Copyright (c) 2026 Agile Six Applications, Inc.
