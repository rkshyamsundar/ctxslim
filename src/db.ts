// Everything that touches SQLite lives here.
import { DatabaseSync } from "node:sqlite";
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname } from "node:path";

export type Level = "error" | "warn" | "info";
export interface Line { no: number; level: Level; text: string }

const KEEP_RUNS = 50;
const MAX_SHOWN_CHARS = 300;

// Node on Windows may report a negative process exit as an unsigned 32-bit
// number (e.g. 4294963238 for -4058). Convert for display only; never change
// the code returned to the shell.
export function signed32(code: number): number {
  return code > 2147483647 ? code - 4294967296 : code;
}

// Normalize an error line for dedup: strip leading timestamps/tool prefixes
// (e.g. "11:13:34 am [vite] "), "Pre-transform error" / "Internal server error"
// labels, and trailing line:column numbers. Keep file paths and messages so
// different files or messages stay separate. Stored lines are unchanged.
export function normalizeError(text: string): string {
  let t = text.trim();
  t = t.replace(/^\d{1,2}:\d{2}:\d{2}\s*(am|pm)\s*\[[^\]]+\]\s*/, "");
  t = t.replace(/^(Pre-transform error|Internal server error):\s*/i, "");
  t = t.replace(/(:\d+){1,2}\s*$/, "");
  return t.trim();
}

function dbPath(): string {
  if (process.env.CTXSLIM_DB) return process.env.CTXSLIM_DB;
  const dir = join(homedir(), ".ctxslim");
  mkdirSync(dir, { recursive: true });
  // Logs can contain secrets, so keep the folder private (no effect on Windows).
  chmodSync(dir, 0o700);
  return join(dir, "ctxslim.db");
}

// A project is the nearest ancestor folder containing a .git directory,
// or the folder itself when no repo is found.
export function projectRoot(dir: string): string {
  let cur = dir;
  while (true) {
    if (existsSync(join(cur, ".git"))) return cur;
    const parent = dirname(cur);
    if (parent === cur) return dir; // no repo found anywhere above → use the start folder
    cur = parent;
  }
}

export function open(): DatabaseSync {
  const db = new DatabaseSync(dbPath());
  db.exec(`
    PRAGMA busy_timeout = 5000;   -- wait instead of failing when locked
    PRAGMA journal_mode = WAL;    -- readers don't block the writer
    PRAGMA synchronous = NORMAL;
    CREATE TABLE IF NOT EXISTS runs(
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      command TEXT NOT NULL,
      cwd TEXT NOT NULL,
      project TEXT NOT NULL DEFAULT '',
      started_at INTEGER NOT NULL DEFAULT (unixepoch()),
      exit_code INTEGER,
      finished INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS lines(
      id INTEGER PRIMARY KEY,
      run_id INTEGER NOT NULL,
      line_no INTEGER NOT NULL,
      level TEXT NOT NULL,
      text TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS lines_by_no ON lines(run_id, line_no);
    CREATE INDEX IF NOT EXISTS lines_by_level ON lines(run_id, level, line_no);
    CREATE VIRTUAL TABLE IF NOT EXISTS lines_fts
      USING fts5(text, content='lines', content_rowid='id');
    CREATE TABLE IF NOT EXISTS error_log(
      project TEXT PRIMARY KEY,
      sig TEXT NOT NULL);
  `);
  // Older databases lack the project column; add it so new runs are partitioned.
  const cols = db.prepare("PRAGMA table_info(runs)").all() as { name: string }[];
  if (!cols.some((c) => c.name === "project")) {
    db.exec("ALTER TABLE runs ADD COLUMN project TEXT NOT NULL DEFAULT ''");
  }
  return db;
}

function transaction<T>(db: DatabaseSync, work: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = work();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function startRun(db: DatabaseSync, command: string, project: string): number {
  return transaction(db, () => {
    const id = Number(db.prepare("INSERT INTO runs(command, cwd, project) VALUES (?, ?, ?)")
      .run(command, process.cwd(), project).lastInsertRowid);
    // Keep only the last 50 runs of this project; never touch another project's runs.
    const removed = db.prepare(`SELECT id FROM runs WHERE project = ?
      ORDER BY id DESC LIMIT -1 OFFSET ?`).all(project, KEEP_RUNS) as { id: number }[];
    if (removed.length) {
      const placeholders = removed.map(() => "?").join(",");
      const ids = removed.map((r) => r.id);
      db.prepare(`INSERT INTO lines_fts(lines_fts, rowid, text)
        SELECT 'delete', id, text FROM lines WHERE run_id IN (${placeholders})`).run(...ids);
      db.prepare(`DELETE FROM lines WHERE run_id IN (${placeholders})`).run(...ids);
      db.prepare(`DELETE FROM runs WHERE id IN (${placeholders})`).run(...ids);
    }
    return id;
  });
}

// One short transaction per batch: fast, and the write lock is released quickly.
export function insertLines(db: DatabaseSync, runId: number, batch: Line[]): void {
  transaction(db, () => {
    const line = db.prepare("INSERT INTO lines(run_id, line_no, level, text) VALUES (?, ?, ?, ?)");
    const fts = db.prepare("INSERT INTO lines_fts(rowid, text) VALUES (?, ?)");
    for (const l of batch) {
      const { lastInsertRowid } = line.run(runId, l.no, l.level, l.text);
      fts.run(lastInsertRowid, l.text);
    }
  });
}

export function finishRun(db: DatabaseSync, runId: number, exitCode: number | null): void {
  db.prepare("UPDATE runs SET finished = 1, exit_code = ? WHERE id = ?").run(exitCode, runId);
}

// Resolve a run strictly within one project. A run_id must belong to the project;
// never fall back to another project. project_dir overrides the MCP server's cwd.
export function resolveRun(db: DatabaseSync, requested?: number, projectDir?: string): number {
  const proj = projectDir ? projectRoot(projectDir) : projectRoot(process.cwd());
  const row = requested === undefined
    ? db.prepare("SELECT id FROM runs WHERE project = ? ORDER BY id DESC LIMIT 1").get(proj)
    : db.prepare("SELECT id FROM runs WHERE id = ? AND project = ?").get(requested, proj);
  if (!row) throw new Error("no such run; capture one with `ctxslim run -- <command>`");
  return Number(row.id);
}

function show(row: any): string {
  const text = String(row.text);
  const short = text.length > MAX_SHOWN_CHARS ? text.slice(0, MAX_SHOWN_CHARS) + "…" : text;
  return `${row.line_no}: ${short}`;
}

export function summary(db: DatabaseSync, runId: number): string {
  const run = db.prepare("SELECT command, cwd, exit_code, finished FROM runs WHERE id = ?").get(runId) as any;
  const counts = db.prepare(`SELECT COUNT(*) AS total,
      COUNT(*) FILTER (WHERE level = 'error') AS errors,
      COUNT(*) FILTER (WHERE level = 'warn') AS warnings
    FROM lines WHERE run_id = ?`).get(runId) as any;
  const status = !run.finished ? "running or interrupted"
    : run.exit_code === null ? "exit unknown (piped)" : `exit ${signed32(run.exit_code)}`;
  let out = `[ctxslim run ${runId}] ${run.command} (${status}) in ${run.cwd}\n` +
    `${counts.total} lines, ${counts.errors} error lines, ${counts.warnings} warning lines`;

  // The first errors are usually the root cause. Group by normalized text so
  // Vite lines that differ only in timestamp/label/line-number collapse into one.
  const errorRows = db.prepare(`SELECT MIN(line_no) AS line_no, text FROM lines
    WHERE run_id = ? AND level = 'error' GROUP BY text ORDER BY 1`).all(runId) as any[];
  const byNorm = new Map<string, { line_no: number; text: string }>();
  for (const row of errorRows) {
    const norm = normalizeError(row.text);
    if (!byNorm.has(norm)) byNorm.set(norm, row);
  }
  const top = [...byNorm.values()].sort((a, b) => a.line_no - b.line_no).slice(0, 5);
  if (top.length) out += `\nfirst errors:\n${top.map(show).join("\n")}`;
  const tail = db.prepare(`SELECT line_no, text FROM lines
    WHERE run_id = ? ORDER BY line_no DESC LIMIT 5`).all(runId).reverse();
  if (tail.length) out += `\nlast lines:\n${tail.map(show).join("\n")}`;
  return out;
}

export function search(db: DatabaseSync, runId: number, query: string, limit: number): string {
  // Quote every word so input like `foo.ts:12` isn't read as FTS5 syntax.
  const words = query.split(/\s+/).filter(Boolean).map((w) => `"${w.replaceAll('"', '""')}"`);
  if (!words.length) throw new Error("query is empty");
  const statement = db.prepare(`SELECT l.line_no, l.text FROM lines_fts
    JOIN lines l ON l.id = lines_fts.rowid
    WHERE lines_fts MATCH ? AND l.run_id = ?
    ORDER BY bm25(lines_fts), l.line_no LIMIT ?`);
  // Try lines with all the words first, then lines with any of them.
  for (const joiner of [" ", " OR "]) {
    const hits = statement.all(words.join(joiner), runId, limit);
    if (hits.length) return `run ${runId}:\n${hits.map(show).join("\n")}`;
  }
  return `run ${runId}: no matches`;
}

export function errorWindow(db: DatabaseSync, runId: number, line: number | undefined, radius: number): string {
  const center = line ?? (db.prepare(`SELECT line_no FROM lines
    WHERE run_id = ? AND level = 'error' ORDER BY line_no LIMIT 1`).get(runId)?.line_no as number | undefined);
  if (center === undefined) throw new Error("this run has no error lines; pass a line number");
  const rows = db.prepare(`SELECT line_no, text FROM lines
    WHERE run_id = ? AND line_no BETWEEN ? AND ? ORDER BY line_no`).all(runId, center - radius, center + radius);
  return `run ${runId}, around line ${center}:\n${rows.map(show).join("\n")}`;
}

// Path of the per-project error log: <project>/.ctx.errors.md
export function errorLogPath(project: string): string {
  return join(project, ".ctx.errors.md");
}

// Add .ctx.errors.md to .git/info/exclude so secrets never get committed.
export function ignoreErrorLog(project: string): void {
  const gitDir = join(project, ".git");
  if (!existsSync(gitDir)) return;
  const infoDir = join(gitDir, "info");
  mkdirSync(infoDir, { recursive: true });
  const exclude = join(infoDir, "exclude");
  const line = ".ctx.errors.md\n";
  try {
    const content = existsSync(exclude) ? readFileSync(exclude, "utf8") : "";
    if (!content.includes(".ctx.errors.md")) {
      appendFileSync(exclude, line);
    }
  } catch {
    // Best effort; never fail a run over an ignore-file problem.
  }
}

function errorSig(errors: { no: number; text: string }[]): string {
  return errors.map((e) => normalizeError(e.text)).join("\n");
}

// Returns true if this error signature hasn't been logged for the project yet,
// and records the signature so a repeat won't log again. If the log file was
// deleted, log again even if the database still has an old signature.
export function shouldLogError(
  conn: DatabaseSync,
  project: string,
  errors: { no: number; text: string }[],
): boolean {
  const sig = errorSig(errors);
  // The user deleted the file: log again regardless of what the database says.
  if (!existsSync(errorLogPath(project))) return true;
  const row = conn
    .prepare("SELECT sig FROM error_log WHERE project = ?")
    .get(project) as { sig: string } | undefined;
  if (!row) return true;
  return row.sig !== sig;
}

export function recordErrorLog(
  conn: DatabaseSync,
  project: string,
  errors: { no: number; text: string }[],
): void {
  const sig = errorSig(errors);
  conn.prepare(
    `INSERT INTO error_log(project, sig) VALUES (?, ?)
     ON CONFLICT(project) DO UPDATE SET sig = excluded.sig`,
  ).run(project, sig);
}

// Append an error entry for a finished run. Never throws: a write failure must
// not change the command's exit code. Creates the file on the first run only.
export function appendErrorEntry(
  project: string,
  runId: number,
  command: string,
  exitCode: number | null,
  errors: { no: number; text: string }[],
): void {
  // Skip runs with no error lines: nothing meaningful to log (covers Ctrl+C
  // with exit 130/143 but no errors, and any non-zero exit without errors).
  if (errors.length === 0) return;
  ignoreErrorLog(project);
  const conn = open();
  try {
    if (!shouldLogError(conn, project, errors)) return;

    const now = new Date()
      .toISOString()
      .replace(/T/, " ")
      .replace(/\..*/, "");
    const lines = [
      `## ${now} — run ${runId} — exit ${exitCode === null ? "?" : signed32(exitCode)}`,
      `Command: \`${command}\``,
      "",
      ...errors.slice(0, 5).map((e) => `- ${e.text} (line ${e.no})`),
      "",
      "Cause:",
      "",
      "Fix:",
      "",
      "---",
      "",
    ];
    try {
      appendFileSync(errorLogPath(project), lines.join("\n") + "\n");
      recordErrorLog(conn, project, errors);
    } catch {
      // Never let a log-write problem change the command's exit code.
    }
  } finally {
    conn.close();
  }
}

