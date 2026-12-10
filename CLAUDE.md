# Dev Companion — project instructions

Personal STDIO MCP server (Node + TypeScript). Connects an assistant to GitHub, registered local projects, development notes, ideas and resume evidence.

## Rules
- Read the PRD and the agreed plan (`ADR 0001`) before implementing anything.
- Follow the phased plan (Phases 1–6). Do not skip phases without user approval.
- Explain the design before writing significant code.
- Prefer simple, maintainable code. No unnecessary dependencies.
- Never expose secrets (tokens, `.env`) in code, logs, tool results or commits.
- Add tests for everything implemented.
- Do not silently change architectural decisions; record changes as ADRs in `docs/adr/`.
- Update docs as the project evolves.
- Keep the maintainer's personal learning guide (`mcp-learning.md`, kept next to the repository folder, not inside it) up to date each phase. It lives OUTSIDE this repo on purpose.

## Hard technical rules
- Never `console.log` — stdout is the MCP protocol. Log with `log()` from `src/utils/errors.ts` (stderr).
- Layers: `tools/` (MCP + validation) -> `services/` (logic) -> `database/`. Tools never contain business logic.
- V1 is read-only toward GitHub and project files; no delete tools.

## Commands
`npm run build` · `npm test` · `npm run dev` · `npm run inspect`
