import type { Evidence, EvidencePage } from "../services/evidenceService.js";
import { snippet } from "./knowledgeFormat.js";

const skillText = (skills: string[]) => (skills.length ? skills.join(", ") : "none");

export function formatEvidence(e: Evidence): string {
  return [
    `Evidence ${e.id}: ${e.title}`,
    `Project: ${e.projectName ?? "none"} | Skills: ${skillText(e.skills)} | Work done: ${e.dateRecorded}`,
    "",
    "What was done:",
    e.description,
    "",
    "Supporting details:",
    e.supportingDetails || "(none recorded)",
  ].join("\n");
}

export function formatEvidenceSaved(e: Evidence, verb: "Saved" | "Updated"): string {
  return `${verb} resume evidence ${e.id}: "${e.title}" (project: ${e.projectName ?? "none"}; skills: ${skillText(e.skills)}; work done: ${e.dateRecorded})`;
}

export function formatEvidencePage(page: EvidencePage, query?: string): string {
  if (page.total === 0) return query ? `No resume evidence matches "${query}".` : "No resume evidence found.";
  const lines = page.items.map((e) =>
    [
      `- [${e.id}] ${e.title}`,
      `  project: ${e.projectName ?? "none"} | skills: ${skillText(e.skills)} | work done: ${e.dateRecorded}`,
      `  ${snippet(e.description, query)}`,
    ].join("\n"),
  );
  const to = page.offset + page.items.length;
  const more = to < page.total ? ` Use offset ${to} to see more.` : "";
  return `${lines.join("\n")}\n\nShowing ${page.offset + 1}-${to} of ${page.total} evidence items.${more} Use get_resume_evidence for the full details.`;
}

/**
 * Rules that travel with every resume proposal. The server cannot force the
 * model to obey them, but it states them next to the facts every time, and
 * it never edits a resume file itself.
 */
export const RESUME_GUARDRAILS = [
  "RULES FOR USING THIS EVIDENCE (follow all of them):",
  "1. Use ONLY the facts in the evidence items above. Do not add anything that is not written there.",
  "2. Do NOT invent metrics, percentages, user counts, team sizes, dates, employers, job titles or technologies. If a number is not in the evidence, do not write one.",
  "3. Do not make the work sound bigger than the evidence shows (for example, do not turn 'helped' into 'led').",
  "4. Cite the evidence id, like [E3], after each suggested bullet so the user can check it.",
  "5. If the evidence is too thin for what was asked, say so and ask the user for the missing facts instead of guessing. Offer to save them with save_resume_evidence.",
  "6. These are SUGGESTIONS only. Show them to the user and wait for approval. Do not edit any resume file unless the user explicitly approves that exact change.",
].join("\n");

export function formatResumeProposal(page: EvidencePage, focus?: string): string {
  const header = focus ? `Resume update request: ${focus}` : "Resume update request (no specific focus given)";

  if (page.total === 0) {
    return [
      header,
      "",
      "No matching resume evidence is recorded, so there is nothing to ground a suggestion on.",
      "Do NOT write resume bullets from guesswork. Ask the user what they did and how it can be shown (numbers, links, outcomes), then offer to save it with save_resume_evidence.",
    ].join("\n");
  }

  const items = page.items.map((e) =>
    [
      `[E${e.id}] ${e.title}`,
      `  project: ${e.projectName ?? "none"} | skills: ${skillText(e.skills)} | work done: ${e.dateRecorded}`,
      `  what was done: ${e.description.replace(/\s+/g, " ")}`,
      `  supporting details: ${e.supportingDetails ? e.supportingDetails.replace(/\s+/g, " ") : "(none recorded)"}`,
    ].join("\n"),
  );
  const partial =
    page.total > page.items.length
      ? `\n(${page.total - page.items.length} more matching items were not included. Narrow the request by project or skill, or use search_resume_evidence.)`
      : "";

  return [
    header,
    "",
    `EVIDENCE (${page.items.length} of ${page.total} matching items, most recent work first):`,
    items.join("\n\n"),
    partial,
    "",
    RESUME_GUARDRAILS,
  ].join("\n");
}
