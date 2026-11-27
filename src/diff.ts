import { JsonSchema } from "./check.js";
import { compareSchema, CompareOptions, CompareReport, InputCase } from "./compare.js";
import { generateCases } from "./generate.js";

export interface DiffValidatorState {
  agrees: boolean;
  ajv: boolean;
  zod: boolean;
}

export interface DiffItem {
  name: string;
  input: unknown;
  old: DiffValidatorState | null;
  new: DiffValidatorState;
  category?: string | undefined;
  explanation?: string | undefined;
  change?: string | undefined;
}

export interface DiffResult {
  diffSucceeded: boolean;
  hasRegressions: boolean;
  totalInputs: number;
  regressionCount: number;
  resolutionCount: number;
  persistentMismatchCount: number;
  behaviorChangeCount: number;
  stableAgreementCount: number;
  regressions: DiffItem[];
  resolutions: DiffItem[];
  persistentMismatches: DiffItem[];
  behaviorChanges: DiffItem[];
  structuralDiff: string[];
  oldSummary?: { agreements: number; mismatches: number } | undefined;
  newSummary?: { agreements: number; mismatches: number } | undefined;
  error?: { stage: "ajv-compilation" | "zod-conversion"; message: string } | undefined;
  oldReport?: CompareReport | undefined;
  newReport?: CompareReport | undefined;
}

function getStructuralDifferences(oldSchema: JsonSchema, newSchema: JsonSchema): string[] {
  const diffs: string[] = [];
  if (typeof oldSchema !== "object" || oldSchema === null || typeof newSchema !== "object" || newSchema === null) {
    if (oldSchema !== newSchema) {
      diffs.push(`Schema definition changed: ${JSON.stringify(oldSchema)} -> ${JSON.stringify(newSchema)}`);
    }
    return diffs;
  }

  const oldObj = oldSchema as Record<string, unknown>;
  const newObj = newSchema as Record<string, unknown>;

  // Compare types
  if (oldObj.type !== newObj.type) {
    diffs.push(`Type changed: '${String(oldObj.type)}' -> '${String(newObj.type)}'`);
  }

  // Compare properties
  const oldProps = Object.keys((oldObj.properties || {}) as Record<string, unknown>);
  const newProps = Object.keys((newObj.properties || {}) as Record<string, unknown>);
  const addedProps = newProps.filter((p) => !oldProps.includes(p));
  const removedProps = oldProps.filter((p) => !newProps.includes(p));
  const oldPropsMap = (oldObj.properties || {}) as Record<string, unknown>;
  const newPropsMap = (newObj.properties || {}) as Record<string, unknown>;
  const modifiedProps = oldProps.filter((p) =>
    newProps.includes(p) && JSON.stringify(oldPropsMap[p]) !== JSON.stringify(newPropsMap[p])
  );
  if (addedProps.length > 0) diffs.push(`Added properties: [${addedProps.join(", ")}]`);
  if (removedProps.length > 0) diffs.push(`Removed properties: [${removedProps.join(", ")}]`);
  if (modifiedProps.length > 0) diffs.push(`Modified properties: [${modifiedProps.join(", ")}]`);

  // Compare required
  const oldReq = Array.isArray(oldObj.required) ? (oldObj.required as string[]) : [];
  const newReq = Array.isArray(newObj.required) ? (newObj.required as string[]) : [];
  const addedReq = newReq.filter((r) => !oldReq.includes(r));
  const removedReq = oldReq.filter((r) => !newReq.includes(r));
  if (addedReq.length > 0) diffs.push(`Added required fields: [${addedReq.join(", ")}]`);
  if (removedReq.length > 0) diffs.push(`Removed required fields: [${removedReq.join(", ")}]`);

  // Compare formats
  if (oldObj.format !== newObj.format) {
    diffs.push(`Format changed: '${String(oldObj.format || "none")}' -> '${String(newObj.format || "none")}'`);
  }

  return diffs;
}

export function diffSchemas(
  oldSchema: JsonSchema,
  newSchema: JsonSchema,
  cases: InputCase[] | null = null,
  options: CompareOptions = {}
): DiffResult {
  let testCases: InputCase[] = cases ?? [];
  if (!Array.isArray(testCases) || testCases.length === 0) {
    const oldCases = generateCases(oldSchema, { maxCases: 15 });
    const newCases = generateCases(newSchema, { maxCases: 15 });
    const seen = new Set<string>();
    testCases = [];
    for (const item of [...newCases, ...oldCases]) {
      const key = JSON.stringify(item.input);
      if (!seen.has(key)) {
        seen.add(key);
        testCases.push(item);
      }
    }
  }

  const oldReport = compareSchema(oldSchema, testCases, options);
  const newReport = compareSchema(newSchema, testCases, options);

  if (!oldReport.conversionSucceeded || !newReport.conversionSucceeded) {
    return {
      diffSucceeded: false,
      hasRegressions: false,
      totalInputs: testCases.length,
      regressionCount: 0,
      resolutionCount: 0,
      persistentMismatchCount: 0,
      behaviorChangeCount: 0,
      stableAgreementCount: 0,
      regressions: [],
      resolutions: [],
      persistentMismatches: [],
      behaviorChanges: [],
      structuralDiff: [],
      error: oldReport.conversionError ?? newReport.conversionError,
      oldReport,
      newReport
    };
  }

  const regressions: DiffItem[] = [];
  const resolutions: DiffItem[] = [];
  const persistentMismatches: DiffItem[] = [];
  const behaviorChanges: DiffItem[] = [];
  const stableAgreements: DiffItem[] = [];

  const oldResultsMap = new Map(oldReport.results.map((r) => [r.index, r]));

  for (const newResult of newReport.results) {
    const oldResult = oldResultsMap.get(newResult.index);
    const inputDesc: DiffItem = {
      name: newResult.name,
      input: newResult.input,
      old: oldResult
        ? { agrees: oldResult.agrees, ajv: oldResult.ajv.accepts, zod: oldResult.zod.accepts }
        : null,
      new: { agrees: newResult.agrees, ajv: newResult.ajv.accepts, zod: newResult.zod.accepts }
    };

    if (oldResult) {
      if (oldResult.agrees && !newResult.agrees) {
        // REGRESSION
        const mismatchInfo = newReport.mismatches.find((m) => m.index === newResult.index);
        regressions.push({
          ...inputDesc,
          category: mismatchInfo?.category || "observed-mismatch",
          explanation: mismatchInfo?.explanation || "Validators diverged in the new schema version."
        });
      } else if (!oldResult.agrees && newResult.agrees) {
        // RESOLUTION
        resolutions.push(inputDesc);
      } else if (!oldResult.agrees && !newResult.agrees) {
        // PERSISTENT MISMATCH
        persistentMismatches.push(inputDesc);
      } else {
        // Both agree
        if (oldResult.ajv.accepts !== newResult.ajv.accepts) {
          behaviorChanges.push({
            ...inputDesc,
            change: newResult.ajv.accepts ? "loosened (now accepted)" : "tightened (now rejected)"
          });
        } else {
          stableAgreements.push(inputDesc);
        }
      }
    } else {
      if (!newResult.agrees) {
        regressions.push({
          ...inputDesc,
          category: "new-mismatch",
          explanation: "Validator disagreement on new test input."
        });
      } else {
        stableAgreements.push(inputDesc);
      }
    }
  }

  const structuralDiff = getStructuralDifferences(oldSchema, newSchema);

  return {
    diffSucceeded: true,
    hasRegressions: regressions.length > 0,
    totalInputs: testCases.length,
    regressionCount: regressions.length,
    resolutionCount: resolutions.length,
    persistentMismatchCount: persistentMismatches.length,
    behaviorChangeCount: behaviorChanges.length,
    stableAgreementCount: stableAgreements.length,
    regressions,
    resolutions,
    persistentMismatches,
    behaviorChanges,
    structuralDiff,
    oldSummary: {
      agreements: oldReport.agreements,
      mismatches: oldReport.mismatchCount
    },
    newSummary: {
      agreements: newReport.agreements,
      mismatches: newReport.mismatchCount
    }
  };
}
