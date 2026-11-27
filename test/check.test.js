import test from "node:test";
import assert from "node:assert/strict";
import { checkSchema } from "../dist/check.js";

test("returns no issues for a schema without unsupported keywords", () => {
    const schema = { type: "string" };
    assert.deepEqual(checkSchema(schema), []);
});

test("detects an unsupported keyword in a nested schema", () => {
    const schema = {
        type: "object",
        properties: {
            child: {
                properties: {
                    value: { $dynamicRef: "#node" }
                }
            }
        }
    };

    const issues = checkSchema(schema, {
        unsupportedKeywords: ["$dynamicRef"],
        target: "Zod"
    });

    assert.equal(issues.length, 1);
    assert.equal(issues[0].keyword, "$dynamicRef");
    assert.equal(issues[0].path, "/properties/child/properties/value/$dynamicRef");
    assert.equal(issues[0].target, "Zod");
});

test("escapes special characters in JSON Pointer paths", () => {
    const schema = {
        properties: {
            "a/b~c": { $dynamicRef: "#node" }
        }
    };
    const issues = checkSchema(schema, { unsupportedKeywords: ["$dynamicRef"] });
    assert.equal(issues[0].path, "/properties/a~1b~0c/$dynamicRef");
});

test("accepts boolean JSON Schemas", () => {
    assert.deepEqual(checkSchema(true), []);
    assert.deepEqual(checkSchema(false), []);
});
