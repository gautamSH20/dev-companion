import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { UserFacingError } from "../utils/errors.js";
import { isValidRepoSlug } from "../utils/validation.js";
import {
  type FileContent,
  type SearchResult,
  findDocs,
  listTree,
  openRegisteredRoot,
  readTextFile,
  resolveRegistrableRoot,
  searchFiles,
} from "./projectFiles.js";

export interface Project {
  id: number;
  name: string;
  description: string | null;
  githubUrl: string | null;
  localPath: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectOverview {
  project: Project;
  tree: string[];
  treeTruncated: boolean;
  docs: string[];
}

export interface RegisterInput {
  localPath: string;
  name?: string;
  description?: string;
  /** "owner/repo" */
  githubRepo?: string;
}

export interface ProjectService {
  registerProject(input: RegisterInput): { project: Project; created: boolean };
  listProjects(): Project[];
  getProject(ref: string): Project;
  getOverview(ref: string): ProjectOverview;
  searchProjectFiles(ref: string, query: string): { project: Project; result: SearchResult };
  readProjectFile(ref: string, relPath: string): { project: Project; file: FileContent };
}

interface ProjectRow {
  id: number;
  name: string;
  description: string | null;
  github_url: string | null;
  local_path: string | null;
  created_at: string;
  updated_at: string;
}

const toProject = (r: ProjectRow): Project => ({
  id: r.id,
  name: r.name,
  description: r.description,
  githubUrl: r.github_url,
  localPath: r.local_path,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

/** All SQL uses bound parameters (?), never string concatenation. */
export function createProjectService(db: DatabaseSync): ProjectService {
  const one = (sql: string, ...params: Array<string | number>): Project | undefined => {
    const row = db.prepare(sql).get(...params) as unknown as ProjectRow | undefined;
    return row ? toProject(row) : undefined;
  };
  const byId = (id: number) => one("SELECT * FROM projects WHERE id = ?", id);
  const byName = (name: string) => one("SELECT * FROM projects WHERE name = ? COLLATE NOCASE", name);
  const byPath = (p: string) => one("SELECT * FROM projects WHERE local_path = ? COLLATE NOCASE", p);
  const byGithub = (url: string) => one("SELECT * FROM projects WHERE github_url = ? COLLATE NOCASE", url);

  function getProject(ref: string): Project {
    const trimmed = ref.trim();
    const found = /^\d+$/.test(trimmed) ? byId(Number(trimmed)) : byName(trimmed);
    if (!found) {
      throw new UserFacingError(
        `No registered project matches "${trimmed}". Use list_local_projects to see registered projects.`,
      );
    }
    return found;
  }

  /** Re-validates the stored folder every time it is used. */
  function rootOf(project: Project): string {
    if (!project.localPath) {
      throw new UserFacingError(`Project "${project.name}" has no local folder registered.`);
    }
    return openRegisteredRoot(project.localPath);
  }

  return {
    registerProject(input) {
      const root = resolveRegistrableRoot(input.localPath);

      let githubUrl: string | null = null;
      if (input.githubRepo) {
        if (!isValidRepoSlug(input.githubRepo)) {
          throw new UserFacingError('github_repo must look like "owner/repo".');
        }
        githubUrl = `https://github.com/${input.githubRepo}`;
      }

      const existing = byPath(root);
      const now = new Date().toISOString();

      if (githubUrl) {
        const owner = byGithub(githubUrl);
        if (owner && owner.id !== existing?.id) {
          throw new UserFacingError(
            `GitHub repository ${input.githubRepo} is already linked to project "${owner.name}" (${owner.localPath ?? "no local folder"}).`,
          );
        }
      }

      if (existing) {
        // Upsert: the same folder is already registered, so update it instead of duplicating.
        const name = input.name?.trim() || existing.name;
        const clash = byName(name);
        if (clash && clash.id !== existing.id) {
          throw new UserFacingError(`Another project is already named "${name}". Choose a different name.`);
        }
        db.prepare(
          "UPDATE projects SET name = ?, description = ?, github_url = ?, updated_at = ? WHERE id = ?",
        ).run(
          name,
          input.description !== undefined ? input.description : existing.description,
          githubUrl ?? existing.githubUrl,
          now,
          existing.id,
        );
        return { project: byId(existing.id)!, created: false };
      }

      const name = input.name?.trim() || path.basename(root);
      if (byName(name)) {
        throw new UserFacingError(`A project named "${name}" already exists. Choose a different name.`);
      }
      const result = db
        .prepare(
          "INSERT INTO projects (name, description, github_url, local_path, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
        )
        .run(name, input.description ?? null, githubUrl, root, now, now);
      return { project: byId(Number(result.lastInsertRowid))!, created: true };
    },

    listProjects() {
      const rows = db.prepare("SELECT * FROM projects ORDER BY name COLLATE NOCASE").all() as unknown as ProjectRow[];
      return rows.map(toProject);
    },

    getProject,

    getOverview(ref) {
      const project = getProject(ref);
      const root = rootOf(project);
      const tree = listTree(root, { maxDepth: 2, maxEntries: 150 });
      return { project, tree: tree.lines, treeTruncated: tree.truncated, docs: findDocs(root) };
    },

    searchProjectFiles(ref, query) {
      const project = getProject(ref);
      return { project, result: searchFiles(rootOf(project), query) };
    },

    readProjectFile(ref, relPath) {
      const project = getProject(ref);
      return { project, file: readTextFile(rootOf(project), relPath) };
    },
  };
}
