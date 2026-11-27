import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { compareSchema, classifyMismatch } from "../dist/index.js";

test("reports agreement for valid and invalid inputs", () => {
    const result = compareSchema({ type: "integer" }, [1, "bad"]);
    assert.equal(result.conversionSucceeded, true);
    assert.equal(result.totalInputs, 2);
    assert.equal(result.agreements, 2);
    assert.equal(result.mismatchCount, 0);
});

test("reports the verified nested dynamicRef disagreement and limitation", async () => {
    const root = new URL("../schemas/", import.meta.url);
    const schema = JSON.parse(await readFile(new URL("dynamic-ref.schema.json", root), "utf8"));
    const cases = JSON.parse(await readFile(new URL("dynamic-ref.cases.json", root), "utf8"));
    const result = compareSchema(schema, cases);
    assert.equal(result.conversionSucceeded, true);
    assert.equal(result.mismatchCount, 1);
    assert.equal(result.mismatches[0].ajv.accepts, false);
    assert.equal(result.mismatches[0].zod.accepts, true);
    assert.equal(result.mismatches[0].classification, "unsupported-feature");
    assert.equal(result.mismatches[0].category, "unsupported-feature");
    assert.ok(result.mismatches[0].explanation.includes("unsupported schema features"));
    assert.ok(result.unsupportedFeatures.some(({ keyword }) => keyword === "$dynamicRef"));
    assert.equal(result.mismatches[0].name, "nested value has wrong type");
    assert.equal(result.mismatches[0].ajv.errors[0].keyword, "type");
});

test("classifies format-keyword divergence when semantic format is invalid", () => {
    const schema = {
        type: "object",
        properties: {
            email: { type: "string", format: "email" }
        }
    };
    const cases = [{ name: "bad email", input: { email: "not-an-email" } }];
    const result = compareSchema(schema, cases);
    assert.equal(result.conversionSucceeded, true);
    assert.equal(result.mismatchCount, 1);
    assert.equal(result.mismatches[0].category, "format-keyword");
    assert.ok(result.mismatches[0].explanation.includes("email"));
    assert.ok(result.formatNotices);
    assert.deepEqual(result.formatNotices.formatsFound, ["email"]);
});

test("classifyMismatch accurately diagnoses different discrepancy types", () => {
    const addPropDiag = classifyMismatch({
        schema: { type: "object", properties: { a: { type: "string" } } },
        input: { a: "ok", extra: "extra" },
        ajv: { accepts: true, errors: [] },
        zod: { accepts: false, errors: [] }
    });
    assert.equal(addPropDiag.category, "additional-properties");
    assert.ok(addPropDiag.explanation.includes("extra"));

    const optDiag = classifyMismatch({
        schema: { type: "object", required: ["name"], properties: { name: { type: "string" } } },
        input: {},
        ajv: { accepts: false, errors: [{ keyword: "required" }] },
        zod: { accepts: true, errors: [] }
    });
    assert.equal(optDiag.category, "optional-vs-nullable");

    const coerceDiag = classifyMismatch({
        schema: { type: "object", properties: { num: { type: "number" } } },
        input: "123",
        ajv: { accepts: false, errors: [{ keyword: "type", params: { type: "number" } }] },
        zod: { accepts: true, errors: [] }
    });
    assert.equal(coerceDiag.category, "coercion");
});

test("returns an explicit Ajv compilation failure", () => {
    const result = compareSchema({ $ref: "#/$defs/missing", $defs: {} }, [1]);
    assert.equal(result.conversionSucceeded, false);
    assert.equal(result.conversionError.stage, "ajv-compilation");
});

test("returns an explicit Zod conversion failure", () => {
    const result = compareSchema({
        $schema: "https://json-schema.org/draft/2019-09/schema",
        type: "object", dependentRequired: { account: ["email"] }
    }, [{ account: true }]);
    assert.equal(result.conversionSucceeded, false);
    assert.equal(result.conversionError.stage, "zod-conversion");
});

test("validates inputs and supports boolean schemas", () => {
    assert.throws(() => compareSchema(true, []), /non-empty array/);
    assert.throws(() => compareSchema(null, [1]), /Schema must be/);
    assert.throws(() => compareSchema(true, "bad"), /non-empty array/);
    assert.equal(compareSchema(true, [1]).agreements, 1);
    assert.equal(compareSchema(false, [1]).agreements, 1);
});
