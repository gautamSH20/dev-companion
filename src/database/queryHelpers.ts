import type { SQLInputValue } from "node:sqlite";

/**
 * Helpers for building safe SQL filters. User text only ever travels as bound
 * parameters (?), never inside the SQL string. Column names come from our own
 * constants, never from user input.
 */

/** Makes %, _ and \ literal inside a LIKE pattern (used with ESCAPE '\'). */
export function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, "\\$&");
}

/** Splits a search query into unique lowercase words (max 8). */
export function searchWords(query: string, max = 8): string[] {
  return [...new Set(query.toLowerCase().split(/\s+/).filter(Boolean))].slice(0, max);
}

export interface FilterOptions {
  /** Columns searched for each word, e.g. ["t.title", "t.content", "t.tags"]. Alias the table as `t`. */
  textColumns: string[];
  query?: string;
  projectId?: number;
  /** An already-normalized tag; matched exactly (so "react" does not match "react-native"). */
  tag?: string;
  /** Column holding the JSON array that `tag` is matched against. Defaults to "t.tags". */
  tagColumn?: string;
  status?: string;
}

/** Builds a WHERE clause: every query word must match at least one text column (AND). */
export function buildWhere(options: FilterOptions): { sql: string; params: SQLInputValue[] } {
  const clauses: string[] = [];
  const params: SQLInputValue[] = [];

  for (const word of searchWords(options.query ?? "")) {
    const pattern = `%${escapeLike(word)}%`;
    clauses.push("(" + options.textColumns.map((c) => `${c} LIKE ? ESCAPE '\\'`).join(" OR ") + ")");
    for (let i = 0; i < options.textColumns.length; i++) params.push(pattern);
  }
  if (options.projectId !== undefined) {
    clauses.push("t.project_id = ?");
    params.push(options.projectId);
  }
  if (options.tag) {
    // Tags are stored as a JSON array, so an exact tag appears as "tag" with its quotes.
    clauses.push(`${options.tagColumn ?? "t.tags"} LIKE ? ESCAPE '\\'`);
    params.push(`%${escapeLike(JSON.stringify(options.tag))}%`);
  }
  if (options.status) {
    clauses.push("t.status = ?");
    params.push(options.status);
  }
  return { sql: clauses.length ? `WHERE ${clauses.join(" AND ")}` : "", params };
}

export const DEFAULT_LIMIT = 20;
export const MAX_LIMIT = 50;

/** Clamps paging values to safe integers. */
export function pageOf(limit?: number, offset?: number): { limit: number; offset: number } {
  const l = Number.isInteger(limit) ? (limit as number) : DEFAULT_LIMIT;
  const o = Number.isInteger(offset) ? (offset as number) : 0;
  return { limit: Math.min(Math.max(l, 1), MAX_LIMIT), offset: Math.max(o, 0) };
}
