import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const created: string[] = [];

/** Creates a temp directory (real path) that cleanupTemp() removes later. */
export function makeTempDir(prefix = "dc-test-"): string {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  created.push(dir);
  return dir;
}

export function cleanupTemp(): void {
  for (const dir of created.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Writes files (relative path -> contents) under `root`, creating folders. */
export function writeFiles(root: string, files: Record<string, string | Buffer>): void {
  for (const [rel, contents] of Object.entries(files)) {
    const full = path.join(root, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, contents);
  }
}

/** Creates a directory link (junction on Windows: needs no admin rights). */
export function linkDir(target: string, linkPath: string): void {
  fs.symlinkSync(target, linkPath, process.platform === "win32" ? "junction" : "dir");
}

/** Tries to create a file symlink. Returns false if the OS refuses (Windows without privileges). */
export function tryLinkFile(target: string, linkPath: string): boolean {
  try {
    fs.symlinkSync(target, linkPath, "file");
    return true;
  } catch {
    return false;
  }
}
