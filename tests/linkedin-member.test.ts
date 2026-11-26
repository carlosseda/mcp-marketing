import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config/env.js";
import { ConnectorRegistry } from "../src/connectors/registry.js";
import { FetchLinkedInMemberAdapter, LinkedInMemberConnector, linkedInMemberScopes } from "../src/connectors/linkedin/linkedin-member-connector.js";
import type { LinkedInAdapter, LinkedInRecord } from "../src/connectors/linkedin/linkedin-connector.js";
import { authorizationUrl } from "../src/connectors/linkedin/oauth.js";
import { registerLinkedInMemberTools } from "../src/tools/social/register-linkedin-member-tools.js";
import { getToolPolicy } from "../src/server/permissions.js";
import { toolHarness } from "./helpers/tool-harness.js";

const base = { AUTH_MODE: "none", LINKEDIN_ACCESS_TOKEN: "company-private-token", LINKEDIN_ORGANIZATION_ID: "789",
  LINKEDIN_MEMBER_ACCESS_TOKEN: "member-private-token", LINKEDIN_MEMBER_ID: "member123",
  LINKEDIN_MEMBER_EXPECTED_VANITY: "example-person", LINKEDIN_MAX_ROWS: "7" };
const identity = { id: "member123", vanityName: "example-person", localizedFirstName: "Example", localizedLastName: "Personal" };
function fixture(responses: LinkedInRecord[], overrides: NodeJS.ProcessEnv = {}) {
  const config = loadConfig({ ...base, ...overrides });
  const calls: Parameters<LinkedInAdapter["get"]>[0][] = [];
  const connector = new LinkedInMemberConnector({ config, adapter: { async get(options) {
    calls.push(options); const next = responses.shift(); if (!next) throw new Error("Unexpected request"); return next;
  } } });
  return { config, connector, calls };
}
describe("personal LinkedIn isolation and reporting", () => {
  it("requests separate read scopes and leaves the company OAuth default unchanged", () => {
    const member = new URL(authorizationUrl("client", "http://localhost:8788/linkedin/callback", "state", linkedInMemberScopes));
    expect(member.searchParams.get("scope")?.split(" ")).toEqual([...linkedInMemberScopes]);
    expect(member.searchParams.get("scope")).not.toContain("w_member");
    const company = new URL(authorizationUrl("client", "http://localhost:8788/linkedin/callback", "state"));
    expect(company.searchParams.get("scope")).toBe("rw_organization_admin r_organization_social");
  });
  it("uses only the member token and checks the identity before reading member metrics", async () => {
    const { connector, calls } = fixture([identity, { elements: [{ count: 4, metricType: "IMPRESSION" }] }]);
    const result = await connector.postStatistics({ metric: "IMPRESSION", aggregation: "DAILY", from: "2026-12-31", to: "2027-01-01" });
    expect(result).toMatchObject({ member_id: "member123", rows: [{ count: 4 }], truncated: false });
    expect(calls.map(call => call.path)).toEqual(["memberProfile", "memberCreatorPostAnalytics"]);
    expect(calls.every(call => call.accessToken === "member-private-token")).toBe(true);
    expect(calls[1]?.parameters).toMatchObject({ q: "me", dateRange: "(start:(day:31,month:12,year:2026),end:(day:2,month:1,year:2027))" });
    expect(JSON.stringify(connector.descriptor)).not.toContain("private-token");
  });
  it("rejects the wrong member id or public profile without requesting analytics", async () => {
    for (const profile of [{ ...identity, id: "someoneElse" }, { ...identity, vanityName: "someone-else" }, { id: "member123" }]) {
      const { connector, calls } = fixture([profile]);
      await expect(connector.followers()).rejects.toThrow(/does not match/);
      expect(calls).toHaveLength(1);
    }
  });
  it("never falls back to a company token or silently accepts an expired member token", async () => {
    const missing = fixture([], { LINKEDIN_MEMBER_ACCESS_TOKEN: "" });
    await expect(missing.connector.profile()).rejects.toThrow(/not configured/);
    const expired = fixture([], { LINKEDIN_MEMBER_TOKEN_EXPIRES_AT: "2000-01-01T00:00:00.000Z" });
    await expect(expired.connector.profile()).rejects.toThrow(/expired/);
    expect(missing.calls).toHaveLength(0); expect(expired.calls).toHaveLength(0);
    const unselected = fixture([], { LINKEDIN_MEMBER_ID: "" });
    await expect(unselected.connector.followers()).rejects.toThrow(/not configured/);
  });
  it("rejects invalid dates, unsupported DAILY metrics and oversized scans before any provider access", async () => {
    const { connector, calls } = fixture([]);
    for (const dates of [{ from: "2026-02-30", to: "2026-03-01" }, { from: "2026-11-01" },
      { from: "2026-11-03", to: "2026-11-02" }, { from: "2026-11-01", to: "2026-11-08" }]) {
      await expect(connector.postStatistics({ metric: "IMPRESSION", aggregation: "DAILY", ...dates })).rejects.toThrow();
    }
    await expect(connector.postStatistics({ metric: "MEMBERS_REACHED", aggregation: "DAILY" })).rejects.toThrow(/TOTAL only/);
    await expect(connector.postStatistics({ metric: "IMPRESSION", aggregation: "DAILY" })).rejects.toThrow(/require dates/);
    expect(calls).toHaveLength(0);
  });
  it("reports row caps and rejects incomplete paging instead of claiming complete data", async () => {
    const capped = fixture([identity, { elements: Array.from({ length: 8 }, () => ({ count: 1 })) }]);
    expect(await capped.connector.followers()).toMatchObject({ truncated: true, rows: Array(7).fill({ count: 1 }) });
    const incomplete = fixture([identity, { elements: [{ count: 1 }], paging: { total: 2 } }]);
    await expect(incomplete.connector.followers()).rejects.toThrow(/incomplete/);
    const invalid = fixture([identity, { elements: [null] }]);
    await expect(invalid.connector.followers()).rejects.toThrow(/Invalid/);
  });
  it("exposes audited READ-only MCP tools for the verified personal member", async () => {
    const { config, connector, calls } = fixture([identity, { elements: [{ memberFollowersCount: 11 }] }]);
    const registry = new ConnectorRegistry(); registry.register(connector);
    const call = toolHarness(registerLinkedInMemberTools, config, registry);
    expect(await call("linkedin_member_followers_statistics", {})).toMatchObject({ rows: [{ memberFollowersCount: 11 }], member_id: "member123" });
    expect(calls[1]?.parameters).toEqual({ q: "me" });
    for (const suffix of ["profile", "post_statistics", "followers_statistics"]) {
      expect(getToolPolicy("linkedin_member_" + suffix)).toMatchObject({ level: "READ", provider: "linkedin_member", requiresExplicitApproval: false });
    }
  });
  it("keeps requests on fixed read endpoints and does not echo provider errors or credentials", async () => {
    const requests: { url: string; init?: RequestInit }[] = [];
    const adapter = new FetchLinkedInMemberAdapter(async (url, init) => {
      requests.push({ url: String(url), ...(init ? { init } : {}) });
      return new Response(JSON.stringify({ elements: [] }));
    });
    const options = { path: "memberCreatorPostAnalytics", parameters: { q: "me", dateRange: "(start:(day:1,month:11,year:2026),end:(day:3,month:11,year:2026))" },
      accessToken: "private-token", version: "202610", timeoutMs: 1000 };
    await adapter.get(options);
    expect(requests[0]?.url).toContain("dateRange=(start:");
    expect(requests[0]?.url).not.toContain("private-token");
    expect(requests[0]?.init).toMatchObject({ method: "GET", redirect: "error", headers: { Authorization: "Bearer private-token" } });
    await adapter.get({ ...options, path: "memberProfile", parameters: {} });
    expect(requests[1]?.url).toContain("https://api.linkedin.com/v2/me?projection=");
    await expect(adapter.get({ ...options, path: "https://untrusted.invalid" })).rejects.toThrow(/Unsupported/);
    await expect(adapter.get({ ...options, parameters: { dateRange: "x&token=stolen" } })).rejects.toThrow(/Invalid/);
    const denied = new FetchLinkedInMemberAdapter(async () => new Response("private-token client_secret=secret", { status: 403 }));
    await expect(denied.get(options)).rejects.toThrow("LinkedIn member API failed (403)");
    try { await denied.get(options); } catch (error) { expect(String(error)).not.toContain("client_secret"); }
  });
});
