import request from "supertest";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config/env.js";
import { createConnectorRegistry } from "../src/connectors/configured-connectors.js";
import type { AuditRecord, AuditSink } from "../src/audit/audit-logger.js";
import { createApp } from "../src/server/app.js";

class MemoryAuditSink implements AuditSink {
  readonly records: AuditRecord[] = [];
  write(record: AuditRecord): void {
    this.records.push(record);
  }
}

function fixture() {
  const config = loadConfig({
    NODE_ENV: "test",
    HOST: "127.0.0.1",
    AUTH_MODE: "bearer",
    MCP_BEARER_TOKEN: "test-token-that-is-at-least-thirty-two-characters",
    ALLOWED_HOSTS: "localhost,127.0.0.1",
    ALLOWED_ORIGINS: "https://chatgpt.com",
    GA4_PROPERTY_ID: "123456789",
  });
  const audit = new MemoryAuditSink();
  return {
    config,
    audit,
    app: createApp({ config, audit, connectors: createConnectorRegistry(config) }),
  };
}

describe("HTTP server", () => {
  it("publishes OAuth discovery and challenges private MCP requests", async () => {
    const config = loadConfig({
      NODE_ENV: "test",
      HOST: "127.0.0.1",
      AUTH_MODE: "oauth",
      MCP_BEARER_TOKEN: "old-static-token-that-is-at-least-32-characters",
      MCP_OAUTH_ISSUER: "https://example.auth0.com/",
      MCP_OAUTH_AUDIENCE: "https://mcp.example.com",
      MCP_OAUTH_ALLOWED_SUBJECTS: "auth0|owner",
      ALLOWED_HOSTS: "localhost,127.0.0.1",
    });
    const audit = new MemoryAuditSink();
    const app = createApp({
      config,
      audit,
      connectors: createConnectorRegistry(config),
      oauthVerifier: async (token) => token === "valid-oauth-token",
    });
    const metadata = await request(app).get("/.well-known/oauth-protected-resource").set("Host", "localhost");
    expect(metadata.status).toBe(200);
    expect(metadata.body).toEqual({
      resource: "https://mcp.example.com",
      authorization_servers: ["https://example.auth0.com/"],
      scopes_supported: ["marketing:read"],
    });

    const unauthenticated = await request(app).post("/mcp").set("Host", "localhost");
    expect(unauthenticated.status).toBe(401);
    expect(unauthenticated.headers["www-authenticate"]).toContain(
      'resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource"',
    );

    const legacyToken = await request(app).post("/mcp").set("Host", "localhost")
      .set("Authorization", `Bearer ${config.MCP_BEARER_TOKEN}`);
    expect(legacyToken.status).toBe(401);

    const tools = await request(app).post("/mcp").set("Host", "localhost")
      .set("Authorization", "Bearer valid-oauth-token")
      .set("Content-Type", "application/json")
      .set("Accept", "application/json, text/event-stream")
      .set("Mcp-Protocol-Version", "2026-07-28")
      .set("Mcp-Method", "tools/list")
      .send({
        jsonrpc: "2.0", id: 1, method: "tools/list",
        params: {
          _meta: {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientInfo": { name: "test-client", version: "1.0.0" },
            "io.modelcontextprotocol/clientCapabilities": {},
          },
        },
      });
    expect(tools.status, tools.text).toBe(200);
    expect(tools.body.result.tools.length).toBeGreaterThan(0);
    for (const tool of tools.body.result.tools) {
      expect(tool.securitySchemes).toEqual([{ type: "oauth2", scopes: ["marketing:read"] }]);
      expect(tool._meta.securitySchemes).toEqual(tool.securitySchemes);
    }
  });

  it("exposes an unauthenticated liveness endpoint", async () => {
    const { app } = fixture();
    const response = await request(app).get("/healthz").set("Host", "localhost");
    expect(response.status, response.text).toBe(200);
    expect(response.body.status).toBe("ok");
  });

  it("rejects unauthenticated MCP requests", async () => {
    const { app } = fixture();
    const response = await request(app)
      .post("/mcp")
      .set("Host", "localhost")
      .set("Accept", "application/json, text/event-stream")
      .send({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
    expect(response.status).toBe(401);
  });

  it("completes modern MCP discovery with a valid token", async () => {
    const { app, config } = fixture();
    const response = await request(app)
      .post("/mcp")
      .set("Host", "localhost")
      .set("Authorization", `Bearer ${config.MCP_BEARER_TOKEN}`)
      .set("Content-Type", "application/json")
      .set("Accept", "application/json, text/event-stream")
      .set("Mcp-Protocol-Version", "2026-07-28")
      .set("Mcp-Method", "server/discover")
      .send({
        jsonrpc: "2.0",
        id: 1,
        method: "server/discover",
        params: {
          _meta: {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientInfo": { name: "test-client", version: "1.0.0" },
            "io.modelcontextprotocol/clientCapabilities": {},
          },
        },
      });
    expect(response.status, response.text).toBe(200);
    expect(response.text).toContain("mcp-marketing");
  });

  it("calls the diagnostic tool and writes a redacted audit record", async () => {
    const { app, config, audit } = fixture();
    const response = await request(app)
      .post("/mcp")
      .set("Host", "localhost")
      .set("Authorization", `Bearer ${config.MCP_BEARER_TOKEN}`)
      .set("Content-Type", "application/json")
      .set("Accept", "application/json, text/event-stream")
      .set("Mcp-Protocol-Version", "2026-07-28")
      .set("Mcp-Method", "tools/call")
      .set("Mcp-Name", "marketing_data_health")
      .send({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "marketing_data_health",
          arguments: { include_components: false },
          _meta: {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientInfo": { name: "test-client", version: "1.0.0" },
            "io.modelcontextprotocol/clientCapabilities": {},
          },
        },
      });

    expect(response.status, response.text).toBe(200);
    expect(response.text).toContain("mcp-marketing");
    expect(audit.records).toHaveLength(1);
    expect(audit.records[0]?.tool).toBe("marketing_data_health");
    expect(audit.records[0]?.argumentsHash).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(audit.records[0])).not.toContain("include_components");
  });

  it("advertises the guarded BigQuery tool", async () => {
    const { app, config } = fixture();
    const response = await request(app)
      .post("/mcp")
      .set("Host", "localhost")
      .set("Authorization", `Bearer ${config.MCP_BEARER_TOKEN}`)
      .set("Content-Type", "application/json")
      .set("Accept", "application/json, text/event-stream")
      .set("Mcp-Protocol-Version", "2026-07-28")
      .set("Mcp-Method", "tools/list")
      .send({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/list",
        params: {
          _meta: {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientInfo": { name: "test-client", version: "1.0.0" },
            "io.modelcontextprotocol/clientCapabilities": {},
          },
        },
      });

    expect(response.status, response.text).toBe(200);
    expect(response.text).toContain("bigquery_query");
    expect(response.text).toContain("analytics_overview");
    expect(response.text).toContain("analytics_events");
    expect(response.text).toContain("analytics_funnel");
    expect(response.text).toContain("analytics_acquisition");
    expect(response.text).toContain("seo_performance");
    expect(response.text).toContain("seo_queries");
    expect(response.text).toContain("seo_pages");
    expect(response.text).toContain("seo_opportunities");
    expect(response.text).toContain("seo_compare_periods");
    expect(response.text).toContain("bookings_overview");
    expect(response.text).toContain("booking_detail");
    expect(response.text).toContain("booking_attribution");
    expect(response.text).toContain("marketing_analysis_dataset");
    expect(response.text).toContain("meta_account_overview");
    expect(response.text).toContain("meta_content");
    expect(response.text).toContain("meta_content_performance");
    expect(response.text).toContain("meta_audience");
    expect(response.text).toContain("meta_referral_traffic");
    expect(response.text).toContain("business_profile_overview");
    expect(response.text).toContain("business_profile_performance");
    expect(response.text).toContain("business_profile_reviews");
    expect(response.text).toContain("business_profile_searches");
    expect(response.text).toContain("ads_overview");
    expect(response.text).toContain("ads_campaigns");
    expect(response.text).toContain("ads_get_campaign_config");
    expect(response.text).toContain("ads_prepare_campaign");
    expect(response.text).toContain("ads_create_campaign");
    expect(response.text).toContain("ads_keywords");
    expect(response.text).toContain("ads_search_terms");
    expect(response.text).toContain("ads_locations");
    expect(response.text).toContain("ads_conversion_performance");
    expect(response.text).toContain('"readOnlyHint":true');
  });

  it("reports an unconfigured BigQuery connector without exposing configuration", async () => {
    const { app, config, audit } = fixture();
    const response = await request(app)
      .post("/mcp")
      .set("Host", "localhost")
      .set("Authorization", `Bearer ${config.MCP_BEARER_TOKEN}`)
      .set("Content-Type", "application/json")
      .set("Accept", "application/json, text/event-stream")
      .set("Mcp-Protocol-Version", "2026-07-28")
      .set("Mcp-Method", "tools/call")
      .set("Mcp-Name", "bigquery_query")
      .send({
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: {
          name: "bigquery_query",
          arguments: { query: "SELECT 1 AS ok" },
          _meta: {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientInfo": { name: "test-client", version: "1.0.0" },
            "io.modelcontextprotocol/clientCapabilities": {},
          },
        },
      });

    expect(response.status, response.text).toBe(200);
    expect(response.text).toContain("bigquery connector is not configured");
    expect(response.text).not.toContain("GOOGLE_APPLICATION_CREDENTIALS");
    expect(audit.records[0]?.status).toBe("error");
    expect(audit.records[0]?.tool).toBe("bigquery_query");
  });
});
