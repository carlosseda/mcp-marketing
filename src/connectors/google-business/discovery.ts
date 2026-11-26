import type { GoogleBusinessAdapter, GoogleBusinessRecord } from "./google-business-connector.js";

export type DiscoveredBusinessLocation = {
  accountId: string;
  accountName: string;
  locationId: string;
  title: string;
};

function record(value: unknown): value is GoogleBusinessRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function resourceId(value: unknown, prefix: string): string | undefined {
  if (typeof value !== "string") return undefined;
  const match = new RegExp(`^${prefix}/(\\d+)$`).exec(value);
  return match?.[1];
}

async function pages(
  fetchPage: (pageToken?: string) => Promise<GoogleBusinessRecord>,
  field: string,
): Promise<GoogleBusinessRecord[]> {
  const rows: GoogleBusinessRecord[] = [];
  const seenTokens = new Set<string>();
  let pageToken: string | undefined;
  for (let page = 0; page < 100; page += 1) {
    const response = await fetchPage(pageToken);
    const batch = response[field] ?? [];
    if (!Array.isArray(batch)) throw new Error(`Google Business Profile returned no ${field} list`);
    rows.push(...batch.filter(record));
    const next = response.nextPageToken;
    if (typeof next !== "string" || !next) return rows;
    if (seenTokens.has(next)) throw new Error("Google Business Profile repeated a page token");
    seenTokens.add(next);
    pageToken = next;
  }
  throw new Error("Google Business Profile discovery exceeded 100 pages");
}

export async function discoverBusinessLocations(
  adapter: GoogleBusinessAdapter,
  timeoutMs: number,
): Promise<DiscoveredBusinessLocation[]> {
  const accounts = await pages(
    (pageToken) => adapter.get({
      service: "account_management",
      path: "/v1/accounts",
      parameters: { pageSize: 20, pageToken },
      timeoutMs,
    }),
    "accounts",
  );
  const locations: DiscoveredBusinessLocation[] = [];
  for (const account of accounts) {
    const accountId = resourceId(account.name, "accounts");
    if (!accountId) continue;
    const found = await pages(
      (pageToken) => adapter.get({
        service: "business_information",
        path: `/v1/accounts/${accountId}/locations`,
        parameters: { readMask: "name,title", pageSize: 100, pageToken },
        timeoutMs,
      }),
      "locations",
    );
    for (const location of found) {
      const locationId = resourceId(location.name, "locations");
      if (!locationId) continue;
      locations.push({
        accountId,
        accountName: typeof account.accountName === "string" ? account.accountName : "",
        locationId,
        title: typeof location.title === "string" ? location.title : "",
      });
    }
  }
  return locations;
}

export function selectBusinessLocation(
  locations: readonly DiscoveredBusinessLocation[],
  locationId?: string,
  accountId?: string,
): DiscoveredBusinessLocation {
  const matches = locations.filter((location) =>
    (!locationId || location.locationId === locationId) &&
    (!accountId || location.accountId === accountId));
  if (matches.length !== 1) {
    throw new Error(`Expected exactly one Business Profile location, found ${matches.length}; use --location-id and, if needed, --account-id`);
  }
  return matches[0]!;
}
