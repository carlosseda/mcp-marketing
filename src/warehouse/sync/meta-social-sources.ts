import { z } from "zod";
import type { MetaRecord } from "../../connectors/meta/meta-connector.js";
import type { SyncWindow, WarehouseBatch, WarehouseColumn, WarehouseRow, WarehouseSyncSource } from "./types.js";

type Report = { rows: MetaRecord[]; truncated: boolean };
interface Facebook {
  readonly facebookPageId: string | undefined;
  facebookAccount(): Promise<MetaRecord>;
  facebookPosts(request: { from: string; to: string; maxRows?: number }): Promise<{ items: MetaRecord[]; truncated: boolean }>;
}
interface Ads {
  readonly descriptor: { accountId?: string };
  account(): Promise<MetaRecord>;
  entities(kind: "campaigns", activeOnly: boolean): Promise<Report>;
  insights(request: SyncWindow & { level: "campaign"; platform: "all"; daily: true }): Promise<Report>;
}
const columns = (entries: readonly (readonly [string, WarehouseColumn["type"]])[]): WarehouseColumn[] => entries.map(([name, type]) => ({ name, type }));
function unique(values: string[]): void { if (new Set(values).size !== values.length) throw new Error("Duplicate Meta warehouse keys; no partitions replaced"); }
function complete(report: Report): MetaRecord[] {
  if (report.truncated) throw new Error("Meta Ads report is truncated; reduce the window or raise META_MAX_ROWS before retrying");
  return report.rows;
}
function id(value: unknown): string {
  if (typeof value !== "string" || !/^[0-9]+$/.test(value)) throw new Error("Missing or invalid Meta identity");
  return value;
}
function integer(value: unknown): number | string | null {
  if (value === undefined || value === null) return null;
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return value;
  if (typeof value === "string" && /^[0-9]+$/.test(value) && BigInt(value) <= 9223372036854775807n) return value;
  throw new Error("Invalid Meta integer metric");
}
function money(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || !/^[0-9]{1,29}(?:\.[0-9]{1,9})?$/.test(value)) throw new Error("Invalid Meta spend amount");
  return value;
}

export class FacebookSyncSource implements WarehouseSyncSource {
  readonly provider = "facebook";
  readonly accountId: string | undefined;
  constructor(private readonly connector: Facebook, private readonly now: () => Date = () => new Date()) { this.accountId = connector.facebookPageId; }
  async fetch(_window: SyncWindow): Promise<WarehouseBatch[]> {
    if (!this.accountId) throw new Error("Missing configured Facebook Page");
    const ingested = this.now().toISOString(), snapshot = ingested.slice(0, 10);
    const page = await this.connector.facebookAccount();
    if (id(page.id) !== this.accountId) throw new Error("Unexpected Facebook Page in response");
    const posts = await this.connector.facebookPosts({ from: "1970-01-01", to: snapshot });
    if (posts.truncated) throw new Error("Facebook post snapshot is truncated; raise META_MAX_ROWS before retrying");
    const rows = posts.items.map((post): WarehouseRow => {
      if (typeof post.id !== "string" || !post.id.startsWith(this.accountId + "_") || !/^\d+_\d+$/.test(post.id)) throw new Error("Unexpected Facebook post identity");
      if (typeof post.created_time !== "string" || !Number.isFinite(Date.parse(post.created_time))) throw new Error("Invalid Facebook publication timestamp");
      const published = new Date(post.created_time).toISOString();
      if (published > ingested) throw new Error("Facebook snapshot contains a future publication");
      return { snapshot_date: snapshot, page_id: this.accountId!, post_id: post.id, published_at: published,
        message: typeof post.message === "string" ? post.message : null,
        permalink: typeof post.permalink_url === "string" ? post.permalink_url : null,
        payload_json: JSON.stringify(post), ingested_at: ingested };
    });
    unique(rows.map(row => String(row.post_id)));
    const snapshotWindow = { from: snapshot, to: snapshot };
    return [{ table: "facebook_page_snapshots", partitionColumn: "snapshot_date", window: snapshotWindow, columns: columns([
      ["snapshot_date", "DATE"], ["page_id", "STRING"], ["name", "STRING"], ["followers_count", "INT64"], ["fan_count", "INT64"], ["payload_json", "STRING"], ["ingested_at", "TIMESTAMP"],
    ]), rows: [{ snapshot_date: snapshot, page_id: this.accountId, name: typeof page.name === "string" ? page.name : null,
      followers_count: integer(page.followers_count), fan_count: integer(page.fan_count), payload_json: JSON.stringify(page), ingested_at: ingested }] },
    { table: "facebook_posts_snapshots", partitionColumn: "snapshot_date", window: snapshotWindow, columns: columns([
      ["snapshot_date", "DATE"], ["page_id", "STRING"], ["post_id", "STRING"], ["published_at", "TIMESTAMP"], ["message", "STRING"], ["permalink", "STRING"], ["payload_json", "STRING"], ["ingested_at", "TIMESTAMP"],
    ]), rows }];
  }
}

export class MetaAdsSyncSource implements WarehouseSyncSource {
  readonly provider = "meta_ads";
  readonly accountId: string | undefined;
  constructor(private readonly connector: Ads, private readonly now: () => Date = () => new Date()) { this.accountId = connector.descriptor.accountId; }
  async fetch(window: SyncWindow): Promise<WarehouseBatch[]> {
    if (!this.accountId || !/^act_[0-9]+$/.test(this.accountId)) throw new Error("Missing configured Meta Ads account");
    if (!z.iso.date().safeParse(window.from).success || !z.iso.date().safeParse(window.to).success || window.from > window.to) throw new Error("Invalid Meta Ads window");
    const ingested = this.now().toISOString(), snapshot = ingested.slice(0, 10);
    const account = await this.connector.account();
    if (account.id !== this.accountId) throw new Error("Unexpected advertising account in response");
    if (typeof account.currency !== "string" || !/^[A-Z]{3}$/.test(account.currency) || typeof account.timezone_name !== "string" || !account.timezone_name) throw new Error("Missing advertising currency or timezone");
    const campaigns = complete(await this.connector.entities("campaigns", false));
    const insights = complete(await this.connector.insights({ ...window, level: "campaign", platform: "all", daily: true }));
    const campaignRows = campaigns.map((campaign): WarehouseRow => ({ snapshot_date: snapshot, account_id: this.accountId!, campaign_id: id(campaign.id), payload_json: JSON.stringify(campaign), ingested_at: ingested }));
    unique(campaignRows.map(row => String(row.campaign_id)));
    const daily = insights.map((item): WarehouseRow => {
      if (item.account_id !== this.accountId!.slice(4)) throw new Error("Unexpected advertising account in insight");
      if (typeof item.date_start !== "string" || !z.iso.date().safeParse(item.date_start).success || item.date_stop !== item.date_start || item.date_start < window.from || item.date_start > window.to) throw new Error("Advertising insight is not one account-local day within the requested window");
      if (typeof item.publisher_platform !== "string" || !/^[a-z_]+$/.test(item.publisher_platform)) throw new Error("Missing advertising publisher platform");
      if (item.account_currency !== undefined && item.account_currency !== account.currency) throw new Error("Advertising currency mismatch");
      return { date: item.date_start, account_id: this.accountId!, campaign_id: id(item.campaign_id), platform: item.publisher_platform,
        account_timezone: account.timezone_name as string, currency: account.currency as string, spend: money(item.spend),
        impressions: integer(item.impressions), reach: integer(item.reach), clicks: integer(item.clicks), link_clicks: integer(item.inline_link_clicks),
        payload_json: JSON.stringify(item), ingested_at: ingested };
    });
    unique(daily.map(row => `${row.date}|${row.campaign_id}|${row.platform}`));
    const snapshotWindow = { from: snapshot, to: snapshot };
    return [{ table: "meta_ads_account_snapshots", partitionColumn: "snapshot_date", window: snapshotWindow, columns: columns([
      ["snapshot_date", "DATE"], ["account_id", "STRING"], ["currency", "STRING"], ["account_timezone", "STRING"], ["account_status", "INT64"],
      ["campaigns_returned", "INT64"], ["insight_rows_returned", "INT64"], ["report_from", "DATE"], ["report_to", "DATE"], ["payload_json", "STRING"], ["ingested_at", "TIMESTAMP"],
    ]), rows: [{ snapshot_date: snapshot, account_id: this.accountId, currency: account.currency, account_timezone: account.timezone_name,
      account_status: integer(account.account_status), campaigns_returned: campaigns.length, insight_rows_returned: insights.length,
      report_from: window.from, report_to: window.to, payload_json: JSON.stringify(account), ingested_at: ingested }] },
    { table: "meta_ads_campaign_snapshots", partitionColumn: "snapshot_date", window: snapshotWindow, columns: columns([
      ["snapshot_date", "DATE"], ["account_id", "STRING"], ["campaign_id", "STRING"], ["payload_json", "STRING"], ["ingested_at", "TIMESTAMP"],
    ]), rows: campaignRows },
    { table: "meta_ads_daily", partitionColumn: "date", columns: columns([
      ["date", "DATE"], ["account_id", "STRING"], ["campaign_id", "STRING"], ["platform", "STRING"], ["account_timezone", "STRING"], ["currency", "STRING"],
      ["spend", "NUMERIC"], ["impressions", "INT64"], ["reach", "INT64"], ["clicks", "INT64"], ["link_clicks", "INT64"], ["payload_json", "STRING"], ["ingested_at", "TIMESTAMP"],
    ]), rows: daily }];
  }
}
