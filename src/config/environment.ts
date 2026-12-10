import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { log, logError } from "../utils/errors.js";

export interface AppConfig {
  /** GitHub token, or undefined when missing or still the placeholder. */
  githubToken: string | undefined;
  /** Absolute path of the SQLite database file. */
  dbPath: string;
}

/** The project root (the folder holding package.json). Resolved from this file,
 *  NOT from the working directory, because Claude Code launches the server from
 *  arbitrary folders. Works for both src/config (tsx) and dist/config (compiled). */
const PROJECT_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const DEFAULT_ENV_FILE = path.join(PROJECT_ROOT, ".env");
const DEFAULT_DB_FILE = path.join(PROJECT_ROOT, "data", "devcompanion.db");

/**
 * Loads settings from the .env file (if present) into process.env, then reads
 * them. A missing .env is not fatal: the server still starts and the GitHub
 * tools report that GitHub is not configured. Problems are logged to stderr;
 * the token value is never logged.
 *
 * `quiet: true` stops dotenv from printing its own messages.
 */
export function loadConfig(envFile: string = DEFAULT_ENV_FILE): AppConfig {
  const result = dotenv.config({ path: envFile, quiet: true });

  if (result.error) {
    if ((result.error as NodeJS.ErrnoException).code === "ENOENT") {
      log(`No .env file found at ${envFile}; continuing without it.`);
    } else {
      logError("loading .env", result.error);
    }
  }

  const token = process.env.GITHUB_TOKEN?.trim();
  const dbSetting = process.env.DEVCOMPANION_DB_PATH?.trim();
  return {
    githubToken: token && token !== "replace_me" ? token : undefined,
    // A relative DEVCOMPANION_DB_PATH is relative to the project root.
    dbPath: dbSetting ? path.resolve(PROJECT_ROOT, dbSetting) : DEFAULT_DB_FILE,
  };
}
