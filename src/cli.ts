#!/usr/bin/env node
import { readFile, writeFile, readdir, stat } from "node:fs/promises";
import { watch } from "node:fs";
import { basename, dirname, extname, join, relative, resolve } from "node:path";
import { checkSchema, type JsonSchema, type SchemaIssue } from "./check.js";
import { compareSchema, type CompareReport, type InputCase, type MismatchResult } from "./compare.js";
import { generateCases, type GeneratedCase } from "./generate.js";
import { diffSchemas, type DiffResult } from "./diff.js";

const usage = `schema-crosscheck-typescript — scan and compare JSON Schema validation

Usage:
  schema-crosscheck-typescript check <file-or-directory> --target <name> --unsupported <keywords> [options]
  schema-crosscheck-typescript compare <schema.json|directory> [cases.json] [options]
  schema-crosscheck-typescript generate <schema.json> [--out <cases.json>] [--count <n>]
  schema-crosscheck-typescript diff <old-schema.json> <new-schema.json> [cases.json] [options]

Commands:
  check       Scan schemas for keywords not supported by target validator
  compare     Crosscheck validation outcomes between Ajv and Zod
  generate    Auto-generate valid and boundary-testing cases from a schema
  diff        Compare validator agreement across two schema versions (regression gate)

Options:
  --target <name>                   Target validator name (check)
  --unsupported <keywords>          Comma-separated keyword names (check)
  --format <text|json|junit|github> Output format (default: text)
  --generate                        Auto-generate test cases if no cases file is provided
  --strict                          In batch compare, error if a schema lacks a cases file
  --out <file>                      Output file for generate command
  --count <n>                       Number of cases to generate (default: 25)
  --watch, -w                       Watch files for changes and re-run automatically
  --help, -h                        Show this help

Exit codes: 0 success/no findings, 1 warnings or mismatches, 2 execution error.
`;

export type CliFormat = "text" | "json" | "junit" | "github";

export interface CliOptions {
  help: boolean;
  command?: "check" | "compare" | "generate" | "diff";
  positional?: string[];
  format?: CliFormat;
  target?: string;
  unsupportedKeywords?: string[];
  strict?: boolean;
  generate?: boolean;
  outFile?: string;
  count?: number;
  watch?: boolean;
}

function escapeXml(unsafe: unknown): string {
  return String(unsafe ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function parseArgs(args: string[]): CliOptions {
  if (args.length === 0 || args.includes("--help") || args.includes("-h")) return { help: true };
  const command = args[0];
  if (command !== "check" && command !== "compare" && command !== "generate" && command !== "diff") {
    throw new Error(`Unknown command: ${command}`);
  }
  const positional: string[] = [];
  const options: CliOptions = {
    help: false,
    command,
    positional,
    format: "text" as CliFormat,
    target: "",
    unsupportedKeywords: [] as string[],
    strict: false,
    generate: false,
    outFile: "",
    count: 25,
    watch: false
  };

  for (let i = 1; i < args.length; i++) {
    const arg = args[i]!;
    if (["--format", "--target", "--unsupported", "--out", "--count"].includes(arg)) {
      const value = args[++i];
      if (!value || value.startsWith("--")) throw new Error(`Missing value for ${arg}`);
      if (arg === "--format") options.format = value as CliFormat;
      if (arg === "--target") options.target = value;
      if (arg === "--unsupported") {
        options.unsupportedKeywords!.push(...value.split(",").map((v) => v.trim()).filter(Boolean));
      }
      if (arg === "--out") options.outFile = value;
      if (arg === "--count") options.count = parseInt(value, 10);
    } else if (arg === "--strict") {
      options.strict = true;
    } else if (arg === "--generate") {
      options.generate = true;
    } else if (arg === "--watch" || arg === "-w") {
      options.watch = true;
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      positional.push(arg);
    }
  }

  if (!["text", "json", "junit", "github"].includes(options.format!)) {
    throw new Error('Format must be "text", "json", "junit", or "github".');
  }

  if (command === "check") {
    if (positional.length !== 1) throw new Error("check requires exactly one file or directory.");
    if (!options.target?.trim()) throw new Error("check requires --target <name>.");
    if (!options.unsupportedKeywords?.length) throw new Error("check requires --unsupported <keywords>.");
  } else if (command === "generate") {
    if (positional.length !== 1) throw new Error("generate requires a schema file.");
  } else if (command === "diff") {
    if (positional.length < 2 || positional.length > 3) {
      throw new Error("diff requires <old-schema.json> and <new-schema.json> and an optional [cases.json].");
    }
  } else {
    if (positional.length < 1 || positional.length > 2) {
      throw new Error("compare requires a schema file (or directory) and an optional cases file.");
    }
  }

  return options;
}

async function readJson(path: string): Promise<unknown> {
  const content = await readFile(path, "utf8");
  try {
    return JSON.parse(content) as unknown;
  } catch (error) {
    throw new Error(`Invalid JSON in ${path}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function findSchemas(path: string): Promise<string[]> {
  const info = await stat(path);
  if (info.isFile()) return [path];
  if (!info.isDirectory()) throw new Error(`Not a file or directory: ${path}`);
  const files: string[] = [];
  async function walk(dir: string): Promise<void> {
    const entries = await readdir(dir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.isDirectory() && (entry.name.startsWith(".") || entry.name === "node_modules")) continue;
      const full = resolve(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile() && extname(entry.name).toLowerCase() === ".json" && !entry.name.endsWith(".cases.json")) {
        files.push(full);
      }
    }
  }
  await walk(path);
  if (!files.length) throw new Error(`No JSON files found in ${path}`);
  return files;
}

interface ComparePair {
  schemaPath: string;
  casesPath: string | null;
  generated: boolean;
}

async function findComparePairs(
  targetPath: string,
  explicitCasesPath?: string,
  allowGenerate = false
): Promise<ComparePair[] | { pairs: ComparePair[]; unpaired: string[] }> {
  const info = await stat(targetPath);
  if (info.isFile()) {
    let casesPath = explicitCasesPath;
    if (!casesPath) {
      const dir = dirname(targetPath);
      const base = basename(targetPath, extname(targetPath)).replace(/\.schema$/, "");
      const candidate1 = join(dir, `${base}.cases.json`);
      const candidate2 = join(dir, "cases.json");
      try {
        const s1 = await stat(candidate1);
        if (s1.isFile()) casesPath = candidate1;
      } catch {
        try {
          const s2 = await stat(candidate2);
          if (s2.isFile()) casesPath = candidate2;
        } catch {}
      }
    }
    if (!casesPath) {
      if (allowGenerate) {
        return [{ schemaPath: targetPath, casesPath: null, generated: true }];
      }
      throw new Error(`No cases file provided or automatically found for ${targetPath}`);
    }
    return [{ schemaPath: targetPath, casesPath, generated: false }];
  }

  if (!info.isDirectory()) throw new Error(`Not a file or directory: ${targetPath}`);

  const entries = await readdir(targetPath, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  const pairs: ComparePair[] = [];
  const unpaired: string[] = [];

  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".json") || entry.name.endsWith(".cases.json")) continue;
    const full = resolve(targetPath, entry.name);
    const base = basename(entry.name, ".json").replace(/\.schema$/, "");
    const candidate = join(targetPath, `${base}.cases.json`);
    try {
      const cs = await stat(candidate);
      if (cs.isFile()) {
        pairs.push({ schemaPath: full, casesPath: candidate, generated: false });
        continue;
      }
    } catch {}
    if (allowGenerate) {
      pairs.push({ schemaPath: full, casesPath: null, generated: true });
    } else {
      unpaired.push(full);
    }
  }
  return { pairs, unpaired };
}

function formatJunitCheck(filesScanned: number, issues: Array<SchemaIssue & { file: string }>, errors: Array<{ file: string; message: string }>): string {
  let xml = `<?xml version="1.0" encoding="UTF-8"?>\n`;
  xml += `<testsuites name="schema-crosscheck-check" tests="${filesScanned}" failures="${issues.length}" errors="${errors.length}">\n`;
  xml += `  <testsuite name="check" tests="${filesScanned}" failures="${issues.length}" errors="${errors.length}">\n`;
  for (const issue of issues) {
    xml += `    <testcase classname="check" name="${escapeXml(issue.file)}">\n`;
    xml += `      <failure message="${escapeXml(issue.message)}" type="${escapeXml(issue.keyword)}">\n`;
    xml += `Location: ${escapeXml(issue.path)}\nTarget: ${escapeXml(issue.target)}\n`;
    xml += `      </failure>\n`;
    xml += `    </testcase>\n`;
  }
  for (const error of errors) {
    xml += `    <testcase classname="check" name="${escapeXml(error.file)}">\n`;
    xml += `      <error message="${escapeXml(error.message)}" type="FileError">\n`;
    xml += `${escapeXml(error.message)}\n`;
    xml += `      </error>\n`;
    xml += `    </testcase>\n`;
  }
  if (!issues.length && !errors.length) {
    xml += `    <testcase classname="check" name="all-schemas" />\n`;
  }
  xml += `  </testsuite>\n</testsuites>`;
  return xml;
}

function formatGithubCheck(filesScanned: number, issues: Array<SchemaIssue & { file: string }>, errors: Array<{ file: string; message: string }>): string {
  const lines: string[] = [];
  for (const issue of issues) {
    lines.push(`::warning file=${issue.file},title=Unsupported Keyword ${issue.keyword}::${issue.message} at ${issue.path}`);
  }
  for (const error of errors) {
    lines.push(`::error file=${error.file},title=Check Error::${error.message}`);
  }
  lines.push(`Scanned ${filesScanned} schema file(s): ${issues.length} warning(s), ${errors.length} error(s).`);
  return lines.join("\n");
}

async function runCheck(options: CliOptions): Promise<number> {
  const files = await findSchemas(resolve(options.positional![0]!));
  const issues: Array<SchemaIssue & { file: string }> = [];
  const errors: Array<{ file: string; message: string }> = [];
  for (const file of files) {
    try {
      const schema = await readJson(file);
      for (const issue of checkSchema(schema as JsonSchema, options)) {
        issues.push({ file: relative(process.cwd(), file), ...issue });
      }
    } catch (error) {
      errors.push({ file: relative(process.cwd(), file), message: error instanceof Error ? error.message : String(error) });
    }
  }
  const result = { filesScanned: files.length, issues, errors };
  if (options.format === "json") {
    console.log(JSON.stringify(result, null, 2));
  } else if (options.format === "junit") {
    console.log(formatJunitCheck(files.length, issues, errors));
  } else if (options.format === "github") {
    console.log(formatGithubCheck(files.length, issues, errors));
  } else {
    for (const issue of issues) console.log(`${issue.file}\n  Warning: ${issue.message}\n  Location: ${issue.path}`);
    for (const error of errors) console.error(`${error.file}\n  Error: ${error.message}`);
    console.log(`Files scanned: ${files.length}\nPotential issues: ${issues.length}\nFile errors: ${errors.length}`);
  }
  return errors.length ? 2 : issues.length ? 1 : 0;
}

interface CompareItem {
  schemaPath: string;
  casesPath: string | null;
  schemaRel: string;
  casesRel: string;
  report: CompareReport;
}

function formatJunitCompare(items: CompareItem[]): string {
  let totalInputs = 0;
  let totalMismatches = 0;
  let totalErrors = 0;
  for (const item of items) {
    if (!item.report.conversionSucceeded) totalErrors++;
    else {
      totalInputs += item.report.totalInputs;
      totalMismatches += item.report.mismatchCount;
    }
  }
  let xml = `<?xml version="1.0" encoding="UTF-8"?>\n`;
  xml += `<testsuites name="schema-crosscheck-compare" tests="${totalInputs || items.length}" failures="${totalMismatches}" errors="${totalErrors}">\n`;
  for (const item of items) {
    const suiteName = escapeXml(item.schemaRel);
    const { report } = item;
    xml += `  <testsuite name="${suiteName}" tests="${report.totalInputs || 1}" failures="${report.mismatchCount || 0}">\n`;
    if (!report.conversionSucceeded) {
      xml += `    <testcase classname="${suiteName}" name="conversion">\n`;
      xml += `      <error message="${escapeXml(report.conversionError?.message)}" type="${escapeXml(report.conversionError?.stage)}">\n`;
      xml += `${escapeXml(report.conversionError?.message)}\n`;
      xml += `      </error>\n`;
      xml += `    </testcase>\n`;
    } else {
      for (const res of report.results) {
        xml += `    <testcase classname="${suiteName}" name="${escapeXml(res.name)}">\n`;
        if (!res.agrees) {
          const mismatch = report.mismatches.find((m) => m.index === res.index) || res as MismatchResult;
          const cat = ("category" in mismatch ? mismatch.category : "observed-mismatch") || "observed-mismatch";
          const exp = ("explanation" in mismatch ? mismatch.explanation : "") || "";
          xml += `      <failure message="Validation mismatch: Ajv=${res.ajv.accepts} vs Zod=${res.zod.accepts} [${escapeXml(cat)}]" type="${escapeXml(cat)}">\n`;
          xml += `Category: ${escapeXml(cat)}\n`;
          xml += `Explanation: ${escapeXml(exp)}\n`;
          xml += `Input: ${escapeXml(JSON.stringify(res.input))}\n`;
          xml += `Ajv: accepts=${res.ajv.accepts}, errors=${escapeXml(JSON.stringify(res.ajv.errors))}\n`;
          xml += `Zod: accepts=${res.zod.accepts}, errors=${escapeXml(JSON.stringify(res.zod.errors))}\n`;
          xml += `      </failure>\n`;
        }
        xml += `    </testcase>\n`;
      }
    }
    xml += `  </testsuite>\n`;
  }
  xml += `</testsuites>`;
  return xml;
}

function formatGithubCompare(items: CompareItem[]): string {
  const lines: string[] = [];
  let totalInputs = 0;
  let totalMismatches = 0;
  for (const item of items) {
    const { report, schemaRel } = item;
    if (!report.conversionSucceeded) {
      lines.push(`::error file=${schemaRel},title=Conversion Failed [${report.conversionError?.stage}]::${report.conversionError?.message}`);
    } else {
      totalInputs += report.totalInputs;
      totalMismatches += report.mismatchCount;
      for (const mismatch of report.mismatches) {
        lines.push(`::error file=${schemaRel},title=Validation Mismatch [${mismatch.category}]::${mismatch.name} (input ${mismatch.index}): Ajv=${mismatch.ajv.accepts ? "accept" : "reject"} vs Zod=${mismatch.zod.accepts ? "accept" : "reject"}. ${mismatch.explanation}`);
      }
    }
  }
  lines.push(`Compared ${items.length} schema(s) across ${totalInputs} input(s): ${totalMismatches} mismatch(es).`);
  return lines.join("\n");
}

async function runCompare(options: CliOptions): Promise<number> {
  const targetPath = resolve(options.positional![0]!);
  const explicitCasesPath = options.positional![1] ? resolve(options.positional![1]) : undefined;

  let pairsResult: ComparePair[] | { pairs: ComparePair[]; unpaired: string[] };
  try {
    pairsResult = await findComparePairs(targetPath, explicitCasesPath, options.generate);
  } catch (error) {
    console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
    return 2;
  }

  const pairs = Array.isArray(pairsResult) ? pairsResult : pairsResult.pairs;
  const unpaired = Array.isArray(pairsResult) ? [] : pairsResult.unpaired;

  if (options.strict && unpaired.length > 0) {
    for (const file of unpaired) {
      console.error(`Error: Missing cases file for schema: ${relative(process.cwd(), file)}`);
    }
    return 2;
  }

  if (pairs.length === 0) {
    console.error(`Error: No schema/cases pairs found in ${targetPath}`);
    return 2;
  }

  const items: CompareItem[] = [];
  let hasExecutionError = false;
  let hasMismatches = false;

  for (const pair of pairs) {
    const schemaRel = relative(process.cwd(), pair.schemaPath);
    const casesRel = pair.casesPath ? relative(process.cwd(), pair.casesPath) : "(auto-generated cases)";
    let schema: unknown;
    let cases: unknown;
    try {
      schema = await readJson(pair.schemaPath);
      if (pair.casesPath) {
        cases = await readJson(pair.casesPath);
      } else {
        cases = generateCases(schema as JsonSchema, { maxCases: options.count });
      }
    } catch (error) {
      console.error(`Error reading ${pair.schemaPath}: ${error instanceof Error ? error.message : String(error)}`);
      hasExecutionError = true;
      continue;
    }

    if (!Array.isArray(cases) || cases.length === 0) {
      console.error(`Error: Cases for ${schemaRel} must contain a non-empty array.`);
      hasExecutionError = true;
      continue;
    }

    const report = compareSchema(schema as JsonSchema, cases as InputCase[]);
    if (!report.conversionSucceeded) {
      hasExecutionError = true;
    } else if (report.mismatchCount > 0) {
      hasMismatches = true;
    }
    items.push({ schemaPath: pair.schemaPath, casesPath: pair.casesPath, schemaRel, casesRel, report });
  }

  if (hasExecutionError && items.length === 0) {
    return 2;
  }

  const isBatch = items.length > 1 || !options.positional![1];

  if (options.format === "json") {
    if (!isBatch && items.length === 1) {
      console.log(JSON.stringify(items[0]!.report, null, 2));
    } else {
      const summary = {
        batch: true,
        schemasScanned: items.length,
        totalInputs: items.reduce((acc, i) => acc + (i.report.totalInputs || 0), 0),
        totalAgreements: items.reduce((acc, i) => acc + (i.report.agreements || 0), 0),
        totalMismatches: items.reduce((acc, i) => acc + (i.report.mismatchCount || 0), 0),
        reports: items.map((i) => ({
          schemaFile: i.schemaRel,
          casesFile: i.casesRel,
          ...i.report
        }))
      };
      console.log(JSON.stringify(summary, null, 2));
    }
  } else if (options.format === "junit") {
    console.log(formatJunitCompare(items));
  } else if (options.format === "github") {
    console.log(formatGithubCompare(items));
  } else {
    // text format
    for (const item of items) {
      const { report, schemaRel, casesRel } = item;
      if (isBatch) console.log(`\n=== ${schemaRel} (cases: ${casesRel}) ===`);
      if (!report.conversionSucceeded) {
        console.error(`Comparison failed during ${report.conversionError?.stage}: ${report.conversionError?.message}`);
      } else {
        console.log(`Compared ${report.totalInputs} inputs: ${report.agreements} agreements, ${report.mismatchCount} mismatches.`);
        if (report.formatNotices) {
          console.log(`Format Notice: ${report.formatNotices.message}`);
        }
        for (const unsupported of report.unsupportedFeatures || []) {
          console.log(`Unsupported feature: ${unsupported.keyword} at ${unsupported.path} (${unsupported.validator})`);
        }
        for (const mismatch of report.mismatches) {
          const tag = mismatch.category ? ` [${mismatch.category}]` : "";
          console.log(`\n${mismatch.name} (input ${mismatch.index}) — ${mismatch.classification}${tag}`);
          console.log(`  Input: ${JSON.stringify(mismatch.input)}`);
          console.log(`  Ajv: ${mismatch.ajv.accepts ? "accept" : "reject"}; Zod: ${mismatch.zod.accepts ? "accept" : "reject"}`);
          if (mismatch.explanation) {
            console.log(`  Diagnosis: ${mismatch.explanation}`);
          }
        }
      }
    }
    if (isBatch) {
      const totalInputs = items.reduce((acc, i) => acc + (i.report.totalInputs || 0), 0);
      const totalAgreements = items.reduce((acc, i) => acc + (i.report.agreements || 0), 0);
      const totalMismatches = items.reduce((acc, i) => acc + (i.report.mismatchCount || 0), 0);
      console.log(`\nBatch summary: ${items.length} schema(s), ${totalInputs} input(s), ${totalAgreements} agreement(s), ${totalMismatches} mismatch(es).`);
    }
  }

  if (hasExecutionError) return 2;
  return hasMismatches ? 1 : 0;
}

async function runGenerate(options: CliOptions): Promise<number> {
  const schemaPath = resolve(options.positional![0]!);
  let schema: unknown;
  try {
    schema = await readJson(schemaPath);
  } catch (error) {
    console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
    return 2;
  }

  const cases = generateCases(schema as JsonSchema, { maxCases: options.count });
  const formatted = JSON.stringify(cases, null, 2);

  if (options.outFile) {
    const outPath = resolve(options.outFile);
    await writeFile(outPath, formatted + "\n", "utf8");
    console.log(`Generated ${cases.length} test cases written to ${relative(process.cwd(), outPath)}`);
  } else {
    console.log(formatted);
  }
  return 0;
}

function formatJunitDiff(oldRel: string, newRel: string, diff: DiffResult): string {
  const totalTests = diff.totalInputs || 1;
  const failures = diff.regressionCount;
  let xml = `<?xml version="1.0" encoding="UTF-8"?>\n`;
  xml += `<testsuites name="schema-crosscheck-diff" tests="${totalTests}" failures="${failures}" errors="${diff.diffSucceeded ? 0 : 1}">\n`;
  xml += `  <testsuite name="${escapeXml(newRel)}" tests="${totalTests}" failures="${failures}">\n`;
  for (const reg of diff.regressions) {
    xml += `    <testcase classname="${escapeXml(newRel)}" name="${escapeXml(reg.name)}">\n`;
    xml += `      <failure message="Regression: ${escapeXml(reg.category)}" type="ValidationRegression">\n`;
    xml += `Old: agrees=${reg.old?.agrees} (Ajv=${reg.old?.ajv}, Zod=${reg.old?.zod})\n`;
    xml += `New: agrees=${reg.new.agrees} (Ajv=${reg.new.ajv}, Zod=${reg.new.zod})\n`;
    xml += `Explanation: ${escapeXml(reg.explanation)}\n`;
    xml += `Input: ${escapeXml(JSON.stringify(reg.input))}\n`;
    xml += `      </failure>\n`;
    xml += `    </testcase>\n`;
  }
  if (failures === 0) {
    xml += `    <testcase classname="${escapeXml(newRel)}" name="no-regressions" />\n`;
  }
  xml += `  </testsuite>\n</testsuites>`;
  return xml;
}

function formatGithubDiff(oldRel: string, newRel: string, diff: DiffResult): string {
  const lines: string[] = [];
  for (const reg of diff.regressions) {
    lines.push(`::error file=${newRel},title=Validator Regression [${reg.category}]::${reg.name}: Old schema agreed, but new schema diverged (Ajv=${reg.new.ajv ? "accept" : "reject"} vs Zod=${reg.new.zod ? "accept" : "reject"}). ${reg.explanation}`);
  }
  for (const res of diff.resolutions) {
    lines.push(`::notice file=${newRel},title=Discrepancy Resolved::${res.name}: Previously diverged, now agrees across validators.`);
  }
  lines.push(`Diff comparison complete: ${diff.regressionCount} regression(s), ${diff.resolutionCount} resolution(s), ${diff.stableAgreementCount} stable agreement(s).`);
  return lines.join("\n");
}

async function runDiff(options: CliOptions): Promise<number> {
  const oldPath = resolve(options.positional![0]!);
  const newPath = resolve(options.positional![1]!);
  const casesPath = options.positional![2] ? resolve(options.positional![2]) : null;

  let oldSchema: unknown;
  let newSchema: unknown;
  let cases: unknown = null;

  try {
    oldSchema = await readJson(oldPath);
    newSchema = await readJson(newPath);
    if (casesPath) cases = await readJson(casesPath);
  } catch (error) {
    console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
    return 2;
  }

  const diff = diffSchemas(
    oldSchema as JsonSchema,
    newSchema as JsonSchema,
    cases as InputCase[] | null
  );

  if (!diff.diffSucceeded) {
    console.error(`Diff failed: ${diff.error?.message}`);
    return 2;
  }

  const oldRel = relative(process.cwd(), oldPath);
  const newRel = relative(process.cwd(), newPath);

  if (options.format === "json") {
    console.log(JSON.stringify(diff, null, 2));
  } else if (options.format === "junit") {
    console.log(formatJunitDiff(oldRel, newRel, diff));
  } else if (options.format === "github") {
    console.log(formatGithubDiff(oldRel, newRel, diff));
  } else {
    console.log(`Schema Diff: ${oldRel} -> ${newRel}`);
    if (diff.structuralDiff.length > 0) {
      console.log("\nStructural Changes:");
      for (const d of diff.structuralDiff) console.log(`  * ${d}`);
    } else {
      console.log("\nNo top-level structural changes detected.");
    }

    console.log(`\nTested ${diff.totalInputs} input cases:`);
    console.log(`  * Regressions (New Disagreements): ${diff.regressionCount}`);
    console.log(`  * Resolutions (Fixed Disagreements): ${diff.resolutionCount}`);
    console.log(`  * Persistent Disagreements:        ${diff.persistentMismatchCount}`);
    console.log(`  * Behavior Changes (Both Agreed):  ${diff.behaviorChangeCount}`);
    console.log(`  * Stable Agreements:               ${diff.stableAgreementCount}`);

    if (diff.regressions.length > 0) {
      console.log("\n🚨 REGRESSIONS (Validator Disagreements Introduced):");
      for (const reg of diff.regressions) {
        console.log(`\n  ${reg.name} [${reg.category}]`);
        console.log(`    Input: ${JSON.stringify(reg.input)}`);
        console.log(`    Old: Ajv=${reg.old?.ajv} Zod=${reg.old?.zod} (agrees: ${reg.old?.agrees})`);
        console.log(`    New: Ajv=${reg.new.ajv} Zod=${reg.new.zod} (agrees: ${reg.new.agrees})`);
        console.log(`    Diagnosis: ${reg.explanation}`);
      }
    }

    if (diff.resolutions.length > 0) {
      console.log("\n✅ RESOLUTIONS (Disagreements Fixed):");
      for (const res of diff.resolutions) {
        console.log(`  * ${res.name}: Old disagreed, now both ${res.new.ajv ? "accept" : "reject"}`);
      }
    }
  }

  return diff.hasRegressions ? 1 : 0;
}

async function executeCommand(options: CliOptions): Promise<number> {
  if (options.command === "check") return await runCheck(options);
  if (options.command === "compare") return await runCompare(options);
  if (options.command === "generate") return await runGenerate(options);
  if (options.command === "diff") return await runDiff(options);
  return 0;
}

function startWatcher(options: CliOptions, watchTargets: string[]): void {
  console.log(`\n[watch] Watching ${watchTargets.length} target(s) for changes... Press Ctrl+C to stop.`);
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let isRunning = false;

  for (const target of watchTargets) {
    try {
      watch(target, { recursive: true }, (eventType, filename) => {
        if (filename && (filename.startsWith(".") || filename.includes("node_modules"))) return;
        if (debounceTimer) clearTimeout(debounceTimer);
        debounceTimer = setTimeout(async () => {
          if (isRunning) return;
          isRunning = true;
          console.log(`\n[watch] Detected change in ${filename || target}. Re-running...`);
          try {
            await executeCommand(options);
          } catch (e) {
            console.error(`[watch] Error: ${e instanceof Error ? e.message : String(e)}`);
          } finally {
            isRunning = false;
          }
        }, 150);
      });
    } catch (e) {
      // Ignore unsupported watch targets
    }
  }
}

async function main(): Promise<void> {
  let options: CliOptions;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`Error: ${error instanceof Error ? error.message : String(error)}\\n\\n${usage}`);
    process.exitCode = 2;
    return;
  }
  if (options.help) {
    console.log(usage);
    return;
  }
  try {
    const exitCode = await executeCommand(options);
    process.exitCode = exitCode;

    if (options.watch && options.positional) {
      const targets = options.positional.map((p) => resolve(p));
      startWatcher(options, targets);
    }
  } catch (error) {
    console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 2;
  }
}

void main();
