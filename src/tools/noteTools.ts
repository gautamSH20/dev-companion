import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { MAX_NOTE_CHARS, MAX_TITLE_CHARS, type NoteService } from "../services/noteService.js";
import { MAX_TAGS } from "../utils/tags.js";
import { formatNote, formatNotePage, formatNoteSaved, formatTagCounts } from "./knowledgeFormat.js";
import { runTool } from "./toolResult.js";

const id = z.number().int().positive().describe("Note id, as shown in note listings");
const title = z.string().trim().min(1).max(MAX_TITLE_CHARS).describe("Short title");
const content = z
  .string()
  .trim()
  .min(1)
  .max(MAX_NOTE_CHARS)
  .describe("The note text: what was decided, learned or fixed, and why");
const project = z.string().trim().min(1).max(100).describe("Project name or id (see list_local_projects)");
const tags = z
  .array(z.string().trim().min(1).max(30))
  .max(MAX_TAGS)
  .describe("Short topic tags, e.g. ['react-native', 'bug']");
const tag = z.string().trim().min(1).max(30).describe("Only notes with exactly this tag");
const limit = z.number().int().min(1).max(50).default(20).describe("How many notes to return (1-50)");
const offset = z.number().int().min(0).default(0).describe("Skip this many notes (for paging)");

const readOnly = { readOnlyHint: true, openWorldHint: false } as const;

/** Registers the development-note tools. Thin layer: validate, call service, format. */
export function registerNoteTools(server: McpServer, notes: NoteService): void {
  server.registerTool(
    "save_development_note",
    {
      title: "Save a development note",
      description:
        "Saves a personal development note: a technical decision and its reasoning, a lesson learned, or a bug " +
        "and how it was fixed. Use it when the user wants to remember something about their work. Optionally " +
        "links the note to a registered project and adds tags. Creates a new note each time.",
      inputSchema: { title, content, project: project.optional(), tags: tags.optional() },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    (args) =>
      runTool("save_development_note", () =>
        formatNoteSaved(notes.saveNote({ title: args.title, content: args.content, project: args.project, tags: args.tags }), "Saved"),
      ),
  );

  server.registerTool(
    "search_development_notes",
    {
      title: "Search development notes",
      description:
        "Searches the user's saved development notes. Every word in the query must appear in the title, " +
        "content or tags (case-insensitive). Optionally filter by project or exact tag. Returns newest first " +
        "with a short excerpt; use get_development_note for the full text.",
      inputSchema: {
        query: z.string().trim().min(2).max(200).describe("Words to look for (2-200 characters)"),
        project: project.optional(),
        tag: tag.optional(),
        limit,
        offset,
      },
      annotations: readOnly,
    },
    (args) =>
      runTool("search_development_notes", () =>
        formatNotePage(notes.findNotes(args), args.query),
      ),
  );

  server.registerTool(
    "get_development_note",
    {
      title: "Get a development note",
      description: "Returns the full text and details of one development note by id.",
      inputSchema: { id },
      annotations: readOnly,
    },
    ({ id }) => runTool("get_development_note", () => formatNote(notes.getNote(id))),
  );

  server.registerTool(
    "list_note_tags",
    {
      title: "List note tags",
      description:
        "Lists every tag used on the user's development notes and how many notes carry each one, most used " +
        "first. Use it to see what topics the notes cover, or to pick an exact tag before calling " +
        "list_development_notes or search_development_notes with the tag filter.",
      inputSchema: {},
      annotations: readOnly,
    },
    () => runTool("list_note_tags", () => formatTagCounts(notes.listTags())),
  );

  server.registerTool(
    "list_development_notes",
    {
      title: "List development notes",
      description:
        "Lists saved development notes, newest first, optionally filtered by project and/or exact tag. " +
        "Use it to browse what the user has recorded, or everything recorded about one project.",
      inputSchema: { project: project.optional(), tag: tag.optional(), limit, offset },
      annotations: readOnly,
    },
    (args) => runTool("list_development_notes", () => formatNotePage(notes.findNotes(args))),
  );

  server.registerTool(
    "update_development_note",
    {
      title: "Update a development note",
      description:
        "Changes an existing note: any of title, content, project link or tags. Fields you leave out stay " +
        "unchanged; the old value of a field you change is replaced. Pass project as null to unlink it. " +
        "Cannot delete notes. Use it only when the user asks to change a note.",
      inputSchema: {
        id,
        title: title.optional(),
        content: content.optional(),
        project: project.nullable().optional(),
        tags: tags.optional(),
      },
      // It overwrites fields, so it is honestly marked destructive (nothing can be deleted, though).
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    ({ id, ...patch }) =>
      runTool("update_development_note", () => formatNoteSaved(notes.updateNote(id, patch), "Updated")),
  );
}
