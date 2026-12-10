import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Static guards for the rules in PRD section 8. They read the source text, so a
 * future change that breaks a rule fails the tests right away.
 */
const root = path.resolve(".");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? sourceFiles(full) : full.endsWith(".ts") ? [full] : [];
  });
}

const sources = sourceFiles(path.join(root, "src")).map((file) => ({
  file: path.relative(root, file).replaceAll("\\", "/"),
  text: readFileSync(file, "utf8"),
}));

/** Source with comments removed, so explanations that mention a rule do not trip it. */
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const offenders = (pattern: RegExp, allow: string[] = []) =>
  sources.filter((s) => !allow.includes(s.file) && pattern.test(code(s.text))).map((s) => s.file);

describe("logging", () => {
  it("never writes to stdout (it carries the MCP protocol)", () => {
    expect(offenders(/console\.(log|info|debug)\s*\(/)).toEqual([]);
    expect(offenders(/process\.stdout/)).toEqual([]);
  });

  it("only the central logger writes to stderr", () => {
    expect(offenders(/console\.(error|warn)\s*\(/, ["src/utils/errors.ts"])).toEqual([]);
  });
});

describe("no dangerous capabilities", () => {
  it("never runs other programs or evaluates code", () => {
    expect(offenders(/child_process|\bspawn\(|\bexecSync\(|\beval\s*\(|new Function\s*\(/)).toEqual([]);
  });

  it("only creates the database folder; no other file is ever written or deleted", () => {
    const fileChanges = /\b(writeFile|writeFileSync|appendFile|appendFileSync|createWriteStream|unlink|unlinkSync|rm|rmSync|rmdir|rmdirSync|rename|renameSync|copyFile|copyFileSync|truncate|truncateSync)\s*\(/;
    expect(offenders(fileChanges)).toEqual([]);
    expect(offenders(/mkdirSync/, ["src/database/connection.ts"])).toEqual([]);
  });

  it("only talks to api.github.com, and only with GET", () => {
    expect(offenders(/https?:\/\/(?!api\.github\.com|github\.com\/)/)).toEqual([]);
    expect(offenders(/method\s*:\s*["'](POST|PUT|PATCH|DELETE)/i)).toEqual([]);
  });

  it("the token is read only where configuration and redaction need it", () => {
    // githubService.ts only names the variable inside help messages; it never reads process.env.
    expect(offenders(/process\.env\.GITHUB_TOKEN|process\.env\[["']GITHUB_TOKEN/, ["src/config/environment.ts", "src/utils/errors.ts"])).toEqual([]);
    expect(offenders(/process\.env/, ["src/config/environment.ts", "src/utils/errors.ts", "src/services/projectFiles.ts"])).toEqual([]);
  });
});

describe("repository hygiene", () => {
  const read = (name: string) => readFileSync(path.join(root, name), "utf8");

  it("git ignores secrets, the database and build output", () => {
    const lines = read(".gitignore").split(/\r?\n/);
    for (const entry of [".env", ".env.*", "!.env.example", "data/", "node_modules/", "dist/"]) {
      expect(lines, entry).toContain(entry);
    }
  });

  it(".env.example holds only a placeholder, never a real token", () => {
    const example = read(".env.example");
    expect(example).toMatch(/GITHUB_TOKEN=replace_me/);
    expect(example).not.toMatch(/github_pat_|ghp_/);
  });

  it("no source file contains something shaped like a real token", () => {
    expect(offenders(/github_pat_[A-Za-z0-9_]{20,}|\bgh[pousr]_[A-Za-z0-9]{20,}/)).toEqual([]);
  });
});
