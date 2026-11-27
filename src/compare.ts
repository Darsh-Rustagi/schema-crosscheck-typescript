import { Ajv as AjvDraft7, type ValidateFunction } from "ajv";
import { Ajv2019 } from "ajv/dist/2019.js";
import { Ajv2020 } from "ajv/dist/2020.js";
import * as z from "zod";
import { createRequire } from "node:module";
import { JsonSchema, visitSchemas } from "./check.js";

const require = createRequire(import.meta.url);

type AjvFormatsPlugin = (ajv: unknown) => unknown;

let ajvFormatsPlugin: AjvFormatsPlugin | null = null;
try {
  const mod = require("ajv-formats") as { default?: AjvFormatsPlugin } | AjvFormatsPlugin;
  ajvFormatsPlugin = (typeof mod === "function" ? mod : mod.default) ?? null;
} catch {
  // ajv-formats optional peer dependency not installed
}

export interface NamedInput {
  name?: string;
  input: unknown;
}

export type InputCase = unknown | NamedInput;

export interface CompareOptions {
  zod?: Record<string, unknown>;
  ajvOptions?: Record<string, unknown>;
  formats?: boolean;
}

export interface ValidationError {
  instancePath?: string;
  schemaPath?: string;
  keyword?: string;
  message?: string;
  params?: Record<string, unknown>;
  code?: string;
  path?: PropertyKey[];
}

export interface ValidatorResult {
  accepts: boolean;
  errors: ValidationError[];
}

export interface ComparisonResult {
  index: number;
  name: string;
  input: unknown;
  ajv: ValidatorResult;
  zod: ValidatorResult;
  agrees: boolean;
}

export interface UnsupportedFeature {
  validator: "Zod";
  keyword: string;
  path: string;
  message: string;
}

export type MismatchCategory =
  | "unsupported-feature"
  | "additional-properties"
  | "format-keyword"
  | "optional-vs-nullable"
  | "coercion"
  | "type-mismatch"
  | "observed-mismatch";

export type MismatchClassification = MismatchCategory;

export interface MismatchResult extends ComparisonResult {
  classification: MismatchClassification;
  category: MismatchCategory;
  explanation: string;
}

export interface FormatNotices {
  formatsFound: string[];
  ajvFormatsLoaded: boolean;
  message: string;
}

export interface CompareReport {
  conversionSucceeded: boolean;
  totalInputs: number;
  agreements: number;
  mismatchCount: number;
  results: ComparisonResult[];
  mismatches: MismatchResult[];
  unsupportedFeatures?: UnsupportedFeature[] | undefined;
  formatNotices?: FormatNotices | undefined;
  conversionError?: { stage: "ajv-compilation" | "zod-conversion"; message: string } | undefined;
}

interface NormalizedInput { index: number; name: string; input: unknown }

export function findSchemaFormats(schema: JsonSchema): string[] {
  const formats = new Set<string>();
  visitSchemas(schema, (current) => {
    if (typeof current["format"] === "string" && (current["format"] as string).length > 0) {
      formats.add(current["format"] as string);
    }
  });
  return Array.from(formats);
}

function createAjv(
  schema: JsonSchema,
  options: CompareOptions = {}
): { validator: { compile(schema: never): ValidateFunction }; ajvFormatsLoaded: boolean } {
  const dialect = schema && typeof schema === "object" ? (schema as Record<string, unknown>)["$schema"] : "";
  const ajvOptions = {
    allErrors: true,
    strict: false,
    strictFormats: false,
    ...(options.ajvOptions || {})
  };
  let validator: { compile(schema: never): ValidateFunction };
  if (typeof dialect === "string" && dialect.includes("2020-12")) validator = new Ajv2020(ajvOptions);
  else if (typeof dialect === "string" && dialect.includes("2019-09")) validator = new Ajv2019(ajvOptions);
  else if (!dialect || (typeof dialect === "string" && (dialect.includes("draft-07") || dialect.includes("draft/7")))) {
    validator = new AjvDraft7(ajvOptions);
  } else {
    throw new Error(`Unsupported JSON Schema dialect: ${String(dialect)}`);
  }

  let ajvFormatsLoaded = false;
  if (options.formats !== false && ajvFormatsPlugin) {
    try {
      ajvFormatsPlugin(validator);
      ajvFormatsLoaded = true;
    } catch {
      ajvFormatsLoaded = false;
    }
  }
  return { validator, ajvFormatsLoaded };
}

function normalizeCases(inputs: unknown): NormalizedInput[] {
  if (!Array.isArray(inputs) || inputs.length === 0) {
    throw new TypeError("inputs must be a non-empty array.");
  }
  return inputs.map((item: unknown, index: number) => {
    if (item && typeof item === "object" && !Array.isArray(item) && Object.hasOwn(item, "input")) {
      const named = item as Record<string, unknown>;
      if (named["name"] !== undefined && typeof named["name"] !== "string") {
        throw new TypeError(`inputs[${index}].name must be a string.`);
      }
      return { index, name: (named["name"] as string | undefined) ?? `input ${index + 1}`, input: named["input"] };
    }
    return { index, name: `input ${index + 1}`, input: item };
  });
}

function emptyFailure(cases: NormalizedInput[], stage: "ajv-compilation" | "zod-conversion", error: unknown): CompareReport {
  return {
    conversionSucceeded: false,
    totalInputs: cases.length,
    agreements: 0,
    mismatchCount: 0,
    results: [],
    mismatches: [],
    conversionError: { stage, message: error instanceof Error ? error.message : String(error) }
  };
}

export function classifyMismatch(params: {
  schema: JsonSchema;
  input: unknown;
  ajv?: ValidatorResult;
  zod?: ValidatorResult;
  unsupportedFeatures?: UnsupportedFeature[];
  formatsFound?: string[];
}): { classification: MismatchClassification; category: MismatchCategory; explanation: string } {
  const { schema, input, ajv, zod, unsupportedFeatures = [], formatsFound = [] } = params;

  if (unsupportedFeatures.length > 0) {
    return {
      classification: "unsupported-feature",
      category: "unsupported-feature",
      explanation: `Disagreement involves unsupported schema features: ${unsupportedFeatures.map((f) => f.keyword).join(", ")}.`
    };
  }

  // 1. Semantic format check
  if (formatsFound.length > 0) {
    const hasAjvFormatError = ajv?.errors?.some((e) => e.keyword === "format");
    const hasZodFormatError = zod?.errors?.some(
      (e) =>
        e.code === "invalid_string" ||
        /email|uuid|url|datetime|date|time|regex|ip/i.test(e.message || "")
    );
    if (hasAjvFormatError || hasZodFormatError || (ajv?.accepts !== zod?.accepts)) {
      const fmtList = formatsFound.join(", ");
      return {
        classification: "format-keyword",
        category: "format-keyword",
        explanation: `Schema specifies format(s) [${fmtList}]. In Ajv v8, formats are ignored unless 'ajv-formats' is loaded, whereas Zod can enforce semantic formats natively.`
      };
    }
  }

  // 2. Additional properties divergence
  const hasAjvAddPropError = ajv?.errors?.some(
    (e) => e.keyword === "additionalProperties" || e.keyword === "unevaluatedProperties"
  );
  const isObject = input !== null && typeof input === "object" && !Array.isArray(input);
  if (hasAjvAddPropError) {
    return {
      classification: "additional-properties",
      category: "additional-properties",
      explanation: "Ajv rejected input due to unrecognized properties under 'additionalProperties: false', while Zod handles unrecognized properties differently."
    };
  }
  if (isObject && typeof schema === "object" && schema !== null && "properties" in schema) {
    const schemaObj = schema as Record<string, unknown>;
    const properties = schemaObj["properties"] as Record<string, unknown> | undefined;
    if (properties) {
      const definedKeys = new Set(Object.keys(properties));
      const inputKeys = Object.keys(input as object);
      const extraKeys = inputKeys.filter((k) => !definedKeys.has(k));
      if (extraKeys.length > 0) {
        return {
          classification: "additional-properties",
          category: "additional-properties",
          explanation: `Input contains properties not defined in schema (${extraKeys.join(", ")}). JSON Schema permits extra properties by default, whereas Zod .object() strips them unless passthrough() or strict() is configured.`
        };
      }
    }
  }

  // 3. Optional vs Nullable / Required divergence
  const hasAjvRequiredError = ajv?.errors?.some((e) => e.keyword === "required");
  const hasZodRequiredOrNullError = zod?.errors?.some((e) =>
    /required|undefined|null/i.test(e.message || "")
  );
  if (hasAjvRequiredError || hasZodRequiredOrNullError) {
    return {
      classification: "optional-vs-nullable",
      category: "optional-vs-nullable",
      explanation: "Validation divergence regarding required or null values. In JSON Schema, fields are optional unless listed in 'required', whereas Zod requires fields unless chained with .optional() or .nullable()."
    };
  }

  // 4. Coercion divergence
  if (typeof input === "string" && (/^-?\d+(\.\d+)?$/.test(input) || input === "true" || input === "false")) {
    return {
      classification: "coercion",
      category: "coercion",
      explanation: "Input looks like a serialized primitive string. Ajv strictly validates types against JSON Schema, while Zod parsers or coercion rules may evaluate types differently."
    };
  }

  // 5. Primitive type mismatch
  const hasTypeError = ajv?.errors?.some((e) => e.keyword === "type") || zod?.errors?.some((e) => e.code === "invalid_type");
  if (hasTypeError) {
    return {
      classification: "type-mismatch",
      category: "type-mismatch",
      explanation: "Validators disagreed on basic primitive type validation."
    };
  }

  return {
    classification: "observed-mismatch",
    category: "observed-mismatch",
    explanation: "Observed validation divergence between Ajv and Zod for this input."
  };
}

export function compareSchema(schema: JsonSchema, inputs: unknown, options: CompareOptions = {}): CompareReport {
  if (!(typeof schema === "boolean" || (typeof schema === "object" && schema !== null && !Array.isArray(schema)))) {
    throw new TypeError("Schema must be a JSON Schema object or boolean.");
  }
  if (options === null || typeof options !== "object" || Array.isArray(options)) {
    throw new TypeError("Options must be an object.");
  }
  const cases = normalizeCases(inputs);
  let validate: ValidateFunction;
  let zodSchema: z.ZodType;
  let validatorSetup: { validator: { compile(schema: never): ValidateFunction }; ajvFormatsLoaded: boolean };

  const formatsFound = typeof schema === "object" && schema !== null ? findSchemaFormats(schema) : [];

  try {
    validatorSetup = createAjv(schema, options);
    validate = validatorSetup.validator.compile(schema as never);
  } catch (error) {
    return emptyFailure(cases, "ajv-compilation", error);
  }
  try {
    zodSchema = z.fromJSONSchema(schema as never, (options.zod ?? {}) as never);
  } catch (error) {
    return emptyFailure(cases, "zod-conversion", error);
  }

  const unsupportedFeatures: UnsupportedFeature[] = [];
  visitSchemas(schema, (current, path) => {
    for (const keyword of ["$dynamicRef", "$dynamicAnchor"]) {
      if (Object.hasOwn(current, keyword)) unsupportedFeatures.push({
        validator: "Zod", keyword,
        path: `${path}/${keyword}`,
        message: `Zod's JSON Schema importer does not implement ${keyword}; results involving this feature are observed behavior, not supported conversion.`
      });
    }
  });

  const results: ComparisonResult[] = cases.map(({ index, name, input }) => {
    const ajvAccepts = Boolean(validate(input));
    const ajvErrors: ValidationError[] = validate.errors ? validate.errors.map((error) => ({
      instancePath: error.instancePath,
      schemaPath: error.schemaPath,
      keyword: error.keyword,
      ...(error.message === undefined ? {} : { message: error.message }),
      params: error.params
    })) : [];
    const zodResult = zodSchema.safeParse(input);
    const zodAccepts = zodResult.success;
    return {
      index, name, input,
      ajv: { accepts: ajvAccepts, errors: ajvErrors },
      zod: {
        accepts: zodAccepts,
        errors: zodAccepts ? [] : zodResult.error.issues.map(({ code, path, message }) => ({ code, path, message }))
      },
      agrees: ajvAccepts === zodAccepts
    };
  });

  const mismatches: MismatchResult[] = results.filter((result) => !result.agrees).map((result) => {
    const diagnosis = classifyMismatch({
      schema,
      input: result.input,
      ajv: result.ajv,
      zod: result.zod,
      unsupportedFeatures,
      formatsFound
    });
    return {
      ...result,
      classification: diagnosis.classification,
      category: diagnosis.category,
      explanation: diagnosis.explanation
    };
  });

  let formatNotices: FormatNotices | undefined = undefined;
  if (formatsFound.length > 0) {
    formatNotices = {
      formatsFound,
      ajvFormatsLoaded: validatorSetup.ajvFormatsLoaded,
      message: validatorSetup.ajvFormatsLoaded
        ? `Loaded ajv-formats plugin for format(s): ${formatsFound.join(", ")}.`
        : `Schema specifies format(s): ${formatsFound.join(", ")}. Without 'ajv-formats' installed, Ajv ignores format validation by default, which can cause divergences with Zod.`
    };
  }

  return {
    conversionSucceeded: true,
    totalInputs: cases.length,
    agreements: results.length - mismatches.length,
    mismatchCount: mismatches.length,
    results,
    mismatches,
    unsupportedFeatures,
    formatNotices
  };
}
