import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { loadConfig } from "./config/environment.js";
import { openDatabase } from "./database/connection.js";
import { createServer } from "./server.js";
import { createDbServices } from "./services/container.js";
import { createGithubService } from "./services/githubService.js";
import { log, logError } from "./utils/errors.js";

// IMPORTANT: never use console.log in this project. stdout carries the MCP
// protocol, and any stray text on it corrupts the connection. Log to stderr.
async function main(): Promise<void> {
  const config = loadConfig();
  if (!config.githubToken) {
    log("GITHUB_TOKEN not set: GitHub tools will report that GitHub is not configured.");
  }

  const db = openDatabase(config.dbPath); // also applies any pending migrations
  log(`Database ready at ${config.dbPath}`);

  const server = createServer({
    github: createGithubService({ token: config.githubToken }),
    ...createDbServices(db),
  });
  await server.connect(new StdioServerTransport());
  log("Dev Companion MCP server running on stdio");

  const shutdown = () => {
    try {
      db.close();
    } catch (err) {
      logError("closing database", err);
    }
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

// Last line of defence: anything nobody caught is logged through the redacting
// logger (never Node's raw crash output), and the process exits so Claude Code
// can show the server as failed instead of leaving it half-working.
process.on("uncaughtException", (err) => {
  logError("uncaught exception", err);
  process.exit(1);
});
process.on("unhandledRejection", (reason) => {
  logError("unhandled promise rejection", reason);
  process.exit(1);
});

main().catch((err) => {
  logError("startup", err);
  process.exit(1);
});
