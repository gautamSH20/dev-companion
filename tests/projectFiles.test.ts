import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  MAX_READ_BYTES,
  MAX_SEARCH_HITS,
  findDocs,
  isBlockedName,
  isBlockedPath,
  isInside,
  listTree,
  openRegisteredRoot,
  readTextFile,
  resolveInsideRoot,
  resolveRegistrableRoot,
  searchFiles,
} from "../src/services/projectFiles.js";
import { UserFacingError } from "../src/utils/errors.js";
import { cleanupTemp, linkDir, makeTempDir, tryLinkFile, writeFiles } from "./helpers.js";

let root: string; // the project
let outside: string; // a sibling folder that must stay unreachable

beforeEach(() => {
  const base = makeTempDir();
  root = path.join(base, "project");
  outside = path.join(base, "outside");
  writeFiles(root, {
    "README.md": "# Demo project\nHello world",
    "src/index.ts": "export const answer = 42;\n// TODO: refactor",
    "src/deep/util.ts": "export const helper = 'Needle';",
    "docs/guide.md": "# Guide",
    ".env": "TOKEN=super-secret",
    ".env.local": "TOKEN=also-secret",
    "config/credentials.json": '{"password":"hunter2"}',
    "keys/server.pem": "-----BEGIN PRIVATE KEY-----",
    "id_rsa": "private key",
    "secrets/db.txt": "secret stuff",
    "node_modules/pkg/index.js": "needle in node_modules",
    ".git/config": "[core] needle",
    "dist/bundle.js": "needle in dist",
    "image.bin": Buffer.from([0x89, 0x50, 0x00, 0x47, 0x00]),
    "data/app.sqlite": "SQLite format 3 needle in a text-looking database",
    "logs/server.log": "Authorization: Bearer leaked-token needle-in-log",
  });
  writeFiles(outside, { "private.txt": "OUTSIDE SECRET needle" });
});

afterEach(cleanupTemp);

const denies = (fn: () => unknown, pattern?: RegExp) => {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(UserFacingError);
    if (pattern) expect((err as Error).message).toMatch(pattern);
    return;
  }
  throw new Error("Expected the call to be denied, but it succeeded");
};

describe("blocklist", () => {
  it.each([
    ".env", ".env.local", ".ENV", ".envrc", "id_rsa", "id_rsa.pub", "id_ed25519", "credentials.json",
    "Credentials.yaml", "secrets.yml", "server.pem", "my.KEY", "cert.pfx", "store.jks", ".npmrc", ".netrc",
    ".git", "node_modules", ".ssh", ".aws",
    "debug.log", "npm-debug.LOG", "devcompanion.db", "data.sqlite", "x.sqlite3", "devcompanion.db-wal", "devcompanion.db-shm", "Notes.DB",
  ])("blocks %s", (name) => expect(isBlockedName(name)).toBe(true));

  it.each(["README.md", "index.ts", "package.json", "environment.ts", "keyboard.ts", "monkey.txt", "src"])(
    "allows %s",
    (name) => expect(isBlockedName(name)).toBe(false),
  );

  it("blocks a path when any segment is sensitive", () => {
    expect(isBlockedPath("config/secrets/db.txt")).toBe(true);
    expect(isBlockedPath("a\\.git\\config")).toBe(true);
    expect(isBlockedPath("src/index.ts")).toBe(false);
  });
});

describe("isInside", () => {
  it("accepts the root and descendants, rejects siblings and parents", () => {
    expect(isInside(root, root)).toBe(true);
    expect(isInside(root, path.join(root, "src", "a.ts"))).toBe(true);
    expect(isInside(root, outside)).toBe(false);
    expect(isInside(root, path.dirname(root))).toBe(false);
    expect(isInside(root, root + "-evil")).toBe(false); // prefix trick
  });
});

describe("resolveInsideRoot: path traversal", () => {
  it.each(["../outside/private.txt", "..\\outside\\private.txt", "src/../../outside/private.txt", "..", "../"])(
    "denies traversal via %s",
    (rel) => denies(() => resolveInsideRoot(root, rel), /outside the project/),
  );

  it("denies absolute paths, including ones that point at the project itself", () => {
    denies(() => resolveInsideRoot(root, path.join(outside, "private.txt")), /Absolute paths/);
    denies(() => resolveInsideRoot(root, path.join(root, "README.md")), /Absolute paths/);
    denies(() => resolveInsideRoot(root, "/etc/passwd"), /Absolute paths/);
    denies(() => resolveInsideRoot(root, "\\\\server\\share\\x"), /Absolute paths/);
  });

  it("denies drive letters, NTFS streams and NUL bytes", () => {
    denies(() => resolveInsideRoot(root, "C:\\Windows\\win.ini"), /Absolute paths/);
    denies(() => resolveInsideRoot(root, "C:win.ini"), /':'/); // drive-relative: not "absolute" but still refused
    denies(() => resolveInsideRoot(root, "README.md:hidden"), /':'/);
    denies(() => resolveInsideRoot(root, "README.md\0.txt"), /Invalid path/);
  });

  it("reports missing files without leaking absolute paths", () => {
    denies(() => resolveInsideRoot(root, "nope.txt"), /Not found: nope\.txt/);
    try {
      resolveInsideRoot(root, "nope.txt");
    } catch (e) {
      expect((e as Error).message).not.toContain(root);
    }
  });

  it("allows normal nested paths with either separator", () => {
    expect(resolveInsideRoot(root, "src/index.ts")).toBe(path.join(root, "src", "index.ts"));
    expect(resolveInsideRoot(root, "src\\deep\\util.ts")).toBe(path.join(root, "src", "deep", "util.ts"));
    expect(resolveInsideRoot(root, "src/../README.md")).toBe(path.join(root, "README.md"));
  });
});

describe("resolveInsideRoot: symlinks and junctions", () => {
  it("denies a directory link that points outside the project", () => {
    linkDir(outside, path.join(root, "escape"));
    denies(() => resolveInsideRoot(root, "escape/private.txt"), /resolves outside/);
    denies(() => readTextFile(root, "escape/private.txt"), /resolves outside/);
  });

  it("denies a file symlink that points outside (skipped if the OS forbids symlinks)", (ctx) => {
    if (!tryLinkFile(path.join(outside, "private.txt"), path.join(root, "link.txt"))) ctx.skip();
    denies(() => readTextFile(root, "link.txt"), /resolves outside/);
  });

  it("denies a link inside the project that points at a blocked file", (ctx) => {
    if (!tryLinkFile(path.join(root, ".env"), path.join(root, "innocent.txt"))) ctx.skip();
    denies(() => readTextFile(root, "innocent.txt"), /blocked/);
  });

  it("allows a directory link that stays inside the project", () => {
    linkDir(path.join(root, "src"), path.join(root, "alias"));
    expect(readTextFile(root, "alias/index.ts").text).toContain("answer");
  });
});

describe("readTextFile", () => {
  it("reads a normal text file with a posix-style relative path", () => {
    const f = readTextFile(root, "src\\index.ts");
    expect(f.path).toBe("src/index.ts");
    expect(f.text).toContain("export const answer");
  });

  it.each([".env", ".env.local", "config/credentials.json", "keys/server.pem", "id_rsa", "secrets/db.txt", ".git/config"])(
    "refuses sensitive file %s",
    (rel) => denies(() => readTextFile(root, rel), /blocked/),
  );

  it("refuses sensitive files regardless of letter case", () => {
    denies(() => readTextFile(root, ".ENV"), /blocked/);
    denies(() => readTextFile(root, "CONFIG/Credentials.JSON"), /blocked/);
  });

  it("refuses database files even when they look like text, and never lists or searches them", () => {
    denies(() => readTextFile(root, "data/app.sqlite"), /blocked/);
    expect(searchFiles(root, "text-looking database").hits).toEqual([]);
    expect(listTree(root, { maxDepth: 3, maxEntries: 100 }).lines.join("\n")).not.toContain("app.sqlite");
  });

  it("refuses log files, which often contain tokens, and never lists or searches them", () => {
    denies(() => readTextFile(root, "logs/server.log"), /blocked/);
    expect(searchFiles(root, "needle-in-log").hits).toEqual([]);
    expect(searchFiles(root, "leaked-token").hits).toEqual([]);
    expect(listTree(root, { maxDepth: 3, maxEntries: 100 }).lines.join("\n")).not.toContain("server.log");
  });

  it("refuses binary files", () => denies(() => readTextFile(root, "image.bin"), /binary/));

  it("refuses files over the size limit", () => {
    writeFiles(root, { "big.txt": "x".repeat(MAX_READ_BYTES + 1) });
    denies(() => readTextFile(root, "big.txt"), /too large/);
  });

  it("accepts a file exactly at the size limit", () => {
    writeFiles(root, { "limit.txt": "x".repeat(MAX_READ_BYTES) });
    expect(readTextFile(root, "limit.txt").bytes).toBe(MAX_READ_BYTES);
  });

  it("refuses directories", () => denies(() => readTextFile(root, "src"), /not a file/));
});

describe("searchFiles", () => {
  it("finds matches case-insensitively with path and line number", () => {
    const { hits } = searchFiles(root, "needle");
    expect(hits).toEqual([{ path: "src/deep/util.ts", line: 1, text: "export const helper = 'Needle';" }]);
  });

  it("never searches blocked, noisy, outside or binary files", () => {
    const paths = searchFiles(root, "needle").hits.map((h) => h.path);
    expect(paths.some((p) => p.includes("node_modules") || p.includes(".git") || p.includes("dist"))).toBe(false);
    expect(searchFiles(root, "super-secret").hits).toEqual([]);
    expect(searchFiles(root, "hunter2").hits).toEqual([]);
    expect(searchFiles(root, "OUTSIDE SECRET").hits).toEqual([]);
  });

  it("does not follow links out of the project", () => {
    linkDir(outside, path.join(root, "escape"));
    expect(searchFiles(root, "OUTSIDE SECRET").hits).toEqual([]);
  });

  it("treats the query as plain text, not a regex", () => {
    writeFiles(root, { "regex.txt": "a.*b and (x+)+$" });
    expect(searchFiles(root, "a.*b").hits).toHaveLength(1);
    expect(searchFiles(root, "(x+)+$").hits).toHaveLength(1);
    expect(searchFiles(root, "zzz.*").hits).toEqual([]);
  });

  it("caps the number of hits and flags truncation", () => {
    writeFiles(root, { "many.txt": Array.from({ length: 200 }, (_, i) => `match line ${i}`).join("\n") });
    const result = searchFiles(root, "match line");
    expect(result.hits).toHaveLength(MAX_SEARCH_HITS);
    expect(result.truncated).toBe(true);
  });

  it("truncates very long matching lines", () => {
    writeFiles(root, { "long.txt": "needle " + "y".repeat(1000) });
    const hit = searchFiles(root, "needle ").hits.find((h) => h.path === "long.txt");
    expect(hit?.text.length).toBeLessThanOrEqual(200);
  });
});

describe("listTree and findDocs", () => {
  it("lists folders first and hides blocked and noisy entries", () => {
    const { lines } = listTree(root, { maxDepth: 2, maxEntries: 100 });
    const text = lines.join("\n");
    expect(lines[0]).toMatch(/\/$/); // folders come first
    expect(text).toContain("src/");
    expect(text).toContain("  index.ts");
    expect(text).toContain("README.md");
    for (const hidden of [".env", "credentials", "server.pem", "id_rsa", "secrets", "node_modules", ".git", "dist"]) {
      expect(text, hidden).not.toContain(hidden);
    }
  });

  it("respects depth and entry limits", () => {
    const shallow = listTree(root, { maxDepth: 1, maxEntries: 100 }).lines.join("\n");
    expect(shallow).not.toContain("index.ts");
    const capped = listTree(root, { maxDepth: 2, maxEntries: 2 });
    expect(capped.lines).toHaveLength(2);
    expect(capped.truncated).toBe(true);
  });

  it("finds documentation files", () => {
    expect(findDocs(root)).toEqual(["README.md", "docs/guide.md"]);
  });
});

describe("resolveRegistrableRoot", () => {
  it("accepts a normal project folder and returns its real path", () => {
    expect(resolveRegistrableRoot(root)).toBe(root);
  });

  it("accepts a folder whose name looks sensitive (the name rule is for files inside projects)", () => {
    writeFiles(root, { "secrets-manager/a.txt": "x" });
    const dir = path.join(root, "secrets-manager");
    expect(resolveRegistrableRoot(dir)).toBe(dir);
  });

  it("refuses relative paths, missing folders and files", () => {
    denies(() => resolveRegistrableRoot("relative/path"), /absolute/);
    denies(() => resolveRegistrableRoot(path.join(root, "missing")), /does not exist/);
    denies(() => resolveRegistrableRoot(path.join(root, "README.md")), /not a folder/);
  });

  it("refuses drive roots, the home folder and its ancestors", () => {
    denies(() => resolveRegistrableRoot(path.parse(root).root), /home folder/);
    denies(() => resolveRegistrableRoot(os.homedir()), /home folder/);
    denies(() => resolveRegistrableRoot(path.dirname(os.homedir())), /home folder/);
  });

  it("refuses credential-store folders", () => {
    const ssh = path.join(root, ".ssh");
    fs.mkdirSync(ssh);
    denies(() => resolveRegistrableRoot(ssh), /secrets or credentials/);
  });

  it.skipIf(process.platform !== "win32")("refuses Windows system folders", () => {
    denies(() => resolveRegistrableRoot(process.env.SystemRoot ?? "C:\\Windows"), /system folders|home folder/);
  });

  it("resolves a link to the real folder, so the real location is what gets registered", () => {
    const link = path.join(path.dirname(root), "link-to-project");
    linkDir(root, link);
    expect(resolveRegistrableRoot(link)).toBe(root);
  });
});

describe("openRegisteredRoot", () => {
  it("accepts an unchanged folder", () => {
    expect(openRegisteredRoot(root)).toBe(root);
  });

  it("reports a deleted folder", () => {
    fs.rmSync(root, { recursive: true, force: true });
    denies(() => openRegisteredRoot(root), /no longer exists/);
  });

  it("refuses a folder that was swapped for a link to somewhere else", () => {
    fs.rmSync(root, { recursive: true, force: true });
    linkDir(outside, root);
    denies(() => openRegisteredRoot(root), /different location/);
  });
});
