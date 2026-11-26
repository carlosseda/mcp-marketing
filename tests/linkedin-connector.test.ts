import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config/env.js";
import { createConnectorRegistry } from "../src/connectors/configured-connectors.js";
import { FetchLinkedInAdapter, LinkedInConnector, type LinkedInAdapter, type LinkedInRecord } from "../src/connectors/linkedin/linkedin-connector.js";
import { authorizationUrl, validateCallback } from "../src/connectors/linkedin/oauth.js";
import { ConnectorRegistry } from "../src/connectors/registry.js";
import { registerLinkedInTools } from "../src/tools/social/register-linkedin-tools.js";
import { getToolPolicy } from "../src/server/permissions.js";
import { toolHarness } from "./helpers/tool-harness.js";

const config = loadConfig({ NODE_ENV: "test", AUTH_MODE: "none", LINKEDIN_ACCESS_TOKEN: "private-test-token",
  LINKEDIN_ORGANIZATION_ID: "123", LINKEDIN_MAX_ROWS: "3" });
function fixture(responses: LinkedInRecord[], overrides = {}) {
  const calls: Parameters<LinkedInAdapter["get"]>[0][] = [];
  const connector = new LinkedInConnector({ config: { ...config, ...overrides }, adapter: { async get(options) {
    calls.push(options); const result = responses.shift(); if (!result) throw new Error("Unexpected call"); return result;
  } } });
  return { connector, calls };
}
describe("LinkedIn company Page reads", () => {
  it("registers an optional connector and never exposes credentials in descriptors", () => {
    const empty = loadConfig({ AUTH_MODE: "none" });
    const registry = createConnectorRegistry(empty);
    expect(registry.get("linkedin")?.descriptor.status).toBe("not_configured");
    expect(JSON.stringify(createConnectorRegistry(config).list())).not.toContain("private-test-token");
  });
  it("requires credentials and a selected organization for Page reads, but permits discovery first", async () => {
    const missing = new LinkedInConnector({ config: loadConfig({ AUTH_MODE: "none" }) });
    await expect(missing.organization()).rejects.toThrow(/not configured/);
    const { connector, calls } = fixture([{ elements: [{ organization: "urn:li:organization:456" }], paging: { total: 1 } }],
      { LINKEDIN_ORGANIZATION_ID: undefined });
    expect(connector.descriptor.status).toBe("not_configured");
    expect((await connector.organizations()).rows[0]?.organization).toBe("urn:li:organization:456");
    expect(calls[0]?.parameters).toMatchObject({ q: "roleAssignee", role: "ADMINISTRATOR", state: "APPROVED" });
  });
  it("checks token expiry before any API call and performs a real metadata health read", async () => {
    const expired = fixture([], { LINKEDIN_TOKEN_EXPIRES_AT: "2000-01-01T00:00:00.000Z" });
    await expect(expired.connector.organization()).rejects.toThrow(/expired/);
    expect(expired.calls).toHaveLength(0);
    const { connector, calls } = fixture([{ id: 123 }]);
    expect(await connector.healthCheck()).toEqual({ ok: true });
    expect(calls[0]?.path).toBe("organizations/123");
  });
  it("keeps pagination on the fixed endpoint and marks capped results incomplete", async () => {
    const { connector, calls } = fixture([
      { elements: [{ id: "1" }], paging: { start: 0, count: 1, links: [{ rel: "next", href: "https://untrusted.invalid/?token=x" }] } },
      { elements: [{ id: "2" }, { id: "3" }], paging: { start: 1, links: [{ rel: "next" }] } },
    ]);
    expect(await connector.posts()).toMatchObject({ rows: [{ id: "1" }, { id: "2" }, { id: "3" }], truncated: true });
    expect(calls.map(call => call.path)).toEqual(["posts", "posts"]);
    expect(calls[1]?.parameters).toMatchObject({ start: 1, count: 2, author: "urn:li:organization:123" });
  });
  it("rejects non-advancing pagination and invalid provider elements", async () => {
    await expect(fixture([{ elements: [], paging: { count: 0, links: [{ rel: "next" }] } }]).connector.posts()).rejects.toThrow(/size/);
    await expect(fixture([{ elements: [null] }]).connector.posts()).rejects.toThrow(/elements/);
    await expect(fixture([{ elements: [{ id: 1 }], paging: { start: 9, total: 100 } }]).connector.posts()).rejects.toThrow(/advance/);
  });
  it("advances across filtered and empty offset windows even when next links repeat start", async () => {
    const { connector, calls } = fixture([
      { elements: [{ id: "1" }, { id: "2" }], paging: { start: 0, count: 5, total: 8, links: [{ rel: "next", href: "/rest/posts?start=2" }] } },
      { elements: [], paging: { start: 5, count: 3, total: 8, links: [{ rel: "next", href: "/rest/posts?start=5" }] } },
      { elements: [{ id: "3" }], paging: { start: 8, count: 3, total: 11, links: [] } },
    ], { LINKEDIN_MAX_ROWS: 5 });
    expect(await connector.posts(5)).toEqual({ rows: [{ id: "1" }, { id: "2" }, { id: "3" }], truncated: false });
    expect(calls.map(call => call.parameters.start)).toEqual([0, 5, 8]);
  });
  it("bounds empty-window scans and reports incomplete results explicitly", async () => {
    let calls = 0;
    const connector = new LinkedInConnector({ config, adapter: { async get(options) {
      calls++; return { elements: [], paging: { start: options.parameters.start, count: options.parameters.count, links: [{ rel: "next" }] } };
    } } });
    expect(await connector.posts()).toEqual({ rows: [], truncated: true });
    expect(calls).toBe(100);
  });
  it("maps inclusive UTC input dates to an exclusive next-day end for organic content and separates post URN types", async () => {
    const { connector, calls } = fixture([{ elements: [{ totalShareStatistics: { impressionCount: 7 } }] }, { elements: [] }]);
    const result = await connector.statistics("content", { from: "2026-11-01", to: "2026-11-02", postUrn: "urn:li:ugcPost:987" });
    expect(result.scope).toBe("organic_only");
    expect(calls[0]?.parameters).toMatchObject({
      timeIntervals: "(timeRange:(start:" + Date.parse("2026-11-01T00:00:00Z") + ",end:" + Date.parse("2026-11-03T00:00:00Z") + "),timeGranularityType:DAY)",
      ugcPosts: "List(urn:li:ugcPost:987)",
    });
    await connector.statistics("content", { postUrn: "urn:li:share:654" });
    expect(calls[1]?.parameters.shares).toBe("List(urn:li:share:654)");
  });
  it("rejects invalid, incomplete, inverted and excessively large ranges before requesting data", async () => {
    const { connector, calls } = fixture([]);
    for (const range of [{ from: "2026-11-01" }, { from: "2026-02-30", to: "2026-03-01" },
      { from: "2026-11-02", to: "2026-11-01" }, { from: "2026-11-01", to: "2026-11-04" }]) {
      await expect(connector.statistics("content", range)).rejects.toThrow();
    }
    await expect(connector.statistics("content", { postUrn: "https://untrusted.invalid" })).rejects.toThrow(/URN/);
    expect(calls).toHaveLength(0);
  });
  it("queries followers and Page metrics using their distinct finder parameters and reports raw-boundary caveats", async () => {
    const { connector, calls } = fixture([{ elements: [] }, { elements: [] }]);
    await connector.statistics("followers");
    const page = await connector.statistics("page", { from: "2026-11-01", to: "2026-11-01" });
    expect(calls[0]?.path).toBe("organizationalEntityFollowerStatistics");
    expect(calls[0]?.parameters.organizationalEntity).toBe("urn:li:organization:123");
    expect(calls[1]?.parameters).toMatchObject({ q: "organization", organization: "urn:li:organization:123" });
    expect(page.date_boundary_note).toContain("exclusive");
    expect(page.period).toMatchObject({ end_date_inclusive: false });
  });
  it("does not silently truncate unpaginated reports", async () => {
    const { connector } = fixture([{ elements: [{}, {}, {}, {}] }]);
    expect(await connector.statistics("followers")).toMatchObject({ rows: [{}, {}, {}], truncated: true });
    await expect(fixture([{ elements: [{}], paging: { links: [{ rel: "next" }] } }]).connector.statistics("content"))
      .rejects.toThrow(/incomplete/);
  });
  it("registers audited READ-only tools and forwards inputs through the MCP handler", async () => {
    const { connector, calls } = fixture([{ elements: [{ share: "urn:li:share:98" }] }]);
    const registry = new ConnectorRegistry(); registry.register(connector);
    const call = toolHarness(registerLinkedInTools, config, registry);
    const result = await call<{ rows: LinkedInRecord[] }>("linkedin_content_statistics",
      { from: "2026-11-01", to: "2026-11-01", post_urn: "urn:li:share:98" });
    expect(result.rows[0]?.share).toBe("urn:li:share:98");
    expect(calls[0]?.parameters.shares).toBe("List(urn:li:share:98)");
    for (const tool of ["organizations", "organization", "posts", "content_statistics", "followers_statistics", "page_statistics"]) {
      expect(getToolPolicy("linkedin_" + tool)).toMatchObject({ level: "READ", provider: "linkedin", requiresExplicitApproval: false });
    }
  });
});

describe("LinkedIn transport and OAuth", () => {
  it("sends GET and version headers with credentials outside the URL", async () => {
    let capturedUrl = ""; let capturedInit: RequestInit | undefined;
    const adapter = new FetchLinkedInAdapter(async (input, init) => {
      capturedUrl = String(input); capturedInit = init;
      return new Response(JSON.stringify({ elements: [] }));
    });
    await adapter.get({ path: "posts", parameters: { q: "author", author: "urn:li:organization:123" },
      accessToken: "private-token", version: "202610", timeoutMs: 1000 });
    expect(capturedUrl).not.toContain("private-token");
    expect(new URL(capturedUrl).hostname).toBe("api.linkedin.com");
    expect(capturedInit).toMatchObject({ method: "GET", redirect: "error",
      headers: { Authorization: "Bearer private-token", "LinkedIn-Version": "202610", "X-Restli-Protocol-Version": "2.0.0" } });
    await expect(adapter.get({ path: "https://evil.invalid", parameters: {}, accessToken: "x", version: "202610", timeoutMs: 1000 }))
      .rejects.toThrow(/Unsupported/);
  });
  it("preserves Rest.li object and list delimiters instead of percent-encoding their structure", async () => {
    let captured = "";
    const adapter = new FetchLinkedInAdapter(async input => { captured = String(input); return new Response(JSON.stringify({ elements: [] })); });
    const interval = "(timeRange:(start:1,end:2),timeGranularityType:DAY)";
    await adapter.get({ path: "organizationalEntityShareStatistics", parameters: { q: "organizationalEntity",
      timeIntervals: interval, shares: "List(urn:li:share:123)" }, accessToken: "private", version: "202610", timeoutMs: 1000 });
    expect(captured).toContain("timeIntervals=" + interval);
    expect(captured).toContain("shares=List(urn%3Ali%3Ashare%3A123)");
    expect(captured).not.toContain("private");
    await expect(adapter.get({ path: "organizationalEntityShareStatistics", parameters: { timeIntervals: "(bad)&access_token=stolen" },
      accessToken: "private", version: "202610", timeoutMs: 1000 })).rejects.toThrow(/Invalid LinkedIn time interval/);
  });
  it("redacts provider failures and distinguishes expiration, permission denial and throttling", async () => {
    for (const [status, hint] of [[401, "expired"], [403, "approval"], [429, "rate limit"]] as const) {
      const adapter = new FetchLinkedInAdapter(async () => new Response("private-token client_secret=hidden", { status }));
      try {
        await adapter.get({ path: "organizationAcls", parameters: {}, accessToken: "private-token", version: "202610", timeoutMs: 1000 });
        throw new Error("expected failure");
      } catch (error) {
        expect(String(error)).toContain(hint); expect(String(error)).not.toContain("private-token");
        expect(String(error)).not.toContain("hidden");
      }
    }
  });
  it("requests only the two required scopes and rejects untrusted or denied callbacks", () => {
    const url = new URL(authorizationUrl("client", "http://localhost:8788/linkedin/callback", "random-state"));
    expect(url.searchParams.get("scope")).toBe("rw_organization_admin r_organization_social");
    expect(url.href).not.toContain("secret");
    const callback = new URL("http://localhost:8788/linkedin/callback?state=random-state&code=one-time");
    expect(validateCallback(callback, "random-state")).toBe("one-time");
    expect(() => validateCallback(callback, "other")).toThrow(/state/);
    callback.searchParams.set("error", "access_denied");
    expect(() => validateCallback(callback, "random-state")).toThrow(/denied/);
  });
});
