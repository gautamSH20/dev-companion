import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { buildWhere, pageOf } from "../database/queryHelpers.js";
import { UserFacingError } from "../utils/errors.js";
import { normalizeTags, parseTags, serializeTags } from "../utils/tags.js";
import { MAX_TITLE_CHARS } from "./noteService.js";
import type { ProjectService } from "./projectService.js";

export const MAX_EVIDENCE_DESCRIPTION_CHARS = 5_000;
export const MAX_EVIDENCE_DETAILS_CHARS = 10_000;

export interface Evidence {
  id: number;
  title: string;
  description: string;
  projectId: number | null;
  projectName: string | null;
  skills: string[];
  supportingDetails: string;
  /** The day the work happened, YYYY-MM-DD. */
  dateRecorded: string;
  createdAt: string;
  updatedAt: string;
}

export interface EvidenceInput {
  title: string;
  description: string;
  /** Project name or id. */
  project?: string;
  skills?: string[];
  supportingDetails?: string;
  /** YYYY-MM-DD; defaults to today. */
  dateRecorded?: string;
}

export interface EvidencePatch {
  title?: string;
  description?: string;
  /** A project name or id to link; null to unlink; undefined to leave unchanged. */
  project?: string | null;
  skills?: string[];
  supportingDetails?: string;
  dateRecorded?: string;
}

export interface EvidenceFilters {
  /** Words that must each appear in the title, description, details or skills. */
  query?: string;
  project?: string;
  /** Exact skill. */
  skill?: string;
  limit?: number;
  offset?: number;
}

export interface EvidencePage {
  items: Evidence[];
  total: number;
  offset: number;
}

export interface EvidenceService {
  saveEvidence(input: EvidenceInput): Evidence;
  getEvidence(id: number): Evidence;
  updateEvidence(id: number, patch: EvidencePatch): Evidence;
  /** Lists evidence (most recent work first); with `query` it searches. */
  findEvidence(filters?: EvidenceFilters): EvidencePage;
}

interface EvidenceRow {
  id: number;
  title: string;
  description: string;
  project_id: number | null;
  project_name: string | null;
  skills: string;
  supporting_details: string;
  date_recorded: string;
  created_at: string;
  updated_at: string;
}

const SELECT = `
  SELECT t.id, t.title, t.description, t.project_id, p.name AS project_name, t.skills,
         t.supporting_details, t.date_recorded, t.created_at, t.updated_at
  FROM resume_evidence t
  LEFT JOIN projects p ON p.id = t.project_id`;

const toEvidence = (r: EvidenceRow): Evidence => ({
  id: r.id,
  title: r.title,
  description: r.description,
  projectId: r.project_id,
  projectName: r.project_name,
  skills: parseTags(r.skills),
  supportingDetails: r.supporting_details,
  dateRecorded: r.date_recorded,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

function cleanText(value: string, label: string, max: number, required: boolean): string {
  const text = value.trim();
  if (required && !text) throw new UserFacingError(`${label} cannot be empty.`);
  if (text.length > max) throw new UserFacingError(`${label} is too long (${text.length} characters; maximum ${max}).`);
  return text;
}

/** Accepts a real calendar date written YYYY-MM-DD that is not in the future. */
export function cleanDate(value: string): string {
  const text = value.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  const real = match ? new Date(Date.UTC(+match[1]!, +match[2]! - 1, +match[3]!)) : undefined;
  const isReal =
    real !== undefined &&
    real.getUTCFullYear() === +match![1]! &&
    real.getUTCMonth() === +match![2]! - 1 &&
    real.getUTCDate() === +match![3]!;
  if (!isReal) throw new UserFacingError(`Invalid date "${value.slice(0, 20)}". Use the form YYYY-MM-DD, e.g. 2026-03-14.`);
  // One day of slack so a user in a timezone ahead of UTC can record "today".
  const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  if (text > tomorrow) throw new UserFacingError(`The date ${text} is in the future. Evidence records work that already happened.`);
  return text;
}

export function createEvidenceService(db: DatabaseSync, projects: ProjectService): EvidenceService {
  const byId = (id: number): Evidence | undefined => {
    const row = db.prepare(`${SELECT} WHERE t.id = ?`).get(id) as unknown as EvidenceRow | undefined;
    return row ? toEvidence(row) : undefined;
  };
  const mustGet = (id: number): Evidence => {
    const item = byId(id);
    if (!item) throw new UserFacingError(`No resume evidence with id ${id}. Use search_resume_evidence to find one.`);
    return item;
  };

  return {
    saveEvidence(input) {
      const title = cleanText(input.title, "Title", MAX_TITLE_CHARS, true);
      const description = cleanText(input.description, "Description", MAX_EVIDENCE_DESCRIPTION_CHARS, true);
      const details = cleanText(input.supportingDetails ?? "", "Supporting details", MAX_EVIDENCE_DETAILS_CHARS, false);
      const skills = normalizeTags(input.skills);
      const date = input.dateRecorded ? cleanDate(input.dateRecorded) : new Date().toISOString().slice(0, 10);
      const projectId = input.project ? projects.getProject(input.project).id : null;
      const now = new Date().toISOString();

      const result = db
        .prepare(
          `INSERT INTO resume_evidence
             (title, description, project_id, skills, supporting_details, date_recorded, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(title, description, projectId, serializeTags(skills), details, date, now, now);
      return mustGet(Number(result.lastInsertRowid));
    },

    getEvidence: mustGet,

    updateEvidence(id, patch) {
      const existing = mustGet(id);
      if (Object.values(patch).every((v) => v === undefined)) {
        throw new UserFacingError(
          "Nothing to update: provide at least one of title, description, project, skills, supporting_details or date_recorded.",
        );
      }

      // Column names below are fixed strings from this file; only values are bound parameters.
      const sets: string[] = [];
      const params: SQLInputValue[] = [];
      if (patch.title !== undefined) {
        sets.push("title = ?");
        params.push(cleanText(patch.title, "Title", MAX_TITLE_CHARS, true));
      }
      if (patch.description !== undefined) {
        sets.push("description = ?");
        params.push(cleanText(patch.description, "Description", MAX_EVIDENCE_DESCRIPTION_CHARS, true));
      }
      if (patch.project !== undefined) {
        sets.push("project_id = ?");
        params.push(patch.project === null ? null : projects.getProject(patch.project).id);
      }
      if (patch.skills !== undefined) {
        sets.push("skills = ?");
        params.push(serializeTags(normalizeTags(patch.skills)));
      }
      if (patch.supportingDetails !== undefined) {
        sets.push("supporting_details = ?");
        params.push(cleanText(patch.supportingDetails, "Supporting details", MAX_EVIDENCE_DETAILS_CHARS, false));
      }
      if (patch.dateRecorded !== undefined) {
        sets.push("date_recorded = ?");
        params.push(cleanDate(patch.dateRecorded));
      }
      sets.push("updated_at = ?");
      params.push(new Date().toISOString(), existing.id);

      db.prepare(`UPDATE resume_evidence SET ${sets.join(", ")} WHERE id = ?`).run(...params);
      return mustGet(id);
    },

    findEvidence(filters = {}) {
      const projectId = filters.project ? projects.getProject(filters.project).id : undefined;
      const skill = filters.skill ? normalizeTags([filters.skill])[0] : undefined;
      const { limit, offset } = pageOf(filters.limit, filters.offset);

      const where = buildWhere({
        textColumns: ["t.title", "t.description", "t.supporting_details", "t.skills"],
        query: filters.query,
        projectId,
        tag: skill,
        tagColumn: "t.skills",
      });
      const total = (
        db.prepare(`SELECT COUNT(*) AS n FROM resume_evidence t ${where.sql}`).get(...where.params) as { n: number }
      ).n;
      const rows = db
        .prepare(`${SELECT} ${where.sql} ORDER BY t.date_recorded DESC, t.id DESC LIMIT ? OFFSET ?`)
        .all(...where.params, limit, offset) as unknown as EvidenceRow[];

      return { items: rows.map(toEvidence), total, offset };
    },
  };
}
