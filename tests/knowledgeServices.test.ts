import { afterEach, beforeEach, describe, expect, it } from "vitest";
import path from "node:path";
import { openDatabase } from "../src/database/connection.js";
import { createDbServices, type DbServices } from "../src/services/container.js";
import { IDEA_STATUSES } from "../src/services/ideaService.js";
import { MAX_NOTE_CHARS } from "../src/services/noteService.js";
import { UserFacingError } from "../src/utils/errors.js";
import { cleanupTemp, makeTempDir, writeFiles } from "./helpers.js";

let s: DbServices;
let appDir: string;

beforeEach(() => {
  const base = makeTempDir();
  appDir = path.join(base, "my-app");
  writeFiles(appDir, { "README.md": "x" });
  s = createDbServices(openDatabase(":memory:"));
  s.projects.registerProject({ localPath: appDir, name: "app" });
});

afterEach(cleanupTemp);

const rejects = (fn: () => unknown, pattern: RegExp) => {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(UserFacingError);
    expect((err as Error).message).toMatch(pattern);
    return;
  }
  throw new Error("Expected a UserFacingError");
};

describe("noteService", () => {
  it("saves and retrieves a note with project and tags", () => {
    const note = s.notes.saveNote({
      title: "  Use Zod  ",
      content: "Chose Zod because it infers types.",
      project: "app",
      tags: ["TypeScript", "validation"],
    });
    expect(note).toMatchObject({
      title: "Use Zod",
      projectName: "app",
      tags: ["typescript", "validation"],
    });
    expect(note.projectId).toBeGreaterThan(0);
    expect(note.createdAt).toBe(note.updatedAt);
    expect(s.notes.getNote(note.id)).toEqual(note);
  });

  it("allows a note with no project and no tags", () => {
    const note = s.notes.saveNote({ title: "General", content: "Anything" });
    expect(note).toMatchObject({ projectId: null, projectName: null, tags: [] });
  });

  it("links by project id as well as by name", () => {
    const id = s.projects.getProject("app").id;
    expect(s.notes.saveNote({ title: "t", content: "c", project: String(id) }).projectName).toBe("app");
  });

  it("validates input", () => {
    rejects(() => s.notes.saveNote({ title: "  ", content: "c" }), /Title cannot be empty/);
    rejects(() => s.notes.saveNote({ title: "t", content: "" }), /Content cannot be empty/);
    rejects(() => s.notes.saveNote({ title: "t".repeat(201), content: "c" }), /Title is too long/);
    rejects(() => s.notes.saveNote({ title: "t", content: "c".repeat(MAX_NOTE_CHARS + 1) }), /Content is too long/);
    rejects(() => s.notes.saveNote({ title: "t", content: "c", project: "ghost" }), /No registered project/);
    rejects(() => s.notes.saveNote({ title: "t", content: "c", tags: ['bad"tag'] }), /Invalid tag/);
    expect(s.notes.findNotes().total).toBe(0); // nothing half-saved
  });

  it("reports a missing note helpfully", () => {
    rejects(() => s.notes.getNote(999), /No note with id 999/);
  });

  it("updates only the fields provided and refreshes updated_at", async () => {
    const note = s.notes.saveNote({ title: "Old", content: "Old body", project: "app", tags: ["a"] });
    await new Promise((r) => setTimeout(r, 5));
    const updated = s.notes.updateNote(note.id, { content: "New body" });
    expect(updated).toMatchObject({ title: "Old", content: "New body", projectName: "app", tags: ["a"] });
    expect(updated.createdAt).toBe(note.createdAt);
    expect(updated.updatedAt > note.updatedAt).toBe(true);
  });

  it("can change tags, relink a project and unlink it with null", () => {
    const note = s.notes.saveNote({ title: "n", content: "c", project: "app", tags: ["a"] });
    expect(s.notes.updateNote(note.id, { tags: ["b", "c"] }).tags).toEqual(["b", "c"]);
    expect(s.notes.updateNote(note.id, { tags: [] }).tags).toEqual([]);
    expect(s.notes.updateNote(note.id, { project: null }).projectId).toBeNull();
    expect(s.notes.updateNote(note.id, { project: "app" }).projectName).toBe("app");
  });

  it("rejects empty updates, bad values and unknown ids without changing anything", () => {
    const note = s.notes.saveNote({ title: "keep", content: "keep" });
    rejects(() => s.notes.updateNote(note.id, {}), /Nothing to update/);
    rejects(() => s.notes.updateNote(note.id, { title: " " }), /Title cannot be empty/);
    rejects(() => s.notes.updateNote(note.id, { project: "ghost" }), /No registered project/);
    rejects(() => s.notes.updateNote(999, { title: "x" }), /No note with id 999/);
    expect(s.notes.getNote(note.id).title).toBe("keep");
  });

  describe("listTags", () => {
    it("returns nothing when there are no notes or no tags", () => {
      expect(s.notes.listTags()).toEqual([]);
      s.notes.saveNote({ title: "plain", content: "c" });
      expect(s.notes.listTags()).toEqual([]);
    });

    it("counts each tag once per note and sorts by count, then name", () => {
      s.notes.saveNote({ title: "1", content: "c", tags: ["zeta", "alpha"] });
      s.notes.saveNote({ title: "2", content: "c", tags: ["alpha", "ALPHA", "beta"] }); // duplicates collapse
      s.notes.saveNote({ title: "3", content: "c", tags: ["beta", "gamma"] });
      expect(s.notes.listTags()).toEqual([
        { tag: "alpha", count: 2 },
        { tag: "beta", count: 2 },
        { tag: "gamma", count: 1 },
        { tag: "zeta", count: 1 },
      ]);
    });

    it("reflects tag changes made by updates", () => {
      const note = s.notes.saveNote({ title: "n", content: "c", tags: ["old"] });
      s.notes.updateNote(note.id, { tags: ["new"] });
      expect(s.notes.listTags()).toEqual([{ tag: "new", count: 1 }]);
    });

    it("ignores tags on ideas (only notes are counted)", () => {
      s.ideas.saveIdea({ title: "idea", tags: ["idea-only"] });
      expect(s.notes.listTags()).toEqual([]);
    });
  });

  describe("finding notes", () => {
    it("lists newest first and pages", async () => {
      for (const t of ["one", "two", "three"]) {
        s.notes.saveNote({ title: t, content: `body ${t}` });
        await new Promise((r) => setTimeout(r, 3));
      }
      const all = s.notes.findNotes();
      expect(all.notes.map((n) => n.title)).toEqual(["three", "two", "one"]);
      expect(all.total).toBe(3);

      const page = s.notes.findNotes({ limit: 2, offset: 1 });
      expect(page.notes.map((n) => n.title)).toEqual(["two", "one"]);
      expect(page.total).toBe(3);
      expect(page.offset).toBe(1);
    });

    it("searches title, content and tags with all-words matching", () => {
      s.notes.saveNote({ title: "Auth flow", content: "Used JWT with refresh tokens", tags: ["security"] });
      s.notes.saveNote({ title: "Layout bug", content: "Flexbox gap issue on Android", tags: ["react-native"] });
      expect(s.notes.findNotes({ query: "jwt" }).notes.map((n) => n.title)).toEqual(["Auth flow"]);
      expect(s.notes.findNotes({ query: "AUTH jwt" }).total).toBe(1);
      expect(s.notes.findNotes({ query: "auth android" }).total).toBe(0);
      expect(s.notes.findNotes({ query: "security" }).total).toBe(1); // matches tags
      expect(s.notes.findNotes({ query: "flexbox" }).notes[0]!.title).toBe("Layout bug");
    });

    it("filters by project and exact tag", () => {
      s.notes.saveNote({ title: "in app", content: "c", project: "app", tags: ["react"] });
      s.notes.saveNote({ title: "loose", content: "c", tags: ["react-native"] });
      expect(s.notes.findNotes({ project: "app" }).notes.map((n) => n.title)).toEqual(["in app"]);
      expect(s.notes.findNotes({ tag: "react" }).notes.map((n) => n.title)).toEqual(["in app"]);
      expect(s.notes.findNotes({ tag: "React-Native" }).notes.map((n) => n.title)).toEqual(["loose"]);
      rejects(() => s.notes.findNotes({ project: "ghost" }), /No registered project/);
    });

    it("keeps SQL metacharacters inert in titles, content and queries", () => {
      const evil = "x'); DROP TABLE development_notes; --";
      s.notes.saveNote({ title: evil, content: "100% safe_ok" });
      expect(s.notes.findNotes({ query: evil }).total).toBe(1);
      expect(s.notes.findNotes({ query: "100%" }).total).toBe(1);
      expect(s.notes.findNotes({ query: "safe_ok" }).total).toBe(1);
      expect(s.notes.findNotes().total).toBe(1);
    });
  });
});

describe("ideaService", () => {
  it("saves an idea with defaults", () => {
    const idea = s.ideas.saveIdea({ title: "Dark mode" });
    expect(idea).toMatchObject({ title: "Dark mode", description: "", status: "Backlog", projectId: null, tags: [] });
  });

  it("saves an idea with every field", () => {
    const idea = s.ideas.saveIdea({
      title: "Offline mode",
      description: "Cache data locally",
      project: "app",
      status: "Planned",
      tags: ["Mobile"],
    });
    expect(idea).toMatchObject({ projectName: "app", status: "Planned", tags: ["mobile"] });
  });

  it("validates input and status", () => {
    rejects(() => s.ideas.saveIdea({ title: " " }), /Title cannot be empty/);
    rejects(() => s.ideas.saveIdea({ title: "t", status: "Done" as never }), /Invalid status "Done"/);
    rejects(() => s.ideas.saveIdea({ title: "t", project: "ghost" }), /No registered project/);
    rejects(() => s.ideas.saveIdea({ title: "t", description: "d".repeat(10_001) }), /too long/);
    expect(s.ideas.findIdeas().total).toBe(0);
  });

  it("supports every documented status", () => {
    for (const status of IDEA_STATUSES) {
      expect(s.ideas.saveIdea({ title: `idea ${status}`, status }).status).toBe(status);
    }
    expect(IDEA_STATUSES).toEqual(["Backlog", "Planned", "In Progress", "Completed", "Archived"]);
  });

  it("updates status, description, project and tags", () => {
    const idea = s.ideas.saveIdea({ title: "Search", tags: ["x"] });
    const moved = s.ideas.updateIdea(idea.id, { status: "In Progress", description: "Use LIKE", project: "app" });
    expect(moved).toMatchObject({ status: "In Progress", description: "Use LIKE", projectName: "app", title: "Search" });
    expect(s.ideas.updateIdea(idea.id, { project: null, tags: [] })).toMatchObject({ projectId: null, tags: [] });
  });

  it("rejects bad updates", () => {
    const idea = s.ideas.saveIdea({ title: "keep" });
    rejects(() => s.ideas.updateIdea(idea.id, {}), /Nothing to update/);
    rejects(() => s.ideas.updateIdea(idea.id, { status: "Nope" as never }), /Invalid status/);
    rejects(() => s.ideas.updateIdea(999, { title: "x" }), /No idea with id 999/);
    expect(s.ideas.getIdea(idea.id).title).toBe("keep");
  });

  it("filters and searches by status, project, tag and words", () => {
    s.ideas.saveIdea({ title: "Voice input", description: "Dictate notes", status: "Backlog", tags: ["ai"] });
    s.ideas.saveIdea({ title: "Export PDF", description: "Resume export", status: "Planned", project: "app" });
    s.ideas.saveIdea({ title: "Old thing", status: "Archived", project: "app", tags: ["ai"] });

    expect(s.ideas.findIdeas({ status: "Backlog" }).ideas.map((i) => i.title)).toEqual(["Voice input"]);
    expect(s.ideas.findIdeas({ project: "app" }).total).toBe(2);
    expect(s.ideas.findIdeas({ tag: "ai" }).total).toBe(2);
    expect(s.ideas.findIdeas({ query: "dictate" }).ideas[0]!.title).toBe("Voice input");
    expect(s.ideas.findIdeas({ query: "export", status: "Planned", project: "app" }).total).toBe(1);
    expect(s.ideas.findIdeas({ query: "export", status: "Backlog" }).total).toBe(0);
    rejects(() => s.ideas.findIdeas({ status: "Nope" as never }), /Invalid status/);
  });
});

describe("database integrity", () => {
  it("rejects a note pointing at a project that does not exist (foreign key)", () => {
    const db = openDatabase(":memory:");
    expect(() =>
      db
        .prepare("INSERT INTO development_notes (title, content, project_id, created_at, updated_at) VALUES ('t','c',999,'x','x')")
        .run(),
    ).toThrow(/FOREIGN KEY/i);
  });

  it("rejects an invalid idea status at the database level (CHECK constraint)", () => {
    const db = openDatabase(":memory:");
    expect(() =>
      db.prepare("INSERT INTO project_ideas (title, status, created_at, updated_at) VALUES ('t','Bogus','x','x')").run(),
    ).toThrow(/CHECK/i);
  });

  it("unlinks (not deletes) notes when their project row is removed", () => {
    const db = openDatabase(":memory:");
    const services = createDbServices(db);
    const { project } = services.projects.registerProject({ localPath: makeTempDir(), name: "temp" });
    const note = services.notes.saveNote({ title: "n", content: "c", project: "temp" });
    db.prepare("DELETE FROM projects WHERE id = ?").run(project.id);
    expect(services.notes.getNote(note.id).projectId).toBeNull();
  });
});
