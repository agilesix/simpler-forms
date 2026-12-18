// The JS that implements the `extern dec` declarations below. Imported here rather than
// only from `main.tsp` so that this file type-checks on its own -- an editor opens one
// file, not an entry point, and an unimplemented `extern dec` is an error.
import "../dist/src/index.js";

using TypeSpec.Reflection;

/**
 * Values written into a form's answers: formulas, values copied from other forms, and values
 * the program fills in, such as the organization or the submission date.
 *
 * A program registers its stages and its sources once, on any namespace. They apply to every
 * form in the program, whatever namespace the form is in:
 *
 * ```typespec
 * enum Stage { pre, post }
 *
 * model Sources {
 *   @Populate.stage(Stage.pre) organization: Organization;
 *   @Populate.stage(Stage.post) submission: Submission;
 * }
 *
 * @Populate.stages(Stage)
 * @Populate.sources(Sources)
 * namespace Forms;
 * ```
 */
namespace SimplerForms.Populate;

/**
 * Declare the program's population stages, in the order they run. A populated value runs in
 * the latest stage among the sources and populated fields it reads, or in the first stage when
 * it reads only the form's own answers.
 */
extern dec stages(target: Namespace, stages: Enum);

/**
 * Declare the model of every source outside the form that `@Populate.value` can read, such
 * as `Path<[Sources.organization, Organization.uei]>`. Give each of its properties a
 * `@Populate.stage`.
 */
extern dec sources(target: Namespace, sources: Model);

/**
 * The first stage at which this source's values exist. A populated value runs in the latest
 * stage among the sources it reads. Valid only on a property of the `@Populate.sources` model.
 */
extern dec stage(target: ModelProperty, stage: EnumMember);

/**
 * Write the value of `expr` into this field each time its stage runs. A field or `Path` in
 * `expr` starts at this field's model, at a model that contains it, or at the
 * `@Populate.sources` model. Add `@UI.readOnly` to keep the applicant from editing it.
 *
 * With a `condition`, write the value only when the condition is true; otherwise leave the
 * answer unchanged. The condition uses the same inputs as `expr`. It reads this field's answer
 * before the write, so `When<Not<Exists<…>>>` fills a blank field and keeps the applicant's
 * edits.
 *
 * ```typespec
 * @Populate.value(Sum<[Budget.federal, Budget.nonFederal]>) total?: Money;
 * @Populate.value(Multiply<[Budget.total, Budget.rate, 0.01]>) share?: Money;
 * @Populate.value(Path<[Sources.submission, Submission.date]>) dateSigned?: string;
 *
 * @Populate.value(Contact.applicantAddress, When<Not<Exists<Contact.mailingAddress>>>)
 * mailingAddress?: Address;
 *
 * @UI.readOnly(When<Is<Contact.sameAsApplicant, "eq", true>>)
 * @Populate.value(Contact.applicantAddress, When<Is<Contact.sameAsApplicant, "eq", true>>)
 * shippingAddress?: Address;
 * ```
 *
 * To write a field inside this property's type, name it first: the value is written there
 * only where the model is used through this property. The expression and the condition read
 * fields from this property's model, a model that contains it, or the `@Populate.sources` model.
 *
 * ```typespec
 * @Populate.value(Profile.name, Path<[Sources.common, Common.director, Director.name]>)
 * director: Profile;
 * otherPeople?: Profile[];
 * ```
 *
 * The result field's type decides how a number is written. A money field, whose scalar
 * extends `DecimalString`, takes money, whole numbers added to money, or a number rounded with
 * `Round<…, 2>`, and an integer field takes a whole number. A field whose enum or literal
 * values are all money, such as a menu of amounts, counts as money. A list field takes a list,
 * such as `Each<…>`, and each item follows the same rules.
 *
 * @param fieldOrExpr The field inside this property's type to write, such as `Profile.name`, or
 *   the expression when there's no nested field.
 * @param exprOrCondition The expression after a nested field, or the condition in `When<…>`.
 * @param condition The condition after a nested field and its expression.
 */
extern dec value(
  target: ModelProperty,
  fieldOrExpr: unknown,
  exprOrCondition?: unknown,
  condition?: When
);
