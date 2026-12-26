import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clean, classify } from "../dist/ingest.js";

const cliPath = join(process.cwd(), "dist", "cli.js");
const env = { ...process.env, CTXSLIM_DB: join(mkdtempSync(join(tmpdir(), "ctx-")), "t.db") };
const cli = (args, input, cwd) => spawnSync(process.execPath, [cliPath, ...args], { env, input, encoding: "utf8", cwd });

const mcpOne = (name, args) => {
  const call = (id, n, a) => JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name: n, arguments: a } });
  const out = cli(["mcp"], [call(1, name, args)].join("\n") + "\n");
  const replies = out.stdout.trim().split("\n").map((l) => JSON.parse(l));
  return replies[0];
};

test("strips colors and progress", () => {
  assert.equal(clean("10%\r\x1b[1;31merror\x1b[0m: boom\r"), "error: boom");
});

test("tags levels", () => {
  for (const l of ["TypeError: x is not a function", "npm ERR! code 1", "FAIL src/a.test.js",
    "error[E0425]: nope", "a.ts(1,1): error TS2322: nope",
    "'venv' is not recognized as an internal or external command,",
    "python is not recognized as an internal or external command",
    "E       assert (2 + 2) == 5"]) assert.equal(classify(l), "error", l);
  assert.equal(classify("warning: unused"), "warn");
  assert.equal(classify("Tests: 0 failed, 5 passed"), "info");
  // A normal line starting with capital E + one space must stay info.
  assert.equal(classify("E something normal"), "info");
});

test("converts forward slashes in program path to backslashes on windows", () => {
  if (process.platform !== "win32") return; // windows-only behaviour
  const forwardSlashNode = process.execPath.replaceAll("\\", "/");
  const run = cli(["run", "--", forwardSlashNode, "-e", "console.log('ok')"]);
  assert.equal(run.status, 0);
  assert.match(run.stdout, /ok/);
});

test("keeps the exit code and answers MCP calls", () => {
  const script = "for(let i=0;i<100;i++)console.log('ok '+i);console.error('Error: price mismatch');process.exit(3)";
  const run = cli(["run", "--", process.execPath, "-e", script]);
  assert.equal(run.status, 3);
  assert.match(run.stdout, /101 lines, 1 error lines/);

  const call = (id, name, args) => JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });
  const mcp = cli(["mcp"], [call(1, "search_logs", { query: "price" }), call(2, "get_error_window", { radius: 2 }),
    call(3, "get_run_summary", {})].join("\n") + "\n");
  const replies = mcp.stdout.trim().split("\n").map((l) => JSON.parse(l).result);
  assert.equal(replies.length, 3);
  for (const r of replies) assert.match(r.content[0].text, /price mismatch/);
});

test("accepts piped input", () => {
  assert.equal(cli([], "a\n\x1b[31merror: x\x1b[0m\n").stdout, "a\nerror: x\n");
});

test("cs alias runs a command and keeps its exit code", () => {
  const script = "console.log('cs works');process.exit(7)";
  const run = cli(["cs", process.execPath, "-e", script]);
  assert.equal(run.status, 7);
  assert.match(run.stdout, /cs works/);

  const run2 = cli(["cs", "--", process.execPath, "-e", "console.log('cs dash-dash ok')"]);
  assert.equal(run2.status, 0);
  assert.match(run2.stdout, /cs dash-dash ok/);
});

test("scopes runs to the git project root or the current folder", () => {
  const gitDir = join(mkdtempSync(join(tmpdir(), "ctx-git-")), "repo");
  mkdirSync(gitDir, { recursive: true });
  mkdirSync(join(gitDir, ".git"), { recursive: true });
  const plainDir = mkdtempSync(join(tmpdir(), "ctx-plain-"));

  cli(["run", "--", process.execPath, "-e", "console.log('run in git repo')"], undefined, gitDir);
  cli(["run", "--", process.execPath, "-e", "console.log('run in plain folder')"], undefined, plainDir);

  const gitSummary = mcpOne("get_run_summary", { project_dir: gitDir }).result.content[0].text;
  const plainSummary = mcpOne("get_run_summary", { project_dir: plainDir }).result.content[0].text;

  assert.match(gitSummary, /run in git repo/);
  assert.equal(gitSummary.includes("run in plain folder"), false);
  assert.match(plainSummary, /run in plain folder/);
  assert.equal(plainSummary.includes("run in git repo"), false);
});

test("never reads another project's run, even by run_id", () => {
  const gitDir = join(mkdtempSync(join(tmpdir(), "ctx-git2-")), "repo");
  mkdirSync(gitDir, { recursive: true });
  mkdirSync(join(gitDir, ".git"), { recursive: true });
  const plainDir = mkdtempSync(join(tmpdir(), "ctx-plain2-"));

  cli(["run", "--", process.execPath, "-e", "console.log('git run')"], undefined, gitDir);
  cli(["run", "--", process.execPath, "-e", "console.log('plain run')"], undefined, plainDir);
  const plainSummary = mcpOne("get_run_summary", { project_dir: plainDir }).result.content[0].text;
  const plainId = Number(plainSummary.match(/\[ctxslim run (\d+)\]/)[1]);

  const bad = mcpOne("get_run_summary", { run_id: plainId, project_dir: gitDir });
  assert.equal(bad.result.isError, true);
});

test("project_dir reads a remote project's runs from any cwd", () => {
  const gitDir = join(mkdtempSync(join(tmpdir(), "ctx-git3-")), "repo");
  mkdirSync(gitDir, { recursive: true });
  mkdirSync(join(gitDir, ".git"), { recursive: true });

  cli(["run", "--", process.execPath, "-e", "console.log('remote project run')"], undefined, gitDir);

  const found = mcpOne("get_run_summary", { project_dir: gitDir }).result.content[0].text;
  assert.match(found, /remote project run/);
});
