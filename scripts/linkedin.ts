import "dotenv/config";
import { readFileSync, writeFileSync } from "node:fs";
import { loadConfig } from "../src/config/env.js";
import { FetchLinkedInAdapter, LinkedInConnector } from "../src/connectors/linkedin/linkedin-connector.js";
import { memberAuthorizationScopes, memberAuthorizationValues } from "../src/connectors/linkedin/member-authorization.js";
import { FetchLinkedInMemberAdapter } from "../src/connectors/linkedin/linkedin-member-connector.js";
import { authorizeLinkedIn } from "../src/connectors/linkedin/oauth.js";

// Update all occurrences, retaining unrelated values and comments. Never print secrets.
function save(values: Record<string, string>): void {
  let text = readFileSync(".env", "utf8");
  for (const [key, value] of Object.entries(values)) {
    const line = key + "=" + JSON.stringify(value);
    const pattern = new RegExp("^" + key + "=.*$", "gm");
    text = pattern.test(text) ? text.replace(pattern, () => line) : text + (text.endsWith("\n") ? "" : "\n") + line + "\n";
  }
  writeFileSync(".env", text, { mode: 0o600 });
}

async function main(): Promise<void> {
  const [command, ...flags] = process.argv.slice(2);
  if (!["oauth", "member-oauth", "discover", "select"].includes(command ?? "")) {
    console.log("Usage: npm run linkedin -- oauth [--port=8788] | member-oauth --expected-vanity=PROFILE [--with-organization] [--port=8788] | discover | select --organization-id=NUMERIC_ID");
    return;
  }
  const config = loadConfig();
  if (command === "oauth" || command === "member-oauth") {
    const member = command === "member-oauth";
    const withOrganization = member && flags.includes("--with-organization");
    if (member && config.LINKEDIN_ORGANIZATION_ID && !withOrganization) {
      throw new Error("An organization is selected; use --with-organization to avoid invalidating its token");
    }
    if (!member && config.LINKEDIN_MEMBER_ACCESS_TOKEN) {
      throw new Error("A personal grant exists; renew both with member-oauth --expected-vanity=PROFILE --with-organization");
    }
    if (withOrganization && !config.LINKEDIN_ORGANIZATION_ID) throw new Error("Select the intended organization before joint authorization");
    if (!config.LINKEDIN_APP_ID || !config.LINKEDIN_CLIENT_ID || !config.LINKEDIN_CLIENT_SECRET) {
      throw new Error("Set LINKEDIN_APP_ID, LINKEDIN_CLIENT_ID and LINKEDIN_CLIENT_SECRET from the approved Community Management app in .env first");
    }
    if (flags.some(flag => !/^--port=\d+$/.test(flag) && !(member && (/^--expected-vanity=[A-Za-z0-9_-]+$/.test(flag) || flag === "--with-organization")))) {
      throw new Error("Use --port=NUMBER and, for member-oauth, --expected-vanity=PROFILE");
    }
    const expectedVanity = flags.find(flag => flag.startsWith("--expected-vanity="))?.slice("--expected-vanity=".length);
    if (member && !expectedVanity) throw new Error("Member OAuth requires --expected-vanity=PROFILE from the intended /in/ URL");
    const portFlag = flags.find(flag => flag.startsWith("--port="));
    const port = portFlag ? Number(portFlag.slice(7)) : 8788;
    if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("Invalid callback port");
    console.log("Using LinkedIn app " + config.LINKEDIN_APP_ID + ". Confirm this is the Community Management-approved app.");
    console.log(member ? "Sign in as the personal profile /in/" + expectedVanity + ". The identity is checked before saving." :
      "Sign in as the administrator of the intended company Page. The MCP exposes read tools only.");
    const result = await authorizeLinkedIn({ clientId: config.LINKEDIN_CLIENT_ID, clientSecret: config.LINKEDIN_CLIENT_SECRET, port,
      ...(member ? { scopes: memberAuthorizationScopes(withOrganization) } : {}),
      onReady: (url, redirect) => { console.log("Register this exact redirect URL in LinkedIn Auth: " + redirect);
        console.log("Open on this computer:\n" + url + "\nWaiting for authorization..."); } });
    if (member) {
      const verified = await memberAuthorizationValues({ config, token: result.token, expiresAt: result.expiresAt,
        expectedVanity: expectedVanity!, withOrganization,
        memberAdapter: new FetchLinkedInMemberAdapter(), organizationAdapter: new FetchLinkedInAdapter() });
      save(verified.values);
      console.log("Verified personal LinkedIn profile " + verified.vanityName + ". " +
        (withOrganization ? "Company administrator access verified; joint token saved privately for both connectors." :
          "Member token saved privately. Changing scopes can invalidate older company tokens; use --with-organization for both.") +
        " Expires at " + result.expiresAt);
      return;
    }
    // A new member/token must select the organization again.
    save({ LINKEDIN_ACCESS_TOKEN: result.token, LINKEDIN_TOKEN_EXPIRES_AT: result.expiresAt, LINKEDIN_ORGANIZATION_ID: "" });
    console.log("LinkedIn token saved privately to .env. Expires at " + result.expiresAt + ". Run npm run linkedin -- discover");
    return;
  }
  if (!config.LINKEDIN_ACCESS_TOKEN) throw new Error("Authorize first: npm run linkedin -- oauth");
  const connector = new LinkedInConnector({ config, adapter: new FetchLinkedInAdapter() });
  const discovery = await connector.organizations();
  if (command === "discover") {
    const organizations = discovery.rows.map(row => ({ organization: row.organization, role: row.role, state: row.state }));
    console.log(JSON.stringify({ organizations, truncated: discovery.truncated }, null, 2));
    console.log("Select the confirmed Page: npm run linkedin -- select --organization-id=NUMERIC_ID");
    return;
  }
  const id = flags.find(flag => flag.startsWith("--organization-id="))?.slice("--organization-id=".length);
  if (!id || !/^\d+$/.test(id) || flags.length !== 1) throw new Error("Supply --organization-id=NUMERIC_ID from discovery (not the app ID)");
  const urn = "urn:li:organization:" + id;
  if (!discovery.rows.some(row => row.organization === urn && row.state === "APPROVED" && row.role === "ADMINISTRATOR")) {
    throw new Error(discovery.truncated ? "Discovery truncated; increase LINKEDIN_MAX_ROWS and retry" : "Selected Page is not an approved administrator organization");
  }
  const selected = new LinkedInConnector({ config: { ...config, LINKEDIN_ORGANIZATION_ID: id }, adapter: new FetchLinkedInAdapter() });
  const organization = await selected.organization();
  console.log(JSON.stringify({ id: organization.id, localizedName: organization.localizedName, vanityName: organization.vanityName }, null, 2));
  save({ LINKEDIN_ORGANIZATION_ID: id });
  console.log("Organization saved. Restart the MCP and call linkedin_organization to verify.");
}

main().catch(error => { console.error(error instanceof Error ? error.message : "LinkedIn setup failed"); process.exitCode = 1; });
