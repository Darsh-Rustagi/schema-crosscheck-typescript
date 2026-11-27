export { checkSchema, escapePointerSegment, visitSchemas } from "./check.js";
export type { CheckOptions, JsonSchema, SchemaIssue } from "./check.js";
export { compareSchema, classifyMismatch, findSchemaFormats } from "./compare.js";
export type {
  CompareOptions,
  CompareReport,
  ComparisonResult,
  FormatNotices,
  InputCase,
  MismatchCategory,
  MismatchClassification,
  MismatchResult,
  NamedInput,
  UnsupportedFeature,
  ValidationError,
  ValidatorResult
} from "./compare.js";
