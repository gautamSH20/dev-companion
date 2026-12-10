import { afterEach, beforeEach, describe, expect, it } from "vitest";
import path from "node:path";
import { openDatabase } from "../src/database/connection.js";
import { createDbServices, type DbServices } from "../src/services/container.js";
import {
  MAX_EVIDENCE_DESCRIPTION_CHARS,
  MAX_EVIDENCE_DETAILS_CHARS,
  cleanDate,
} from "../src/services/evidenceService.js";
import { UserFacingError } from "../src/utils/errors.js";
import { cleanupTemp, makeTempDir, writeFiles } from "./helpers.js";

let s: DbServices;

beforeEach(() => {
  const appDir = path.join(makeTempDir(), "my-app");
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
  throw new Error("expected the call to be rejected");
};

describe("cleanDate", () => {
  it("accepts real past dates and today", () => {
    expect(cleanDate("2026-03-14")).toBe("2026-03-14");
    expect(cleanDate("2024-02-29")).toBe("2024-02-29"); // leap day
    expect(cleanDate(new Date().toISOString().slice(0, 10))).toBeTruthy();
  });

  it("rejects impossible dates and wrong formats", () => {
    for (const bad of ["2026-02-30", "2025-02-29", "2026-13-01", "2026-00-10", "14-03-2026", "2026/03/14", "yesterday", "2026-3-4", ""]) {
      rejects(() => cleanDate(bad), /Invalid date/);
    }
  });

  it("rejects dates in the future", () => {
    rejects(() => cleanDate("2999-01-01"), /in the future/);
  });
});

describe("saveEvidence / getEvidence", () => {
  it("saves with defaults and reads it back", () => {
    const e = s.evidence.saveEvidence({ title: "Built MCP server", description: "Wrote a STDIO server." });
    expect(e).toMatchObject({
      title: "Built MCP server",
      description: "Wrote a STDIO server.",
      projectName: null,
      skills: [],
      supportingDetails: "",
    });
    expect(e.dateRecorded).toBe(new Date().toISOString().slice(0, 10));
    expect(s.evidence.getEvidence(e.id)).toEqual(e);
  });

  it("links a project, normalises skills and keeps the given date", () => {
    const e = s.evidence.saveEvidence({
      title: "t",
      description: "d",
      project: "APP", // names are case-insensitive
      skills: ["TypeScript", "typescript", "Node.js"],
      supportingDetails: "  21 tools, 220 tests  ",
      dateRecorded: "2026-05-01",
    });
    expect(e.projectName).toBe("app");
    expect(e.skills).toEqual(["typescript", "node.js"]);
    expect(e.supportingDetails).toBe("21 tools, 220 tests");
    expect(e.dateRecorded).toBe("2026-05-01");
  });

  it("rejects empty, oversized and invalid input with clear messages", () => {
    rejects(() => s.evidence.saveEvidence({ title: "  ", description: "d" }), /Title cannot be empty/);
    rejects(() => s.evidence.saveEvidence({ title: "t", description: "" }), /Description cannot be empty/);
    rejects(
      () => s.evidence.saveEvidence({ title: "t", description: "x".repeat(MAX_EVIDENCE_DESCRIPTION_CHARS + 1) }),
      /Description is too long/,
    );
    rejects(
      () => s.evidence.saveEvidence({ title: "t", description: "d", supportingDetails: "x".repeat(MAX_EVIDENCE_DETAILS_CHARS + 1) }),
      /Supporting details is too long/,
    );
    rejects(() => s.evidence.saveEvidence({ title: "t", description: "d", skills: ["bad\"skill"] }), /Invalid tag/);
    rejects(() => s.evidence.saveEvidence({ title: "t", description: "d", project: "nope" }), /nope/);
    rejects(() => s.evidence.saveEvidence({ title: "t", description: "d", dateRecorded: "2999-01-01" }), /future/);
  });

  it("explains a missing id", () => {
    rejects(() => s.evidence.getEvidence(999), /No resume evidence with id 999/);
  });
});

describe("updateEvidence", () => {
  it("changes only the given fields and bumps updated_at", async () => {
    const e = s.evidence.saveEvidence({ title: "old", description: "keep me", skills: ["sql"], project: "app" });
    await new Promise((r) => setTimeout(r, 5));
    const u = s.evidence.updateEvidence(e.id, { title: "new", supportingDetails: "proof" });
    expect(u).toMatchObject({ title: "new", description: "keep me", skills: ["sql"], projectName: "app", supportingDetails: "proof" });
    expect(u.updatedAt > e.updatedAt).toBe(true);
    expect(u.createdAt).toBe(e.createdAt);
  });

  it("unlinks a project with null and leaves it alone when omitted", () => {
    const e = s.evidence.saveEvidence({ title: "t", description: "d", project: "app" });
    expect(s.evidence.updateEvidence(e.id, { title: "t2" }).projectName).toBe("app");
    expect(s.evidence.updateEvidence(e.id, { project: null }).projectName).toBeNull();
  });

  it("can clear supporting details and replace skills", () => {
    const e = s.evidence.saveEvidence({ title: "t", description: "d", skills: ["a"], supportingDetails: "x" });
    const u = s.evidence.updateEvidence(e.id, { supportingDetails: "", skills: [] });
    expect(u.supportingDetails).toBe("");
    expect(u.skills).toEqual([]);
  });

  it("rejects an empty patch, a bad date and a missing id", () => {
    const e = s.evidence.saveEvidence({ title: "t", description: "d" });
    rejects(() => s.evidence.updateEvidence(e.id, {}), /Nothing to update/);
    rejects(() => s.evidence.updateEvidence(e.id, { dateRecorded: "2026-02-30" }), /Invalid date/);
    rejects(() => s.evidence.updateEvidence(e.id, { title: " " }), /Title cannot be empty/);
    rejects(() => s.evidence.updateEvidence(999, { title: "x" }), /No resume evidence/);
    expect(s.evidence.getEvidence(e.id).title).toBe("t"); // failed updates changed nothing
  });
});

describe("findEvidence", () => {
  beforeEach(() => {
    s.evidence.saveEvidence({ title: "Old API work", description: "Built a REST API", skills: ["node.js"], dateRecorded: "2025-01-10" });
    s.evidence.saveEvidence({
      title: "SQLite migrations",
      description: "Added versioned migrations",
      supportingDetails: "4 migrations, all tested",
      skills: ["sqlite", "typescript"],
      project: "app",
      dateRecorded: "2026-06-01",
    });
    s.evidence.saveEvidence({ title: "React Native screens", description: "Built login screens", skills: ["react", "react-native"], dateRecorded: "2026-03-01" });
  });

  it("lists most recent work first (by date done, not date saved)", () => {
    expect(s.evidence.findEvidence().items.map((e) => e.title)).toEqual([
      "SQLite migrations",
      "React Native screens",
      "Old API work",
    ]);
  });

  it("requires every query word to match somewhere", () => {
    expect(s.evidence.findEvidence({ query: "migrations tested" }).items).toHaveLength(1); // title + details
    expect(s.evidence.findEvidence({ query: "migrations banana" }).total).toBe(0);
    expect(s.evidence.findEvidence({ query: "SQLITE" }).total).toBe(1); // case-insensitive, matches skills
  });

  it("filters by project and by exact skill", () => {
    expect(s.evidence.findEvidence({ project: "app" }).items.map((e) => e.title)).toEqual(["SQLite migrations"]);
    expect(s.evidence.findEvidence({ skill: "react" }).items.map((e) => e.title)).toEqual(["React Native screens"]); // not react-native twice
    expect(s.evidence.findEvidence({ skill: "REACT-NATIVE" }).total).toBe(1);
    expect(s.evidence.findEvidence({ skill: "rea" }).total).toBe(0); // exact, not a prefix
  });

  it("does not let skill search read the notes tags column (uses skills only)", () => {
    s.notes.saveNote({ title: "n", content: "c", tags: ["only-on-note"] });
    expect(s.evidence.findEvidence({ skill: "only-on-note" }).total).toBe(0);
  });

  it("pages with a total", () => {
    const page = s.evidence.findEvidence({ limit: 2, offset: 1 });
    expect(page.total).toBe(3);
    expect(page.items.map((e) => e.title)).toEqual(["React Native screens", "Old API work"]);
  });

  it("treats LIKE wildcards and SQL-looking text as plain text", () => {
    expect(s.evidence.findEvidence({ query: "%%" }).total).toBe(0);
    expect(s.evidence.findEvidence({ query: "'; DROP TABLE resume_evidence; --" }).total).toBe(0);
    expect(s.evidence.findEvidence().total).toBe(3);
  });
});

describe("deleting a project", () => {
  it("keeps the evidence and unlinks it (ON DELETE SET NULL)", () => {
    const db = openDatabase(":memory:");
    const svc = createDbServices(db);
    const dir = path.join(makeTempDir(), "p");
    writeFiles(dir, { "a.txt": "x" });
    const { project } = svc.projects.registerProject({ localPath: dir, name: "p" });
    const e = svc.evidence.saveEvidence({ title: "t", description: "d", project: "p" });
    expect(svc.evidence.getEvidence(e.id).projectName).toBe("p"); // linked before the delete
    db.prepare("DELETE FROM projects WHERE id = ?").run(project.id);
    expect(svc.evidence.getEvidence(e.id).projectName).toBeNull();
    db.close();
  });
});
