using TypeSpec.Reflection;

/**
 * Templates that write a value from a form's answers, as `$`-JSON. Each template writes one
 * word: `Is<Form.country, "eq", "USA">` writes `{ "$is": { … } }`.
 *
 * Outside a template, an expression is a field (`Form.country`), a path into nested fields
 * (`Path<[Form.applicant, Applicant.name]>`), or a literal (`"USA"`, `5`, `true`, `null`, an
 * enum member, or a tuple of literals).
 *
 * An absent field has no value, and so does a word that reads one, except for the logic,
 * list, and math words, which say what they do with one. `null`, `""`, and `[]` are values.
 *
 * In `$`-JSON, a list of expressions keeps its positions. An entry that has no value stays
 * missing while the list words read it, so they tell it apart from `null`, and the result
 * writes it as `null`. `eq` and `in` treat it as `null`. An object that isn't one `$` word,
 * such as a mapping document, is evaluated key by key, and a key with no value is left out.
 */
namespace SimplerForms;

/** What a template parameter accepts as an expression. */
alias Expression =
  | ModelProperty
  | Model
  | EnumMember
  | string
  | numeric
  | boolean
  | null
  | unknown[];

// Fields ---------------------------------------------------------------------

/**
 * `$get` with a dotted path: the field the last of `Steps` names, read through the fields
 * before it. Each step is a property of the previous step's model, optional or `| null`
 * included, and no step but the last is a list.
 *
 * ```typespec
 * // { "$get": "applicant.address.state" }
 * Path<[Form.applicant, Applicant.address, Address.state]>
 * ```
 */
model Path<Steps extends ModelProperty[]> {}

// Lists ----------------------------------------------------------------------
//
// A list word reads an absent or `null` list as no list. Any other value that isn't a list,
// such as `""`, is an error. Inside `$each` and `$filter`, `{ "$get": "$$INDEX" }` is the
// item's position in the list, from 0, and it has no value outside them.

/**
 * `$get` with an index, such as `codes[0]`: one item of the list field `Source`, for a target
 * that numbers its elements (`ApplicantTypeCode1` to `3`) instead of repeating one. `Index`
 * counts from 0, and a negative one counts back from the end: `-1` is the last item.
 *
 * ```typespec
 * @Mapping.from(Item<Form.applicantTypes, 0>)
 * applicantTypeCode1: string;
 * ```
 */
model Item<
  Source extends ModelProperty | Path<ModelProperty[]>,
  Index extends valueof int32
> {}

/**
 * `$filter` on `$$INDEX`: the items of the list field `Source` from `Start`, included, to
 * `Stop`, excluded, or to the end without one. Both bounds count from 0 and can't be negative.
 * The target is a list, filled with those items: e.g. the items after the first, when
 * `Item<…, 0>` fills an element of its own.
 *
 * ```typespec
 * // { "$filter": { "items": { "$get": "sites" }, "where":
 * //   { "$is": { "left": { "$get": "$$INDEX" }, "operator": "gte", "right": 1 } } } }
 * @Mapping.from(Slice<Form.sites, 1>) otherSites?: Site[];
 * ```
 */
model Slice<
  Source extends ModelProperty | Path<ModelProperty[]>,
  Start extends valueof int32,
  Stop extends valueof int32 | null = null
> {}

/**
 * `$each`: the items of the list `Items`, each replaced by `Return`, or the items themselves
 * without `Return`. An item `Return` gives no value for is `null`, so items keep their
 * positions. Fields in `Return` are read from the item's model. A field the item's model
 * doesn't contain is read from the form, as `$$INPUT.<path>`.
 *
 * ```typespec
 * // { "$each": { "items": { "$get": "lines" }, "return": { "$get": "amount" } } }
 * Each<Form.lines, Line.amount>
 * ```
 */
model Each<Items extends Expression, Return extends Expression = never> {}

/**
 * `$filter`: the items of the list `Items` for which `Where` is true. `Where` is a condition,
 * evaluated for each item, and an item it gives no value for is left out. Fields in `Where` are read from the item's model, or from the form,
 * as in `Each`.
 */
model Filter<Items extends Expression, Where extends Expression> {}

/**
 * `$count`: the number of items in the list `Items`, blank and missing ones included. 0 for no
 * list.
 */
model Count<Items extends Expression> {}

// Logic ----------------------------------------------------------------------
//
// A condition is `true` or `false`, and one with no value is `false`, so a rule doesn't fire
// on an unanswered question. Any other value, `null` included, is an error. A condition whose
// type can't be a boolean, such as a `string` field or `Count`, is a compile error.

/**
 * `$is`: whether `Left Operator Right` is true. The operators are `eq`, `lt`, `lte`, `gt`, `gte`,
 * and `in`, which is true when `Left` is one of the items of the list `Right`. False when either
 * side has no value. Write "isn't" as `Not<Is<Left, "eq", Right>>`, and "contains" as `in` with
 * the list on the right: `Is<"E", "in", Form.codes>`.
 *
 * Without `As`, values of different JSON types are never equal or in order: `"5"` isn't `5`.
 * With `As`, both sides are read as that type before they're compared, and with `in`, `Left`
 * and each item of `Right` are. `Is` is false when a side is `null` or missing, and a `null` or
 * missing item of `Right` matches nothing. Any other value that can't be read as `As` is an
 * error. A literal that can't be read as `As`, or a field whose type allows one, such as a
 * `boolean` read `As.decimal`, is a compile error. A `string` field isn't: its answers are
 * checked when they're compared. `As` defaults to `decimal` when a side reads a `DecimalString`
 * field: the field itself, `Each<Form.lines, Line.amount>`, or an `If` branch. Any other `As`
 * is an error for that side. A comparison with only `null`, `""`, or `[]`, as in `Answered<>`,
 * compares JSON.
 *
 * ```typespec
 * // { "$is": { "left": …, "operator": "lt", "right": …, "as": "decimal" } }
 * Is<Form.amount, "lt", Form.limit, As.decimal>
 * ```
 */
model Is<
  Left extends Expression,
  Operator extends valueof "eq" | "lt" | "lte" | "gt" | "gte" | "in",
  Right extends Expression,
  As extends SimplerForms.As = never
> {}

/** The types `Is` can read both sides as before it compares them. */
enum As {
  /** A string, compared as text. A number isn't read as a string. */
  string,

  /** A JSON number or a numeric string such as `"12.5"`, read as a binary64 number. */
  numeric,

  /**
   * A JSON number or a decimal string, compared exactly: `"100.0"` equals `"100.00"`. Use it
   * for money.
   */
  decimal,

  /** A `YYYY-MM-DD` date. */
  date,

  /**
   * A date and time with an offset, such as `2026-12-17T09:30:00-05:00`, compared as an
   * instant. One without an offset is an error.
   */
  datetime,
}

// A decimal number written as a string, such as `"1250.00"`, so no amount is rounded. Extend it
// for money: `Is` compares a field of this type `As.decimal` when it isn't given `As`. It has
// no `@pattern`, and a line comment instead of a doc comment, so a scalar that extends it emits
// the same JSON Schema as one that extends `string`.
scalar DecimalString extends string;

/** `$exists`: whether `Value` has a value. `null`, `""`, and `[]` do. */
model Exists<Value extends Expression> {}

/** `$and`: whether every condition is true. False when `Conditions` has no value. */
model And<Conditions extends Expression[]> {}

/** `$or`: whether any condition is true. False when `Conditions` has no value. */
model Or<Conditions extends Expression[]> {}

/** `$not`: whether `Condition` isn't true. True when `Condition` has no value. */
model Not<Condition extends Expression> {}

/**
 * A decorator's condition: the decorator applies only while `Condition` is true. Use it for
 * `@Mapping.from`'s condition argument. Inside an expression, such as `If<>`, `And<>`, or
 * `Filter<>`, write the condition without `When<>`, which is an error there.
 *
 * ```typespec
 * @Mapping.from(Form.revisionExplanation, When<Is<Form.applicationType, "eq", "Revision">>)
 * revisionOtherExplanation?: string;
 * ```
 */
model When<Condition extends Expression = Expression> {
  /** The condition. TypeSpec checks a decorator's `When` parameter against this property. */
  condition: Condition;
}

// Choice ---------------------------------------------------------------------

/**
 * `$if`: `Then` if `Condition` is true, otherwise `Else`, or no value without `Else`. A
 * `Condition` with no value is false.
 *
 * ```typespec
 * If<Form.sameAsDirector, Then = Form.director, Else = Form.contact>
 * ```
 */
model If<
  Condition extends Expression,
  Then extends Expression,
  Else extends Expression = never
> {}

/**
 * `$lookup`: the entry of `In` for `Value`. A string `Value` is its own key, and a number or
 * boolean is keyed as JSON writes it (`true` as `"true"`, `1` as `"1"`). A key `In` doesn't
 * list gives `Else`, and so does a missing or `null` `Value` or `In`. Without `Else`, each
 * gives no value. An object or list `Value`, and a string, number, or list `In`, is an error.
 *
 * `In` is a table, `#{ … }`, or a field or `Path<>` whose value is an object. The entry found
 * is returned as is: an entry is data, not an expression. A key that isn't an identifier is
 * written in backticks.
 *
 * ```typespec
 * Lookup<Form.state, In = #{ `b. state`: "b. State" }, Else = Form.state>
 * Lookup<Line.sku, In = Path<[Form.catalog, Catalog.names]>>
 * ```
 */
model Lookup<
  Value extends Expression,
  In extends Expression | (valueof Record<unknown>),
  Else extends Expression = never
> {}

// Math -----------------------------------------------------------------------
//
// Arithmetic reads a number or a decimal string, such as "1234.50". An absent value gives no
// value and `null` gives `null`, except where a word below skips them. Any other value, such
// as `""`, "hello", `true`, or a list, is an error, and so is division by 0. Math is exact
// decimal math, so 0.1 + 0.2 is 0.3, and each result is rounded to 28 significant digits.

/**
 * `$sum`: the sum of the values, skipping missing and `null` ones. `Values` is a tuple or a
 * list, such as `Each<…>`, read as the list words read one. 0 for an empty or absent list.
 */
model Sum<Values extends Expression> {}

/**
 * `$subtract`: `Value` minus each of `Minus`, such as `Subtract<A, [B, C]>` for A − B − C,
 * skipping absent entries of `Minus`: `Subtract<A, [B]>` with no `B` is `A`.
 */
model Subtract<Value extends Expression, Minus extends Expression[]> {}

/**
 * `$multiply`: the product of the values. `Values` is a tuple or a list, such as `Each<…>`,
 * read as the list words read one. No value when a value is missing, and `null` when one is
 * `null`. 1 for an empty list, and no value for an absent one.
 */
model Multiply<Values extends Expression> {}

/** `$divide`: `Value` divided by `By`. */
model Divide<Value extends Expression, By extends Expression> {}

/**
 * `$round`: `Value` rounded to `Places` decimal places, 0 or more, with halves rounded away
 * from zero: 2.5 is 3 and -2.5 is -3.
 */
model Round<Value extends Expression, Places extends valueof int32 = 0> {}

// Helpers --------------------------------------------------------------------
//
// Helpers expand to the words above, so a runtime needs no word of its own for them.

/**
 * Whether `Value` is answered: it has a value, and it isn't `null`, `""`, or `[]`. Expands to
 * `And<[Exists<Value>, Not<Is<Value, "in", [null, "", []]>>]>`.
 */
alias Answered<Value extends Expression> = And<[
  Exists<Value>,
  Not<Is<Value, "in", [null, "", []]>>
]>;

// Program --------------------------------------------------------------------

/**
 * `$transform`: `Value` changed by the transformation `Name`, a member of an enum declared
 * with `@Mapping.transforms`. `Params` are passed to it by name, e.g. `#{ max_length: 60 }`.
 * No value, without calling the transformation, when `Value` is absent, `null`, `""`, or `[]`.
 */
model Transform<
  Name extends EnumMember,
  Value extends Expression,
  Params extends valueof Record<unknown> = #{}
> {}
