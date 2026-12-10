import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { runTool } from "./toolResult.js";

/** Registers the Phase 1 test tools: `ping` and `get_server_time`. */
export function registerHealthTools(server: McpServer): void {
  server.registerTool(
    "ping",
    {
      title: "Ping",
      description:
        "Health check for Dev Companion. Use it to confirm the server is connected. " +
        "Replies with 'pong' and echoes the optional message.",
      inputSchema: {
        message: z
          .string()
          .max(200)
          .optional()
          .describe("Optional text to echo back"),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    ({ message }) => runTool("ping", () => (message ? `pong: ${message}` : "pong")),
  );

  server.registerTool(
    "get_server_time",
    {
      title: "Date and Time",
      description:
        "Returns the current date and time from the Dev Companion server as an ISO 8601 " +
        "string (UTC). Use it when you need to know the current time.",
      // No inputSchema: this tool takes no arguments.
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    () => runTool("get_server_time", () => new Date().toISOString()),
  );
}
