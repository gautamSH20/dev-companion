import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDatabase } from "../src/database/connection.js";
import { createProjectService, type ProjectService } from "../src/services/projectService.js";
import { UserFacingError } from "../src/utils/errors.js";
import { cleanupTemp, linkDir, makeTempDir, writeFiles } from "./helpers.js";

let base: string;
let appDir: string;
let otherDir: string;
let service: ProjectService;

beforeEach(() => {
  base = makeTempDir();
  appDir = path.join(base, "my-app");
  otherDir = path.join(base, "other-app");
  writeFiles(appDir, {
    "README.md": "# My app",
    "src/main.ts": "const marker = 'findme';",
    ".env": "SECRET=abc",
  });
  writeFiles(otherDir, { "index.js": "1" });
  service = createProjectService(openDatabase(":memory:"));
});

afterEach(cleanupTemp);

const failsWith = (fn: () => unknown, pattern: RegExp) => {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(UserFacingError);
    expect((err as Error).message).toMatch(pattern);
    return;
  }
  throw new Error("Expected a UserFacingError");
};

describe("registerProject", () => {
  it("registers a folder, defaulting the name to the folder name", () => {
    const { project, created } = service.registerProject({ localPath: appDir });
    expect(created).toBe(true);
    expect(project).toMatchObject({ name: "my-app", localPath: appDir, githubUrl: null, description: null });
    expect(project.id).toBeGreaterThan(0);
  });

  it("stores name, description and the GitHub link", () => {
    const { project } = service.registerProject({
      localPath: appDir,
      name: "Shop",
      description: "A shop",
      githubRepo: "octo/shop",
    });
    expect(project).toMatchObject({ name: "Shop", description: "A shop", githubUrl: "https://github.com/octo/shop" });
  });

  it("is an upsert: registering the same folder again updates instead of duplicating", () => {
    const first = service.registerProject({ localPath: appDir, name: "One" });
    const second = service.registerProject({ localPath: appDir, name: "Two", githubRepo: "octo/app" });
    expect(second.created).toBe(false);
    expect(second.project.id).toBe(first.project.id);
    expect(second.project).toMatchObject({ name: "Two", githubUrl: "https://github.com/octo/app" });
    expect(service.listProjects()).toHaveLength(1);
  });

  it("keeps existing details when an update omits them", () => {
    service.registerProject({ localPath: appDir, name: "Keep", description: "Desc", githubRepo: "octo/app" });
    const { project } = service.registerProject({ localPath: appDir });
    expect(project).toMatchObject({ name: "Keep", description: "Desc", githubUrl: "https://github.com/octo/app" });
  });

  it("recognises the same folder reached through a link and through different letter case", () => {
    const first = service.registerProject({ localPath: appDir });
    const link = path.join(base, "alias");
    linkDir(appDir, link);
    expect(service.registerProject({ localPath: link }).project.id).toBe(first.project.id);
    if (process.platform === "win32") {
      expect(service.registerProject({ localPath: appDir.toUpperCase() }).project.id).toBe(first.project.id);
    }
    expect(service.listProjects()).toHaveLength(1);
  });

  it("refuses to link one GitHub repo to two different folders", () => {
    service.registerProject({ localPath: appDir, githubRepo: "octo/app" });
    failsWith(
      () => service.registerProject({ localPath: otherDir, githubRepo: "OCTO/APP" }),
      /already linked to project "my-app"/,
    );
    expect(service.listProjects()).toHaveLength(1);
  });

  it("refuses a name already used by another project (case-insensitive)", () => {
    service.registerProject({ localPath: appDir, name: "Shop" });
    failsWith(() => service.registerProject({ localPath: otherDir, name: "shop" }), /already exists/);
    service.registerProject({ localPath: otherDir, name: "Blog" });
    failsWith(() => service.registerProject({ localPath: otherDir, name: "SHOP" }), /already named/);
  });

  it("rejects malformed GitHub repo values", () => {
    for (const bad of ["octo", "octo/", "/app", "a/b/c", "octo/../x", "octo/app?x=1", "oc to/app"]) {
      failsWith(() => service.registerProject({ localPath: appDir, githubRepo: bad }), /owner\/repo/);
    }
  });

  it("rejects unregistrable folders", () => {
    failsWith(() => service.registerProject({ localPath: "relative" }), /absolute/);
    failsWith(() => service.registerProject({ localPath: path.join(base, "missing") }), /does not exist/);
    failsWith(() => service.registerProject({ localPath: path.parse(base).root }), /home folder/);
  });

  it("stores SQL metacharacters in names safely (parameterised queries)", () => {
    const name = "x'); DROP TABLE projects; --";
    service.registerProject({ localPath: appDir, name });
    expect(service.listProjects().map((p) => p.name)).toEqual([name]);
    expect(service.getProject(name).localPath).toBe(appDir);
  });
});

describe("listProjects and getProject", () => {
  it("lists projects sorted by name", () => {
    service.registerProject({ localPath: otherDir, name: "zeta" });
    service.registerProject({ localPath: appDir, name: "Alpha" });
    expect(service.listProjects().map((p) => p.name)).toEqual(["Alpha", "zeta"]);
  });

  it("finds a project by id or by name, ignoring case", () => {
    const { project } = service.registerProject({ localPath: appDir, name: "Shop" });
    expect(service.getProject(String(project.id)).id).toBe(project.id);
    expect(service.getProject("sHoP").id).toBe(project.id);
    expect(service.getProject("  Shop  ").id).toBe(project.id);
  });

  it("explains how to recover when a project is unknown", () => {
    failsWith(() => service.getProject("ghost"), /list_local_projects/);
    failsWith(() => service.getProject("999"), /No registered project/);
  });
});

describe("project file operations", () => {
  beforeEach(() => {
    service.registerProject({ localPath: appDir, name: "app" });
  });

  it("returns an overview with docs and a filtered tree", () => {
    const o = service.getOverview("app");
    expect(o.project.name).toBe("app");
    expect(o.docs).toContain("README.md");
    expect(o.tree.join("\n")).toContain("src/");
    expect(o.tree.join("\n")).not.toContain(".env");
  });

  it("reads and searches files through the registered project", () => {
    expect(service.readProjectFile("app", "src/main.ts").file.text).toContain("findme");
    expect(service.searchProjectFiles("app", "findme").result.hits).toHaveLength(1);
  });

  it("blocks sensitive files and traversal through the service as well", () => {
    failsWith(() => service.readProjectFile("app", ".env"), /blocked/);
    failsWith(() => service.readProjectFile("app", "../other-app/index.js"), /outside the project/);
    expect(service.searchProjectFiles("app", "SECRET=abc").result.hits).toEqual([]);
  });

  it("refuses to operate if the project folder was replaced by a link elsewhere", () => {
    writeFiles(path.join(base, "elsewhere"), { "x.txt": "stolen" });
    const swapped = path.join(base, "swapped-away");
    // Move the registered folder aside and put a junction in its place.
    fs.renameSync(appDir, swapped);
    linkDir(path.join(base, "elsewhere"), appDir);
    failsWith(() => service.readProjectFile("app", "x.txt"), /different location/);
    failsWith(() => service.getOverview("app"), /different location/);
  });

  it("reports a deleted project folder clearly", () => {
    cleanupTemp();
    failsWith(() => service.getOverview("app"), /no longer exists/);
  });
});
