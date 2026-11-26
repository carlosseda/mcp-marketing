import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config/env.js";
import type { LinkedInAdapter, LinkedInRecord } from "../src/connectors/linkedin/linkedin-connector.js";
import { memberAuthorizationScopes, memberAuthorizationValues } from "../src/connectors/linkedin/member-authorization.js";

const config = loadConfig({ AUTH_MODE: "none", LINKEDIN_ORGANIZATION_ID: "12345678",
  LINKEDIN_ACCESS_TOKEN: "old-company-token", LINKEDIN_TOKEN_EXPIRES_AT: "2000-01-01T00:00:00.000Z" });
function adapter(responses: LinkedInRecord[]) {
  const calls: Parameters<LinkedInAdapter["get"]>[0][] = [];
  return { calls, get: async (request: Parameters<LinkedInAdapter["get"]>[0]) => {
    calls.push(request); const result = responses.shift(); if (!result) throw new Error("Unexpected request"); return result;
  } };
}
const identity = { id: "example-member", vanityName: "example-person" };
const role = { organization: "urn:li:organization:12345678", role: "ADMINISTRATOR", state: "APPROVED" };
const options = { config, token: "joint-private-token", expiresAt: "2099-01-01T00:00:00.000Z",
  expectedVanity: identity.vanityName, withOrganization: true };
describe("joint member and company LinkedIn authorization", () => {
  it("requests the union of necessary scopes to avoid invalidating tokens with a narrower grant", () => {
    expect(memberAuthorizationScopes(true)).toEqual(["rw_organization_admin", "r_organization_social",
      "r_basicprofile", "r_member_postAnalytics", "r_member_profileAnalytics"]);
    expect(memberAuthorizationScopes(false)).not.toContain("rw_organization_admin");
  });
  it("returns matching token values only after checking the member, administrator role and organization", async () => {
    const memberAdapter = adapter([identity]);
    const organizationAdapter = adapter([{ elements: [role], paging: { total: 1 } }, { id: 12345678 }]);
    const result = await memberAuthorizationValues({ ...options, memberAdapter, organizationAdapter });
    expect(result.values.LINKEDIN_ACCESS_TOKEN).toBe("joint-private-token");
    expect(result.values.LINKEDIN_MEMBER_ACCESS_TOKEN).toBe("joint-private-token");
    expect(result.values.LINKEDIN_TOKEN_EXPIRES_AT).toBe(options.expiresAt);
    expect(result.values.LINKEDIN_MEMBER_ID).toBe(identity.id);
    expect(result.values).not.toHaveProperty("LINKEDIN_ORGANIZATION_ID");
    expect(organizationAdapter.calls.map(call => call.path)).toEqual(["organizationAcls", "organizations/12345678"]);
    expect(organizationAdapter.calls.every(call => call.accessToken === "joint-private-token")).toBe(true);
  });
  it("rejects a different personal profile before any company access", async () => {
    const organizationAdapter = adapter([]);
    await expect(memberAuthorizationValues({ ...options, memberAdapter: adapter([{ ...identity, vanityName: "wrong-member" }]),
      organizationAdapter })).rejects.toThrow(/does not match/);
    expect(organizationAdapter.calls).toHaveLength(0);
  });
  it("rejects a missing or unapproved company role without returning credentials to save", async () => {
    for (const row of [{ ...role, state: "REQUESTED" }, { ...role, role: "ANALYST" }, { ...role, organization: "urn:li:organization:999" }]) {
      await expect(memberAuthorizationValues({ ...options, memberAdapter: adapter([identity]),
        organizationAdapter: adapter([{ elements: [row] }]) })).rejects.toThrow(/not an approved administrator/);
    }
  });
  it("requires a selected company before joint authorization but allows a standalone personal grant", async () => {
    const memberAdapter = adapter([]);
    await expect(memberAuthorizationValues({ ...options, config: loadConfig({ AUTH_MODE: "none" }),
      memberAdapter, organizationAdapter: adapter([]) })).rejects.toThrow(/Select/);
    expect(memberAdapter.calls).toHaveLength(0);
    const result = await memberAuthorizationValues({ ...options, withOrganization: false,
      memberAdapter: adapter([identity]), organizationAdapter: adapter([]) });
    expect(result.values).not.toHaveProperty("LINKEDIN_ACCESS_TOKEN");
  });
});
