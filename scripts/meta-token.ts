/**
 * Turns a short-lived Meta token into the credentials the Meta connector needs,
 * and reports what that token can actually reach.
 *
 *   npm run meta-token -- exchange <short-lived-user-token>
 *   npm run meta-token -- discover
 *   npm run meta-token -- discover --write
 *
 * `exchange` swaps a short-lived user token (an hour) for a long-lived one (two
 * months) and needs META_APP_ID and META_APP_SECRET in .env. `discover` lists
 * the Pages the token administers, their Instagram professional accounts, and
 * the granted permissions, so META_FACEBOOK_PAGE_ID and
 * META_INSTAGRAM_ACCOUNT_ID are read off the API rather than guessed.
 *
 * Prefer the Page access token that `discover` prints over the user token: a
 * Page token derived from a long-lived user token does not expire, so the
 * connector stops going dark every sixty days. `--write` stores the values in
 * .env instead of printing the token.
 */
import "dotenv/config";
import { readFileSync, writeFileSync } from "node:fs";

const version = process.env.META_GRAPH_API_VERSION ?? "v26.0";
const base = `https://graph.facebook.com/${version}`;

type Json = Record<string, unknown>;

async function graph(path: string, parameters: Record<string, string>): Promise<Json> {
  const url = new URL(`${base}${path}`);
  for (const [name, value] of Object.entries(parameters)) url.searchParams.set(name, value);
  const response = await fetch(url, { headers: { accept: "application/json" } });
  const body = (await response.json()) as Json;
  if (!response.ok) {
    const error = body.error as { message?: string; type?: string; code?: number } | undefined;
    throw new Error(`Meta ${response.status}: ${error?.message ?? "request failed"}${error?.code ? ` (code ${error.code})` : ""}`);
  }
  return body;
}

function writeEnvironmentValue(name: string, value: string): void {
  const file = ".env";
  const current = readFileSync(file, "utf8");
  const line = `${name}=${value}`;
  const pattern = new RegExp(`^${name}=.*$`, "m");
  const next = pattern.test(current)
    ? current.replace(pattern, line)
    : `${current}${current.endsWith("\n") ? "" : "\n"}${line}\n`;
  writeFileSync(file, next);
}

async function exchange(shortLivedToken: string, write: boolean): Promise<number> {
  const appId = process.env.META_APP_ID;
  const appSecret = process.env.META_APP_SECRET;
  if (!appId || !appSecret) {
    process.stderr.write("Set META_APP_ID and META_APP_SECRET in .env (Meta app dashboard -> Settings -> Basic).\n");
    return 2;
  }
  const result = await graph("/oauth/access_token", {
    grant_type: "fb_exchange_token",
    client_id: appId,
    client_secret: appSecret,
    fb_exchange_token: shortLivedToken,
  });
  const token = String(result.access_token ?? "");
  if (!token) {
    process.stderr.write("Meta returned no access token.\n");
    return 1;
  }
  const days = result.expires_in ? Math.round(Number(result.expires_in) / 86_400) : undefined;
  process.stdout.write(`Long-lived user token obtained${days ? `, valid for about ${days} days` : ""}.\n`);
  if (write) {
    writeEnvironmentValue("META_ACCESS_TOKEN", token);
    process.stdout.write("Stored META_ACCESS_TOKEN in .env. Now run: npm run meta-token -- discover\n");
    return 0;
  }
  process.stdout.write(`\nMETA_ACCESS_TOKEN=${token}\n\nRun "npm run meta-token -- discover" next; a Page token is the better value to keep.\n`);
  return 0;
}

type Page = {
  id?: string;
  name?: string;
  access_token?: string;
  instagram_business_account?: { id?: string; username?: string };
};

/**
 * Pages reachable through the business portfolios rather than through the
 * user's own account list. A Page owned by a portfolio does not always come
 * back from /me/accounts even with pages_show_list granted. The Page token is
 * not part of the portfolio response, so it is read from each Page node.
 */
async function pagesFromBusinesses(token: string): Promise<Page[]> {
  const pageFields = "id,name,instagram_business_account{id,username}";
  const businesses = await graph("/me/businesses", {
    access_token: token,
    fields: `id,name,owned_pages{${pageFields}},client_pages{${pageFields}}`,
  }).catch(() => undefined);

  const portfolios = (businesses?.data ?? []) as Array<{
    name?: string;
    owned_pages?: { data?: Page[] };
    client_pages?: { data?: Page[] };
  }>;
  const found = portfolios.flatMap((portfolio) => [
    ...(portfolio.owned_pages?.data ?? []),
    ...(portfolio.client_pages?.data ?? []),
  ]);

  return Promise.all(found.map(async (page): Promise<Page> => {
    if (!page.id) return page;
    const detail = await graph(`/${page.id}`, {
      access_token: token,
      fields: "access_token,name,instagram_business_account{id,username}",
    }).catch(() => undefined);
    const merged: Page = { ...page };
    if (typeof detail?.access_token === "string") merged.access_token = detail.access_token;
    const instagram = detail?.instagram_business_account as Page["instagram_business_account"];
    if (instagram?.id) merged.instagram_business_account = instagram;
    return merged;
  }));
}

type GranularScope = { scope?: string; target_ids?: string[] };

/**
 * The last resort, and the one that works for a Page in the new Pages
 * experience: the token itself records which assets each permission was granted
 * on. A Page can be absent from /me/accounts and from every portfolio listing
 * while `granular_scopes` names it, so the ids are read from the grant and each
 * one is then resolved against the Graph API to confirm it really answers.
 */
async function pagesFromGrantedScopes(token: string, granted: unknown): Promise<Page[]> {
  const scopes = (Array.isArray(granted) ? granted : []) as GranularScope[];
  const pageIds = new Set(
    scopes
      .filter((entry) => entry.scope?.startsWith("pages_"))
      .flatMap((entry) => entry.target_ids ?? []),
  );

  const pages = await Promise.all([...pageIds].map(async (id): Promise<Page | undefined> => {
    const detail = await graph(`/${id}`, {
      access_token: token,
      fields: "id,name,access_token,instagram_business_account{id,username}",
    }).catch(() => undefined);
    if (!detail?.id) return undefined;
    const page: Page = { id: String(detail.id) };
    if (typeof detail.name === "string") page.name = detail.name;
    if (typeof detail.access_token === "string") page.access_token = detail.access_token;
    const instagram = detail.instagram_business_account as Page["instagram_business_account"];
    if (instagram?.id) page.instagram_business_account = instagram;
    return page;
  }));
  return pages.filter((page): page is Page => page !== undefined);
}

async function discover(token: string, write: boolean): Promise<number> {
  const debug = await graph("/debug_token", { input_token: token, access_token: token }).catch(() => undefined);
  const data = debug?.data as {
    scopes?: string[];
    expires_at?: number;
    type?: string;
    granular_scopes?: GranularScope[];
  } | undefined;
  if (data) {
    const expiry = data.expires_at ? new Date(data.expires_at * 1000).toISOString().slice(0, 10) : "never";
    process.stdout.write(`Token type ${data.type ?? "unknown"}, expires ${expiry}\nPermissions: ${(data.scopes ?? []).join(", ") || "none reported"}\n\n`);
    // pages_show_list is what /me/accounts below needs; the connector itself
    // does not use it, so it is missing from the connector's permission list.
    // Current tools read Instagram insights and Facebook Page metadata, not
    // Facebook Page insights; read_insights is not required for these calls.
    const required = ["instagram_basic", "instagram_manage_insights", "pages_read_engagement", "pages_show_list"];
    const missing = required.filter((permission) => !(data.scopes ?? []).includes(permission));
    if (missing.length) process.stdout.write(`Missing for the configured tools: ${missing.join(", ")}\n\n`);
  }

  const accounts = await graph("/me/accounts", {
    access_token: token,
    fields: "id,name,access_token,instagram_business_account{id,username}",
  });
  let pages = (accounts.data ?? []) as Page[];
  let via = "/me/accounts";
  if (!pages.length) {
    pages = await pagesFromBusinesses(token);
    if (pages.length) via = "the business portfolio";
  }
  if (!pages.length) {
    pages = await pagesFromGrantedScopes(token, data?.granular_scopes);
    if (pages.length) via = "the token's own granular scopes";
  }

  if (!pages.length) {
    process.stdout.write(
      "No Page reached this token, neither through /me/accounts nor through a business portfolio.\n\n" +
      "Most often the asset selection in the login dialog was left empty: generate the token again and\n" +
      "select the intended Facebook Page and Instagram account explicitly. If that changes nothing, check that the\n" +
      "Facebook user who approved it holds a role on the Page itself.\n",
    );
    return 1;
  }
  if (via !== "/me/accounts") process.stdout.write(`Reached through ${via}; /me/accounts returned nothing.\n\n`);

  for (const page of pages) {
    const instagram = page.instagram_business_account;
    process.stdout.write(`Page "${page.name ?? "(unnamed)"}"\n  META_FACEBOOK_PAGE_ID=${page.id ?? ""}\n`);
    process.stdout.write(instagram?.id
      ? `  META_INSTAGRAM_ACCOUNT_ID=${instagram.id}   (@${instagram.username ?? "unknown"})\n`
      : "  No Instagram professional account is linked to this Page.\n");
  }

  const [first] = pages;
  if (write && first?.id) {
    writeEnvironmentValue("META_FACEBOOK_PAGE_ID", first.id);
    if (first.instagram_business_account?.id) writeEnvironmentValue("META_INSTAGRAM_ACCOUNT_ID", first.instagram_business_account.id);
    if (first.access_token) writeEnvironmentValue("META_ACCESS_TOKEN", first.access_token);
    process.stdout.write(`\nStored the Page token and IDs for "${first.name ?? first.id}" in .env.\n`);
    return 0;
  }
  if (first?.access_token) {
    process.stdout.write(`\nPage token for "${first.name ?? first.id}" (does not expire while the user token is long-lived):\n\nMETA_ACCESS_TOKEN=${first.access_token}\n`);
  }
  if (pages.length > 1) process.stdout.write("\nMore than one Page: select the Page for the intended project explicitly.\n");
  return 0;
}

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  const write = argv.includes("--write");
  const positional = argv.filter((argument) => !argument.startsWith("--"));
  const command = positional[0];

  if (command === "exchange") {
    const token = positional[1] ?? process.env.META_ACCESS_TOKEN;
    if (!token) {
      process.stderr.write("Usage: npm run meta-token -- exchange <short-lived-user-token> [--write]\n");
      return 2;
    }
    return exchange(token, write);
  }
  if (command === "discover") {
    const token = positional[1] ?? process.env.META_ACCESS_TOKEN;
    if (!token) {
      process.stderr.write("Set META_ACCESS_TOKEN in .env, or pass a token: npm run meta-token -- discover <token>\n");
      return 2;
    }
    return discover(token, write);
  }
  process.stderr.write("Usage: npm run meta-token -- <exchange|discover> [token] [--write]\n");
  return 2;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
