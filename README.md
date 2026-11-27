# schema-crosscheck-typescript

TypeScript version of `schema-crosscheck`: a static JSON Schema scanner, an empirical runner that compares Ajv and Zod 4 validation outcomes, diagnoses the semantic root causes of validation discrepancies, and gates schema migrations in CI pipelines.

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

### 1. Scan Schemas for Unsupported Keywords (`check`)

Scan a schema file or directory for keywords not supported by your target validator:

```sh
# Human-readable text output
schema-crosscheck-typescript check ./schemas --target Zod --unsupported '$dynamicRef,$dynamicAnchor'

# Machine-readable JSON output
schema-crosscheck-typescript check ./schemas --target Zod --unsupported '$dynamicRef' --format json

# CI Formats: JUnit XML or GitHub Actions Workflow Annotations
schema-crosscheck-typescript check ./schemas --target Zod --unsupported '$dynamicRef' --format junit
schema-crosscheck-typescript check ./schemas --target Zod --unsupported '$dynamicRef' --format github
```

### 2. Compare Validation Outcomes (`compare`)

#### Single Schema Compare
Compare a schema with a cases file or auto-discover its sibling `.cases.json`:

```sh
# Auto-discovers ./schemas/user.cases.json if omitted
schema-crosscheck-typescript compare ./schemas/user.schema.json

# Explicit schema and cases file
schema-crosscheck-typescript compare ./schemas/user.schema.json ./schemas/user.cases.json

# JSON, JUnit XML, or GitHub Actions workflow annotations
schema-crosscheck-typescript compare ./schemas/user.schema.json --format json
schema-crosscheck-typescript compare ./schemas/user.schema.json --format junit
schema-crosscheck-typescript compare ./schemas/user.schema.json --format github
```

#### Batch Directory Compare
Scan an entire directory of schemas. Pairs `*.schema.json` with matching `*.cases.json` automatically:

```sh
schema-crosscheck-typescript compare ./schemas
schema-crosscheck-typescript compare ./schemas --format json
schema-crosscheck-typescript compare ./schemas --format junit > test-results.xml
schema-crosscheck-typescript compare ./schemas --strict # error if any schema lacks a cases file
```

### Case file format:

```json
[
  { "name": "valid user", "input": { "name": "Alex", "age": 20 } },
  { "name": "invalid age", "input": { "name": "Alex", "age": "wrong" } }
]
```

### Exit codes:
- `0`: Success (no warnings or mismatches found).
- `1`: Configured scanner warnings or validation mismatches found.
- `2`: Execution error (missing files, malformed JSON, schema compilation failure, or `--strict` missing cases).

---

## Discrepancy Diagnostics

When Ajv and Zod produce different validation results on the same input, `schema-crosscheck-typescript` automatically categorizes the root cause:

| Category | Diagnostic Explanation |
| :--- | :--- |
| `format-keyword` | Schema defines a `format` (e.g. `email`, `uuid`). Ajv ignores formats by default in v8 without `ajv-formats`, while Zod enforces them. |
| `additional-properties` | JSON Schema permits additional properties by default unless `additionalProperties: false` is configured, while Zod objects strip or handle them differently. |
| `optional-vs-nullable` | Fields omitted from `required` are optional in JSON Schema; Zod fields require `.optional()` or `.nullable()`. |
| `coercion` | Input contains a serialized primitive (e.g. `"123"` instead of `123`). |
| `type-mismatch` | Validators disagreed on primitive type validation. |
| `unsupported-feature` | Schema utilizes constructs unsupported by the importer (e.g. `$dynamicRef`). |

---

## TypeScript API

```ts
import {
  checkSchema,
  compareSchema,
  classifyMismatch,
  type JsonSchema,
  type CompareReport,
  type MismatchResult
} from "schema-crosscheck-typescript";

const schema: JsonSchema = {
  type: "object",
  required: ["name", "email"],
  properties: {
    name: { type: "string" },
    email: { type: "string", format: "email" }
  }
};

// 1. Scan schema
const issues = checkSchema(schema, {
  target: "Zod",
  unsupportedKeywords: ["$dynamicRef"]
});

// 2. Compare validation
const report: CompareReport = compareSchema(schema, [
  { name: "valid user", input: { name: "Alex", email: "alex@example.com" } },
  { name: "invalid email", input: { name: "Alex", email: "invalid-email" } }
]);

console.log(report.conversionSucceeded); // true
console.log(report.mismatches);
// [
//   {
//     name: "invalid email",
//     category: "format-keyword",
//     explanation: "Schema specifies format(s) [email]. In Ajv v8, formats are ignored unless 'ajv-formats' is loaded...",
//     ajv: { accepts: true, errors: [] },
//     zod: { accepts: false, errors: [...] }
//   }
// ]
```

---

## CI / GitHub Actions Integration

Add schema validation cross-checking directly into your GitHub Actions workflow:

```yaml
- name: Cross-check JSON Schemas with Zod
  run: npx schema-crosscheck-typescript compare ./schemas --format github
```

Or generate JUnit reports for your CI test dashboard:

```yaml
- name: Run Schema Crosscheck
  run: npx schema-crosscheck-typescript compare ./schemas --format junit > schema-results.xml
- name: Publish Test Report
  uses: mikepenz/action-junit-report@v4
  if: always()
  with:
    report_paths: 'schema-results.xml'
```

---

## License

Distributed under the MIT License. See [LICENSE](LICENSE).
