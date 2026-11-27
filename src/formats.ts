import { JsonSchema, visitSchemas } from "./check.js";

export interface FormatMetadata {
  category: "string-format" | "number-format" | "custom-format";
  description: string;
  zodSupport: string;
  ajvDefault: string;
  ajvFormatsSupport: string;
  risk: "high" | "medium" | "low" | "unknown";
  exampleValid: unknown;
  exampleInvalid: unknown;
}

export interface FormatOccurrence extends FormatMetadata {
  format: string;
  path: string;
  name: string;
  known: boolean;
}

export interface FormatAnalysis {
  totalOccurrences: number;
  uniqueFormats: string[];
  occurrences: FormatOccurrence[];
  hasHighRisk: boolean;
  ajvFormatsInstalled: boolean;
  recommendation: string;
}

export const FORMAT_CATALOG: Record<string, FormatMetadata> = {
  email: {
    category: "string-format",
    description: "Internet email address (RFC 5322 / RFC 6531)",
    zodSupport: "native (.email())",
    ajvDefault: "ignored (requires ajv-formats)",
    ajvFormatsSupport: "full / fast",
    risk: "high",
    exampleValid: "developer@example.com",
    exampleInvalid: "not-an-email"
  },
  uuid: {
    category: "string-format",
    description: "Universally Unique Identifier (RFC 4122)",
    zodSupport: "native (.uuid())",
    ajvDefault: "ignored (requires ajv-formats)",
    ajvFormatsSupport: "full",
    risk: "high",
    exampleValid: "123e4567-e89b-12d3-a456-426614174000",
    exampleInvalid: "123e4567-invalid-uuid"
  },
  "date-time": {
    category: "string-format",
    description: "Date-time string (RFC 3339 / ISO 8601)",
    zodSupport: "native (.datetime())",
    ajvDefault: "ignored (requires ajv-formats)",
    ajvFormatsSupport: "full / fast",
    risk: "high",
    exampleValid: "2026-01-01T12:00:00.000Z",
    exampleInvalid: "2026-99-99T99:99:99Z"
  },
  date: {
    category: "string-format",
    description: "Full-date string (RFC 3339, e.g. YYYY-MM-DD)",
    zodSupport: "regex / string",
    ajvDefault: "ignored (requires ajv-formats)",
    ajvFormatsSupport: "full / fast",
    risk: "medium",
    exampleValid: "2026-11-28",
    exampleInvalid: "2026-02-31"
  },
  time: {
    category: "string-format",
    description: "Full-time string (RFC 3339, e.g. hh:mm:ss)",
    zodSupport: "regex / string",
    ajvDefault: "ignored (requires ajv-formats)",
    ajvFormatsSupport: "full / fast",
    risk: "medium",
    exampleValid: "14:30:00Z",
    exampleInvalid: "25:70:99"
  },
  uri: {
    category: "string-format",
    description: "Absolute Uniform Resource Identifier (RFC 3986)",
    zodSupport: "native (.url())",
    ajvDefault: "ignored (requires ajv-formats)",
    ajvFormatsSupport: "full / fast",
    risk: "high",
    exampleValid: "https://example.com/api",
    exampleInvalid: "htt p://invalid url"
  },
  "uri-reference": {
    category: "string-format",
    description: "URI Reference: either a URI or relative reference (RFC 3986)",
    zodSupport: "string / custom",
    ajvDefault: "ignored (requires ajv-formats)",
    ajvFormatsSupport: "full / fast",
    risk: "medium",
    exampleValid: "/api/v1/users",
    exampleInvalid: "https://#bad-uri"
  },
  ipv4: {
    category: "string-format",
    description: "IPv4 address (dotted-quad, RFC 2673)",
    zodSupport: "native (.ip({ version: 'v4' }))",
    ajvDefault: "ignored (requires ajv-formats)",
    ajvFormatsSupport: "full / fast",
    risk: "high",
    exampleValid: "192.168.1.1",
    exampleInvalid: "999.999.999.999"
  },
  ipv6: {
    category: "string-format",
    description: "IPv6 address (RFC 4291 / RFC 5952)",
    zodSupport: "native (.ip({ version: 'v6' }))",
    ajvDefault: "ignored (requires ajv-formats)",
    ajvFormatsSupport: "full / fast",
    risk: "high",
    exampleValid: "2001:0db8:85a3:0000:0000:8a2e:0370:7334",
    exampleInvalid: "2001:xyz::1"
  },
  hostname: {
    category: "string-format",
    description: "Internet host name (RFC 1034)",
    zodSupport: "regex / custom",
    ajvDefault: "ignored (requires ajv-formats)",
    ajvFormatsSupport: "full / fast",
    risk: "medium",
    exampleValid: "api.example.com",
    exampleInvalid: "-invalid-.host"
  },
  regex: {
    category: "string-format",
    description: "Regular expression pattern (ECMA-262)",
    zodSupport: "custom",
    ajvDefault: "ignored (requires ajv-formats)",
    ajvFormatsSupport: "full",
    risk: "medium",
    exampleValid: "^[a-zA-Z0-9]+$",
    exampleInvalid: "[a-z"
  },
  "json-pointer": {
    category: "string-format",
    description: "JSON Pointer string (RFC 6901)",
    zodSupport: "custom",
    ajvDefault: "ignored (requires ajv-formats)",
    ajvFormatsSupport: "full",
    risk: "medium",
    exampleValid: "/properties/name",
    exampleInvalid: "properties/name"
  },
  duration: {
    category: "string-format",
    description: "ISO 8601 duration string (RFC 3339)",
    zodSupport: "custom",
    ajvDefault: "ignored (requires ajv-formats)",
    ajvFormatsSupport: "full",
    risk: "medium",
    exampleValid: "P3Y6M4DT12H30M5S",
    exampleInvalid: "3days"
  },
  byte: {
    category: "string-format",
    description: "Base64 encoded string data (RFC 4648)",
    zodSupport: "native (.base64())",
    ajvDefault: "ignored (requires ajv-formats)",
    ajvFormatsSupport: "full",
    risk: "high",
    exampleValid: "VGVzdA==",
    exampleInvalid: "==badbase64"
  },
  int32: {
    category: "number-format",
    description: "Signed 32-bit integer (-2147483648 to 2147483647)",
    zodSupport: "number (.int().min(-2147483648).max(2147483647))",
    ajvDefault: "ignored (requires ajv-formats)",
    ajvFormatsSupport: "full",
    risk: "medium",
    exampleValid: 2147483647,
    exampleInvalid: 2147483648
  },
  int64: {
    category: "number-format",
    description: "Signed 64-bit integer",
    zodSupport: "bigint / number",
    ajvDefault: "ignored (requires ajv-formats)",
    ajvFormatsSupport: "full",
    risk: "medium",
    exampleValid: 9007199254740991,
    exampleInvalid: "not-a-number"
  }
};

export function getFormatInfo(formatName: string): FormatMetadata & { name: string; known: boolean } {
  if (Object.hasOwn(FORMAT_CATALOG, formatName)) {
    const meta = FORMAT_CATALOG[formatName]!;
    return { name: formatName, known: true, ...meta };
  }
  return {
    name: formatName,
    known: false,
    category: "custom-format",
    description: `Custom or unrecognized format '${formatName}'`,
    zodSupport: "unknown",
    ajvDefault: "ignored without custom format definition",
    ajvFormatsSupport: "none",
    risk: "unknown",
    exampleValid: "sample",
    exampleInvalid: "invalid-sample"
  };
}

export function findSchemaFormats(schema: JsonSchema): string[] {
  const formats = new Set<string>();
  visitSchemas(schema, (current) => {
    if (typeof current.format === "string" && current.format.length > 0) {
      formats.add(current.format);
    }
  });
  return Array.from(formats);
}

export function analyzeFormats(
  schema: JsonSchema,
  options: { ajvFormatsInstalled?: boolean } = {}
): FormatAnalysis {
  const occurrences: FormatOccurrence[] = [];
  visitSchemas(schema, (current, path) => {
    if (typeof current.format === "string" && current.format.length > 0) {
      const formatName = current.format;
      const info = getFormatInfo(formatName);
      occurrences.push({
        format: formatName,
        path: `${path}/format`,
        ...info
      });
    }
  });

  const uniqueFormats = Array.from(new Set(occurrences.map((o) => o.format)));
  const hasHighRisk = occurrences.some((o) => o.risk === "high");
  const ajvFormatsInstalled = options.ajvFormatsInstalled ?? false;

  let recommendation = "No format keywords detected in schema.";
  if (uniqueFormats.length > 0) {
    if (!ajvFormatsInstalled) {
      recommendation = `Schema uses format keyword(s): [${uniqueFormats.join(", ")}]. Install 'ajv-formats' to prevent silent validation discrepancies with Zod.`;
    } else {
      recommendation = `Formats [${uniqueFormats.join(", ")}] are supported with 'ajv-formats' plugin.`;
    }
  }

  return {
    totalOccurrences: occurrences.length,
    uniqueFormats,
    occurrences,
    hasHighRisk,
    ajvFormatsInstalled,
    recommendation
  };
}
