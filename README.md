# schema-crosscheck-typescript

TypeScript version of `schema-crosscheck`: a static JSON Schema scanner, an empirical runner that crosschecks Ajv and Zod 4 validation outcomes, auto-generates boundary test inputs, detects validation regressions across schema versions, and gates schema migrations in CI pipelines.

## Requirements and install

Node.js 20 or newer is required.

```sh
npm install
npm run build
npm test
npm link                    # optional: install the CLI locally
```

Install in your project:
```sh
npm install --save-dev schema-crosscheck-typescript
```

Optional peer dependency:
```sh
npm install --save-dev ajv-formats # enables full Ajv semantic format validation
```

The published package includes compiled ESM JavaScript and complete TypeScript declarations (`.d.ts`).

---

## CLI

### 1. Auto-Generate Test Cases (`generate`)

Synthesize valid baseline inputs, minimal required-only objects, and boundary constraint violations directly from your JSON Schema:

```sh
# Generate cases and print to stdout
schema-crosscheck-typescript generate ./schemas/user.schema.json

# Generate cases and save directly to file
schema-crosscheck-typescript generate ./schemas/user.schema.json --out ./schemas/user.cases.json

# Specify case count
schema-crosscheck-typescript generate ./schemas/user.schema.json --count 20
```

### 2. Compare Validation Outcomes (`compare`)

Run empirical cross-validator comparisons across Ajv and Zod:

```sh
# Auto-discovers sibling ./schemas/user.cases.json if omitted
schema-crosscheck-typescript compare ./schemas/user.schema.json

# Auto-generate inputs on the fly when no cases file exists
schema-crosscheck-typescript compare ./schemas/user.schema.json --generate

# Explicit schema and cases file
schema-crosscheck-typescript compare ./schemas/user.schema.json ./schemas/user.cases.json

# Batch directory scan (auto-pairs *.schema.json with *.cases.json)
schema-crosscheck-typescript compare ./schemas

# Continuous watch mode during development
schema-crosscheck-typescript compare ./schemas/user.schema.json --watch

# CI Formats: JUnit XML or GitHub Actions workflow annotations
schema-crosscheck-typescript compare ./schemas --format junit
schema-crosscheck-typescript compare ./schemas --format github
```

### 3. Detect Regressions Across Schema Versions (`diff`)

Compare validator agreement across two versions of a schema to catch validator divergence regressions during API evolutions:

```sh
# Compares old vs new schema (auto-generates boundary test cases)
schema-crosscheck-typescript diff ./schemas/user-v1.json ./schemas/user-v2.json

# Compares old vs new schema using explicit cases
schema-crosscheck-typescript diff ./schemas/user-v1.json ./schemas/user-v2.json ./schemas/user.cases.json

# CI Gate: Emits error and exit code 1 if new validator discrepancies are introduced
schema-crosscheck-typescript diff ./schemas/user-v1.json ./schemas/user-v2.json --format junit
schema-crosscheck-typescript diff ./schemas/user-v1.json ./schemas/user-v2.json --format github
```

### 4. Scan Schemas for Unsupported Keywords (`check`)

Scan a schema file or directory for keywords not supported by your target validator:

```sh
# Human-readable text output
schema-crosscheck-typescript check ./schemas --target Zod --unsupported '$dynamicRef,$dynamicAnchor'

# Machine-readable JSON output
schema-crosscheck-typescript check ./schemas --target Zod --unsupported '$dynamicRef' --format json

# CI Formats
schema-crosscheck-typescript check ./schemas --target Zod --unsupported '$dynamicRef' --format junit
schema-crosscheck-typescript check ./schemas --target Zod --unsupported '$dynamicRef' --format github
```

---

## Root-Cause Diagnostics & Categories

When validators disagree, `schema-crosscheck-typescript` categorizes the semantic root cause:

| Category | Description | Recommended Fix |
|---|---|---|
| `format-keyword` | Divergence on formats like `email`, `uuid`, `uri`, `date-time`. Ajv v8 ignores formats by default, while Zod enforces them natively. | Install `ajv-formats` or configure Ajv `formats: false`. |
| `additional-properties` | Discrepancy on unrecognized object properties. JSON Schema permits them by default; Zod `.object()` strips them unless `.passthrough()` is used. | Specify `additionalProperties: false` or `additionalProperties: true`. |
| `optional-vs-nullable` | Fields treated as optional vs required or null vs undefined. | Align `required` array in JSON Schema with Zod `.optional()` or `.nullable()`. |
| `coercion` | Numeric/boolean strings (`"123"`, `"true"`) parsed or coerced differently. | Use explicit types rather than implicit coercion. |
| `type-mismatch` | Disagreement on primitive type parsing. | Check union/nullable definitions. |
| `unsupported-feature` | Schema keyword not implemented by Zod's importer (e.g. `$dynamicRef`, `$dynamicAnchor`). | Refactor recursive references to standard `$ref`. |
| `observed-mismatch` | Empirical validation disagreement without an automated category match. | Review input payload against validator rules. |

---

## Semantic Format Knowledge Matrix

`schema-crosscheck-typescript` features deep built-in knowledge of 16+ JSON Schema formats:

| Format | Category | Zod Support | Ajv Default | With `ajv-formats` | Divergence Risk |
|---|---|---|---|---|---|
| `email` | String | Native (`.email()`) | Ignored | Full / Fast | **High** |
| `uuid` | String | Native (`.uuid()`) | Ignored | Full | **High** |
| `date-time` | String | Native (`.datetime()`) | Ignored | Full / Fast | **High** |
| `uri` | String | Native (`.url()`) | Ignored | Full / Fast | **High** |
| `ipv4` | String | Native (`.ip('v4')`) | Ignored | Full / Fast | **High** |
| `ipv6` | String | Native (`.ip('v6')`) | Ignored | Full / Fast | **High** |
| `byte` | String | Native (`.base64()`) | Ignored | Full | **High** |
| `date` | String | Regex / string | Ignored | Full / Fast | Medium |
| `time` | String | Regex / string | Ignored | Full / Fast | Medium |
| `hostname` | String | Regex / custom | Ignored | Full / Fast | Medium |
| `regex` | String | Custom | Ignored | Full | Medium |
| `json-pointer`| String | Custom | Ignored | Full | Medium |
| `duration` | String | Custom | Ignored | Full | Medium |
| `int32` | Number | Integer bounds | Ignored | Full | Medium |
| `int64` | Number | Bigint / Number | Ignored | Full | Medium |

---

## Programmatic API (TypeScript)

```typescript
import {
  checkSchema,
  compareSchema,
  generateCases,
  diffSchemas,
  analyzeFormats,
  getFormatInfo,
  type CompareReport,
  type DiffResult,
  type GeneratedCase,
  type JsonSchema
} from "schema-crosscheck-typescript";

const schema: JsonSchema = {
  type: "object",
  properties: {
    username: { type: "string", minLength: 3 },
    email: { type: "string", format: "email" }
  },
  required: ["username"]
};

// 1. Auto-generate test cases
const cases: GeneratedCase[] = generateCases(schema);

// 2. Compare Ajv vs Zod validation outcomes
const report: CompareReport = compareSchema(schema, cases);
console.log(`Agreements: ${report.agreements}/${report.totalInputs}`);
for (const mismatch of report.mismatches) {
  console.log(`Mismatch on "${mismatch.name}": [${mismatch.category}] ${mismatch.explanation}`);
}

// 3. Diff schema versions for validator regressions
const diff: DiffResult = diffSchemas(oldSchema, newSchema);
if (diff.hasRegressions) {
  console.error(`Regressions introduced: ${diff.regressionCount}`);
  for (const reg of diff.regressions) {
    console.error(`  ${reg.name}: ${reg.explanation}`);
  }
}

// 4. Analyze format keywords
const formatSummary = analyzeFormats(schema);
console.log(`Formats found: ${formatSummary.uniqueFormats.join(", ")}`);
```

---

## Exit Codes

- `0`: Success, all checks passed, validators agreed, or diff has no regressions.
- `1`: Validation mismatches, unsupported keyword warnings, or diff regressions detected.
- `2`: Execution failure (invalid CLI syntax, missing file, JSON parse error, or compilation failure).

## License

MIT © [Darsh Rustagi](https://github.com/darshrustagi)
