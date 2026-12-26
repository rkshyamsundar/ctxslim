// Reads output line by line, cleans it, tags it, and saves it.
import { spawn } from "node:child_process";
import { constants } from "node:os";
import { createInterface } from "node:readline";
import type { Readable } from "node:stream";
import { stripVTControlCharacters } from "node:util";
import * as db from "./db.js";

const BATCH = 500;
const SHORT_LOG = 40; // logs this small are printed in full

export function clean(raw: string): string {
  // Progress bars redraw with '\r'; keep only the final version.
  const last = raw.replace(/\r+$/, "").split("\r").pop() ?? "";
  return stripVTControlCharacters(last);
}

export function classify(line: string): db.Level {
  const l = line.trimStart().toLowerCase();
  if (/^(error|npm err|fatal|fail |failed|traceback|✕|✗|●)/.test(l) ||
      /error:|error\[|error ts| panicked at |\.\.\. failed$|not recognized as an internal or external command/.test(l)) return "error";
  if (/^(warn|npm warn)|warning:/.test(l)) return "warn";
  return "info";
}

async function capture(command: string, inputs: Readable[], done: Promise<number | null>): Promise<number | null> {
  const conn = db.open();
  const runId = db.startRun(conn, command);
  let batch: db.Line[] = [];
  const head: string[] = [];
  let count = 0;

  const save = () => {
    if (batch.length) db.insertLines(conn, runId, batch);
    batch = [];
  };
  const timer = setInterval(save, 1000); // make slow commands visible while running

  const readers = inputs.map((input) => new Promise<void>((resolve) => {
    let afterPanic = false; // Rust prints the panic message on the next line
    createInterface({ input, crlfDelay: Infinity })
      .on("line", (raw) => {
        const text = clean(raw);
        count++;
        if (head.length < SHORT_LOG) head.push(text);
        batch.push({ no: count, level: afterPanic ? "error" : classify(text), text });
        afterPanic = text.includes(" panicked at ");
        if (batch.length >= BATCH) save();
      })
      .on("close", resolve);
  }));

  const [code] = await Promise.all([done, ...readers]);
  clearInterval(timer);
  save();
  db.finishRun(conn, runId, code);
  // Summarizing a tiny log would only cost the agent an extra call.
  console.log(count <= SHORT_LOG ? head.join("\n") : db.summary(conn, runId));
  conn.close();
  return code;
}

export async function runPipe(): Promise<void> {
  await capture("(piped input)", [process.stdin], Promise.resolve(null));
}

// cmd.exe needs one string, with quotes around anything containing spaces or symbols.
function quoteForCmd(arg: string): string {
  return /^[\w\-.\/\\:=@]+$/.test(arg) ? arg : `"${arg.replaceAll('"', '""')}"`;
}

export async function runCommand(args: string[]): Promise<number> {
  // On Windows, convert forward slashes to backslashes in the program path
  // (first argument only). cmd.exe does not resolve relative paths with '/'.
  if (process.platform === "win32") args[0] = args[0].replaceAll("/", "\\");
  // On Windows, `npm` is a .cmd script and needs the shell.
  const child = process.platform === "win32"
    ? spawn(args.map(quoteForCmd).join(" "), { shell: true, stdio: ["inherit", "pipe", "pipe"] })
    : spawn(args[0], args.slice(1), { stdio: ["inherit", "pipe", "pipe"] });

  // Pass the command's exit code on, so CI and agents still see failures.
  const done = new Promise<number>((resolve) => {
    child.on("error", (error) => {
      console.error(`ctxslim: cannot run ${args[0]}: ${error.message}`);
      resolve(127);
    });
    child.on("close", (code, signal) => resolve(code ?? 128 + (signal ? constants.signals[signal] : 0)));
  });
  return (await capture(args.join(" "), [child.stdout!, child.stderr!], done)) ?? 1;
}
