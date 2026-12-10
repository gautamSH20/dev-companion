import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { NoteService } from "../services/noteService.js";
import type { ProjectService } from "../services/projectService.js";
import { isValidRepoSlug } from "../utils/validation.js";
import { formatFile, formatOverview, formatProjectList, formatRegistered, formatSearch } from "./projectFormat.js";
import { runTool } from "./toolResult.js";

const projectRef = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .describe("Project name or numeric id, as shown by list_local_projects");

const readOnlyLocal = { readOnlyHint: true, openWorldHint: false } as const;

/** Registers the five local-project tools. Thin layer: validate, call service, format. */
export function registerProjectTools(server: McpServer, projects: ProjectService, notes: NoteService): void {
  server.registerTool(
    "register_project",
    {
      title: "Register a local project",
      description:
        "Registers a local project folder so its files can be inspected. This GRANTS read access to that " +
        "folder, so only call it when the user explicitly asks to add or link a project. Registering a folder " +
        "that is already registered updates it instead of creating a duplicate. Optionally links the GitHub " +
        "repository (owner/repo) of the same project. Never reads or modifies project files.",
      inputSchema: {
        local_path: z.string().trim().min(1).max(500).describe("Absolute path of the project folder"),
        name: z.string().trim().min(1).max(100).optional().describe("Display name; defaults to the folder name"),
        description: z.string().trim().max(500).optional().describe("Short description of the project"),
        github_repo: z
          .string()
          .trim()
          .refine(isValidRepoSlug, 'Must look like "owner/repo"')
          .optional()
          .describe('GitHub repository of this project as "owner/repo"'),
      },
      // Writes to the local database only. Not destructive; repeating it is harmless.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    ({ local_path, name, description, github_repo }) =>
      runTool("register_project", () => {
        const { project, created } = projects.registerProject({
          localPath: local_path,
          name,
          description,
          githubRepo: github_repo,
        });
        return formatRegistered(project, created);
      }),
  );

  server.registerTool(
    "list_local_projects",
    {
      title: "List registered projects",
      description:
        "Lists the local projects that have been registered (id, name, description, folder, GitHub link). " +
        "Use it to find out which projects the other project tools can inspect.",
      inputSchema: {},
      annotations: readOnlyLocal,
    },
    () => runTool("list_local_projects", () => formatProjectList(projects.listProjects())),
  );

  server.registerTool(
    "get_project_overview",
    {
      title: "Get project overview",
      description:
        "Returns a registered project's metadata, its documentation files, a two-level folder structure and " +
        "the most recent development notes linked to it. Use it first to understand what a local project " +
        "contains before reading or searching files.",
      inputSchema: { project: projectRef },
      annotations: readOnlyLocal,
    },
    ({ project }) =>
      runTool("get_project_overview", () => {
        const overview = projects.getOverview(project);
        const recent = notes.findNotes({ projectId: overview.project.id, limit: 5 });
        return formatOverview(overview, recent.notes, recent.total);
      }),
  );

  server.registerTool(
    "search_project_files",
    {
      title: "Search project files",
      description:
        "Case-insensitive plain-text search (not a regex) across the text files of a registered project. " +
        "Returns up to 50 matches as path:line: text. Secrets, .git, node_modules, build output and binary " +
        "files are never searched.",
      inputSchema: {
        project: projectRef,
        query: z.string().trim().min(2).max(200).describe("Text to look for (2-200 characters)"),
      },
      annotations: readOnlyLocal,
    },
    ({ project, query }) =>
      runTool("search_project_files", () => {
        const { project: p, result } = projects.searchProjectFiles(project, query);
        return formatSearch(query, p.name, result);
      }),
  );

  server.registerTool(
    "read_project_file",
    {
      title: "Read a project file",
      description:
        "Reads one text file (up to 200 KB) from a registered project, by path relative to the project root, " +
        "for example 'README.md' or 'src/index.ts'. Secret files (.env, keys, credentials), binary files and " +
        "anything outside the project folder are refused.",
      inputSchema: {
        project: projectRef,
        path: z.string().min(1).max(500).describe("File path relative to the project root, e.g. 'src/index.ts'"),
      },
      annotations: readOnlyLocal,
    },
    ({ project, path }) =>
      runTool("read_project_file", () => formatFile(projects.readProjectFile(project, path).file)),
  );
}
