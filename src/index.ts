export { $onEmit } from "./emitter.js";
import * as d from "./decorators/index.js";

export { $lib } from "./lib.js";
export { $linter } from "./linter.js";
export { $onValidate } from "./validate.js";
export * from "./decorators/index.js";

// The API a target emitter reads. See src/public.ts -- this is the semver-governed
// surface; the rest of src/ is internal.
export * from "./public.js";

export const $decorators = {
  "SimplerForms.Meta": {
    question: d.$question,
    form: d.$form,
    tags: d.$tags,
    entities: d.$entities,
    tag: d.$tag,
    role: d.$role,
  },
  "SimplerForms.UI": {
    layout: d.$layout,
    field: d.$field,
    flatten: d.$flatten,
    label: d.$label,
    helpText: d.$helpText,
    widgets: d.$widgets,
    widget: d.$widget,
    encodedCheckboxGroup: d.$encodedCheckboxGroup,
    order: d.$order,
    omit: d.$omit,
    readOnly: d.$readOnly,
    visible: d.$visible,
    enabled: d.$enabled,
  },
  "SimplerForms.Validation": {
    constraints: d.$validationConstraints,
    exclusiveValues: d.$exclusiveValues,
    atLeastOnePathWhenPresent: d.$atLeastOnePathWhenPresent,
    requiredPathWhenPositiveDecimalString:
      d.$requiredPathWhenPositiveDecimalString,
    positiveDecimalStringWhenPathPresent:
      d.$positiveDecimalStringWhenPathPresent,
    atLeastOneOf: d.$atLeastOneOf,
    required: d.$required,
    notBefore: d.$notBefore,
  },
  "SimplerForms.Formula": {
    sum: d.$sum,
    subtract: d.$subtract,
    percentOf: d.$percentOf,
  },
  "SimplerForms.Mapping": {
    targets: d.$targets,
    transforms: d.$transforms,
    for: d.$for,
    from: d.$from,
  },
};
