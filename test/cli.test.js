import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const cli = join(root, "dist/cli.js");
function run(args) { return spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: "utf8" }); }

test("shows help and validates command arguments", () => {
    const help = run(["--help"]);
    assert.equal(help.status, 0);
    assert.match(help.stdout, /schema-crosscheck-typescript compare/);
    assert.equal(run(["unknown"]).status, 2);
    assert.equal(run(["check", "schemas"]).status, 2);
    assert.equal(run(["compare"]).status, 2);
});

test("compare CLI prints readable output and valid JSON with correct exit code", () => {
    const args = ["compare", "schemas/user.schema.json", "schemas/user.cases.json"];
    const text = run(args);
    assert.equal(text.status, 0, text.stderr);
    assert.match(text.stdout, /2 inputs: 2 agreements, 0 mismatches/);
    const json = run([...args, "--format", "json"]);
    assert.equal(json.status, 0, json.stderr);
    assert.equal(JSON.parse(json.stdout).agreements, 2);
});

test("compare CLI supports auto-discovering cases file for single schema", () => {
    const args = ["compare", "schemas/user.schema.json"];
    const text = run(args);
    assert.equal(text.status, 0, text.stderr);
    assert.match(text.stdout, /2 agreements/);
});

test("compare CLI batch mode scans directory and pairs schemas with cases", () => {
    const args = ["compare", "schemas"];
    const text = run(args);
    assert.equal(text.status, 1);
    assert.match(text.stdout, /Batch summary:/);
    assert.match(text.stdout, /user\.schema\.json/);
    assert.match(text.stdout, /dynamic-ref\.schema\.json/);

    const json = run(["compare", "schemas", "--format", "json"]);
    assert.equal(json.status, 1);
    const parsed = JSON.parse(json.stdout);
    assert.equal(parsed.batch, true);
    assert.equal(parsed.schemasScanned, 2);
    assert.equal(parsed.totalMismatches, 1);
});

test("compare and check output junit XML format", () => {
    const checkJunit = run(["check", "schemas", "--target", "Zod", "--unsupported", "$dynamicRef", "--format", "junit"]);
    assert.equal(checkJunit.status, 1);
    assert.match(checkJunit.stdout, /<testsuites name="schema-crosscheck-check"/);
    assert.match(checkJunit.stdout, /<failure message=/);

    const compJunit = run(["compare", "schemas/user.schema.json", "schemas/user.cases.json", "--format", "junit"]);
    assert.equal(compJunit.status, 0);
    assert.match(compJunit.stdout, /<testsuites name="schema-crosscheck-compare"/);
    assert.match(compJunit.stdout, /<testcase classname=.* name="valid user"/);
});

test("compare and check output github actions workflow annotations", () => {
    const checkGh = run(["check", "schemas", "--target", "Zod", "--unsupported", "$dynamicRef", "--format", "github"]);
    assert.equal(checkGh.status, 1);
    assert.match(checkGh.stdout, /::warning file=.*title=Unsupported Keyword \$dynamicRef::/);

    const compGh = run(["compare", "schemas/dynamic-ref.schema.json", "schemas/dynamic-ref.cases.json", "--format", "github"]);
    assert.equal(compGh.status, 1);
    assert.match(compGh.stdout, /::error file=.*title=Validation Mismatch/);
});

test("check CLI returns warning exit code and machine-readable output", () => {
    const args = ["check", "schemas", "--target", "Zod", "--unsupported", "$dynamicRef"];
    const text = run(args);
    assert.equal(text.status, 1);
    assert.match(text.stdout, /Potential issues: 2/);
    const json = run([...args, "--format", "json"]);
    assert.equal(json.status, 1);
    assert.equal(JSON.parse(json.stdout).issues.length, 2);
    assert.equal(json.stderr, "");
});

test("strict flag fails batch compare if a schema has no cases file", async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "schema-crosscheck-ts-strict-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    await writeFile(join(dir, "item.schema.json"), JSON.stringify({ type: "string" }));
    const result = run(["compare", dir, "--strict"]);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /Missing cases file/);
});
