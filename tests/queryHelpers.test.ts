import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { MAX_LIMIT, buildWhere, escapeLike, pageOf, searchWords } from "../src/database/queryHelpers.js";
import { UserFacingError } from "../src/utils/errors.js";
import { MAX_TAGS, normalizeTags, parseTags, serializeTags } from "../src/utils/tags.js";
import { snippet } from "../src/tools/knowledgeFormat.js";

describe("escapeLike", () => {
  it("makes %, _ and backslash literal", () => {
    expect(escapeLike("100%")).toBe("100\\%");
    expect(escapeLike("a_b")).toBe("a\\_b");
    expect(escapeLike("c:\\x")).toBe("c:\\\\x");
    expect(escapeLike("plain")).toBe("plain");
  });
});

describe("searchWords", () => {
  it("splits, lowercases and de-duplicates", () => {
    expect(searchWords("  React  native REACT ")).toEqual(["react", "native"]);
  });
  it("returns nothing for blank input and caps the number of words", () => {
    expect(searchWords("   ")).toEqual([]);
    expect(searchWords("a b c d e f g h i j")).toHaveLength(8);
  });
});

describe("pageOf", () => {
  it("applies defaults and clamps unsafe values", () => {
    expect(pageOf()).toEqual({ limit: 20, offset: 0 });
    expect(pageOf(0, -5)).toEqual({ limit: 1, offset: 0 });
    expect(pageOf(10_000, 3)).toEqual({ limit: MAX_LIMIT, offset: 3 });
    expect(pageOf(1.5, 2.5)).toEqual({ limit: 20, offset: 0 });
  });
});

describe("buildWhere (against a real SQLite table)", () => {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE t (id INTEGER PRIMARY KEY, title TEXT, body TEXT, tags TEXT, project_id INTEGER, status TEXT)");
  const insert = db.prepare("INSERT INTO t (title, body, tags, project_id, status) VALUES (?, ?, ?, ?, ?)");
  insert.run("Alpha", "uses react native", '["react-native","ui"]', 1, "Backlog");
  insert.run("Beta", "plain REACT note", '["react"]', 2, "Planned");
  insert.run("Gamma", "100% coverage goal", "[]", 1, "Planned");
  insert.run("Delta", "snake_case naming", "[]", 1, "Backlog");
  insert.run("Echo", "x'); DROP TABLE t; --", "[]", 1, "Backlog");

  const titles = (o: Parameters<typeof buildWhere>[0]) => {
    const w = buildWhere({ textColumns: ["t.title", "t.body", "t.tags"], ...o });
    return (db.prepare(`SELECT t.title FROM t ${w.sql} ORDER BY t.id`).all(...w.params) as Array<{ title: string }>).map(
      (r) => r.title,
    );
  };

  it("returns everything with no filters", () => {
    expect(titles({})).toHaveLength(5);
  });

  it("requires every word to match somewhere, ignoring case", () => {
    expect(titles({ query: "react" })).toEqual(["Alpha", "Beta"]);
    expect(titles({ query: "REACT native" })).toEqual(["Alpha"]);
    expect(titles({ query: "react zzz" })).toEqual([]);
  });

  it("treats LIKE wildcards in the query literally", () => {
    expect(titles({ query: "100%" })).toEqual(["Gamma"]);
    expect(titles({ query: "%" })).toEqual(["Gamma"]);
    expect(titles({ query: "snake_case" })).toEqual(["Delta"]);
    expect(titles({ query: "_" })).toEqual(["Delta"]);
  });

  it("is not affected by SQL injection text in the query", () => {
    expect(titles({ query: "'); DROP TABLE t; --" })).toEqual(["Echo"]);
    expect(titles({})).toHaveLength(5); // table still exists
  });

  it("matches tags exactly, not by prefix", () => {
    expect(titles({ tag: "react" })).toEqual(["Beta"]);
    expect(titles({ tag: "react-native" })).toEqual(["Alpha"]);
    expect(titles({ tag: "reac" })).toEqual([]);
  });

  it("combines query, project and status filters", () => {
    expect(titles({ projectId: 1 })).toEqual(["Alpha", "Gamma", "Delta", "Echo"]);
    expect(titles({ projectId: 1, status: "Backlog", query: "react" })).toEqual(["Alpha"]);
    expect(titles({ status: "Planned" })).toEqual(["Beta", "Gamma"]);
  });
});

describe("normalizeTags", () => {
  it("lowercases, trims, collapses spaces and removes duplicates", () => {
    expect(normalizeTags(["  React Native ", "react   native", "BUG"])).toEqual(["react native", "bug"]);
  });
  it("accepts allowed punctuation", () => {
    expect(normalizeTags(["c++", "c#", "node.js", "ui-ux", "a_b"])).toEqual(["c++", "c#", "node.js", "ui-ux", "a_b"]);
  });
  it("returns [] for undefined", () => expect(normalizeTags(undefined)).toEqual([]));
  it.each(['say "hi"', "back\\slash", "", "   ", "x".repeat(31), "-leading", "semi;colon", "per%cent"])(
    "rejects %j",
    (bad) => expect(() => normalizeTags([bad])).toThrow(UserFacingError),
  );
  it("limits the number of tags", () => {
    const many = Array.from({ length: MAX_TAGS + 1 }, (_, i) => `t${i}`);
    expect(() => normalizeTags(many)).toThrow(/Too many tags/);
  });
});

describe("tag storage", () => {
  it("round-trips through JSON and tolerates malformed data", () => {
    expect(parseTags(serializeTags(["a", "b c"]))).toEqual(["a", "b c"]);
    expect(parseTags("not json")).toEqual([]);
    expect(parseTags('{"a":1}')).toEqual([]);
    expect(parseTags('["ok", 5, null]')).toEqual(["ok"]);
  });
});

describe("snippet", () => {
  it("returns short text unchanged", () => expect(snippet("short  text\nhere")).toBe("short text here"));
  it("centres long text on the first matching word", () => {
    const text = "x".repeat(300) + " the needle is here " + "y".repeat(300);
    const s = snippet(text, "needle");
    expect(s).toContain("needle");
    expect(s.startsWith("...")).toBe(true);
    expect(s.length).toBeLessThan(200);
  });
  it("falls back to the start when nothing matches", () => {
    const s = snippet("a".repeat(500), "zzz");
    expect(s.startsWith("a")).toBe(true);
    expect(s.endsWith("...")).toBe(true);
  });
});
