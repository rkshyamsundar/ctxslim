# CtxSlim

Keeps noisy build and test logs out of your AI agent's context window. The full log goes
into a local SQLite database (FTS5, WAL mode); the agent gets a short summary and fetches
only the lines it needs. Nothing leaves your machine.

## Problem it solves

Running tests or builds under an agent dumps hundreds of lines into the context window,
most of which are noise. CtxSlim captures the complete output into a local database and
reports back only a compact summary plus the specific lines the agent asks for, so the
agent stays focused on the actual failure.

## Install

You need Node.js 22.16 or newer (tested on 22.24). No C compiler is needed.

    npm install
    npm test
    npm install -g .

## Use

    ctxslim run -- npm test       # best: captures stderr and keeps the exit code
    ctxslim run -- node build.js
    cs npm test                   # `cs` is a short alias for `ctxslim run --`
    cs -- node build.js           # `--` is optional with `cs`
    npm test 2>&1 | ctxslim         # also works, but the exit code is lost

Logs of 40 lines or fewer are printed in full. Longer logs are stored and summarized;
when stdout is a terminal the lines print live as they run, otherwise only the summary
prints. Captured lines are saved as they arrive, so they stay searchable while a
command is still running and after Ctrl+C.

## Connect an agent

On Windows, if an agent can't start `ctxslim`, replace `ctxslim mcp` with
`node C:\full\path\to\ctxslim\dist\cli.js mcp`.

**Claude Code** (setup untested)

    claude mcp add --scope user ctxslim -- ctxslim mcp

**Codex** (setup untested)

    codex mcp add ctxslim -- ctxslim mcp

**OpenCode** (tried on Windows) in `opencode.json`:

    {
      "$schema": "https://opencode.ai/config.json",
      "mcp": {
        "ctxslim": { "type": "local", "command": ["ctxslim", "mcp"], "enabled": true }
      }
    }

Then tell the agent to use it. Add this to `CLAUDE.md` (Claude Code) or `AGENTS.md`
(Codex, OpenCode):

    Run builds and tests as `ctxslim run -- <command>` (or the short `cs <command>`).
    To inspect a failure, use the ctxslim tools (get_run_summary, search_logs,
    get_error_window) instead of rerunning. After fixing an error, fill in its
    Cause and Fix in `.ctx.errors.md` at the project root so the next run doesn't
    repeat the investigation.

## Tools

| Tool | What it returns |
|---|---|
| `get_run_summary` | status, counts, first 5 errors, last 5 lines |
| `search_logs` | ranked keyword matches |
| `get_error_window` | lines around a line number, or around the first error |

## Per-project isolation

Runs are stored in the single global database but partitioned by project. A project is the
nearest ancestor folder containing a `.git` directory, or the current folder when no repo is
found. The last 50 runs per project are kept; older runs of that project are removed. Runs
from one project are never visible to another.

The MCP tools only ever read runs from the current project — even when a `run_id` is given,
a run belonging to a different project is never returned. Use the optional `project_dir`
argument on any tool to read a different project's runs when the MCP server started in another
folder.

## .ctx.errors.md

Each project root gets a `.ctx.errors.md` error log after failing runs (never on success,
never duplicated for the same errors). It is append-only and ignored via
`.git/info/exclude` in Git repos so secrets aren't committed. Fill in the empty `Cause:`
and `Fix:` fields after you resolve an error.

## Limitations

- Error tagging is a simple keyword heuristic and will miss some formats.
- Logs can contain secrets, and they are stored as plain text.
- Only the command's stdout/stderr is captured; browser console errors are not captured.
- With `run`, stdout and stderr are read separately, so their relative order can shift slightly.
- Data is in `~/.ctxslim/ctxslim.db` (override with `CTXSLIM_DB`). The last 50 runs per
  project are kept.
- If an agent's sandbox blocks writing to your home folder, allow that folder, or set
  `CTXSLIM_DB` to a path inside the project for both the shell and the MCP server.
- Windows runs commands through `cmd.exe`.

## Measurements

Bytes from one passing run (not tokens): the CtxSlim summary is 537 bytes versus
14,931 bytes for `pytest -v` (96.4% smaller) and 934 bytes for `pytest -q` (42.5% smaller).

## Plan
- [ ] Week 1: install, run `npm test`, read `cli.ts` and `ingest.ts`; save 5 real noisy logs
- [ ] Week 2: connect one agent, then the other two; read `db.ts` and `mcp.ts`
- [ ] Week 3: measure bytes with and without CtxSlim on the same tasks
- [ ] Week 4: stack-trace deduplication, pytest/Jest failure summaries, terminal GIF
