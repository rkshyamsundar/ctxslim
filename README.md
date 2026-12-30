
<div align="center">

# CtxSlim

**Keeps noisy build and test logs out of your AI agent's context window.**

![Node.js 22.16+](https://img.shields.io/badge/Node.js-22.16%2B-339933?style=for-the-badge&logo=nodedotjs&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?style=for-the-badge&logo=typescript&logoColor=white)
![SQLite FTS5](https://img.shields.io/badge/SQLite-FTS5_%2F_WAL-003B57?style=for-the-badge&logo=sqlite&logoColor=white)
![MCP Server](https://img.shields.io/badge/MCP-Compatible-000000?style=for-the-badge)
![MIT License](https://img.shields.io/badge/License-MIT-green?style=for-the-badge)

*Full output goes into a local SQLite database (`FTS5`, `WAL` mode). Your agent gets a short summary and fetches only the lines it needs.*

</div>

> **Privacy note:** CtxSlim stores logs locally and sends nothing itself. Lines your agent explicitly reads may be sent to its AI provider.

---

## 📊 Measurement

One passing run of **148 tests**, measured in bytes (not tokens):

| Output | Raw Size | CtxSlim Summary (537 bytes) |
| :--- | :---: | :---: |
| `pytest -v` | 14,931 bytes | **96.4% smaller** |
| `pytest -q` | 934 bytes | **42.5% smaller** |

---

## 🚀 Install

Requires **Node.js `22.16+`** and **Git**. No C compiler is needed. Choose either option below:

### Option 1: Manual Install

```bash
git clone https://github.com/rkshyamsundar/ctxslim.git
cd ctxslim
npm install
npm test
npm install -g .

```

Then follow **Connect an Agent** below.

### Option 2: Let Your Coding Agent Do It

Paste this prompt into your coding agent:

```text
Install CtxSlim from [https://github.com/rkshyamsundar/ctxslim.git](https://github.com/rkshyamsundar/ctxslim.git).
1. Check that Git and Node.js 22.16 or newer are installed. If not, tell me and stop.
2. Clone the repo into a folder I choose, and keep it there.
3. Read package.json and README.md, then run npm install and npm test.
4. If the tests pass, ask me before running npm install -g .
5. Check for a conflicting `cs` command before installing.
6. Ask me before editing any agent config, then connect the MCP server using the README.
7. Add the usage instruction to AGENTS.md or CLAUDE.md in the project I name.
8. Tell me to restart the agent, and list anything you could not test.
Do not change CtxSlim's source code.

```

---

## 💻 Usage

```bash
cs npm test                  # short form
cs npm run dev               # long-running commands work too
ctxslim run -- node build.js # full form
npm test 2>&1 | ctxslim      # piping works, but the exit code is lost

```

* In an interactive terminal, lines print **live** as the command runs.
* When an agent captures the output, long logs are replaced by a **short summary** (logs of **40 lines or fewer** are printed in full).
* Captured lines remain searchable while a command is running and after **`Ctrl+C`**.

---

## 🔌 Connect an Agent

### OpenCode *(tested on Windows)*

Add this to `opencode.json`:

```json
{
  "$schema": "[https://opencode.ai/config.json](https://opencode.ai/config.json)",
  "mcp": {
    "ctxslim": {
      "type": "local",
      "command": ["ctxslim", "mcp"],
      "enabled": true
    }
  }
}

```

### Claude Code *(setup untested)*

```bash
claude mcp add --scope user ctxslim -- ctxslim mcp

```

### Codex *(setup untested)*

```bash
codex mcp add ctxslim -- ctxslim mcp

```

> **Windows tip:** If an agent can't start `ctxslim`, use `node C:\full\path\to\ctxslim\dist\cli.js mcp` as the command instead.

### Add Usage Instructions to Your Project

Paste this into `AGENTS.md` or `CLAUDE.md` in your project:

```text
Run builds and tests with `cs <command>`. To inspect a failure, use the ctxslim
tools (get_run_summary, search_logs, get_error_window) instead of rerunning.
After fixing an error, fill in its Cause and Fix in `.ctx.errors.md`.

```

---

## 🧰 MCP Tools

| Tool | What It Returns |
| --- | --- |
| `get_run_summary` | Status, counts, first errors, and last lines |
| `search_logs` | Ranked keyword matches across captured logs |
| `get_error_window` | Context lines around a line number, or around the first error |

---

## 🗂️ Projects & Storage

* All runs are stored in a single local SQLite database: **`~/.ctxslim/ctxslim.db`** (override with the **`CTXSLIM_DB`** environment variable).
* A project is scoped to the **Git repository root**, or the current folder if no repository exists.
* The last **50 runs per project** are kept automatically.
* Tools read only the current project by default; pass the optional **`project_dir`** argument to explicitly query another one.

---

## 📝 Error Log (`.ctx.errors.md`)

A failing run automatically appends an entry to **`.ctx.errors.md`** at the project root containing the command, exit code, errors, and empty **`Cause:`** and **`Fix:`** fields.

* Repeated errors are not duplicated while their entry remains in the file.
* In Git repositories, `.ctx.errors.md` is automatically ignored via **`.git/info/exclude`**.

---

## ⚠️ Limitations

* Error tagging relies on keywords and may miss some log formats.
* Logs can contain secrets and are stored as plain text locally.
* Browser console errors are not captured.
* `stdout` and `stderr` are read separately, so their ordering can shift slightly.
* If an agent's sandbox blocks writing to your home directory, either allow that folder or set `CTXSLIM_DB` to the same path for both the shell and the MCP server.

---

## 📄 License

Released under the MIT License.

---

<div align="center">
<sub>Built by <a href="https://github.com/rkshyamsundar">Shyam Sundar Kumar Raju (RK Shyam)</a></sub>
</div>
