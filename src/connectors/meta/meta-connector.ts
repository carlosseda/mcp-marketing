import type { AppConfig } from "../../config/env.js";
import { ConnectorNotConfiguredError } from "../errors.js";
import type { Connector, ConnectorDescriptor } from "../types.js";

type Scalar = string | number | boolean;
export type MetaParameters = Readonly<Record<string, Scalar | readonly string[] | undefined>>;
export type MetaRecord = Record<string, unknown>;

export interface MetaAdapter {
  get(options: {
    version: string;
    path: string;
    parameters?: MetaParameters;
    accessToken: string;
    timeoutMs: number;
  }): Promise<MetaRecord>;
}

function isRecord(value: unknown): value is MetaRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function records(value: unknown): MetaRecord[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isRecord);
}

function unixDate(date: string, endOfDay = false): string {
  const suffix = endOfDay ? "T23:59:59Z" : "T00:00:00Z";
  return String(Math.floor(new Date(`${date}${suffix}`).getTime() / 1_000));
}

export class FetchMetaAdapter implements MetaAdapter {
  async get(options: {
    version: string;
    path: string;
    parameters?: MetaParameters;
    accessToken: string;
    timeoutMs: number;
  }): Promise<MetaRecord> {
    if (!/^\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)?$/.test(options.path)) {
      throw new Error("Invalid Meta Graph API path");
    }
    const url = new URL(`https://graph.facebook.com/${options.version}${options.path}`);
    for (const [name, value] of Object.entries(options.parameters ?? {})) {
      if (value === undefined) continue;
      url.searchParams.set(name, Array.isArray(value) ? value.join(",") : String(value));
    }
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${options.accessToken}`, Accept: "application/json" },
      signal: AbortSignal.timeout(options.timeoutMs),
    });
    const payload: unknown = await response.json().catch(() => ({}));
    if (!response.ok) {
      const message = isRecord(payload) && isRecord(payload.error) && typeof payload.error.message === "string"
        ? payload.error.message
        : "Provider returned an unreadable error";
      throw new Error(`Meta Graph API request failed (${response.status}): ${message}`);
    }
    if (!isRecord(payload)) throw new Error("Meta Graph API returned an invalid response");
    return payload;
  }
}

/**
 * Instagram serves these only as one aggregated figure for the whole range,
 * never as a daily series, and rejects the entire request when they are asked
 * for as a time series: "The following metrics (views, total_interactions, …)
 * should be specified with parameter metric_type=total_value". Measured against
 * v26 on 2026-09-21. `reach` and `follower_count` remain daily.
 */
const totalValueOnlyMetrics = new Set([
  "views", "total_interactions", "accounts_engaged", "profile_views", "website_clicks",
  "likes", "comments", "shares", "saves", "replies", "profile_links_taps", "content_views",
]);

export type MetaInsightRequest = {
  from: string;
  to: string;
  metrics: readonly string[];
  metricType?: "time_series" | "total_value";
};

export class MetaConnector implements Connector {
  readonly descriptor: ConnectorDescriptor;
  readonly #adapter: MetaAdapter | undefined;
  readonly #version: string;
  readonly #accessToken: string | undefined;
  readonly #instagramAccountId: string | undefined;
  readonly #facebookPageId: string | undefined;
  readonly #timeoutMs: number;
  readonly maxRows: number;

  constructor(options: { config: AppConfig; adapter?: MetaAdapter }) {
    this.#adapter = options.adapter;
    this.#version = options.config.META_GRAPH_API_VERSION;
    this.#accessToken = options.config.META_ACCESS_TOKEN;
    this.#instagramAccountId = options.config.META_INSTAGRAM_ACCOUNT_ID;
    this.#facebookPageId = options.config.META_FACEBOOK_PAGE_ID;
    this.#timeoutMs = options.config.META_TIMEOUT_MS;
    this.maxRows = options.config.META_MAX_ROWS;
    const configured = Boolean(this.#adapter && this.#accessToken && (this.#instagramAccountId || this.#facebookPageId));
    this.descriptor = {
      provider: "meta",
      status: configured ? "configured" : "not_configured",
      permissions: ["instagram_basic", "instagram_manage_insights", "pages_read_engagement"],
      ...(this.#instagramAccountId ? { accountId: this.#instagramAccountId } : {}),
      accountName: options.config.TENANT_NAME,
    };
  }

  async healthCheck(): Promise<{ ok: boolean; message?: string }> {
    return this.descriptor.status === "configured"
      ? { ok: true }
      : { ok: false, message: "Meta token and Instagram account or Facebook Page ID not configured" };
  }

  #client(): { adapter: MetaAdapter; accessToken: string } {
    if (!this.#adapter || !this.#accessToken) throw new ConnectorNotConfiguredError("meta");
    return { adapter: this.#adapter, accessToken: this.#accessToken };
  }

  async #get(path: string, parameters?: MetaParameters): Promise<MetaRecord> {
    const { adapter, accessToken } = this.#client();
    return adapter.get({
      version: this.#version,
      path,
      ...(parameters ? { parameters } : {}),
      accessToken,
      timeoutMs: this.#timeoutMs,
    });
  }

  get facebookPageId(): string | undefined { return this.#facebookPageId; }

  async facebookAccount(): Promise<MetaRecord> {
    if (!this.#facebookPageId) throw new Error("META_FACEBOOK_PAGE_ID is not configured");
    return this.#get(`/${this.#facebookPageId}`, { fields: "id,name,username,link,about,fan_count,followers_count,website" });
  }

  async accountOverview(): Promise<MetaRecord[]> {
    const calls: Promise<MetaRecord>[] = [];
    if (this.#instagramAccountId) {
      calls.push(this.#get(`/${this.#instagramAccountId}`, {
        fields: "id,username,name,biography,website,followers_count,follows_count,media_count,profile_picture_url",
      }).then((account) => ({ platform: "instagram", ...account })));
    }
    if (this.#facebookPageId) {
      calls.push(this.#get(`/${this.#facebookPageId}`, {
        fields: "id,name,username,link,about,fan_count,followers_count,website",
      }).then((account) => ({ platform: "facebook", ...account })));
    }
    if (!calls.length) throw new ConnectorNotConfiguredError("meta");
    return Promise.all(calls);
  }

  async accountInsights(request: MetaInsightRequest): Promise<MetaRecord[]> {
    if (!this.#instagramAccountId) throw new Error("META_INSTAGRAM_ACCOUNT_ID is not configured");

    // An explicit metricType is the caller's decision and is sent as given.
    // Otherwise the metrics are split: asking for a total-value metric as a
    // time series fails the entire request, so one bad metric would take the
    // other five with it.
    const groups = request.metricType
      ? [{ metricType: request.metricType, metrics: request.metrics }]
      : [
          { metricType: "time_series" as const, metrics: request.metrics.filter((metric) => !totalValueOnlyMetrics.has(metric)) },
          { metricType: "total_value" as const, metrics: request.metrics.filter((metric) => totalValueOnlyMetrics.has(metric)) },
        ];

    const responses = await Promise.all(groups
      .filter((group) => group.metrics.length > 0)
      .map((group) => this.#get(`/${this.#instagramAccountId}/insights`, {
        metric: group.metrics,
        period: "day",
        metric_type: group.metricType,
        since: unixDate(request.from),
        until: unixDate(request.to, true),
      })));

    return responses.flatMap((response) => records(response.data));
  }

  async facebookPosts(request: { from: string; to: string; maxRows?: number }): Promise<{ items: MetaRecord[]; truncated: boolean }> {
    if (!this.#facebookPageId) throw new Error("META_FACEBOOK_PAGE_ID is not configured");
    const start = Date.parse(request.from + "T00:00:00Z");
    const end = Date.parse(request.to + "T00:00:00Z") + 86_400_000;
    if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end ||
      new Date(start).toISOString().slice(0, 10) !== request.from ||
      new Date(end - 86_400_000).toISOString().slice(0, 10) !== request.to) throw new Error("Invalid Facebook date range");
    if (request.maxRows !== undefined && (!Number.isInteger(request.maxRows) || request.maxRows < 1)) throw new Error("Invalid Facebook row limit");
    const limit = Math.min(request.maxRows ?? this.maxRows, this.maxRows);
    const items: MetaRecord[] = [];
    const ids = new Set<string>();
    const cursors = new Set<string>();
    let after: string | undefined;
    for (let page = 0; page < 100; page++) {
      const response = await this.#get(`/${this.#facebookPageId}/published_posts`, {
        fields: "id,message,created_time,permalink_url",
        since: String(start / 1000), until: String(end / 1000),
        limit: Math.min(100, limit + 1 - items.length), after,
      });
      if (!Array.isArray(response.data) || response.data.some(item => !isRecord(item))) throw new Error("Invalid Facebook posts response");
      for (const item of response.data as MetaRecord[]) {
        const timestamp = typeof item.created_time === "string" ? Date.parse(item.created_time) : NaN;
        if (typeof item.id !== "string" || !Number.isFinite(timestamp)) throw new Error("Invalid Facebook post identity or timestamp");
        if (timestamp >= start && timestamp < end && !ids.has(item.id)) { items.push(item); ids.add(item.id); }
      }
      if (items.length > limit) return { items: items.slice(0, limit), truncated: true };
      const paging = isRecord(response.paging) ? response.paging : {};
      if (!paging.next) return { items, truncated: false };
      const cursor = isRecord(paging.cursors) ? paging.cursors.after : undefined;
      if (typeof cursor !== "string" || !cursor || cursors.has(cursor)) throw new Error("Facebook pagination did not advance; completeness cannot be verified");
      cursors.add(cursor);
      after = cursor;
    }
    return { items: items.slice(0, limit), truncated: true };
  }

  async content(request: { from: string; to: string; mediaType?: string; maxRows?: number }): Promise<MetaRecord[]> {
    if (!this.#instagramAccountId) throw new Error("META_INSTAGRAM_ACCOUNT_ID is not configured");
    const limit = Math.min(request.maxRows ?? this.maxRows, this.maxRows);
    const output: MetaRecord[] = [];
    let after: string | undefined;
    while (output.length < limit) {
      const response = await this.#get(`/${this.#instagramAccountId}/media`, {
        fields: "id,caption,media_type,media_product_type,permalink,timestamp,thumbnail_url,like_count,comments_count",
        since: unixDate(request.from),
        until: unixDate(request.to, true),
        limit: Math.min(100, limit - output.length),
        after,
      });
      const batch = records(response.data)
        .filter((item) => !request.mediaType || item.media_product_type === request.mediaType || item.media_type === request.mediaType);
      output.push(...batch);
      const paging = isRecord(response.paging) ? response.paging : undefined;
      const cursors = paging && isRecord(paging.cursors) ? paging.cursors : undefined;
      const next = cursors && typeof cursors.after === "string" ? cursors.after : undefined;
      if (!next || next === after || !records(response.data).length) break;
      after = next;
    }
    return output.slice(0, limit);
  }

  async contentInsights(mediaId: string, metrics: readonly string[]): Promise<MetaRecord[]> {
    if (!/^\d+$/.test(mediaId)) throw new Error("Invalid Meta media ID");
    const response = await this.#get(`/${mediaId}/insights`, { metric: metrics });
    return records(response.data);
  }

  async audience(breakdown: "country" | "city" | "age" | "gender", timeframe: string): Promise<MetaRecord[]> {
    if (!this.#instagramAccountId) throw new Error("META_INSTAGRAM_ACCOUNT_ID is not configured");
    const response = await this.#get(`/${this.#instagramAccountId}/insights`, {
      metric: "follower_demographics",
      metric_type: "total_value",
      period: "lifetime",
      breakdown,
      timeframe,
    });
    return records(response.data);
  }
}
