import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  MAX_EVIDENCE_DESCRIPTION_CHARS,
  MAX_EVIDENCE_DETAILS_CHARS,
  type EvidenceService,
} from "../services/evidenceService.js";
import { MAX_TITLE_CHARS } from "../services/noteService.js";
import { MAX_TAGS } from "../utils/tags.js";
import { formatEvidence, formatEvidencePage, formatEvidenceSaved, formatResumeProposal } from "./resumeFormat.js";
import { runTool } from "./toolResult.js";

const id = z.number().int().positive().describe("Evidence id, as shown in evidence listings");
const title = z.string().trim().min(1).max(MAX_TITLE_CHARS).describe("Short title of the achievement");
const description = z
  .string()
  .trim()
  .min(1)
  .max(MAX_EVIDENCE_DESCRIPTION_CHARS)
  .describe("What the user actually did, in plain factual words. Do not exaggerate.");
const details = z
  .string()
  .trim()
  .max(MAX_EVIDENCE_DETAILS_CHARS)
  .describe("Proof: real numbers, links, outcomes. Only facts the user stated.");
const project = z.string().trim().min(1).max(100).describe("Project name or id (see list_local_projects)");
const skills = z.array(z.string().trim().min(1).max(30)).max(MAX_TAGS).describe("Skills shown, e.g. ['typescript', 'sqlite']");
const skill = z.string().trim().min(1).max(30).describe("Only evidence showing exactly this skill");
const date = z.string().trim().min(8).max(10).describe("The day the work happened, as YYYY-MM-DD (not in the future)");
const limit = z.number().int().min(1).max(50).default(20).describe("How many items to return (1-50)");
const offset = z.number().int().min(0).default(0).describe("Skip this many items (for paging)");

const readOnly = { readOnlyHint: true, openWorldHint: false } as const;

/** Registers the resume-evidence tools. Thin layer: validate, call service, format. */
export function registerResumeTools(server: McpServer, evidence: EvidenceService): void {
  server.registerTool(
    "save_resume_evidence",
    {
      title: "Save resume evidence",
      description:
        "Saves a factual record of something the user achieved, to support future resume updates: what was done, " +
        "which skills it shows, and proof (numbers, links, outcomes). Record only what the user states; never " +
        "add details or numbers they did not give. Optionally links a registered project. Creates a new record each time.",
      inputSchema: {
        title,
        description,
        project: project.optional(),
        skills: skills.optional(),
        supporting_details: details.optional(),
        date_recorded: date.optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    (args) =>
      runTool("save_resume_evidence", () =>
        formatEvidenceSaved(
          evidence.saveEvidence({
            title: args.title,
            description: args.description,
            project: args.project,
            skills: args.skills,
            supportingDetails: args.supporting_details,
            dateRecorded: args.date_recorded,
          }),
          "Saved",
        ),
      ),
  );

  server.registerTool(
    "get_resume_evidence",
    {
      title: "Get resume evidence",
      description: "Returns the full details of one resume evidence record by id.",
      inputSchema: { id },
      annotations: readOnly,
    },
    ({ id }) => runTool("get_resume_evidence", () => formatEvidence(evidence.getEvidence(id))),
  );

  server.registerTool(
    "search_resume_evidence",
    {
      title: "Search resume evidence",
      description:
        "Searches saved resume evidence. Every word in the query must appear in the title, description, " +
        "supporting details or skills (case-insensitive). Query is optional: without it, lists evidence, most " +
        "recent work first. Optionally filter by project or exact skill.",
      inputSchema: {
        query: z.string().trim().min(2).max(200).optional().describe("Words to look for (2-200 characters)"),
        project: project.optional(),
        skill: skill.optional(),
        limit,
        offset,
      },
      annotations: readOnly,
    },
    (args) => runTool("search_resume_evidence", () => formatEvidencePage(evidence.findEvidence(args), args.query)),
  );

  server.registerTool(
    "update_resume_evidence",
    {
      title: "Update resume evidence",
      description:
        "Changes an existing evidence record: any of title, description, project link, skills, supporting " +
        "details or date. Fields you leave out stay unchanged; a field you change is replaced. Pass project as " +
        "null to unlink it. Cannot delete records. Use it only when the user asks to correct or extend a record.",
      inputSchema: {
        id,
        title: title.optional(),
        description: description.optional(),
        project: project.nullable().optional(),
        skills: skills.optional(),
        supporting_details: details.optional(),
        date_recorded: date.optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    ({ id, supporting_details, date_recorded, ...rest }) =>
      runTool("update_resume_evidence", () =>
        formatEvidenceSaved(
          evidence.updateEvidence(id, { ...rest, supportingDetails: supporting_details, dateRecorded: date_recorded }),
          "Updated",
        ),
      ),
  );

  server.registerTool(
    "propose_resume_update",
    {
      title: "Gather evidence for a resume update",
      description:
        "Use this BEFORE suggesting any resume wording. It returns the user's recorded evidence that matches " +
        "(optionally filtered by project, skill or words) together with strict rules: use only these facts, " +
        "invent no metrics, cite evidence ids, and get the user's approval. It does not edit any file. " +
        "Write suggestions from the returned evidence only, and show them to the user for approval.",
      inputSchema: {
        focus: z
          .string()
          .trim()
          .max(300)
          .optional()
          .describe("What the user wants to update, e.g. 'the bullets for my backend skills'. Not used as a filter."),
        project: project.optional(),
        skill: skill.optional(),
        query: z.string().trim().min(2).max(200).optional().describe("Words that must appear in the evidence"),
        limit: z.number().int().min(1).max(30).default(15).describe("Maximum evidence items to include (1-30)"),
      },
      annotations: readOnly,
    },
    (args) =>
      runTool("propose_resume_update", () =>
        formatResumeProposal(
          evidence.findEvidence({ project: args.project, skill: args.skill, query: args.query, limit: args.limit }),
          args.focus,
        ),
      ),
  );
}
