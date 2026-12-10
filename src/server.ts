import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { openDatabase } from "./database/connection.js";
import { createDbServices, type DbServices } from "./services/container.js";
import { createGithubService, type GithubService } from "./services/githubService.js";
import { registerGithubTools } from "./tools/githubTools.js";
import { registerHealthTools } from "./tools/healthTools.js";
import { registerIdeaTools } from "./tools/ideaTools.js";
import { registerNoteTools } from "./tools/noteTools.js";
import { registerProjectTools } from "./tools/projectTools.js";
import { registerResumeTools } from "./tools/resumeTools.js";

export interface ServerDeps extends DbServices {
  github: GithubService;
}

/**
 * Builds the MCP server and registers every tool.
 * It knows nothing about the transport, so tests can connect it in memory
 * and index.ts connects it to STDIO. Services are passed in (dependency
 * injection) so tests can supply fakes or a database of their choice.
 * Defaults: an unconfigured GitHub service (its tools say "GitHub is not
 * configured") and services on a throwaway in-memory database.
 */
export function createServer(deps: Partial<ServerDeps> = {}): McpServer {
  const defaults = createDbServices(openDatabase(":memory:"));
  const github = deps.github ?? createGithubService({ token: undefined });
  const projects = deps.projects ?? defaults.projects;
  const notes = deps.notes ?? defaults.notes;
  const ideas = deps.ideas ?? defaults.ideas;
  const evidence = deps.evidence ?? defaults.evidence;

  const server = new McpServer({ name: "dev-companion", version: "0.5.0" });

  registerHealthTools(server);
  registerGithubTools(server, github);
  registerProjectTools(server, projects, notes);
  registerNoteTools(server, notes);
  registerIdeaTools(server, ideas);
  registerResumeTools(server, evidence);

  return server;
}
