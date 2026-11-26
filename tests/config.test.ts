import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config/env.js";

describe("configuration", () => {
  it("rejects a production server without bearer authentication", () => {
    expect(() =>
      loadConfig({
        NODE_ENV: "production",
        AUTH_MODE: "none",
      }),
    ).toThrow(/AUTH_MODE must be bearer or oauth/);
  });

  it("rejects short bearer tokens", () => {
    expect(() =>
      loadConfig({
        NODE_ENV: "test",
        AUTH_MODE: "bearer",
        MCP_BEARER_TOKEN: "short",
      }),
    ).toThrow();
  });

  it("requires complete HTTPS OAuth configuration and an explicit user allowlist", () => {
    expect(() => loadConfig({ NODE_ENV: "production", AUTH_MODE: "oauth" }))
      .toThrow(/MCP_OAUTH_ISSUER/);
    expect(() => loadConfig({
      NODE_ENV: "production",
      AUTH_MODE: "oauth",
      MCP_OAUTH_ISSUER: "https://example.auth0.com/",
      MCP_OAUTH_AUDIENCE: "https://mcp.example.com",
    })).toThrow(/MCP_OAUTH_ALLOWED_SUBJECTS/);
    const config = loadConfig({
      NODE_ENV: "production",
      AUTH_MODE: "oauth",
      MCP_OAUTH_ISSUER: "https://example.auth0.com/",
      MCP_OAUTH_AUDIENCE: "https://mcp.example.com",
      MCP_OAUTH_ALLOWED_SUBJECTS: "auth0|owner",
    });
    expect(config.AUTH_MODE).toBe("oauth");
    expect(config.MCP_OAUTH_REQUIRED_SCOPE).toBe("marketing:read");
  });
});

