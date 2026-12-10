import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { buildWhere, pageOf } from "../database/queryHelpers.js";
import { UserFacingError } from "../utils/errors.js";
import { normalizeTags, parseTags, serializeTags } from "../utils/tags.js";
import { MAX_TITLE_CHARS } from "./noteService.js";
import type { ProjectService } from "./projectService.js";

export const IDEA_STATUSES = ["Backlog", "Planned", "In Progress", "Completed", "Archived"] as const;
export type IdeaStatus = (typeof IDEA_STATUSES)[number];
export const MAX_IDEA_DESCRIPTION_CHARS = 10_000;

export interface Idea {
  id: number;
  title: string;
  description: string;
  projectId: number | null;
  projectName: string | null;
  status: IdeaStatus;
  tags: string[];
  createdAt: string;
  updatedAt: string;
}

export interface IdeaInput {
  title: string;
  description?: string;
  project?: string;
  status?: IdeaStatus;
  tags?: string[];
}

export interface IdeaPatch {
  title?: string;
  description?: string;
  /** A project name or id to link; null to unlink; undefined to leave unchanged. */
  project?: string | null;
  status?: IdeaStatus;
  tags?: string[];
}

export interface IdeaFilters {
  query?: string;
  project?: string;
  status?: IdeaStatus;
  tag?: string;
  limit?: number;
  offset?: number;
}

export interface IdeaPage {
  ideas: Idea[];
  total: number;
  offset: number;
}

export interface IdeaService {
  saveIdea(input: IdeaInput): Idea;
  getIdea(id: number): Idea;
  updateIdea(id: number, patch: IdeaPatch): Idea;
  /** Lists ideas (newest first); with `query` it searches. */
  findIdeas(filters?: IdeaFilters): IdeaPage;
}

interface IdeaRow {
  id: number;
  title: string;
  description: string;
  project_id: number | null;
  project_name: string | null;
  status: IdeaStatus;
  tags: string;
  created_at: string;
  updated_at: string;
}

const SELECT = `
  SELECT t.id, t.title, t.description, t.project_id, p.name AS project_name, t.status, t.tags, t.created_at, t.updated_at
  FROM project_ideas t
  LEFT JOIN projects p ON p.id = t.project_id`;

const toIdea = (r: IdeaRow): Idea => ({
  id: r.id,
  title: r.title,
  description: r.description,
  projectId: r.project_id,
  projectName: r.project_name,
  status: r.status,
  tags: parseTags(r.tags),
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

function cleanTitle(value: string): string {
  const text = value.trim();
  if (!text) throw new UserFacingError("Title cannot be empty.");
  if (text.length > MAX_TITLE_CHARS) throw new UserFacingError(`Title is too long (maximum ${MAX_TITLE_CHARS} characters).`);
  return text;
}

function cleanDescription(value: string): string {
  const text = value.trim();
  if (text.length > MAX_IDEA_DESCRIPTION_CHARS) {
    throw new UserFacingError(`Description is too long (maximum ${MAX_IDEA_DESCRIPTION_CHARS} characters).`);
  }
  return text;
}

function checkStatus(status: string): IdeaStatus {
  if (!(IDEA_STATUSES as readonly string[]).includes(status)) {
    throw new UserFacingError(`Invalid status "${status}". Use one of: ${IDEA_STATUSES.join(", ")}.`);
  }
  return status as IdeaStatus;
}

export function createIdeaService(db: DatabaseSync, projects: ProjectService): IdeaService {
  const byId = (id: number): Idea | undefined => {
    const row = db.prepare(`${SELECT} WHERE t.id = ?`).get(id) as unknown as IdeaRow | undefined;
    return row ? toIdea(row) : undefined;
  };
  const mustGet = (id: number): Idea => {
    const idea = byId(id);
    if (!idea) throw new UserFacingError(`No idea with id ${id}. Use list_project_ideas or search_project_ideas to find one.`);
    return idea;
  };

  return {
    saveIdea(input) {
      const title = cleanTitle(input.title);
      const description = cleanDescription(input.description ?? "");
      const status = checkStatus(input.status ?? "Backlog");
      const tags = normalizeTags(input.tags);
      const projectId = input.project ? projects.getProject(input.project).id : null;
      const now = new Date().toISOString();

      const result = db
        .prepare(
          "INSERT INTO project_ideas (title, description, project_id, status, tags, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .run(title, description, projectId, status, serializeTags(tags), now, now);
      return mustGet(Number(result.lastInsertRowid));
    },

    getIdea: mustGet,

    updateIdea(id, patch) {
      const existing = mustGet(id);
      if (
        patch.title === undefined &&
        patch.description === undefined &&
        patch.project === undefined &&
        patch.status === undefined &&
        patch.tags === undefined
      ) {
        throw new UserFacingError(
          "Nothing to update: provide at least one of title, description, project, status or tags.",
        );
      }

      // Column names below are fixed strings from this file; only values are bound parameters.
      const sets: string[] = [];
      const params: SQLInputValue[] = [];
      if (patch.title !== undefined) {
        sets.push("title = ?");
        params.push(cleanTitle(patch.title));
      }
      if (patch.description !== undefined) {
        sets.push("description = ?");
        params.push(cleanDescription(patch.description));
      }
      if (patch.project !== undefined) {
        sets.push("project_id = ?");
        params.push(patch.project === null ? null : projects.getProject(patch.project).id);
      }
      if (patch.status !== undefined) {
        sets.push("status = ?");
        params.push(checkStatus(patch.status));
      }
      if (patch.tags !== undefined) {
        sets.push("tags = ?");
        params.push(serializeTags(normalizeTags(patch.tags)));
      }
      sets.push("updated_at = ?");
      params.push(new Date().toISOString(), existing.id);

      db.prepare(`UPDATE project_ideas SET ${sets.join(", ")} WHERE id = ?`).run(...params);
      return mustGet(id);
    },

    findIdeas(filters = {}) {
      const projectId = filters.project ? projects.getProject(filters.project).id : undefined;
      const tag = filters.tag ? normalizeTags([filters.tag])[0] : undefined;
      const status = filters.status ? checkStatus(filters.status) : undefined;
      const { limit, offset } = pageOf(filters.limit, filters.offset);

      const where = buildWhere({
        textColumns: ["t.title", "t.description", "t.tags"],
        query: filters.query,
        projectId,
        tag,
        status,
      });
      const total = (
        db.prepare(`SELECT COUNT(*) AS n FROM project_ideas t ${where.sql}`).get(...where.params) as { n: number }
      ).n;
      const rows = db
        .prepare(`${SELECT} ${where.sql} ORDER BY t.updated_at DESC, t.id DESC LIMIT ? OFFSET ?`)
        .all(...where.params, limit, offset) as unknown as IdeaRow[];

      return { ideas: rows.map(toIdea), total, offset };
    },
  };
}
