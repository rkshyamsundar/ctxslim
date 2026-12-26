# CtxSlim

Keeps noisy build and test logs out of your AI agent's context window. The full output
goes into a local SQLite database (FTS5, WAL mode). The agent gets a short summary and
fetches only the lines it needs.

CtxSlim stores logs locally and sends nothing itself. Lines your agent reads may be
sent to its AI provider.

## Install

You need Node.js 22.16 or newer and Git. No C compiler is needed.
Choose one of these two ways.

### Option 1: Do it yourself

```bash
git clone https://github.com/rkshyamsundar/ctxslim.git
cd ctxslim
npm install
npm test
npm install -g .
```

Then follow [Connect an agent](#connect-an-agent).

### Option 2: Let your coding agent do it

Paste this into your coding agent:

```text
Install CtxSlim from https://github.com/rkshyamsundar/ctxslim.git.
1. Check that Git and Node.js 22.16 or newer are installed. If not, tell me and stop.
2. Clone the repo into a folder I choose, and keep it there.
3. Read package.json and README.md, then run npm install and npm test.
4. If the tests pass, ask me before running npm install -g .
5. Check for a conflicting `cs` command before installing.
6. Ask me before editing any agent config, then connect the MCP server using
   the README.
7. Add the usage instruction to AGENTS.md or CLAUDE.md in the project I name.
8. Tell me to restart the agent, and list anything you could not test.
Do not change CtxSlim's source code.
```

## Use

```bash
cs npm test                        # short form
cs npm run dev                     # long-running commands work too
ctxslim run -- node build.js       # full form
npm test 2>&1 | ctxslim            # piping works, but the exit code is lost
```

In a terminal, lines print live as the command runs. When an agent captures the output,
long logs are replaced by a summary. Logs of 40 lines or fewer are printed in full.
Captured lines stay searchable while a command runs and after Ctrl+C.

## Connect an agent

**OpenCode** (tried on Windows), in `opencode.json`:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "ctxslim": { "type": "local", "command": ["ctxslim", "mcp"], "enabled": true }
  }
}
```

**Claude Code** (setup untested):

```bash
claude mcp add --scope user ctxslim -- ctxslim mcp
```

**Codex** (setup untested):

```bash
codex mcp add ctxslim -- ctxslim mcp
```

On Windows, if an agent can't start `ctxslim`, use
`node C:\full\path\to\ctxslim\dist\cli.js mcp` as the command instead.

Then add this to `AGENTS.md` or `CLAUDE.md` in your project:

```text
Run builds and tests with `cs <command>`. To inspect a failure, use the ctxslim
tools (get_run_summary, search_logs, get_error_window) instead of rerunning.
After fixing an error, fill in its Cause and Fix in `.ctx.errors.md`.
```

## Tools

| Tool | What it returns |
|---|---|
| `get_run_summary` | status, counts, first errors, last lines |
| `search_logs` | ranked keyword matches |
| `get_error_window` | lines around a line number, or around the first error |

## Projects

All runs are stored in one database, `~/.ctxslim/ctxslim.db` (override with
`CTXSLIM_DB`). A project is the Git repository root, or the current folder if there
is no repository. The last 50 runs per project are kept.

The tools read only the current project by default. The optional `project_dir`
argument explicitly selects another one.

## Error log

A failing run adds an entry to `.ctx.errors.md` at the project root, with the command,
exit code, errors, and empty `Cause:` and `Fix:` fields. Repeated errors are not added
again while their entry is in the file. In Git repositories, the file is ignored
through `.git/info/exclude`.

## Measurement

One passing run of 148 tests, measured in bytes (not tokens):

| Output | Bytes | CtxSlim summary (537 bytes) |
|---|---|---|
| `pytest -v` | 14,931 | 96.4% smaller |
| `pytest -q` | 934 | 42.5% smaller |

## Limitations

- Error tagging uses keywords and will miss some formats.
- Logs can contain secrets and are stored as plain text.
- Browser console errors are not captured.
- stdout and stderr are read separately, so their order can shift slightly.
- If an agent's sandbox blocks writing to your home folder, allow that folder, or set
  `CTXSLIM_DB` to the same path for both the shell and the MCP server.
