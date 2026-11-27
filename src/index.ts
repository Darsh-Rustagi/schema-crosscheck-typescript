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

export { analyzeFormats, getFormatInfo, FORMAT_CATALOG } from "./formats.js";
export type { FormatAnalysis, FormatMetadata, FormatOccurrence } from "./formats.js";

export { generateCases } from "./generate.js";
export type { GeneratedCase, GenerateOptions } from "./generate.js";

export { diffSchemas } from "./diff.js";
export type { DiffItem, DiffResult, DiffValidatorState } from "./diff.js";
