import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config/environment.js";

const dirs: string[] = [];
const original = process.env.GITHUB_TOKEN;

function envFile(contents: string): string {
  const dir = mkdtempSync(join(tmpdir(), "dc-env-"));
  dirs.push(dir);
  const file = join(dir, ".env");
  writeFileSync(file, contents);
  return file;
}

afterEach(() => {
  if (original === undefined) delete process.env.GITHUB_TOKEN;
  else process.env.GITHUB_TOKEN = original;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("loadConfig", () => {
  it("reads the token from an env file", () => {
    delete process.env.GITHUB_TOKEN;
    expect(loadConfig(envFile("GITHUB_TOKEN=abc123\n")).githubToken).toBe("abc123");
  });

  it("treats the .env.example placeholder as not configured", () => {
    delete process.env.GITHUB_TOKEN;
    expect(loadConfig(envFile("GITHUB_TOKEN=replace_me\n")).githubToken).toBeUndefined();
  });

  it("works when the env file does not exist", () => {
    delete process.env.GITHUB_TOKEN;
    expect(loadConfig(join(tmpdir(), "definitely-missing", ".env")).githubToken).toBeUndefined();
  });
});
