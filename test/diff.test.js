import test from "node:test";
import assert from "node:assert/strict";
import { diffSchemas } from "../dist/index.js";

test("detects regression when schema change introduces validator divergence", () => {
    const oldSchema = {
        type: "object",
        properties: {
            email: { type: "string" }
        }
    };
    const newSchema = {
        type: "object",
        properties: {
            email: { type: "string", format: "email" }
        }
    };

    const cases = [
        { name: "valid email", input: { email: "dev@example.com" } },
        { name: "invalid email string", input: { email: "not-an-email" } }
    ];

    const diff = diffSchemas(oldSchema, newSchema, cases);
    assert.equal(diff.diffSucceeded, true);
    assert.equal(diff.hasRegressions, true);
    assert.equal(diff.regressionCount, 1);
    assert.equal(diff.regressions[0].name, "invalid email string");
    assert.equal(diff.regressions[0].category, "format-keyword");
});

test("reports clean diff when schemas have no regressions", () => {
    const oldSchema = {
        type: "object",
        properties: {
            count: { type: "integer" }
        }
    };
    const newSchema = {
        type: "object",
        properties: {
            count: { type: "integer", minimum: 0 }
        }
    };

    const cases = [
        { name: "valid count", input: { count: 5 } }
    ];

    const diff = diffSchemas(oldSchema, newSchema, cases);
    assert.equal(diff.diffSucceeded, true);
    assert.equal(diff.hasRegressions, false);
    assert.equal(diff.regressionCount, 0);
});

test("auto-generates cases when cases parameter is omitted", () => {
    const oldSchema = {
        type: "object",
        properties: {
            title: { type: "string" }
        }
    };
    const newSchema = {
        type: "object",
        properties: {
            title: { type: "string", minLength: 2 }
        }
    };

    const diff = diffSchemas(oldSchema, newSchema);
    assert.equal(diff.diffSucceeded, true);
    assert.ok(diff.totalInputs > 0);
    assert.ok(diff.structuralDiff.length > 0);
});

test("records structural changes between schemas", () => {
    const oldSchema = {
        type: "object",
        properties: {
            a: { type: "string" }
        },
        required: ["a"]
    };
    const newSchema = {
        type: "object",
        properties: {
            a: { type: "string" },
            b: { type: "integer" }
        },
        required: ["a", "b"]
    };

    const diff = diffSchemas(oldSchema, newSchema);
    assert.ok(diff.structuralDiff.some((d) => d.includes("Added properties: [b]")));
    assert.ok(diff.structuralDiff.some((d) => d.includes("Added required fields: [b]")));
});
