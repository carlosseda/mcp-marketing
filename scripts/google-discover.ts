/** Read-only discovery. Never enables services, runs SQL or writes credentials. */
import "dotenv/config";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { google } from "googleapis";

type Json = Record<string, unknown>;
const record = (value: unknown): value is Json => value !== null && typeof value === "object" && !Array.isArray(value);
const array = (value: unknown): Json[] => Array.isArray(value) ? value.filter(record) : [];
type Requester = { request<T>(options: { url: string; method: "GET"; params?: Record<string, string | number>; timeout: number }): Promise<{ data: T }> };

async function pages(client: Requester, url: string, key: string, params: Record<string, string | number> = {}) {
  const items: Json[] = [];
  let pageToken = "";
  const seen = new Set<string>();
  for (let page = 0; page < 20; page++) {
    const { data } = await client.request<Json>({ url, method: "GET", params: { ...params, ...(pageToken ? { pageToken } : {}) }, timeout: 20_000 });
    items.push(...array(data[key]));
    const next = typeof data.nextPageToken === "string" ? data.nextPageToken : "";
    if (!next) return { items, truncated: false };
    if (seen.has(next)) return { items, truncated: true };
    seen.add(next);
    pageToken = next;
  }
  return { items, truncated: true };
}

async function safe(name: string, execute: () => Promise<unknown>) {
  try { return { provider: name, ok: true, result: await execute() }; }
  catch (error) {
    const response = record(error) && record(error.response) ? error.response : {};
    const data = record(response.data) && record(response.data.error) ? response.data.error : {};
    const reasons = array(data.details).map(detail => detail.reason).filter((reason): reason is string => typeof reason === "string" && /^[A-Z_]+$/.test(reason));
    // Gaxios errors contain request headers and credentials: never serialize them.
    return { provider: name, ok: false, httpStatus: typeof response.status === "number" ? response.status : null,
      status: typeof data.status === "string" && /^[A-Z_]+$/.test(data.status) ? data.status : "REQUEST_FAILED", reasons };
  }
}

async function main() {
  const credentialPath = process.env.GOOGLE_APPLICATION_CREDENTIALS;
  const key = credentialPath ? JSON.parse(await readFile(credentialPath, "utf8")) as Json : {};
  const project = process.env.GOOGLE_CLOUD_PROJECT || (typeof key.project_id === "string" ? key.project_id : undefined);
  const auth = new google.auth.GoogleAuth({ ...(credentialPath ? { keyFilename: credentialPath } : {}), scopes: [
    "https://www.googleapis.com/auth/analytics.readonly", "https://www.googleapis.com/auth/webmasters.readonly",
    "https://www.googleapis.com/auth/bigquery.readonly",
  ] });
  const client = await auth.getClient();
  const business = new google.auth.OAuth2(process.env.GOOGLE_BUSINESS_OAUTH_CLIENT_ID, process.env.GOOGLE_BUSINESS_OAUTH_CLIENT_SECRET);
  if (process.env.GOOGLE_BUSINESS_REFRESH_TOKEN) business.setCredentials({ refresh_token: process.env.GOOGLE_BUSINESS_REFRESH_TOKEN });
  const results = await Promise.all([
    safe("analytics", async () => {
      const found = await pages(client, "https://analyticsadmin.googleapis.com/v1beta/accountSummaries", "accountSummaries", { pageSize: 200 });
      return { ...found, items: found.items.map(item => ({ account: item.account, displayName: item.displayName, properties: array(item.propertySummaries).map(property => ({ property: property.property, displayName: property.displayName })) })) };
    }),
    safe("search_console", async () => {
      const { data } = await client.request<Json>({ url: "https://www.googleapis.com/webmasters/v3/sites", method: "GET", timeout: 20_000 });
      return { sites: array(data.siteEntry).map(site => ({ siteUrl: site.siteUrl, permissionLevel: site.permissionLevel })) };
    }),
    safe("bigquery", async () => {
      if (!project) return { project: null, datasets: [], note: "Falta proyecto Cloud" };
      const found = await pages(client, `https://bigquery.googleapis.com/bigquery/v2/projects/${encodeURIComponent(project)}/datasets`, "datasets", { maxResults: 100 });
      return { project, truncated: found.truncated, unreachableLocationsNotChecked: true,
        datasets: found.items.map(dataset => ({ dataset: dataset.datasetReference, location: dataset.location, friendlyName: dataset.friendlyName })) };
    }),
    safe("google_business", async () => {
      if (!process.env.GOOGLE_BUSINESS_REFRESH_TOKEN) return { configured: false };
      const found = await pages(business, "https://mybusinessaccountmanagement.googleapis.com/v1/accounts", "accounts", { pageSize: 20 });
      return { ...found, items: found.items.map(account => ({ name: account.name, accountName: account.accountName, type: account.type })) };
    }),
  ]);
  const snapshot = { checkedAt: new Date().toISOString(), project, results };
  const directory = resolve("data/integration-discovery");
  await mkdir(directory, { recursive: true });
  await writeFile(resolve(directory, "google-latest.json"), JSON.stringify(snapshot, null, 2));
  console.log(JSON.stringify(snapshot, null, 2));
}
main().catch(() => { console.error("No se pudo leer la configuración local o inicializar las credenciales Google."); process.exitCode = 1; });
