import type { AppConfig } from "../../config/env.js";
import { LinkedInConnector, linkedInReadScopes, type LinkedInAdapter } from "./linkedin-connector.js";
import { LinkedInMemberConnector, linkedInMemberScopes } from "./linkedin-member-connector.js";

export function memberAuthorizationScopes(withOrganization: boolean): readonly string[] {
  return withOrganization ? [...linkedInReadScopes, ...linkedInMemberScopes] : linkedInMemberScopes;
}

/** Validate all identities and roles before the CLI writes any credential. */
export async function memberAuthorizationValues(options: {
  config: AppConfig; token: string; expiresAt: string; expectedVanity: string; withOrganization: boolean;
  memberAdapter: LinkedInAdapter; organizationAdapter: LinkedInAdapter;
}): Promise<{ values: Record<string, string>; vanityName: string }> {
  if (options.withOrganization && !options.config.LINKEDIN_ORGANIZATION_ID) throw new Error("Select the intended organization before joint authorization");
  const profile = await new LinkedInMemberConnector({ config: { ...options.config,
    LINKEDIN_MEMBER_ACCESS_TOKEN: options.token, LINKEDIN_MEMBER_TOKEN_EXPIRES_AT: options.expiresAt,
    LINKEDIN_MEMBER_EXPECTED_VANITY: options.expectedVanity, LINKEDIN_MEMBER_ID: undefined },
    adapter: options.memberAdapter }).profile();
  const values: Record<string, string> = { LINKEDIN_MEMBER_ACCESS_TOKEN: options.token,
    LINKEDIN_MEMBER_TOKEN_EXPIRES_AT: options.expiresAt, LINKEDIN_MEMBER_ID: String(profile.id),
    LINKEDIN_MEMBER_EXPECTED_VANITY: options.expectedVanity };
  if (options.withOrganization) {
    const connector = new LinkedInConnector({ config: { ...options.config,
      LINKEDIN_ACCESS_TOKEN: options.token, LINKEDIN_TOKEN_EXPIRES_AT: options.expiresAt }, adapter: options.organizationAdapter });
    const discovery = await connector.organizations();
    const urn = "urn:li:organization:" + options.config.LINKEDIN_ORGANIZATION_ID;
    if (!discovery.rows.some(row => row.organization === urn && row.role === "ADMINISTRATOR" && row.state === "APPROVED")) {
      throw new Error("Personal profile is not an approved administrator of the selected organization; no credentials stored");
    }
    await connector.organization();
    values.LINKEDIN_ACCESS_TOKEN = options.token;
    values.LINKEDIN_TOKEN_EXPIRES_AT = options.expiresAt;
  }
  return { values, vanityName: String(profile.vanityName) };
}
