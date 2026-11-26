import type { AppConfig } from "../../config/env.js";
import { ConnectorNotConfiguredError } from "../errors.js";
import type { Connector, ConnectorDescriptor } from "../types.js";
import type { MetaAdapter, MetaParameters, MetaRecord } from "./meta-connector.js";

export class MetaAdsConnector implements Connector {
  readonly descriptor: ConnectorDescriptor;
  readonly #config: AppConfig;
  readonly #adapter: MetaAdapter | undefined;
  readonly #account: string | undefined;

  constructor(options: { config: AppConfig; adapter?: MetaAdapter }) {
    this.#config = options.config;
    this.#adapter = options.adapter;
    this.#account = options.config.META_ADS_ACCOUNT_ID?.replace(/^act_/, "");
    this.descriptor = {
      provider: "meta_ads",
      status: this.#account && options.config.META_ADS_ACCESS_TOKEN && options.adapter ? "configured" : "not_configured",
      permissions: ["ads_read"],
      ...(this.#account ? { accountId: `act_${this.#account}` } : {}),
      accountName: options.config.TENANT_NAME,
    };
  }

  async #get(edge: string, parameters?: MetaParameters): Promise<MetaRecord> {
    const accessToken = this.#config.META_ADS_ACCESS_TOKEN;
    if (!this.#adapter || !accessToken || !this.#account) throw new ConnectorNotConfiguredError("meta_ads");
    return this.#adapter.get({ version: this.#config.META_GRAPH_API_VERSION,
      path: `/act_${this.#account}${edge ? `/${edge}` : ""}`,
      ...(parameters ? { parameters } : {}), accessToken, timeoutMs: this.#config.META_TIMEOUT_MS });
  }

  async account(): Promise<MetaRecord> {
    return this.#get("", { fields: "id,name,account_status,currency,timezone_name" });
  }

  async healthCheck(): Promise<{ ok: boolean; message?: string }> {
    if (this.descriptor.status !== "configured") return { ok: false, message: "META_ADS_ACCESS_TOKEN and META_ADS_ACCOUNT_ID not configured" };
    try { await this.account(); return { ok: true }; }
    catch (error) { return { ok: false, message: error instanceof Error ? error.message : "Meta Ads unavailable" }; }
  }

  async #list(edge: string, parameters: MetaParameters, maxRows?: number): Promise<{ rows: MetaRecord[]; truncated: boolean }> {
    const limit = Math.min(maxRows ?? this.#config.META_MAX_ROWS, this.#config.META_MAX_ROWS);
    if (!Number.isInteger(limit) || limit < 1) throw new Error("maxRows must be a positive integer");
    const rows: MetaRecord[] = [];
    const seen = new Set<string>();
    let after: string | undefined;
    while (rows.length < limit) {
      const response = await this.#get(edge, { ...parameters, limit: Math.min(100, limit - rows.length), after });
      if (!Array.isArray(response.data)) throw new Error("Meta Ads returned an invalid data response");
      for (const row of response.data) {
        if (!row || typeof row !== "object" || Array.isArray(row)) throw new Error("Meta Ads returned an invalid row");
        rows.push(row as MetaRecord);
      }
      const paging = response.paging as { next?: unknown; cursors?: { after?: unknown } } | undefined;
      if (!paging?.next) return { rows: rows.slice(0, limit), truncated: rows.length > limit };
      if (rows.length >= limit) return { rows: rows.slice(0, limit), truncated: true };
      const cursor = paging.cursors?.after;
      if (typeof cursor !== "string" || seen.has(cursor) || response.data.length === 0) {
        throw new Error("Meta Ads pagination did not advance; result is incomplete");
      }
      seen.add(cursor);
      after = cursor;
    }
    return { rows: rows.slice(0, limit), truncated: true };
  }

  async entities(kind: "campaigns" | "adsets" | "ads", activeOnly: boolean, maxRows?: number) {
    const fields = {
      campaigns: "id,name,status,effective_status,objective,daily_budget,lifetime_budget,start_time,stop_time",
      adsets: "id,name,campaign_id,status,effective_status,daily_budget,lifetime_budget,start_time,end_time,targeting,optimization_goal",
      ads: "id,name,campaign_id,adset_id,status,effective_status,creative{id,name,title,body,image_url,thumbnail_url,object_story_id,effective_object_story_id}",
    };
    return this.#list(kind, { fields: fields[kind],
      ...(activeOnly ? { effective_status: JSON.stringify(["ACTIVE"]) } : {}) }, maxRows);
  }

  async insights(request: { from: string; to: string; level: "account" | "campaign" | "adset" | "ad"; platform: "all" | "instagram" | "facebook"; daily: boolean; maxRows?: number }) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(request.from) || !/^\d{4}-\d{2}-\d{2}$/.test(request.to) || request.from > request.to) throw new Error("Invalid date range");
    return this.#list("insights", {
      fields: "account_id,account_name,account_currency,campaign_id,campaign_name,adset_id,adset_name,ad_id,ad_name,date_start,date_stop,spend,impressions,reach,frequency,clicks,inline_link_clicks,ctr,cpc,cpm,actions,action_values,cost_per_action_type",
      level: request.level, time_range: JSON.stringify({ since: request.from, until: request.to }),
      breakdowns: "publisher_platform", time_increment: request.daily ? 1 : "all_days",
      ...(request.platform !== "all" ? { filtering: JSON.stringify([{ field: "publisher_platform", operator: "IN", value: [request.platform] }]) } : {}),
    }, request.maxRows);
  }
}
