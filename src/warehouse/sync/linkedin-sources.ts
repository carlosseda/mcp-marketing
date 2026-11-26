import { z } from "zod";
import type { LinkedInRecord } from "../../connectors/linkedin/linkedin-connector.js";
import type { MemberPostMetric } from "../../connectors/linkedin/linkedin-member-connector.js";
import type { SyncWindow, WarehouseBatch, WarehouseColumn, WarehouseRow, WarehouseSyncSource } from "./types.js";

type Report = { rows: LinkedInRecord[]; truncated: boolean };
type Identity = { descriptor: { accountId?: string } };
interface Company extends Identity {
  statistics(kind: "content" | "followers" | "page", range: SyncWindow): Promise<Report>;
  posts(): Promise<Report>;
}
interface Member extends Identity {
  postStatistics(request: SyncWindow & { metric: MemberPostMetric; aggregation: "DAILY" }): Promise<Report>;
  followers(range?: SyncWindow): Promise<Report>;
}
const record = (value: unknown): value is LinkedInRecord => value !== null && typeof value === "object" && !Array.isArray(value);
const columns = (entries: readonly (readonly [string, WarehouseColumn["type"]])[]): WarehouseColumn[] => entries.map(([name, type]) => ({ name, type }));
function complete(report: Report): LinkedInRecord[] {
  if (report.truncated) throw new Error("LinkedIn sync response is truncated; no partitions replaced");
  return report.rows;
}
function epoch(value: unknown): string {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || !Number.isFinite(new Date(value).getTime())) throw new Error("Invalid LinkedIn timestamp");
  return new Date(value).toISOString();
}
function calendar(value: unknown): string {
  if (!record(value) || !Number.isInteger(value.year) || !Number.isInteger(value.month) || !Number.isInteger(value.day)) throw new Error("Missing LinkedIn calendar date");
  const date = `${String(value.year).padStart(4, "0")}-${String(value.month).padStart(2, "0")}-${String(value.day).padStart(2, "0")}`;
  if (!z.iso.date().safeParse(date).success) throw new Error("Invalid LinkedIn calendar date");
  return date + "T00:00:00.000Z";
}
function period(row: LinkedInRecord, member: boolean, window: SyncWindow) {
  const range = member ? row.dateRange : row.timeRange;
  if (!record(range)) throw new Error("LinkedIn daily row has no date range");
  const start = member ? calendar(range.start) : epoch(range.start);
  const end = member ? calendar(range.end) : epoch(range.end);
  const date = start.slice(0, 10);
  if (!start.endsWith("T00:00:00.000Z") || Date.parse(end) - Date.parse(start) !== 86400000 || date < window.from || date > window.to) throw new Error("LinkedIn row is not one UTC day within the requested window");
  return { date, period_start: start, period_end: end };
}
function count(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw new Error("Invalid LinkedIn count");
  return value;
}
function unique(keys: string[]): void {
  if (new Set(keys).size !== keys.length) throw new Error("Duplicate LinkedIn row keys; no partitions replaced");
}

export class LinkedInCompanySyncSource implements WarehouseSyncSource {
  readonly provider = "linkedin";
  readonly accountId: string | undefined;
  constructor(private readonly connector: Company, private readonly now: () => Date = () => new Date()) { this.accountId = connector.descriptor.accountId; }
  async fetch(window: SyncWindow): Promise<WarehouseBatch[]> {
    if (!this.accountId) throw new Error("Missing LinkedIn organization identity");
    const ingested = this.now().toISOString(), snapshot = ingested.slice(0, 10);
    const rows: WarehouseRow[] = [];
    for (const kind of ["content", "followers", "page"] as const) {
      const report = await this.connector.statistics(kind, window);
      for (const item of complete(report)) {
        const identity = item.organizationalEntity ?? item.organization;
        if (identity !== `urn:li:organization:${this.accountId}`) throw new Error("Unexpected LinkedIn organization in sync response");
        rows.push({ ...period(item, false, window), organization_id: this.accountId, statistic: kind,
          scope: kind === "content" ? "organic_only" : kind === "followers" ? "follower_gains" : "provider_reported_page_boundaries",
          payload_json: JSON.stringify(item), ingested_at: ingested });
      }
    }
    unique(rows.map(row => `${row.date}|${row.statistic}`));
    const posts = complete(await this.connector.posts()).map((item): WarehouseRow => {
      if (typeof item.id !== "string" || !/^urn:li:(share|ugcPost):[0-9]+$/.test(item.id) || item.author !== `urn:li:organization:${this.accountId}`) throw new Error("Unexpected LinkedIn post identity");
      return { snapshot_date: snapshot, organization_id: this.accountId!, post_urn: item.id,
        published_at: item.publishedAt === undefined ? null : epoch(item.publishedAt),
        modified_at: item.lastModifiedAt === undefined ? null : epoch(item.lastModifiedAt), payload_json: JSON.stringify(item), ingested_at: ingested };
    });
    unique(posts.map(post => String(post.post_urn)));
    return [{ table: "linkedin_company_daily", partitionColumn: "date", columns: columns([
      ["date", "DATE"], ["organization_id", "STRING"], ["statistic", "STRING"], ["scope", "STRING"],
      ["period_start", "TIMESTAMP"], ["period_end", "TIMESTAMP"], ["payload_json", "STRING"], ["ingested_at", "TIMESTAMP"],
    ]), rows }, { table: "linkedin_company_posts", partitionColumn: "snapshot_date", window: { from: snapshot, to: snapshot }, columns: columns([
      ["snapshot_date", "DATE"], ["organization_id", "STRING"], ["post_urn", "STRING"], ["published_at", "TIMESTAMP"],
      ["modified_at", "TIMESTAMP"], ["payload_json", "STRING"], ["ingested_at", "TIMESTAMP"],
    ]), rows: posts }];
  }
}

export class LinkedInMemberSyncSource implements WarehouseSyncSource {
  readonly provider = "linkedin_member";
  readonly accountId: string | undefined;
  constructor(private readonly connector: Member, private readonly now: () => Date = () => new Date()) { this.accountId = connector.descriptor.accountId; }
  async fetch(window: SyncWindow): Promise<WarehouseBatch[]> {
    if (!this.accountId) throw new Error("Missing personal LinkedIn identity");
    const ingested = this.now().toISOString(), snapshot = ingested.slice(0, 10);
    const rows: WarehouseRow[] = [];
    for (const metric of ["IMPRESSION", "REACTION", "COMMENT", "RESHARE"] as const) {
      for (const item of complete(await this.connector.postStatistics({ ...window, metric, aggregation: "DAILY" }))) {
        if (item.metricType !== metric) throw new Error("Unexpected LinkedIn member metric");
        rows.push({ ...period(item, true, window), member_id: this.accountId, metric, value: count(item.count),
          scope: "provider_reported_daily", payload_json: JSON.stringify(item), ingested_at: ingested });
      }
    }
    for (const item of complete(await this.connector.followers(window))) {
      rows.push({ ...period(item, true, window), member_id: this.accountId, metric: "MEMBER_FOLLOWERS_REPORTED", value: count(item.memberFollowersCount),
        scope: "provider_reported_daily_do_not_sum", payload_json: JSON.stringify(item), ingested_at: ingested });
    }
    unique(rows.map(row => `${row.date}|${row.metric}`));
    const current = complete(await this.connector.followers());
    if (current.length !== 1) throw new Error("Expected one current personal follower count");
    return [{ table: "linkedin_member_daily", partitionColumn: "date", columns: columns([
      ["date", "DATE"], ["member_id", "STRING"], ["metric", "STRING"], ["value", "INT64"], ["scope", "STRING"],
      ["period_start", "TIMESTAMP"], ["period_end", "TIMESTAMP"], ["payload_json", "STRING"], ["ingested_at", "TIMESTAMP"],
    ]), rows }, { table: "linkedin_member_snapshots", partitionColumn: "snapshot_date", window: { from: snapshot, to: snapshot }, columns: columns([
      ["snapshot_date", "DATE"], ["member_id", "STRING"], ["followers_count", "INT64"], ["payload_json", "STRING"], ["ingested_at", "TIMESTAMP"],
    ]), rows: [{ snapshot_date: snapshot, member_id: this.accountId, followers_count: count(current[0]!.memberFollowersCount), payload_json: JSON.stringify(current[0]), ingested_at: ingested }] }];
  }
}
