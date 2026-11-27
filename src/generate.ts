import { JsonSchema } from "./check.js";
import { getFormatInfo } from "./formats.js";

export interface GeneratedCase {
  name: string;
  input: unknown;
}

export interface GenerateOptions {
  maxCases?: number | undefined;
  includeInvalid?: boolean | undefined;
}

function getValidPrimitive(schema: unknown): unknown {
  if (!schema || typeof schema !== "object") return "valid_string";
  const s = schema as Record<string, unknown>;
  if (s.const !== undefined) return s.const;
  if (Array.isArray(s.enum) && s.enum.length > 0) return s.enum[0];

  const type = Array.isArray(s.type) ? s.type[0] : s.type;

  if (type === "string") {
    if (typeof s.format === "string") {
      const info = getFormatInfo(s.format);
      if (info && info.exampleValid !== undefined) return info.exampleValid;
    }
    let str = "valid_text";
    if (typeof s.minLength === "number" && str.length < s.minLength) {
      str = str.padEnd(s.minLength, "x");
    }
    if (typeof s.maxLength === "number" && str.length > s.maxLength) {
      str = str.slice(0, s.maxLength);
    }
    return str;
  }

  if (type === "integer") {
    let val = 42;
    if (typeof s.minimum === "number") val = Math.max(val, s.minimum);
    if (typeof s.exclusiveMinimum === "number") val = Math.max(val, s.exclusiveMinimum + 1);
    if (typeof s.maximum === "number") val = Math.min(val, s.maximum);
    if (typeof s.exclusiveMaximum === "number") val = Math.min(val, s.exclusiveMaximum - 1);
    return Math.floor(val);
  }

  if (type === "number") {
    let val = 3.14;
    if (typeof s.minimum === "number") val = Math.max(val, s.minimum);
    if (typeof s.exclusiveMinimum === "number") val = Math.max(val, s.exclusiveMinimum + 0.1);
    if (typeof s.maximum === "number") val = Math.min(val, s.maximum);
    if (typeof s.exclusiveMaximum === "number") val = Math.min(val, s.exclusiveMaximum - 0.1);
    return val;
  }

  if (type === "boolean") {
    return true;
  }

  if (type === "null") {
    return null;
  }

  if (type === "array") {
    const itemVal = s.items ? getValidPrimitive(s.items) : "item";
    const count = Math.max(typeof s.minItems === "number" ? s.minItems : 1, 1);
    return Array(count).fill(itemVal);
  }

  if (type === "object" || s.properties) {
    const obj: Record<string, unknown> = {};
    const props = (s.properties || {}) as Record<string, unknown>;
    for (const [key, propSchema] of Object.entries(props)) {
      obj[key] = getValidPrimitive(propSchema);
    }
    return obj;
  }

  return "sample";
}

export function generateCases(schema: JsonSchema, options: GenerateOptions = {}): GeneratedCase[] {
  if (!(typeof schema === "boolean" || (typeof schema === "object" && schema !== null && !Array.isArray(schema)))) {
    throw new TypeError("Schema must be a JSON Schema object or boolean.");
  }

  const { maxCases = 30, includeInvalid = true } = options;
  const cases: GeneratedCase[] = [];

  function addCase(name: string, input: unknown): void {
    if (cases.length >= maxCases) return;
    cases.push({ name, input });
  }

  if (typeof schema === "boolean") {
    if (schema) {
      addCase("valid object input", {});
      addCase("valid string input", "test");
      addCase("valid number input", 123);
    } else {
      addCase("rejected object input", {});
      addCase("rejected string input", "test");
    }
    return cases;
  }

  const schemaObj = schema as Record<string, unknown>;
  const primaryType = Array.isArray(schemaObj.type) ? schemaObj.type[0] : schemaObj.type;

  // 1. Valid full baseline
  const fullValid = getValidPrimitive(schemaObj);
  addCase("valid baseline input", fullValid);

  // 2. Minimal valid input for objects with required properties
  if (
    (primaryType === "object" || schemaObj.properties) &&
    fullValid &&
    typeof fullValid === "object" &&
    !Array.isArray(fullValid)
  ) {
    const req = Array.isArray(schemaObj.required) ? (schemaObj.required as string[]) : [];
    const propsObj = (schemaObj.properties || {}) as Record<string, unknown>;
    if (req.length > 0 && req.length < Object.keys(propsObj).length) {
      const minValid: Record<string, unknown> = {};
      const fullMap = fullValid as Record<string, unknown>;
      for (const key of req) {
        if (key in fullMap) minValid[key] = fullMap[key];
      }
      addCase("valid minimal input (required fields only)", minValid);
    }
  }

  if (!includeInvalid) return cases;

  // 3. Top-level type mismatch
  if (primaryType === "object" || schemaObj.properties) {
    addCase("invalid top-level primitive: string", "not-an-object");
    addCase("invalid top-level primitive: number", 123);
    addCase("invalid top-level primitive: array", [1, 2, 3]);
    addCase("invalid top-level primitive: null", null);
  } else if (primaryType === "array") {
    addCase("invalid top-level: object", {});
    addCase("invalid top-level: string", "not-an-array");
    addCase("invalid top-level: number", 123);
  } else if (primaryType === "string") {
    addCase("invalid top-level: number", 999);
    addCase("invalid top-level: boolean", true);
    addCase("invalid top-level: object", {});
  } else if (primaryType === "number" || primaryType === "integer") {
    addCase("invalid top-level: string", "not-a-number");
    addCase("invalid top-level: boolean", true);
    addCase("invalid top-level: array", []);
  } else if (primaryType === "boolean") {
    addCase("invalid top-level: string", "true");
    addCase("invalid top-level: number", 1);
  }

  // 4. Object property-level checks
  if (
    (primaryType === "object" || schemaObj.properties) &&
    typeof fullValid === "object" &&
    fullValid !== null &&
    !Array.isArray(fullValid)
  ) {
    const props = (schemaObj.properties || {}) as Record<string, Record<string, unknown>>;
    const req = new Set(Array.isArray(schemaObj.required) ? (schemaObj.required as string[]) : []);
    const fullMap = fullValid as Record<string, unknown>;

    // Missing required property
    for (const reqKey of req) {
      if (cases.length >= maxCases) break;
      const missingOne = { ...fullMap };
      delete missingOne[reqKey];
      addCase(`missing required field: ${reqKey}`, missingOne);
    }

    // Invalid types for properties
    for (const [key, propSchema] of Object.entries(props)) {
      if (cases.length >= maxCases) break;
      if (!propSchema || typeof propSchema !== "object") continue;

      const pType = propSchema.type;
      if (pType === "string") {
        const copy = { ...fullMap, [key]: 12345 };
        addCase(`wrong property type for '${key}': number instead of string`, copy);
      } else if (pType === "number" || pType === "integer") {
        const copy = { ...fullMap, [key]: "not-a-number" };
        addCase(`wrong property type for '${key}': string instead of number`, copy);
      } else if (pType === "boolean") {
        const copy = { ...fullMap, [key]: "not-a-boolean" };
        addCase(`wrong property type for '${key}': string instead of boolean`, copy);
      } else if (pType === "array") {
        const copy = { ...fullMap, [key]: "not-an-array" };
        addCase(`wrong property type for '${key}': string instead of array`, copy);
      }

      // Boundary constraints
      if (typeof propSchema.minLength === "number" && propSchema.minLength > 0) {
        const shortVal = "".padStart(propSchema.minLength - 1, "a");
        const copy = { ...fullMap, [key]: shortVal };
        addCase(`constraint violation on '${key}': minLength ${propSchema.minLength}`, copy);
      }
      if (typeof propSchema.maxLength === "number") {
        const longVal = "".padStart(propSchema.maxLength + 5, "a");
        const copy = { ...fullMap, [key]: longVal };
        addCase(`constraint violation on '${key}': maxLength ${propSchema.maxLength}`, copy);
      }
      if (typeof propSchema.minimum === "number") {
        const copy = { ...fullMap, [key]: propSchema.minimum - 10 };
        addCase(`constraint violation on '${key}': minimum ${propSchema.minimum}`, copy);
      }
      if (typeof propSchema.maximum === "number") {
        const copy = { ...fullMap, [key]: propSchema.maximum + 10 };
        addCase(`constraint violation on '${key}': maximum ${propSchema.maximum}`, copy);
      }

      // Format constraints
      if (typeof propSchema.format === "string") {
        const info = getFormatInfo(propSchema.format);
        if (info && info.exampleInvalid !== undefined) {
          const copy = { ...fullMap, [key]: info.exampleInvalid };
          addCase(`format violation on '${key}': invalid ${propSchema.format}`, copy);
        }
      }

      // Enum constraints
      if (Array.isArray(propSchema.enum)) {
        const copy = { ...fullMap, [key]: "__invalid_enum_val__" };
        addCase(`enum violation on '${key}'`, copy);
      }
    }

    // Additional properties violation
    if (schemaObj.additionalProperties === false) {
      const extra = { ...fullMap, __disallowed_extra_field__: "extra_val" };
      addCase("additional properties disallowed: unexpected field present", extra);
    }
  }

  // Top-level constraint checks for non-object
  if (primaryType === "string") {
    if (typeof schemaObj.format === "string") {
      const info = getFormatInfo(schemaObj.format);
      if (info && info.exampleInvalid !== undefined) {
        addCase(`invalid format: ${schemaObj.format}`, info.exampleInvalid);
      }
    }
    if (typeof schemaObj.minLength === "number" && schemaObj.minLength > 0) {
      addCase(`constraint violation: minLength ${schemaObj.minLength}`, "".padStart(schemaObj.minLength - 1, "a"));
    }
    if (typeof schemaObj.maxLength === "number") {
      addCase(`constraint violation: maxLength ${schemaObj.maxLength}`, "".padStart(schemaObj.maxLength + 5, "a"));
    }
  }

  if (primaryType === "number" || primaryType === "integer") {
    if (typeof schemaObj.minimum === "number") {
      addCase(`constraint violation: minimum ${schemaObj.minimum}`, schemaObj.minimum - 1);
    }
    if (typeof schemaObj.maximum === "number") {
      addCase(`constraint violation: maximum ${schemaObj.maximum}`, schemaObj.maximum + 1);
    }
  }

  return cases;
}
