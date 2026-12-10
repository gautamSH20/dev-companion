import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../src/server.js";

let client: Client;

beforeAll(async () => {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createServer().connect(serverSide);
  client = new Client({ name: "test-client", version: "0.0.0" });
  await client.connect(clientSide); // performs the initialize handshake
});

afterAll(async () => {
  await client.close();
});

describe("MCP server", () => {
  it("advertises the ping tool with a schema", async () => {
    const { tools } = await client.listTools();
    const ping = tools.find((t) => t.name === "ping");
    expect(ping).toBeDefined();
    expect(ping?.description).toMatch(/health check/i);
    expect(ping?.inputSchema.properties).toHaveProperty("message");
  });

  it("executes ping", async () => {
    const result = await client.callTool({ name: "ping", arguments: {} });
    expect(result.isError).toBeFalsy();
    expect(result.content).toEqual([{ type: "text", text: "pong" }]);
  });

  it("echoes the message", async () => {
    const result = await client.callTool({ name: "ping", arguments: { message: "hi" } });
    expect(result.content).toEqual([{ type: "text", text: "pong: hi" }]);
  });

  it("rejects invalid arguments", async () => {
    const result = await client
      .callTool({ name: "ping", arguments: { message: 42 } })
      .catch((e) => ({ isError: true, thrown: e }));
    expect(result.isError).toBe(true);
  });

  it("returns the server time as an ISO string", async () => {
    const result = await client.callTool({ name: "get_server_time", arguments: {} });
    expect(result.isError).toBeFalsy();

    const content = result.content as Array<{ type: string; text: string }>;
    expect(content[0].text).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  });
});
