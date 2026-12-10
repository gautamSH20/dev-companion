import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { IDEA_STATUSES, MAX_IDEA_DESCRIPTION_CHARS, type IdeaService } from "../services/ideaService.js";
import { MAX_TITLE_CHARS } from "../services/noteService.js";
import { MAX_TAGS } from "../utils/tags.js";
import { formatIdea, formatIdeaPage, formatIdeaSaved } from "./knowledgeFormat.js";
import { runTool } from "./toolResult.js";

const id = z.number().int().positive().describe("Idea id, as shown in idea listings");
const title = z.string().trim().min(1).max(MAX_TITLE_CHARS).describe("Short title of the idea");
const description = z.string().trim().max(MAX_IDEA_DESCRIPTION_CHARS).describe("What the idea is and why it is worth doing");
const project = z.string().trim().min(1).max(100).describe("Related project name or id (see list_local_projects)");
const status = z.enum(IDEA_STATUSES).describe(`Status: ${IDEA_STATUSES.join(", ")}`);
const tags = z.array(z.string().trim().min(1).max(30)).max(MAX_TAGS).describe("Short topic tags");
const tag = z.string().trim().min(1).max(30).describe("Only ideas with exactly this tag");
const limit = z.number().int().min(1).max(50).default(20).describe("How many ideas to return (1-50)");
const offset = z.number().int().min(0).default(0).describe("Skip this many ideas (for paging)");

/** Registers the project-idea tools. Thin layer: validate, call service, format. */
export function registerIdeaTools(server: McpServer, ideas: IdeaService): void {
  server.registerTool(
    "save_project_idea",
    {
      title: "Save a project idea",
      description:
        "Saves a future feature, improvement, experiment or new-project idea. Use it when the user wants to " +
        "remember something to build later. Status defaults to Backlog. Optionally links a registered project " +
        "and adds tags. Creates a new idea each time.",
      inputSchema: {
        title,
        description: description.optional(),
        project: project.optional(),
        status: status.optional(),
        tags: tags.optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    (args) => runTool("save_project_idea", () => formatIdeaSaved(ideas.saveIdea(args), "Saved")),
  );

  server.registerTool(
    "search_project_ideas",
    {
      title: "Search project ideas",
      description:
        "Searches saved project ideas. Every word in the query must appear in the title, description or tags " +
        "(case-insensitive). Optionally filter by project, status or exact tag. Newest first.",
      inputSchema: {
        query: z.string().trim().min(2).max(200).describe("Words to look for (2-200 characters)"),
        project: project.optional(),
        status: status.optional(),
        tag: tag.optional(),
        limit,
        offset,
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    (args) => runTool("search_project_ideas", () => formatIdeaPage(ideas.findIdeas(args), args.query)),
  );

  server.registerTool(
    "list_project_ideas",
    {
      title: "List project ideas",
      description:
        "Lists saved project ideas, newest first, optionally filtered by project, status and/or exact tag. " +
        "Use it to see what is in the backlog or what is in progress.",
      inputSchema: { project: project.optional(), status: status.optional(), tag: tag.optional(), limit, offset },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    (args) => runTool("list_project_ideas", () => formatIdeaPage(ideas.findIdeas(args))),
  );

  server.registerTool(
    "update_project_idea",
    {
      title: "Update a project idea",
      description:
        "Changes an existing idea: any of title, description, project link, status or tags. Fields you leave " +
        "out stay unchanged; the old value of a field you change is replaced. Pass project as null to unlink " +
        "it. Typical use: move an idea to Planned, In Progress or Completed. Cannot delete ideas.",
      inputSchema: {
        id,
        title: title.optional(),
        description: description.optional(),
        project: project.nullable().optional(),
        status: status.optional(),
        tags: tags.optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    ({ id, ...patch }) => runTool("update_project_idea", () => formatIdeaSaved(ideas.updateIdea(id, patch), "Updated")),
  );
}
