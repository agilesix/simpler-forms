// The JS that implements the `extern dec` declarations below. Imported here rather than
// only from `main.tsp` so that this file type-checks on its own -- an editor opens one
// file, not an entry point, and an unimplemented `extern dec` is an error.
import "../dist/src/index.js";

using TypeSpec.Reflection;

/**
 * Correspondences between a form's models and the models of some other representation of
 * the same response -- an XSD modeled in TypeSpec, a CSV layout, another JSON shape.
 *
 * Nothing here is specific to any one representation. Each mapping root names the mapping it
 * belongs to, so one form can have several side by side, and the program's own emitters read
 * the mappings they produce. Wire details (element names, namespaces, column headers)
 * belong on the target models, in whatever vocabulary that representation uses.
 */
namespace SimplerForms.Mapping;

/**
 * Declare the mappings a program's emitters produce, as `@versioned` declares its versions
 * and `@UI.widgets` its widgets. Each member is one mapping -- one XSD version, one CSV
 * layout -- and an emitter is configured with the members it emits.
 */
extern dec targets(target: Namespace, targets: Enum);

/**
 * Declare the transformations `Transform` can name, as `@Mapping.targets` declares the
 * mappings. Each member is one transformation an emitter's runtime implements, with the name
 * it implements it under as its value.
 */
extern dec transforms(target: Namespace, transforms: Enum);

/**
 * This model is the root of `form`'s mapping in `mapping`. Its properties' `@Mapping.from`
 * expressions read `form`'s answers, and a model-typed property's own properties read the
 * field it's filled from. A root's `@Mapping.from` names a field of `form` or a route from one,
 * such as `Form.applicant::type.name`. A model the root uses maps the same way under every
 * root that uses it.
 *
 * Repeatable, once per form, for a target that several forms fill. Each property's route
 * says which form it reads. A form has one root per mapping.
 *
 * ```typespec
 * @Mapping.for(Mappings.Target.xml, Forms.ResearchCover)
 * model Root { … }
 * ```
 */
extern dec for(target: Model, mapping: EnumMember, form: Model);

/**
 * Fill this target property from `expression`: a field, a route such as
 * `Form.applicant::type.name`, or an expression template. With `condition`, write the property
 * only while the condition holds: for an answer the form keeps while it no longer applies,
 * such as an explanation for an option the applicant has since changed. Combine conditions
 * with `And<[…]>`.
 *
 * A field is read relative to the field the property's parent is filled from, or the form at
 * the root. Repeatable, once per form, for a target several forms fill: the first
 * `@Mapping.from` whose expression and condition have all their fields in the form is used,
 * and a failed condition leaves the property out rather than trying the next one. An `If` with
 * no else is an error; pass its condition as `condition` instead.
 *
 * ```typespec
 * @Mapping.from(Form.title) title: string;
 * @Mapping.from(Transform<Transforms.truncate, Form.title, #{ max_length: 60 }>) shortTitle: string;
 * @Mapping.from(Match<Form.agrees, #{ `true`: "Y: Yes", `false`: "N: No" }>) agrees: string;
 * @Mapping.from(If<Is<Form.sameAsDirector, "eq", true>, Then = Form.director, Else = Form.contact>)
 * contactPerson?: ContactPerson;
 *
 * @Mapping.from(
 *   Form.revisionExplanation,
 *   And<[Is<Form.applicationType, "eq", "Revision">, Is<"E", "in", Form.revisionCodes>]>
 * )
 * revisionOtherExplanation?: string;
 * ```
 */
extern dec from(
  target: ModelProperty,
  expression: unknown,
  condition?: unknown
);

/**
 * One item of the list field `Source`: for a target that numbers its elements
 * (`ApplicantTypeCode1` to `3`) instead of repeating one. `Index` counts from 0, and a negative
 * one counts back from the end: `-1` is the last item.
 *
 * ```typespec
 * @Mapping.from(Mapping.Item<Form.applicantTypes, 0>)
 * applicantTypeCode1: string;
 * ```
 */
model Item<Source extends ModelProperty, Index extends valueof int32> {}

/**
 * The items of the list field `Source` from `Start`, included, to `Stop`, excluded, or to the
 * end without one. A negative bound counts back from the end. The target is a list, filled
 * with those items: e.g. the items after the first, when `Item<…, 0>` fills an element of its
 * own.
 *
 * ```typespec
 * @Mapping.from(Mapping.Item<Form.sites, 0>) primarySite: Site;
 * @Mapping.from(Mapping.Slice<Form.sites, 1>) otherSites?: Site[];
 * ```
 */
model Slice<
  Source extends ModelProperty,
  Start extends valueof int32,
  Stop extends valueof int32 | null = null
> {}
