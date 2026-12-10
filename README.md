<div align="center">

# 🧭 Dev Companion

### A personal MCP server that gives Claude Code memory and context about your development work

![Node](https://img.shields.io/badge/Node.js-22.13%2B-339933?logo=node.js&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white)
![MCP](https://img.shields.io/badge/MCP-STDIO-7C3AED)
![SQLite](https://img.shields.io/badge/SQLite-node%3Asqlite-003B57?logo=sqlite&logoColor=white)
![Tools](https://img.shields.io/badge/tools-26-F59E0B)
![Tests](https://img.shields.io/badge/tests-263%20passing-22C55E)
![GitHub](https://img.shields.io/badge/GitHub%20access-read--only-0EA5E9)
![Local first](https://img.shields.io/badge/runs-100%25%20local-EF4444)

</div>

---

## ✨ What is it?

Dev Companion connects **Claude Code** to the things that make up your work, and keeps everything on **your own machine**.

| | | |
|---|---|---|
| 🐙 **GitHub** | Browse your repositories, READMEs and recent commits | *read-only* |
| 📁 **Local projects** | Register folders; Claude can search and read them safely | *sensitive files blocked* |
| 📝 **Notes and ideas** | Save decisions, lessons and future ideas in SQLite | *searchable, taggable* |
| 📄 **Resume evidence** | Record real achievements; get suggestions grounded in facts | *never invents metrics* |

It serves one user over STDIO. There is no network listener, and the only outside call is to `api.github.com` with your read-only token.

---

## 🏗️ How it works

```mermaid
flowchart LR
    A[Claude Code] <-->|"MCP over STDIO"| B[Dev Companion]
    B --> C[tools<br/>validate and format]
    C --> D[services<br/>the logic]
    D --> E[(SQLite<br/>notes, ideas, evidence)]
    D --> F[Registered folders<br/>safe file access]
    D --> G[GitHub API<br/>read-only]
```

Each layer has one job: **tools** validate input and format output, **services** hold the logic, and the **database** layer keeps the data. Tools never contain business logic.

---

## 🚀 Quick start

> **You need:** Node.js **22.13+** and Claude Code. Optional: a GitHub token for the GitHub tools.

**1️⃣ Get the code and build it**
```bash
git clone https://github.com/gautamSH20/dev-companion.git
cd dev-companion
npm install
npm run build
```

**2️⃣ Create your settings file**
```bash
cp .env.example .env        # Windows: copy .env.example .env
```
Open `.env` and replace `replace_me` with your token (see [the token](#-the-github-token-optional)). Skip this step if you do not want the GitHub tools.

**3️⃣ Check everything works** *(optional but recommended)*
```bash
npm test
```

**4️⃣ Register it with Claude Code** *(once)*. Use the full path to the built file. **No secret goes in this command.**
```bash
claude mcp add --scope user dev-companion -- node /full/path/to/dev-companion/dist/index.js
```
On Windows use a path like `C:\full\path\to\dev-companion\dist\index.js`.

**5️⃣ Restart Claude Code** and run `claude mcp list`. You should see `dev-companion` connected. Then try:

> 💬 *use dev-companion to ping*

> 💡 **Tip:** start requests with **"use dev-companion ..."** so Claude picks these tools instead of running a shell command.

### 🔑 The GitHub token (optional)

GitHub tools say *"GitHub is not configured"* until a token is present. Everything else works without one.

1. GitHub → **Settings → Developer settings → Fine-grained personal access tokens → Generate new token**
2. **Repository access:** all repositories, or only the ones you want visible
3. **Permissions, read-only only:** `Metadata: Read` and `Contents: Read`. Nothing else.
4. Put it in `.env` as `GITHUB_TOKEN=...` and restart Claude Code

🔒 The token lives only in `.env`. It is never part of the registration command, logs or tool results.

---

## 🧰 The 26 tools

| | Area | Tools |
|---|---|---|
| 💓 | **Health** | `ping` · `get_server_time` |
| 🐙 | **GitHub** *(read-only)* | `list_repositories` · `get_repository_details` · `get_repository_readme` · `get_recent_commits` |
| 📁 | **Local projects** | `register_project` · `list_local_projects` · `get_project_overview` · `search_project_files` · `read_project_file` |
| 📝 | **Notes** | `save_development_note` · `search_development_notes` · `get_development_note` · `list_development_notes` · `list_note_tags` · `update_development_note` |
| 💡 | **Ideas** | `save_project_idea` · `search_project_ideas` · `list_project_ideas` · `update_project_idea` |
| 📄 | **Resume evidence** | `save_resume_evidence` · `get_resume_evidence` · `search_resume_evidence` · `update_resume_evidence` · `propose_resume_update` |

### 💬 Example conversation

1. *"use dev-companion to register `C:\code\my-app` as a project"*
2. *"use dev-companion to search my-app for 'auth'"*
3. *"save a development note: we chose JWT because ..., linked to my-app, tagged auth"*
4. *"save resume evidence: I built the auth flow for my-app, skills typescript, details: replaced a manual login"*
5. *"use dev-companion propose_resume_update for a backend bullet, and cite the evidence ids"*

➕ Adding a new project needs **no code change**: register its folder with `register_project`. New GitHub repositories appear automatically.

---

## ⚙️ Configuration

| Setting | Where | Default | Meaning |
|---|---|---|---|
| `GITHUB_TOKEN` | `.env` | none | Read-only GitHub token. `replace_me` counts as not set |
| `DEVCOMPANION_DB_PATH` | `.env` or environment | `data/devcompanion.db` | Database file. A relative path is relative to the project folder |

The database is **created automatically** on first start and **upgraded automatically** (versioned migrations) when you update the server. Back it up by copying the file while the server is stopped. It is git-ignored.

---

## 🛡️ Safety model

| ✅ Guarantee | How |
|---|---|
| **Read-only** toward GitHub and your project files | Only GET requests; no tool edits a project file or a resume |
| **Only registered folders** are reachable | Paths are resolved and checked: `..`, absolute paths, drive letters, symlinks and junctions that leave a project are refused |
| **Sensitive files are blocked** | `.env*`, keys and certificates (`.pem`, `.key`, `.p12` ...), `id_*`, `credentials*`, `secrets*`, `.npmrc`, `.netrc`, `.git`, `node_modules`, database files, `.log` files. They cannot be read, searched or listed |
| **Risky folders cannot be registered** | Drive roots, your home folder, system folders, `.ssh`, `.aws`, ... |
| **No delete tools** | Update tools only replace fields and are honestly marked `destructiveHint: true` |
| **Secrets stay out** | Token only in `.env`; logs go to stderr with secrets redacted; tests prove the token never appears in tool results |
| **Resume guardrails** | `propose_resume_update` returns your recorded facts with rules: use only these facts, invent no metrics, cite ids, ask for approval |

<details>
<summary>⚠️ <b>Honest limits you should know about</b></summary>

- Blocking is **by file name**. A secret inside an innocently named file (for example a password in `config.json`) is not detected. Do not register folders you would not want Claude to read.
- Anything a tool returns is sent to the AI model. Treat registered folders and saved notes as shared with it.
- Tool descriptions and annotations are guidance for the model, **not enforcement**. Enforcement is in the code.
- The token is plain text in `.env`. Use a read-only token and protect the file.

</details>

---

## 🧪 Development

```bash
npm run build      # compile TypeScript to dist/
npm test           # run the test suite (Vitest)
npm run dev        # run from source with tsx
npm run inspect    # open the MCP Inspector against the built server
```

Tests use an in-memory database, temporary folders and fake GitHub responses: **no network, and your real data is never touched.** They include a full end-to-end run (with a real child-process server over STDIO and a restart) and static security-rule checks that fail if code is added that logs to stdout, spawns programs, writes files or calls anything but GitHub.

<details>
<summary>📂 <b>Project layout</b></summary>

```
src/
  index.ts            starts the server on STDIO
  server.ts           builds the server and registers every tool
  config/             .env and settings
  database/           connection, migrations, safe query helpers
  services/           the logic (GitHub, files, projects, notes, ideas, evidence)
  tools/              thin MCP layer: validate, call a service, format the text
  utils/              errors, redaction, logging, tags, validation
tests/                unit, integration, MCP, end-to-end and security-rule tests
docs/adr/             recorded design decisions
```

**Rules:** tools never hold business logic · never use `console.log` (stdout is the protocol; use `log()` from `src/utils/errors.ts`) · never edit a shipped migration, add a new one.

</details>

<details>
<summary>➕ <b>Adding your own tool</b></summary>

1. Add a method to the service (interface and implementation).
2. Add a formatter if the output needs wording.
3. Register it in the matching `src/tools/*Tools.ts` with `server.registerTool`.
4. Test the service and the tool, then `npm run build` and `npm test`.

</details>

---

## 🩺 Troubleshooting

| Symptom | Fix |
|---|---|
| `claude mcp list` shows failed | Run `node dist/index.js` in a terminal (errors go to stderr). Rebuild with `npm run build`. Check the path you registered |
| New or changed tools do not appear | `npm run build`, then restart Claude Code |
| *"GitHub is not configured"* | Put a real token in `.env` and restart Claude Code |
| *"GitHub rejected the token"* | The token is wrong or expired: create a new one |
| A rate-limit message | Wait until the time it states |
| Claude answers with a shell command instead of the tool | Say *"use dev-companion ..."* |
| *Access denied* reading a file | It is blocked by name (see the safety model) or outside the registered folder |
| *"database is at schema version N, newer than..."* | The database came from a newer version. Update the server |
| `node:sqlite` not found | Use Node 22.13 or newer |

---

## 🚫 Out of scope for V1

Writing to GitHub · editing project files or resumes · deleting data · multiple users · remote or cloud hosting · a web interface.

<div align="center">

**Built to learn MCP properly: small, safe, tested and local.** 🧭

</div>
