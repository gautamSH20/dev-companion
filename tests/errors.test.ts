import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UserFacingError, logError, redact } from "../src/utils/errors.js";
import { runTool } from "../src/tools/toolResult.js";

let stderr: ReturnType<typeof vi.spyOn>;
let stdout: ReturnType<typeof vi.spyOn>;
const original = process.env.GITHUB_TOKEN;

beforeEach(() => {
  stderr = vi.spyOn(console, "error").mockImplementation(() => {});
  stdout = vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  if (original === undefined) delete process.env.GITHUB_TOKEN;
  else process.env.GITHUB_TOKEN = original;
});

const logged = () => stderr.mock.calls.map((c) => String(c[0])).join("\n");

describe("redact", () => {
  it("removes the configured token wherever it appears", () => {
    process.env.GITHUB_TOKEN = "super-secret-token-value";
    expect(redact("failed with super-secret-token-value in url")).toBe("failed with [REDACTED] in url");
  });

  it("removes GitHub token formats and Bearer headers", () => {
    delete process.env.GITHUB_TOKEN;
    const text = "a github_pat_11ABCDEF_xyz b ghp_abcdef123456 c Authorization: Bearer abc.def";
    const out = redact(text);
    expect(out).not.toContain("github_pat_11ABCDEF_xyz");
    expect(out).not.toContain("ghp_abcdef123456");
    expect(out).not.toContain("abc.def");
    expect(out).toContain("Bearer [REDACTED]");
  });
});

describe("logError", () => {
  it("writes the context and error detail to stderr, never stdout", () => {
    logError("unit test", new Error("boom"));
    expect(logged()).toContain("ERROR in unit test");
    expect(logged()).toContain("boom");
    expect(stdout).not.toHaveBeenCalled();
  });

  it("redacts secrets inside logged errors", () => {
    process.env.GITHUB_TOKEN = "super-secret-token-value";
    logError("unit test", new Error("request failed for super-secret-token-value"));
    expect(logged()).not.toContain("super-secret-token-value");
    expect(logged()).toContain("[REDACTED]");
  });

  it("handles non-Error values", () => {
    logError("unit test", "plain string failure");
    expect(logged()).toContain("plain string failure");
  });
});

describe("runTool", () => {
  it("logs an unexpected error in full but returns only a generic message", async () => {
    const result = await runTool("demo_tool", () => {
      throw new Error("disk exploded at C:\\secret\\path");
    });
    expect(result.isError).toBe(true);
    expect((result.content as Array<{ text: string }>)[0].text).toBe(
      "Unexpected internal error. Check the server logs.",
    );
    expect(logged()).toContain('tool "demo_tool"');
    expect(logged()).toContain("disk exploded");
  });

  it("logs a UserFacingError and returns its message", async () => {
    const result = await runTool("demo_tool", () => {
      throw new UserFacingError("Repository not found");
    });
    expect(result.isError).toBe(true);
    expect((result.content as Array<{ text: string }>)[0].text).toBe("Repository not found");
    expect(logged()).toContain("Repository not found");
  });
});
