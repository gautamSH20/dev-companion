import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { UserFacingError, logError } from "../utils/errors.js";

/** Wrap plain text as an MCP tool result. */
export function textResult(text: string): CallToolResult {
  return { content: [{ type: "text", text }] };
}

/**
 * Run a tool body and convert any failure into an MCP error result
 * (isError: true) instead of crashing the server. Tool errors are reported
 * inside the result so the model can read them and react.
 *
 * Every caught error is also logged to stderr with its full detail.
 */
export async function runTool(
  toolName: string,
  body: () => Promise<string> | string,
): Promise<CallToolResult> {
  try {
    return textResult(await body());
  } catch (err) {
    logError(`tool "${toolName}"`, err);
    if (err instanceof UserFacingError) {
      return { isError: true, content: [{ type: "text", text: err.message }] };
    }
    return {
      isError: true,
      content: [{ type: "text", text: "Unexpected internal error. Check the server logs." }],
    };
  }
}
