import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { buildWhere, pageOf } from "../database/queryHelpers.js";
import { UserFacingError } from "../utils/errors.js";
import { normalizeTags, parseTags, serializeTags } from "../utils/tags.js";
import type { ProjectService } from "./projectService.js";

export const MAX_TITLE_CHARS = 200;
export const MAX_NOTE_CHARS = 20_000;

export interface Note {
  id: number;
  title: string;
  content: string;
  projectId: number | null;
  projectName: string | null;
  tags: string[];
  createdAt: string;
  updatedAt: string;
}

export interface NoteInput {
  title: string;
  content: string;
  /** Project name or id. */
  project?: string;
  tags?: string[];
}

export interface NotePatch {
  title?: string;
  content?: string;
  /** A project name or id to link; null to unlink; undefined to leave unchanged. */
  project?: string | null;
  tags?: string[];
}

export interface NoteFilters {
  /** Words that must each appear in the title, content or tags. */
  query?: string;
  /** Project name or id. */
  project?: string;
  /** Internal use (already resolved). */
  projectId?: number;
  tag?: string;
  limit?: number;
  offset?: number;
}

export interface NotePage {
  notes: Note[];
  total: number;
  offset: number;
}

export interface TagCount {
  tag: string;
  count: number;
}

export interface NoteService {
  saveNote(input: NoteInput): Note;
  getNote(id: number): Note;
  updateNote(id: number, patch: NotePatch): Note;
  /** Lists notes (newest first); with `query` it searches. */
  findNotes(filters?: NoteFilters): NotePage;
  /** Every tag in use with the number of notes that carry it, most used first. */
  listTags(): TagCount[];
}

interface NoteRow {
  id: number;
  title: string;
  content: string;
  project_id: number | null;
  project_name: string | null;
  tags: string;
  created_at: string;
  updated_at: string;
}

const SELECT = `
  SELECT t.id, t.title, t.content, t.project_id, p.name AS project_name, t.tags, t.created_at, t.updated_at
  FROM development_notes t
  LEFT JOIN projects p ON p.id = t.project_id`;

const toNote = (r: NoteRow): Note => ({
  id: r.id,
  title: r.title,
  content: r.content,
  projectId: r.project_id,
  projectName: r.project_name,
  tags: parseTags(r.tags),
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

function cleanText(value: string, label: string, max: number): string {
  const text = value.trim();
  if (!text) throw new UserFacingError(`${label} cannot be empty.`);
  if (text.length > max) throw new UserFacingError(`${label} is too long (${text.length} characters; maximum ${max}).`);
  return text;
}

export function createNoteService(db: DatabaseSync, projects: ProjectService): NoteService {
  const byId = (id: number): Note | undefined => {
    const row = db.prepare(`${SELECT} WHERE t.id = ?`).get(id) as unknown as NoteRow | undefined;
    return row ? toNote(row) : undefined;
  };
  const mustGet = (id: number): Note => {
    const note = byId(id);
    if (!note) throw new UserFacingError(`No note with id ${id}. Use list_development_notes or search_development_notes to find one.`);
    return note;
  };

  return {
    saveNote(input) {
      const title = cleanText(input.title, "Title", MAX_TITLE_CHARS);
      const content = cleanText(input.content, "Content", MAX_NOTE_CHARS);
      const tags = normalizeTags(input.tags);
      const projectId = input.project ? projects.getProject(input.project).id : null;
      const now = new Date().toISOString();

      const result = db
        .prepare(
          "INSERT INTO development_notes (title, content, project_id, tags, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
        )
        .run(title, content, projectId, serializeTags(tags), now, now);
      return mustGet(Number(result.lastInsertRowid));
    },

    getNote: mustGet,

    updateNote(id, patch) {
      const existing = mustGet(id);
      if (
        patch.title === undefined &&
        patch.content === undefined &&
        patch.project === undefined &&
        patch.tags === undefined
      ) {
        throw new UserFacingError("Nothing to update: provide at least one of title, content, project or tags.");
      }

      // Column names below are fixed strings from this file; only values are bound parameters.
      const sets: string[] = [];
      const params: SQLInputValue[] = [];
      if (patch.title !== undefined) {
        sets.push("title = ?");
        params.push(cleanText(patch.title, "Title", MAX_TITLE_CHARS));
      }
      if (patch.content !== undefined) {
        sets.push("content = ?");
        params.push(cleanText(patch.content, "Content", MAX_NOTE_CHARS));
      }
      if (patch.project !== undefined) {
        sets.push("project_id = ?");
        params.push(patch.project === null ? null : projects.getProject(patch.project).id);
      }
      if (patch.tags !== undefined) {
        sets.push("tags = ?");
        params.push(serializeTags(normalizeTags(patch.tags)));
      }
      sets.push("updated_at = ?");
      params.push(new Date().toISOString(), existing.id);

      db.prepare(`UPDATE development_notes SET ${sets.join(", ")} WHERE id = ?`).run(...params);
      return mustGet(id);
    },

    findNotes(filters = {}) {
      const projectId =
        filters.projectId ?? (filters.project ? projects.getProject(filters.project).id : undefined);
      const tag = filters.tag ? normalizeTags([filters.tag])[0] : undefined;
      const { limit, offset } = pageOf(filters.limit, filters.offset);

      const where = buildWhere({
        textColumns: ["t.title", "t.content", "t.tags"],
        query: filters.query,
        projectId,
        tag,
      });
      const total = (
        db.prepare(`SELECT COUNT(*) AS n FROM development_notes t ${where.sql}`).get(...where.params) as { n: number }
      ).n;
      const rows = db
        .prepare(`${SELECT} ${where.sql} ORDER BY t.updated_at DESC, t.id DESC LIMIT ? OFFSET ?`)
        .all(...where.params, limit, offset) as unknown as NoteRow[];

      return { notes: rows.map(toNote), total, offset };
    },

    listTags() {
      // Tags live as JSON text inside each note row, so we read them all and count in JavaScript.
      const rows = db.prepare("SELECT tags FROM development_notes").all() as unknown as Array<{ tags: string }>;
      const counts = new Map<string, number>();
      for (const row of rows) {
        for (const tag of parseTags(row.tags)) {
          counts.set(tag, (counts.get(tag) ?? 0) + 1);
        }
      }
      return [...counts.entries()]
        .map(([tag, count]) => ({ tag, count }))
        .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag)); // most used first, then A-Z
    },
  };
}
