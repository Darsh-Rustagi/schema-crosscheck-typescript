import test from "node:test";
import assert from "node:assert/strict";
import { generateCases } from "../dist/index.js";

test("generates valid and invalid cases for object schema", () => {
    const schema = {
        type: "object",
        properties: {
            name: { type: "string", minLength: 3 },
            age: { type: "integer", minimum: 0 },
            email: { type: "string", format: "email" }
        },
        required: ["name"]
    };

    const cases = generateCases(schema);
    assert.ok(cases.length > 5);

    const baseline = cases.find((c) => c.name.includes("baseline"));
    assert.ok(baseline, "must have baseline input");
    assert.equal(typeof baseline.input.name, "string");
    assert.ok(baseline.input.name.length >= 3);
    assert.equal(typeof baseline.input.age, "number");

    const minimal = cases.find((c) => c.name.includes("minimal"));
    assert.ok(minimal, "must have minimal input with required fields only");
    assert.ok("name" in minimal.input);
    assert.ok(!("age" in minimal.input));

    const missingReq = cases.find((c) => c.name.includes("missing required field: name"));
    assert.ok(missingReq);
    assert.ok(!("name" in missingReq.input));

    const wrongType = cases.find((c) => c.name.includes("wrong property type for 'name'"));
    assert.ok(wrongType);
    assert.equal(typeof wrongType.input.name, "number");

    const formatViolation = cases.find((c) => c.name.includes("format violation on 'email'"));
    assert.ok(formatViolation);
    assert.equal(formatViolation.input.email, "not-an-email");
});

test("generates cases for boolean schemas", () => {
    const trueCases = generateCases(true);
    assert.ok(trueCases.length >= 2);
    assert.ok(trueCases.some((c) => c.name.includes("valid")));

    const falseCases = generateCases(false);
    assert.ok(falseCases.length >= 2);
    assert.ok(falseCases.some((c) => c.name.includes("reject")));
});

test("respects maxCases option", () => {
    const schema = {
        type: "object",
        properties: {
            a: { type: "string" },
            b: { type: "string" },
            c: { type: "string" }
        }
    };
    const cases = generateCases(schema, { maxCases: 3 });
    assert.equal(cases.length, 3);
});

test("supports includeInvalid = false", () => {
    const schema = {
        type: "object",
        properties: {
            title: { type: "string" }
        },
        required: ["title"]
    };
    const cases = generateCases(schema, { includeInvalid: false });
    assert.ok(cases.every((c) => c.name.includes("valid")));
});

test("generates additionalProperties violation case when false", () => {
    const schema = {
        type: "object",
        properties: {
            id: { type: "integer" }
        },
        additionalProperties: false
    };
    const cases = generateCases(schema);
    const extraCase = cases.find((c) => c.name.includes("additional properties disallowed"));
    assert.ok(extraCase);
    assert.ok("__disallowed_extra_field__" in extraCase.input);
});
