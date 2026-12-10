import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { UserFacingError } from "../utils/errors.js";

/**
 * Safe, read-only filesystem access for registered projects.
 *
 * EVERY path that comes from the model passes through `resolveInsideRoot`.
 * Nothing else in the codebase should touch a project path directly.
 * Defences, in order:
 *   1. reject absolute paths, drive letters, NUL bytes and ":" (NTFS streams)
 *   2. resolve lexically and require the result to stay inside the project root
 *   3. check the sensitive-file blocklist on the requested path
 *   4. resolve symlinks/junctions with realpath and re-check root + blocklist
 */

export const MAX_READ_BYTES = 200 * 1024;
export const MAX_SEARCH_HITS = 50;
const MAX_SEARCH_FILES = 5000;
const MAX_SEARCH_BYTES = 20 * 1024 * 1024;
const MAX_SEARCH_DEPTH = 12;
const MAX_LINE_CHARS = 200;
const BINARY_SNIFF_BYTES = 8192;

// ---------------------------------------------------------------- blocklist

/** Never readable, listed or searched: secrets and credential stores. */
const BLOCKED_EXACT = new Set([
  ".npmrc",
  ".netrc",
  ".pypirc",
  ".htpasswd",
  "id_rsa",
  "id_dsa",
  "id_ecdsa",
  "id_ed25519",
  ".git",
  "node_modules",
  ".ssh",
  ".aws",
  ".gnupg",
  ".azure",
  ".kube",
  ".sqlite",
]);
const BLOCKED_PREFIXES = [
  ".env",
  "id_rsa",
  "id_dsa",
  "id_ecdsa",
  "id_ed25519",
  "credentials",
  "secrets",
];
// Includes database files: Dev Companion's own database holds private notes and evidence.
const BLOCKED_SUFFIXES = [
  ".pem",
  ".key",
  ".p12",
  ".pfx",
  ".keystore",
  ".jks",
  ".kdbx",
  ".ppk",
  ".db",
  ".sqlite",
  ".sqlite3",
  ".db-wal",
  ".db-shm",
  ".db-journal",
  ".log", // logs often contain tokens and personal data
];

/** Folders that may never be registered as (or inside) a project. */
const CREDENTIAL_STORE_DIRS = new Set([
  ".ssh",
  ".aws",
  ".gnupg",
  ".azure",
  ".kube",
]);

/** Skipped when listing and searching (noise), but not a security rule. */
const SKIPPED_DIRS = new Set([
  "dist",
  "build",
  "out",
  ".next",
  ".nuxt",
  "coverage",
  "__pycache__",
  ".venv",
  "venv",
  ".turbo",
  ".cache",
]);

/** True if a single path segment (file OR folder name) is sensitive. */
export function isBlockedName(name: string): boolean {
  const n = name.toLowerCase();
  return (
    BLOCKED_EXACT.has(n) ||
    BLOCKED_PREFIXES.some((p) => n.startsWith(p)) ||
    BLOCKED_SUFFIXES.some((s) => n.endsWith(s))
  );
}

/** True if ANY segment of a relative path is sensitive. */
export function isBlockedPath(relPath: string): boolean {
  return relPath
    .split(/[\\/]+/)
    .filter(Boolean)
    .some(isBlockedName);
}

// ------------------------------------------------------------ path helpers

const fold = (p: string) =>
  process.platform === "win32" ? p.toLowerCase() : p;

/** True if `target` is `root` itself or somewhere beneath it (lexical check). */
export function isInside(root: string, target: string): boolean {
  const rel = path.relative(fold(root), fold(target));
  if (rel === "") return true;
  return (
    rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel)
  );
}

const samePath = (a: string, b: string) =>
  fold(path.resolve(a)) === fold(path.resolve(b));
const toPosix = (p: string) => p.split(path.sep).join("/");

function isErrno(err: unknown, code: string): boolean {
  return (err as NodeJS.ErrnoException)?.code === code;
}

/** Resolve a model-supplied relative path to a real path inside `rootReal`. */
export function resolveInsideRoot(rootReal: string, relPath: string): string {
  if (relPath.includes("\0")) throw new UserFacingError("Invalid path.");
  if (path.isAbsolute(relPath) || /^[\\/]/.test(relPath)) {
    throw new UserFacingError(
      "Absolute paths are not allowed. Use a path relative to the project root.",
    );
  }
  if (relPath.includes(":")) {
    throw new UserFacingError(
      "Invalid path: ':' is not allowed (drive letters and NTFS streams are blocked).",
    );
  }

  const candidate = path.resolve(rootReal, relPath);
  if (!isInside(rootReal, candidate)) {
    throw new UserFacingError(
      "Access denied: that path is outside the project folder.",
    );
  }
  if (isBlockedPath(path.relative(rootReal, candidate))) {
    throw new UserFacingError(
      "Access denied: that file is blocked because it may contain secrets.",
    );
  }

  let real: string;
  try {
    real = fs.realpathSync.native(candidate);
  } catch (err) {
    if (isErrno(err, "ENOENT") || isErrno(err, "ENOTDIR")) {
      throw new UserFacingError(`Not found: ${relPath}`);
    }
    throw err;
  }

  // Symlinks and junctions: the REAL location must still be inside the root.
  if (!isInside(rootReal, real)) {
    throw new UserFacingError(
      "Access denied: that path resolves outside the project folder (symlink or junction).",
    );
  }
  if (isBlockedPath(path.relative(rootReal, real))) {
    throw new UserFacingError(
      "Access denied: that file is blocked because it may contain secrets.",
    );
  }
  return real;
}

// ------------------------------------------------------------ registration

/**
 * Validates a folder the user wants to register and returns its real path.
 * Registering a folder GRANTS access to it, so dangerous locations are refused.
 */
export function resolveRegistrableRoot(inputPath: string): string {
  if (inputPath.includes("\0")) throw new UserFacingError("Invalid path.");
  if (!path.isAbsolute(inputPath)) {
    throw new UserFacingError(
      "Provide an absolute folder path, e.g. C:\\Users\\you\\Desktop\\proj\\my-app.",
    );
  }

  let real: string;
  try {
    real = fs.realpathSync.native(inputPath);
  } catch (err) {
    if (isErrno(err, "ENOENT") || isErrno(err, "ENOTDIR")) {
      throw new UserFacingError("That folder does not exist.");
    }
    throw err;
  }
  if (!fs.statSync(real).isDirectory())
    throw new UserFacingError("That path is not a folder.");

  if (isInside(real, os.homedir())) {
    throw new UserFacingError(
      "Refused: that folder is, or contains, your home folder. Register a specific project folder instead.",
    );
  }
  if (
    real
      .split(path.sep)
      .some((seg) => CREDENTIAL_STORE_DIRS.has(seg.toLowerCase()))
  ) {
    throw new UserFacingError(
      "Refused: that location holds secrets or credentials (for example .ssh or .aws).",
    );
  }
  const systemDirs = [
    process.env.SystemRoot,
    process.env.ProgramFiles,
    process.env["ProgramFiles(x86)"],
    process.env.ProgramData,
  ];
  if (systemDirs.some((d) => d && isInside(d, real))) {
    throw new UserFacingError("Refused: system folders cannot be registered.");
  }
  return real;
}

/**
 * Re-validates a stored project root at the moment of use. If the folder was
 * deleted, or replaced by a symlink/junction pointing elsewhere, we refuse
 * rather than silently treating the new target as the boundary.
 */
export function openRegisteredRoot(storedPath: string): string {
  let real: string;
  try {
    real = fs.realpathSync.native(storedPath);
  } catch (err) {
    if (isErrno(err, "ENOENT") || isErrno(err, "ENOTDIR")) {
      throw new UserFacingError(
        "The project's folder no longer exists at its registered location. Re-register it with register_project.",
      );
    }
    throw err;
  }
  if (!samePath(real, storedPath)) {
    throw new UserFacingError(
      "The project's folder now resolves to a different location (symlink or junction). Re-register it with register_project.",
    );
  }
  return real;
}

// ----------------------------------------------------------------- reading

function looksBinary(buffer: Buffer): boolean {
  return buffer.subarray(0, BINARY_SNIFF_BYTES).includes(0);
}

export interface FileContent {
  path: string;
  text: string;
  bytes: number;
}

export function readTextFile(rootReal: string, relPath: string): FileContent {
  const real = resolveInsideRoot(rootReal, relPath);
  const stat = fs.statSync(real);
  if (!stat.isFile()) throw new UserFacingError("That path is not a file.");
  if (stat.size > MAX_READ_BYTES) {
    throw new UserFacingError(
      `File is too large to read (${Math.round(stat.size / 1024)} KB; the limit is ${MAX_READ_BYTES / 1024} KB).`,
    );
  }
  const buffer = fs.readFileSync(real);
  if (looksBinary(buffer))
    throw new UserFacingError(
      "That looks like a binary file; only text files can be read.",
    );
  return {
    path: toPosix(path.relative(rootReal, real)),
    text: buffer.toString("utf8"),
    bytes: stat.size,
  };
}

// ------------------------------------------------------------------ search

export interface SearchHit {
  path: string;
  line: number;
  text: string;
}
export interface SearchResult {
  hits: SearchHit[];
  filesScanned: number;
  /** True if a limit (hits, files, bytes) stopped the search early. */
  truncated: boolean;
}

/**
 * Case-insensitive plain-text search (NOT a regex: no ReDoS risk) over the
 * project's text files. Does not follow symlinks and skips blocked, noisy,
 * oversized and binary files. Bounded by hits, file count and total bytes.
 */
export function searchFiles(rootReal: string, query: string): SearchResult {
  const needle = query.toLowerCase();
  const hits: SearchHit[] = [];
  let filesScanned = 0;
  let bytesScanned = 0;
  let truncated = false;

  const stack: Array<{ dir: string; depth: number }> = [
    { dir: rootReal, depth: 0 },
  ];

  walk: while (stack.length > 0) {
    const { dir, depth } = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue; // unreadable folder: skip it
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));

    const subdirs: string[] = [];
    for (const entry of entries) {
      if (entry.isSymbolicLink() || isBlockedName(entry.name)) continue;
      const full = path.join(dir, entry.name);

      if (entry.isDirectory()) {
        if (
          !SKIPPED_DIRS.has(entry.name.toLowerCase()) &&
          depth < MAX_SEARCH_DEPTH
        )
          subdirs.push(full);
        continue;
      }
      if (!entry.isFile()) continue;

      if (
        filesScanned >= MAX_SEARCH_FILES ||
        bytesScanned >= MAX_SEARCH_BYTES
      ) {
        truncated = true;
        break walk;
      }
      let stat: fs.Stats;
      try {
        stat = fs.statSync(full);
      } catch {
        continue;
      }
      if (stat.size > MAX_READ_BYTES) continue;

      let buffer: Buffer;
      try {
        buffer = fs.readFileSync(full);
      } catch {
        continue;
      }
      filesScanned++;
      bytesScanned += buffer.length;
      if (looksBinary(buffer)) continue;

      const lines = buffer.toString("utf8").split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        if (!lines[i]!.toLowerCase().includes(needle)) continue;
        hits.push({
          path: toPosix(path.relative(rootReal, full)),
          line: i + 1,
          text: lines[i]!.trim().slice(0, MAX_LINE_CHARS),
        });
        if (hits.length >= MAX_SEARCH_HITS) {
          truncated = true;
          break walk;
        }
      }
    }
    // Reverse so the alphabetically first subfolder is popped (searched) first.
    for (const d of subdirs.reverse()) stack.push({ dir: d, depth: depth + 1 });
  }
  return { hits, filesScanned, truncated };
}

// -------------------------------------------------------------------- tree

export interface Tree {
  lines: string[];
  truncated: boolean;
}

/** Indented listing of the project, folders first. Hides blocked/noisy entries and symlinks. */
export function listTree(
  rootReal: string,
  opts: { maxDepth: number; maxEntries: number },
): Tree {
  const lines: string[] = [];
  let truncated = false;

  const visit = (dir: string, depth: number): void => {
    if (truncated) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    const visible = entries.filter(
      (e) =>
        !e.isSymbolicLink() &&
        !isBlockedName(e.name) &&
        !(e.isDirectory() && SKIPPED_DIRS.has(e.name.toLowerCase())) &&
        (e.isDirectory() || e.isFile()),
    );
    visible.sort(
      (a, b) =>
        Number(b.isDirectory()) - Number(a.isDirectory()) ||
        a.name.localeCompare(b.name),
    );

    for (const entry of visible) {
      if (lines.length >= opts.maxEntries) {
        truncated = true;
        return;
      }
      lines.push(
        `${"  ".repeat(depth)}${entry.name}${entry.isDirectory() ? "/" : ""}`,
      );
      if (entry.isDirectory() && depth + 1 < opts.maxDepth)
        visit(path.join(dir, entry.name), depth + 1);
    }
  };

  visit(rootReal, 0);
  return { lines, truncated };
}

/** Top-level documentation-style files plus markdown under docs/. Relative, posix paths. */
export function findDocs(rootReal: string): string[] {
  const docs: string[] = [];
  const isDocName = (n: string) =>
    /^(readme|contributing|changelog|license|claude|agents|glossary)/i.test(n);
  try {
    for (const e of fs.readdirSync(rootReal, { withFileTypes: true })) {
      if (e.isFile() && !isBlockedName(e.name) && isDocName(e.name))
        docs.push(e.name);
    }
    const docsDir = path.join(rootReal, "docs");
    const stat = fs.lstatSync(docsDir);
    if (stat.isDirectory() && !stat.isSymbolicLink()) {
      for (const e of fs.readdirSync(docsDir, { withFileTypes: true })) {
        if (e.isFile() && /\.mdx?$/i.test(e.name) && !isBlockedName(e.name))
          docs.push(`docs/${e.name}`);
      }
    }
  } catch {
    // no docs folder or unreadable: fine
  }
  return docs.sort().slice(0, 30);
}
