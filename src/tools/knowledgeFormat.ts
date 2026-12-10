import { searchWords } from "../database/queryHelpers.js";
import type { Idea, IdeaPage } from "../services/ideaService.js";
import type { Note, NotePage, TagCount } from "../services/noteService.js";

const day = (iso: string) => iso.slice(0, 10);
const tagText = (tags: string[]) => (tags.length ? tags.join(", ") : "none");

/** A short excerpt, centred on the first query word if there is one. */
export function snippet(text: string, query?: string, length = 160): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= length) return flat;
  const lower = flat.toLowerCase();
  const hit = searchWords(query ?? "")
    .map((w) => lower.indexOf(w))
    .filter((i) => i >= 0)
    .sort((a, b) => a - b)[0];
  const start = hit === undefined ? 0 : Math.max(0, hit - 40);
  const end = Math.min(flat.length, start + length);
  return `${start > 0 ? "..." : ""}${flat.slice(start, end)}${end < flat.length ? "..." : ""}`;
}

function pageNote(shown: number, total: number, offset: number, noun: string): string {
  if (total === 0) return "";
  const from = offset + 1;
  const to = offset + shown;
  const more = to < total ? ` Use offset ${to} to see more.` : "";
  return `Showing ${from}-${to} of ${total} ${noun}.${more}`;
}

// ------------------------------------------------------------------- notes

export function formatNote(n: Note): string {
  return [
    `Note ${n.id}: ${n.title}`,
    `Project: ${n.projectName ?? "none"} | Tags: ${tagText(n.tags)}`,
    `Created: ${day(n.createdAt)} | Updated: ${day(n.updatedAt)}`,
    "",
    n.content,
  ].join("\n");
}

export function formatNoteSaved(n: Note, verb: "Saved" | "Updated"): string {
  return `${verb} note ${n.id}: "${n.title}" (project: ${n.projectName ?? "none"}; tags: ${tagText(n.tags)})`;
}

export function formatTagCounts(tags: TagCount[]): string {
  if (tags.length === 0) return "No tags are in use yet.";
  const lines = tags.map((t) => `${t.tag}: ${t.count} ${t.count === 1 ? "note" : "notes"}`);
  return `${tags.length} tag(s) in use:\n${lines.join("\n")}`;
}

export function formatNotePage(page: NotePage, query?: string): string {
  if (page.total === 0) return query ? `No notes match "${query}".` : "No notes found.";
  const lines = page.notes.map((n) =>
    [
      `- [${n.id}] ${n.title}`,
      `  project: ${n.projectName ?? "none"} | tags: ${tagText(n.tags)} | updated ${day(n.updatedAt)}`,
      `  ${snippet(n.content, query)}`,
    ].join("\n"),
  );
  return `${lines.join("\n")}\n\n${pageNote(page.notes.length, page.total, page.offset, "notes")} Use get_development_note for the full text.`;
}

// ------------------------------------------------------------------- ideas

export function formatIdea(i: Idea): string {
  return [
    `Idea ${i.id}: ${i.title}`,
    `Status: ${i.status} | Project: ${i.projectName ?? "none"} | Tags: ${tagText(i.tags)}`,
    `Created: ${day(i.createdAt)} | Updated: ${day(i.updatedAt)}`,
    "",
    i.description || "(no description)",
  ].join("\n");
}

export function formatIdeaSaved(i: Idea, verb: "Saved" | "Updated"): string {
  return `${verb} idea ${i.id}: "${i.title}" [${i.status}] (project: ${i.projectName ?? "none"}; tags: ${tagText(i.tags)})`;
}

export function formatIdeaPage(page: IdeaPage, query?: string): string {
  if (page.total === 0) return query ? `No ideas match "${query}".` : "No ideas found.";
  const lines = page.ideas.map((i) =>
    [
      `- [${i.id}] ${i.title} [${i.status}]`,
      `  project: ${i.projectName ?? "none"} | tags: ${tagText(i.tags)} | updated ${day(i.updatedAt)}`,
      ...(i.description ? [`  ${snippet(i.description, query)}`] : []),
    ].join("\n"),
  );
  return `${lines.join("\n")}\n\n${pageNote(page.ideas.length, page.total, page.offset, "ideas")}`;
}
