import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  unlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clean, classify } from "../dist/ingest.js";
import { appendErrorEntry, normalizeError, signed32 } from "../dist/db.js";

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

test("creates .ctx.errors.md only on failing runs and skips successes", () => {
  const project = mkdtempSync(join(tmpdir(), "ctx-err1-"));
  mkdirSync(join(project, ".git"), { recursive: true });
  const run = (script) =>
    cli(["run", "--", process.execPath, "-e", script], undefined, project);

  run("console.log('ok')");
  assert.equal(existsSync(join(project, ".ctx.errors.md")), false);

  run("console.error('Error: first');process.exit(1)");
  assert.equal(existsSync(join(project, ".ctx.errors.md")), true);
  let content = readFileSync(join(project, ".ctx.errors.md"), "utf8");
  assert.equal((content.match(/## /g) || []).length, 1);
  assert.match(content, /run \d+ — exit 1/);
  assert.match(content, /Error: first \(line 1\)/);
  assert.match(content, /Cause:\n\nFix:/);

  run("console.log('ok again')"); // successful run is skipped
  content = readFileSync(join(project, ".ctx.errors.md"), "utf8");
  assert.equal((content.match(/## /g) || []).length, 1);
});

test("does not log duplicate errors", () => {
  const project = mkdtempSync(join(tmpdir(), "ctx-err2-"));
  const run = (script) =>
    cli(["run", "--", process.execPath, "-e", script], undefined, project);

  run("console.error('Error: dup');process.exit(1)");
  run("console.error('Error: dup');process.exit(1)");
  let content = readFileSync(join(project, ".ctx.errors.md"), "utf8");
  assert.equal((content.match(/## /g) || []).length, 1);

  run("console.error('Error: other');process.exit(1)");
  content = readFileSync(join(project, ".ctx.errors.md"), "utf8");
  assert.equal((content.match(/## /g) || []).length, 2);
});

test("ignores .ctx.errors.md via .git/info/exclude in repos", () => {
  const project = mkdtempSync(join(tmpdir(), "ctx-err3-"));
  mkdirSync(join(project, ".git"), { recursive: true });
  cli(
    ["run", "--", process.execPath, "-e", "console.error('Error: ignore me');process.exit(1)"],
    undefined,
    project,
  );
  const exclude = readFileSync(join(project, ".git", "info", "exclude"), "utf8");
  assert.match(exclude, /\.ctx\.errors\.md/);
});

test("logs errors from an interrupted run (exit unknown)", () => {
  const project = mkdtempSync(join(tmpdir(), "ctx-err-int-"));
  appendErrorEntry(project, 9, "node dev.js", null, [
    { no: 3, text: "Error: dev server crashed" },
  ]);
  const content = readFileSync(join(project, ".ctx.errors.md"), "utf8");
  assert.match(content, /run 9 — exit \?/);
  assert.match(content, /Command: `node dev.js`/);
  assert.match(content, /Error: dev server crashed \(line 3\)/);
  assert.match(content, /Cause:\n\nFix:/);
});

test("handles Ctrl+C by logging captured errors before exiting", () => {
  if (process.platform === "win32") return; // Windows doesn't deliver SIGINT to node children
  const project = mkdtempSync(join(tmpdir(), "ctx-err-sig-"));
  const script = "console.error('Error: interrupted');setInterval(() => {}, 1000)";
  const child = spawn(
    process.execPath,
    [cliPath, "run", "--", process.execPath, "-e", script],
    { cwd: project, env, stdio: ["ignore", "pipe", "pipe"] },
  );
  const exited = new Promise((r) => child.once("exit", r));
  setTimeout(() => child.kill("SIGINT"), 250);
  return exited.then(() => {
    const content = readFileSync(join(project, ".ctx.errors.md"), "utf8");
    assert.match(content, /Error: interrupted/);
    assert.match(content, /exit 130/);
  });
});

test("converts large unsigned exit codes to signed 32-bit for display", () => {
  assert.equal(signed32(0), 0);
  assert.equal(signed32(1), 1);
  assert.equal(signed32(2147483647), 2147483647);
  assert.equal(signed32(2147483648), -2147483648);
  assert.equal(signed32(4294963238), -4058);
  assert.equal(signed32(4294967295), -1);
});

test("displays signed exit code in .ctx.errors.md", () => {
  const project = mkdtempSync(join(tmpdir(), "ctx-signed-"));
  appendErrorEntry(project, 1, "node broken.js", 4294963238, [
    { no: 1, text: "Error: price mismatch" },
  ]);
  const content = readFileSync(join(project, ".ctx.errors.md"), "utf8");
  assert.match(content, /exit -4058/);
  assert.equal(content.includes("exit 4294963238"), false);
});

test("normalizeError strips vite timestamps, labels, and line numbers", () => {
  const vite = "11:13:34 am [vite] Pre-transform error: /src/App.vue:1:5";
  assert.equal(normalizeError(vite), "/src/App.vue");
  const vite2 = "11:13:35 am [vite] Internal server error: /src/main.ts:10:3";
  assert.equal(normalizeError(vite2), "/src/main.ts");
  // Same underlying error, different timestamp/label → same normalized form.
  assert.equal(
    normalizeError("11:13:34 am [vite] Pre-transform error: /src/App.vue:1:5"),
    normalizeError("11:13:35 am [vite] Internal server error: /src/App.vue:1:5"),
  );
  // Different files or messages stay separate.
  assert.notEqual(normalizeError("error: /src/A.vue:1:5"), normalizeError("error: /src/B.vue:1:5"));
  assert.notEqual(normalizeError("Error: price mismatch"), normalizeError("Error: timeout"));
  // Plain errors are unchanged.
  assert.equal(normalizeError("Error: price mismatch"), "Error: price mismatch");
});

test("dedupes the same vite error within one run despite different timestamps", () => {
  const project = mkdtempSync(join(tmpdir(), "ctx-vite1-"));
  const lines = [
    "11:13:34 am [vite] Pre-transform error: /src/App.vue:1:5",
    "11:13:34 am [vite] Pre-transform error: /src/App.vue:1:5",
    "11:13:35 am [vite] Pre-transform error: /src/App.vue:1:5",
  ];
  const cli = (input) =>
    spawnSync(process.execPath, [cliPath, "run", "--", process.execPath, "-e", input], {
      env, cwd: project, encoding: "utf8",
    });
  // Pipe lines so they're treated as program output.
  cli(`console.error(\`${lines.join("\\n")}\`);process.exit(1)`);
  const content = readFileSync(join(project, ".ctx.errors.md"), "utf8");
  assert.equal((content.match(/## /g) || []).length, 1);
  assert.match(content, /\/src\/App\.vue:1:5 \(line 1\)/);
});

test("does not add a duplicate .ctx.errors.md entry for a repeat vite run", () => {
  const project = mkdtempSync(join(tmpdir(), "ctx-vite2-"));
  const run = (ts) =>
    cli(["run", "--", process.execPath, "-e", `console.error("${ts} [vite] Pre-transform error: /src/App.vue:1:5");process.exit(1)`], undefined, project);

  run("11:13:34 am");
  run("11:13:35 am"); // same error, different timestamp
  const content = readFileSync(join(project, ".ctx.errors.md"), "utf8");
  assert.equal((content.match(/## /g) || []).length, 1);
});

test("a genuinely different vite error adds a new entry", () => {
  const project = mkdtempSync(join(tmpdir(), "ctx-vite3-"));
  const run = (file) =>
    cli(
      ["run", "--", process.execPath, "-e", `console.error("11:13:34 am [vite] Pre-transform error: /src/${file}.vue:1:5");process.exit(1)`],
      undefined,
      project,
    );

  run("App");
  run("Main");
  const content = readFileSync(join(project, ".ctx.errors.md"), "utf8");
  assert.equal((content.match(/## /g) || []).length, 2);
});

test("Ctrl+C with no error lines must not create .ctx.errors.md", () => {
  const project = mkdtempSync(join(tmpdir(), "ctx-noc1-"));
  // Exit 130 (SIGINT) but no error output.
  cli(["run", "--", process.execPath, "-e", "process.exit(130)"], undefined, project);
  assert.equal(existsSync(join(project, ".ctx.errors.md")), false);

  // Exit 1 but no error lines — still nothing to log.
  cli(["run", "--", process.execPath, "-e", "process.exit(1)"], undefined, project);
  assert.equal(existsSync(join(project, ".ctx.errors.md")), false);
});

test("deleting .ctx.errors.md lets the same errors be logged again", () => {
  const project = mkdtempSync(join(tmpdir(), "ctx-noc2-"));
  const run = () =>
    cli(
      ["run", "--", process.execPath, "-e", "console.error('Error: price mismatch');process.exit(1)"],
      undefined,
      project,
    );

  run();
  const first = readFileSync(join(project, ".ctx.errors.md"), "utf8");
  assert.equal((first.match(/## /g) || []).length, 1);

  // Same run again without deleting — no duplicate.
  run();
  const second = readFileSync(join(project, ".ctx.errors.md"), "utf8");
  assert.equal((second.match(/## /g) || []).length, 1);

  // Delete the file — the same error should be logged again in the new file.
  unlinkSync(join(project, ".ctx.errors.md"));
  run();
  const third = readFileSync(join(project, ".ctx.errors.md"), "utf8");
  // The database signature alone must not block re-logging after deletion.
  assert.equal((third.match(/## /g) || []).length, 1);
  assert.match(third, /Error: price mismatch/);
});
