import test from "node:test";
import assert from "node:assert/strict";
import { analyzeFormats, getFormatInfo, FORMAT_CATALOG } from "../dist/index.js";

test("analyzes formats in schema and flags high risk formats", () => {
    const schema = {
        type: "object",
        properties: {
            email: { type: "string", format: "email" },
            id: { type: "string", format: "uuid" },
            created: { type: "string", format: "date-time" },
            custom: { type: "string", format: "custom-code" }
        }
    };

    const analysis = analyzeFormats(schema, { ajvFormatsInstalled: false });
    assert.equal(analysis.totalOccurrences, 4);
    assert.deepEqual(analysis.uniqueFormats, ["email", "uuid", "date-time", "custom-code"]);
    assert.equal(analysis.hasHighRisk, true);
    assert.ok(analysis.recommendation.includes("Install 'ajv-formats'"));

    const emailOcc = analysis.occurrences.find((o) => o.format === "email");
    assert.equal(emailOcc.risk, "high");
    assert.equal(emailOcc.zodSupport, "native (.email())");

    const customOcc = analysis.occurrences.find((o) => o.format === "custom-code");
    assert.equal(customOcc.known, false);
    assert.equal(customOcc.risk, "unknown");
});

test("getFormatInfo provides fallback for unknown format", () => {
    const info = getFormatInfo("unknown-test-fmt");
    assert.equal(info.known, false);
    assert.equal(info.name, "unknown-test-fmt");
    assert.equal(info.risk, "unknown");
});

test("FORMAT_CATALOG contains primary standard formats", () => {
    const expected = ["email", "uuid", "date-time", "date", "time", "uri", "ipv4", "ipv6", "regex", "byte"];
    for (const fmt of expected) {
        assert.ok(Object.hasOwn(FORMAT_CATALOG, fmt), `Catalog should include ${fmt}`);
    }
});
