import request from "supertest";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config/env.js";
import { createConnectorRegistry } from "../src/connectors/configured-connectors.js";
import { createApp } from "../src/server/app.js";

describe("LinkedIn MCP discovery and secret isolation", () => {
  it("exposes company and member read tools and only explicit public configuration over MCP", async () => {
    const config = loadConfig({ NODE_ENV: "test", AUTH_MODE: "none",
      LINKEDIN_ACCESS_TOKEN: "private-access-value", LINKEDIN_CLIENT_SECRET: "private-secret-value",
      LINKEDIN_CLIENT_ID: "private-client-reference", LINKEDIN_APP_ID: "123456789", LINKEDIN_ORGANIZATION_ID: "123" });
    const app = createApp({ config, connectors: createConnectorRegistry(config), audit: { write() {} } });
    async function rpc(method: string, params: Record<string, unknown>) {
      return request(app).post("/mcp").set("Host", "localhost")
        .set("Content-Type", "application/json").set("Accept", "application/json, text/event-stream")
        .set("Mcp-Protocol-Version", "2026-07-28").set("Mcp-Method", method).set(params.uri ? { "Mcp-Name": String(params.uri) } : {})
        .send({ jsonrpc: "2.0", id: 1, method, params: { ...params, _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientInfo": { name: "linkedin-test", version: "1" },
          "io.modelcontextprotocol/clientCapabilities": {},
        } } });
    }
    const tools = await rpc("tools/list", {});
    expect(tools.status, tools.text).toBe(200);
    const linkedin = tools.body.result.tools.filter((tool: { name: string }) => tool.name.startsWith("linkedin_"));
    expect(linkedin).toHaveLength(9);
    expect(linkedin.filter((tool: { name: string }) => tool.name.startsWith("linkedin_member_"))).toHaveLength(3);
    expect(linkedin.every((tool: { annotations: { readOnlyHint: boolean } }) => tool.annotations.readOnlyHint)).toBe(true);
    const resource = await rpc("resources/read", { uri: "marketing://linkedin/organization" });
    expect(resource.status, resource.text).toBe(200);
    expect(resource.text).toContain("123456789");
    for (const secret of ["private-access-value", "private-secret-value", "private-client-reference"]) {
      expect(resource.text).not.toContain(secret); expect(tools.text).not.toContain(secret);
    }
  });
});
