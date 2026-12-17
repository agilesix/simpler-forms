# Tests

`pnpm test` runs only tests that are self-contained: they compile TypeSpec source
strings through `createTester` and assert on what this library produces. No test here
depends on any particular corpus of forms. The only files read from disk are the package's
own `cases/expressions`.

| File                                   | Lines | What it covers                                                                            |
| -------------------------------------- | ----: | ----------------------------------------------------------------------------------------- |
| `validate.test.ts`                     |   943 | Every `$onValidate` diagnostic except formulas'                                           |
| `formula.test.ts`                      |   258 | `@Formula.*`: `propFormula`, block fields, and diagnostics                                |
| `linter.test.ts`                       |   372 | Every lint rule, via `createLinterRuleTester`                                             |
| `mapping/document.test.ts`             |   619 | `mappingDocument`: the document a form's mapping writes                                   |
| `mapping/source-tree.test.ts`          |   541 | `resolveMappingFrom`, `@Mapping.for`, and every mapping diagnostic                        |
| `mapping/values.test.ts`               |   444 | `Transform`, `Lookup`, `If`, and conditions in a mapping                                  |
| `property-casing.test.ts`              |   258 | The `property-casing` emitter option, end to end                                          |
| `forms.test.ts`                        |   173 | `@Meta.form`, what it publishes, `$defs`, and `DecimalString` schemas                     |
| `layout.test.ts`                       |  1418 | `@UI.layout` entries, references, conditions and diagnostics                              |
| `layout-nested-fields.test.ts`         |   185 | Rules on fields inside a property or model, wherever a layout places them                 |
| `block-ui.test.ts`                     |   731 | A form's own presentation in `ui.json`                                                    |
| `rules.test.ts`                        |   306 | Combining JSON Forms rules on one element                                                 |
| `conditions/schemas.test.ts`           |   927 | Conditions as JSON Forms rules and `if`/`then`, and each removed decorator's rewrite      |
| `declarations.test.ts`                 |    34 | `@param` docs on the condition decorators' declarations                                   |
| `catalogue.test.ts`                    |   127 | `@Meta.tags` and `@Meta.entities`, and the catalogue entry                                |
| `expressions/resolver.test.ts`         |   700 | `resolveExpression` and `expressionJson`: every template, paths, aliases, and diagnostics |
| `expressions/comparison-types.test.ts` |   297 | `Is` with `As`: compile-time reading checks and `DecimalString` inference                 |
| `expressions/condition-types.test.ts`  |   204 | Compile-time checks that a condition is true or false                                     |
| `expressions/cases.test.ts`            |    44 | `cases/expressions`: each case's shape and expected output                                |
| `expressions/runtime.ts`               |   308 | Reference evaluator for `cases/expressions`                                               |
| `tester.ts`                            |    58 | Shared harness — `Tester`, `form()`, `bank()`, `formMeta()`                               |

## Tests that were not brought over, and why

Four files from the original suite are not here. They are intact in
`grants-form-spec/typespec-form-spec/test/` and none of their coverage has been lost —
it is coverage of things this package no longer contains.

**Tests of the SGG emitters.** `calculation-emitter.test.ts` (44 lines) imports
`rules-sgg.js`; `condition-emitter.test.ts` (928 lines) imports `ui-schema-sgg.js`.
Both belong wherever the SGG emitters land, which is the `forms/emitters/sgg/`
workspace in the Simpler Grants fork.

**Tests of the emitted corpus.** `contract.test.ts` (629 lines) and
`emitter.test.ts` (780 lines) resolve `packageRoot` as `../..` and read
`dist/question-bank` and `dist/forms` — the emitted output of the 43 specifications in
the parent repository. They validate real artifacts against the schemas in
`contract/v1`, which is valuable, but they are integration tests over a corpus rather
than tests of this library. They belong wherever the specifications live.

## Known gap to close

`condition-emitter.test.ts` is **mixed**, not purely SGG. Alongside its 12 `emitSggUi`
assertions it makes 7 against `emitBlockUi` and several against `emitFieldOccurrences`
and `emitSchemaOverlay`, all of which are in this package. The two are interleaved
within individual tests — one test asserts that `emitBlockUi` throws and, two lines
later, that `emitSggUi` throws — so the file cannot be divided by `describe` block and
needs per-test separation.

Until that is done, this package has **no direct test coverage of `block-ui.ts`,
`field-occurrences.ts`, or `overlay.ts`**. Those three are exercised indirectly through
`validate.test.ts`, but their emitted output is not asserted here.

One block is cleanly separable and worth taking first: `describe("field occurrence role
precedence")` at lines 642–690 touches only `emitFieldOccurrences`.
