#!/usr/bin/env node
import { readFile, readdir, stat } from "node:fs/promises";
import { basename, dirname, extname, join, relative, resolve } from "node:path";
import { checkSchema, type JsonSchema, type SchemaIssue } from "./check.js";
import { compareSchema, type CompareReport, type MismatchResult } from "./compare.js";

const usage = `schema-crosscheck-typescript — scan and compare JSON Schema validation

Usage:
  schema-crosscheck-typescript check <file-or-directory> --target <name> --unsupported <keywords> [options]
  schema-crosscheck-typescript compare <schema.json|directory> [cases.json] [options]

Options:
  --target <name>                 Target validator name (check)
  --unsupported <keywords>        Comma-separated keyword names (check)
  --format <text|json|junit|github> Output format (default: text)
  --strict                        In batch compare, error if a schema lacks a cases file
  --help, -h                      Show this help

Exit codes: 0 success/no findings, 1 warnings or mismatches, 2 execution error.
`;

export type CliFormat = "text" | "json" | "junit" | "github";

export interface CliOptions {
  help: boolean;
  command?: "check" | "compare";
  positional?: string[];
  format?: CliFormat;
  target?: string;
  unsupportedKeywords?: string[];
  strict?: boolean;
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
  if (command !== "check" && command !== "compare") throw new Error(`Unknown command: ${command}`);
  const positional: string[] = [];
  const options = {
    format: "text" as CliFormat,
    target: "",
    unsupportedKeywords: [] as string[],
    strict: false
  };

  for (let i = 1; i < args.length; i++) {
    const arg = args[i]!;
    if (["--format", "--target", "--unsupported"].includes(arg)) {
      const value = args[++i];
      if (!value || value.startsWith("--")) throw new Error(`Missing value for ${arg}`);
      if (arg === "--format") {
        if (!["text", "json", "junit", "github"].includes(value)) {
          throw new Error('Format must be "text", "json", "junit", or "github".');
        }
        options.format = value as CliFormat;
      }
      if (arg === "--target") options.target = value;
      if (arg === "--unsupported") {
        options.unsupportedKeywords.push(...value.split(",").map((v) => v.trim()).filter(Boolean));
      }
    } else if (arg === "--strict") {
      options.strict = true;
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      positional.push(arg);
    }
  }

  if (command === "check") {
    if (positional.length !== 1) throw new Error("check requires exactly one file or directory.");
    if (!options.target.trim()) throw new Error("check requires --target <name>.");
    if (!options.unsupportedKeywords.length) throw new Error("check requires --unsupported <keywords>.");
  } else {
    if (positional.length < 1 || positional.length > 2) {
      throw new Error("compare requires a schema file (or directory) and an optional cases file.");
    }
  }
  return { help: false, command, positional, ...options };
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
  casesPath: string;
}

interface PairsScanResult {
  pairs: ComparePair[];
  unpaired: string[];
}

async function findComparePairs(targetPath: string, explicitCasesPath?: string): Promise<PairsScanResult> {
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
        } catch {
          // not found
        }
      }
    }
    if (!casesPath) {
      throw new Error(`No cases file provided or automatically found for ${targetPath}`);
    }
    return { pairs: [{ schemaPath: targetPath, casesPath }], unpaired: [] };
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
        pairs.push({ schemaPath: full, casesPath: candidate });
        continue;
      }
    } catch {}
    unpaired.push(full);
  }
  return { pairs, unpaired };
}

function formatJunitCheck(
  filesScanned: number,
  issues: Array<SchemaIssue & { file: string }>,
  errors: Array<{ file: string; message: string }>
): string {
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

function formatGithubCheck(
  filesScanned: number,
  issues: Array<SchemaIssue & { file: string }>,
  errors: Array<{ file: string; message: string }>
): string {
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
      errors.push({
        file: relative(process.cwd(), file),
        message: error instanceof Error ? error.message : String(error)
      });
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

interface CompareReportItem {
  schemaPath: string;
  casesPath: string;
  schemaRel: string;
  casesRel: string;
  report: CompareReport;
}

function formatJunitCompare(items: CompareReportItem[]): string {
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
          const mismatch = (report.mismatches.find((m) => m.index === res.index) || res) as MismatchResult;
          xml += `      <failure message="Validation mismatch: Ajv=${res.ajv.accepts} vs Zod=${res.zod.accepts} [${escapeXml(mismatch.category || mismatch.classification)}]" type="${escapeXml(mismatch.category || mismatch.classification)}">\n`;
          xml += `Category: ${escapeXml(mismatch.category || mismatch.classification)}\n`;
          xml += `Explanation: ${escapeXml(mismatch.explanation || "")}\n`;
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

function formatGithubCompare(items: CompareReportItem[]): string {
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
        lines.push(`::error file=${schemaRel},title=Validation Mismatch [${mismatch.category || mismatch.classification}]::${mismatch.name} (input ${mismatch.index}): Ajv=${mismatch.ajv.accepts ? "accept" : "reject"} vs Zod=${mismatch.zod.accepts ? "accept" : "reject"}. ${mismatch.explanation || ""}`);
      }
    }
  }
  lines.push(`Compared ${items.length} schema(s) across ${totalInputs} input(s): ${totalMismatches} mismatch(es).`);
  return lines.join("\n");
}

async function runCompare(options: CliOptions): Promise<number> {
  const targetPath = resolve(options.positional![0]!);
  const explicitCasesPath = options.positional![1] ? resolve(options.positional![1]!) : undefined;

  let pairsResult: PairsScanResult;
  try {
    pairsResult = await findComparePairs(targetPath, explicitCasesPath);
  } catch (error) {
    console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
    return 2;
  }

  const { pairs, unpaired } = pairsResult;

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

  const items: CompareReportItem[] = [];
  let hasExecutionError = false;
  let hasMismatches = false;

  for (const pair of pairs) {
    const schemaRel = relative(process.cwd(), pair.schemaPath);
    const casesRel = relative(process.cwd(), pair.casesPath);
    let schema: unknown;
    let cases: unknown;
    try {
      schema = await readJson(pair.schemaPath);
      cases = await readJson(pair.casesPath);
    } catch (error) {
      console.error(`Error reading ${pair.schemaPath} or ${pair.casesPath}: ${error instanceof Error ? error.message : String(error)}`);
      hasExecutionError = true;
      continue;
    }

    if (!Array.isArray(cases) || cases.length === 0) {
      console.error(`Error: Cases file ${casesRel} must contain a non-empty JSON array.`);
      hasExecutionError = true;
      continue;
    }

    const report = compareSchema(schema as JsonSchema, cases);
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
    if (!isBatch && items.length === 1 && items[0]) {
      console.log(JSON.stringify(items[0].report, null, 2));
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

async function main(): Promise<void> {
  let options: CliOptions;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`Error: ${error instanceof Error ? error.message : String(error)}\n\n${usage}`);
    process.exitCode = 2;
    return;
  }
  if (options.help) {
    console.log(usage);
    return;
  }
  try {
    process.exitCode = options.command === "check" ? await runCheck(options) : await runCompare(options);
  } catch (error) {
    console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 2;
  }
}

void main();
