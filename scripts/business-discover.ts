/** Read-only discovery of Google Business Profile account and location IDs. */
import "dotenv/config";
import { readFileSync, writeFileSync } from "node:fs";
import { google } from "googleapis";
import { GoogleBusinessFetchAdapter } from "../src/connectors/google-business/google-business-connector.js";
import { discoverBusinessLocations, selectBusinessLocation } from "../src/connectors/google-business/discovery.js";
import { loadConfig } from "../src/config/env.js";

function options(argv: readonly string[]) {
  const values: { write: boolean; locationId?: string; accountId?: string } = { write: false };
  for (const argument of argv) {
    if (argument === "--write") values.write = true;
    else if (/^--location-id=\d+$/.test(argument)) values.locationId = argument.slice("--location-id=".length);
    else if (/^--account-id=\d+$/.test(argument)) values.accountId = argument.slice("--account-id=".length);
    else throw new Error(`Unknown option: ${argument}`);
  }
  return values;
}

function saveSelection(accountId: string, locationId: string): void {
  let contents = readFileSync(".env", "utf8");
  for (const [key, value] of [
    ["GOOGLE_BUSINESS_ACCOUNT_ID", accountId],
    ["GOOGLE_BUSINESS_LOCATION_ID", locationId],
  ]) {
    const line = `${key}=${value}`;
    const pattern = new RegExp(`^${key}=.*$`, "m");
    contents = pattern.test(contents)
      ? contents.replace(pattern, line)
      : `${contents}${contents.endsWith("\n") ? "" : "\n"}${line}\n`;
  }
  writeFileSync(".env", contents);
}

async function main(): Promise<void> {
  const args = options(process.argv.slice(2));
  const config = loadConfig();
  const useRefresh = Boolean(
    config.GOOGLE_BUSINESS_OAUTH_CLIENT_ID &&
    config.GOOGLE_BUSINESS_OAUTH_CLIENT_SECRET &&
    config.GOOGLE_BUSINESS_REFRESH_TOKEN,
  );
  if (!useRefresh && !config.GOOGLE_BUSINESS_ACCESS_TOKEN) {
    throw new Error("Configure Business Profile OAuth first: npm run oauth -- business --write");
  }
  const oauth = useRefresh
    ? new google.auth.OAuth2(config.GOOGLE_BUSINESS_OAUTH_CLIENT_ID, config.GOOGLE_BUSINESS_OAUTH_CLIENT_SECRET)
    : undefined;
  if (oauth) oauth.setCredentials({ refresh_token: config.GOOGLE_BUSINESS_REFRESH_TOKEN! });
  const adapter = new GoogleBusinessFetchAdapter(async () => {
    if (!oauth) return config.GOOGLE_BUSINESS_ACCESS_TOKEN!;
    const token = await oauth.getAccessToken();
    if (!token.token) throw new Error("Google did not return a Business Profile access token");
    return token.token;
  });
  const locations = await discoverBusinessLocations(adapter, config.GOOGLE_BUSINESS_TIMEOUT_MS);
  process.stdout.write(`${JSON.stringify({ locations }, null, 2)}\n`);
  if (!args.write) return;
  const selected = selectBusinessLocation(locations, args.locationId, args.accountId);
  saveSelection(selected.accountId, selected.locationId);
  process.stdout.write(`Saved Business Profile account ${selected.accountId} and location ${selected.locationId} to .env.\n`);
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "Business Profile discovery failed";
  process.stderr.write(`${message}\n`);
  if (message.includes("API request failed (429)")) {
    process.stderr.write("Check the Business Profile API quota in Google Cloud Console. If it is 0 QPM, request Application for Basic API Access for this project, not a quota increase.\n");
  }
  process.exitCode = 1;
});
