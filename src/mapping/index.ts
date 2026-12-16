/**
 * Mapping: a form's answers written into a target's shape, read from a root's `@Mapping.for`
 * and each target property's `@Mapping.from` and `@Mapping.when`.
 *
 * An emitter writes a form's mapping in a target from `mappingDocument`.
 */
export { mappingDocument } from "./document.js";
export type {
  MappingDocument,
  MappingDocumentOptions,
  MappingDocumentResult,
} from "./document.js";
