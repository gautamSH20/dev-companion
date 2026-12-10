import type { DatabaseSync } from "node:sqlite";
import { createEvidenceService, type EvidenceService } from "./evidenceService.js";
import { createIdeaService, type IdeaService } from "./ideaService.js";
import { createNoteService, type NoteService } from "./noteService.js";
import { createProjectService, type ProjectService } from "./projectService.js";

export interface DbServices {
  projects: ProjectService;
  notes: NoteService;
  ideas: IdeaService;
  evidence: EvidenceService;
}

/** Builds every database-backed service on one connection. Notes, ideas and
 *  evidence need the project service to turn a project name or id into a foreign key. */
export function createDbServices(db: DatabaseSync): DbServices {
  const projects = createProjectService(db);
  return {
    projects,
    notes: createNoteService(db, projects),
    ideas: createIdeaService(db, projects),
    evidence: createEvidenceService(db, projects),
  };
}
