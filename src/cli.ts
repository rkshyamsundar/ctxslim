#!/usr/bin/env node
// node:sqlite may print an "experimental" warning; hide only that one.
const emit = process.emitWarning.bind(process);
process.emitWarning = ((warning: string | Error, ...rest: any[]) => {
  if (!String(warning).includes("SQLite")) emit(warning as string, ...rest);
}) as typeof process.emitWarning;

const USAGE = `usage:
  ctxslim run -- <command> [args...]   run a command and store its output
  cs <command> [args...]                same as 'ctxslim run -- <command>'
  <command> 2>&1 | ctxslim              store piped output
  ctxslim mcp                           start the MCP server (used by AI agents)`;

// Imported after the patch above, so the warning is already filtered.
const [first, ...rest] = process.argv.slice(2);
try {
  if (first === "run" || first === "cs") {
    const command = rest[0] === "--" ? rest.slice(1) : rest;
    if (command.length === 0) console.log(USAGE);
    else process.exitCode = await (await import("./ingest.js")).runCommand(command);
  } else if (first === "mcp") {
    (await import("./mcp.js")).serve();
  } else if (!first && !process.stdin.isTTY) {
    await (await import("./ingest.js")).runPipe();
  } else if (first === "--") {
    // `cs -- cmd args` — strip the leading '--' and run.
    if (rest.length === 0) console.log(USAGE);
    else process.exitCode = await (await import("./ingest.js")).runCommand(rest);
  } else if (first && !first.startsWith("-")) {
    // `ctxslim cmd args` or `cs cmd args` — implicit run.
    process.exitCode = await (await import("./ingest.js")).runCommand([first, ...rest]);
  } else {
    console.log(USAGE);
  }
} catch (error) {
  console.error(`ctxslim: ${(error as Error).message}`);
  process.exitCode = 1;
}

export {};
