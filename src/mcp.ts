// A minimal MCP server: one JSON-RPC message per line on stdin/stdout.
// Never print anything else to stdout here, or the agent can't parse it.
import { createInterface } from "node:readline";
import * as db from "./db.js";

const VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const runId = { type: "integer", description: "Run number. Default: latest run in this folder." };
const projectDir = { type: "string", description: "Project folder to search in. Defaults to the MCP server's current folder." };

const TOOLS = [
  {
    name: "get_run_summary",
    description: "Summary of a command run captured by ctxslim: status, counts, first errors, last lines. Call this first.",
    inputSchema: { type: "object", properties: { run_id: runId, project_dir: projectDir } },
  },
  {
    name: "search_logs",
    description: "Ranked keyword search in a captured log. Returns line numbers and text.",
    inputSchema: {
      type: "object", required: ["query"],
      properties: { query: { type: "string" }, run_id: runId, project_dir: projectDir,
        limit: { type: "integer", description: "Default 10, max 50." } },
    },
  },
  {
    name: "get_error_window",
    description: "Lines around a given line of a captured log, or around the first error if no line is given.",
    inputSchema: {
      type: "object",
      properties: { line: { type: "integer" }, run_id: runId, project_dir: projectDir,
        radius: { type: "integer", description: "Lines on each side. Default 10, max 50." } },
    },
  },
];

const int = (value: unknown) => (Number.isInteger(value) ? (value as number) : undefined);
const clamp = (n: number, min: number, max: number) => Math.min(Math.max(n, min), max);

function callTool(name: string, args: any = {}): string {
  const conn = db.open();
  try {
    const run = db.resolveRun(conn, int(args.run_id), args.project_dir);
    if (name === "get_run_summary") return db.summary(conn, run);
    if (name === "search_logs") {
      if (typeof args.query !== "string") throw new Error("missing `query`");
      return db.search(conn, run, args.query, clamp(int(args.limit) ?? 10, 1, 50));
    }
    if (name === "get_error_window") {
      return db.errorWindow(conn, run, int(args.line), clamp(int(args.radius) ?? 10, 0, 50));
    }
    throw new Error(`unknown tool: ${name}`);
  } finally {
    conn.close();
  }
}

// Build the reply for one message. Notifications (no id) get none.
function handle(msg: any): object | undefined {
  if (msg?.id === undefined || typeof msg.method !== "string") return;
  const reply = (result: object) => ({ jsonrpc: "2.0", id: msg.id, result });
  switch (msg.method) {
    case "initialize": {
      const asked = msg.params?.protocolVersion;
      return reply({
        protocolVersion: VERSIONS.includes(asked) ? asked : VERSIONS[0],
        capabilities: { tools: {} },
        serverInfo: { name: "ctxslim", version: "0.1.0" },
      });
    }
    case "ping": return reply({});
    case "tools/list": return reply({ tools: TOOLS });
    case "tools/call": {
      try {
        const text = callTool(msg.params?.name, msg.params?.arguments);
        return reply({ content: [{ type: "text", text }], isError: false });
      } catch (error) {
        return reply({ content: [{ type: "text", text: (error as Error).message }], isError: true });
      }
    }
    default:
      return { jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "method not found" } };
  }
}

export function serve(): void {
  createInterface({ input: process.stdin }).on("line", (line) => {
    if (!line.trim()) return;
    let reply: object | undefined;
    try {
      reply = handle(JSON.parse(line));
    } catch {
      reply = { jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } };
    }
    if (reply) process.stdout.write(JSON.stringify(reply) + "\n");
  });
}
