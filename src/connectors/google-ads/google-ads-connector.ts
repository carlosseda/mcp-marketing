import type { AppConfig } from "../../config/env.js";
import { ConnectorNotConfiguredError } from "../errors.js";
import type { Connector, ConnectorDescriptor } from "../types.js";

export type GoogleAdsRecord = Record<string, unknown>;

export type GoogleAdsRequest = {
  path: string;
  method: "GET" | "POST" | "PATCH" | "DELETE";
  body?: GoogleAdsRecord;
  query?: Record<string, string>;
};

export interface GoogleAdsAdapter {
  request?(options: GoogleAdsRequest & {
    version: string;
    loginCustomerId?: string;
    developerToken?: string;
    timeoutMs: number;
  }): Promise<GoogleAdsRecord>;
  mutate?(options: Parameters<GoogleAdsAdapter["search"]>[0] & {
    operations: GoogleAdsRecord[];
    validateOnly: boolean;
  }): Promise<GoogleAdsRecord>;
  search(options: {
    version: string;
    customerId: string;
    loginCustomerId?: string;
    developerToken?: string;
    query: string;
    pageToken?: string;
    timeoutMs: number;
  }): Promise<GoogleAdsRecord>;
}

function isRecord(value: unknown): value is GoogleAdsRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function records(value: unknown): GoogleAdsRecord[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

export class GoogleAdsFetchAdapter implements GoogleAdsAdapter {
  readonly #accessToken: () => Promise<string>;

  constructor(accessToken: () => Promise<string>) {
    this.#accessToken = accessToken;
  }

  async request(options: Parameters<NonNullable<GoogleAdsAdapter["request"]>>[0]): Promise<GoogleAdsRecord> {
    // Only API resource paths, never caller-supplied hosts or URL escapes.
    if (!/^[A-Za-z][A-Za-z0-9]*(?:\/[A-Za-z0-9_~-]+)*(?::[A-Za-z][A-Za-z0-9]*)?$/.test(options.path)) {
      throw new Error("Invalid Google Ads REST resource path");
    }
    if (!/^v\d+$/.test(options.version)) throw new Error("Invalid Google Ads API version");
    if (options.method === "GET" && options.body !== undefined) throw new Error("GET requests cannot have a body");
    const url = new URL(`https://googleads.googleapis.com/${options.version}/${options.path}`);
    for (const [key, value] of Object.entries(options.query ?? {})) url.searchParams.set(key, value);
    const token = await this.#accessToken();
    if (!token) throw new Error("Google Ads OAuth did not return an access token");
    const response = await fetch(url.href, {
      method: options.method,
      redirect: "error",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json",
        ...(options.loginCustomerId ? { "login-customer-id": options.loginCustomerId } : {}),
        ...(options.developerToken ? { "developer-token": options.developerToken } : {}) },
      ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
      signal: AbortSignal.timeout(options.timeoutMs),
    });
    const raw = await response.text();
    let payload: unknown;
    try { payload = raw ? JSON.parse(raw) : {}; }
    catch { throw new Error(`Google Ads REST returned invalid JSON (${response.status})`); }
    if (!response.ok) {
      const error = isRecord(payload) ? payload.error : undefined;
      throw new Error(`Google Ads REST failed (${response.status}): ${JSON.stringify(error ?? payload)} [request ${response.headers.get("request-id") ?? "unknown"}]`);
    }
    // Preserve streaming responses and partial-failure details without losing data.
    return isRecord(payload) ? payload : { response: payload };
  }

  async mutate(options: Parameters<NonNullable<GoogleAdsAdapter["mutate"]>>[0]): Promise<GoogleAdsRecord> {
    const token = await this.#accessToken();
    if (!token) throw new Error("Google Ads OAuth did not return an access token");
    const response = await fetch(`https://googleads.googleapis.com/${options.version}/customers/${options.customerId}/googleAds:mutate`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json",
        ...(options.loginCustomerId ? { "login-customer-id": options.loginCustomerId } : {}),
        ...(options.developerToken ? { "developer-token": options.developerToken } : {}) },
      body: JSON.stringify({ mutateOperations: options.operations, validateOnly: options.validateOnly, partialFailure: false }),
      signal: AbortSignal.timeout(options.timeoutMs),
    });
    const payload: unknown = await response.json().catch(() => ({}));
    if (!response.ok) {
      const message = isRecord(payload) && isRecord(payload.error) ? payload.error.message : "Unreadable provider error";
      throw new Error(`Google Ads mutate failed (${response.status}): ${String(message)} [request ${response.headers.get("request-id") ?? "unknown"}]`);
    }
    if (!isRecord(payload) || payload.partialFailureError) throw new Error("Invalid Google Ads mutate response");
    return payload;
  }

  async search(options: {
    version: string;
    customerId: string;
    loginCustomerId?: string;
    developerToken?: string;
    query: string;
    pageToken?: string;
    timeoutMs: number;
  }): Promise<GoogleAdsRecord> {
    const token = await this.#accessToken();
    if (!token) throw new Error("Google Ads OAuth did not return an access token");
    const response = await fetch(
      `https://googleads.googleapis.com/${options.version}/customers/${options.customerId}/googleAds:search`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          Accept: "application/json",
          ...(options.loginCustomerId ? { "login-customer-id": options.loginCustomerId } : {}),
          ...(options.developerToken ? { "developer-token": options.developerToken } : {}),
        },
        body: JSON.stringify({
          query: options.query,
          ...(options.pageToken ? { pageToken: options.pageToken } : {}),
        }),
        signal: AbortSignal.timeout(options.timeoutMs),
      },
    );
    const payload: unknown = await response.json().catch(() => ({}));
    if (!response.ok) {
      const message = isRecord(payload) && isRecord(payload.error) && typeof payload.error.message === "string"
        ? payload.error.message
        : "Provider returned an unreadable error";
      const requestId = response.headers.get("request-id") ?? response.headers.get("google-ads-request-id");
      const details = isRecord(payload) && isRecord(payload.error) && payload.error.details
        ? ` ${JSON.stringify(payload.error.details)}` : "";
      throw new Error(`Google Ads API request failed (${response.status}): ${message}${details}${requestId ? ` [request ${requestId}]` : ""}`);
    }
    if (!isRecord(payload)) throw new Error("Google Ads API returned an invalid response");
    return payload;
  }
}

function snake(value: string): string {
  return value.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/[^A-Za-z0-9]+/g, "_").toLowerCase();
}

export function flattenGoogleAdsRow(row: GoogleAdsRecord): Record<string, string | number | boolean | null> {
  const output: Record<string, string | number | boolean | null> = {};
  const visit = (value: unknown, path: string[]) => {
    if (isRecord(value)) {
      for (const [key, nested] of Object.entries(value)) visit(nested, [...path, key]);
      return;
    }
    if (Array.isArray(value)) {
      output[path.map(snake).join("_")] = JSON.stringify(value);
      return;
    }
    const originalLast = path.at(-1) ?? "value";
    const micros = originalLast.endsWith("Micros") || originalLast.endsWith("_micros") ||
      ["averageCpc", "averageCost", "averageCpm", "costPerConversion"].includes(originalLast);
    const keyParts = micros ? [...path.slice(0, -1), originalLast.replace(/_?Micros$/i, "")] : path;
    const key = keyParts.map(snake).join("_");
    if (value === null || typeof value === "boolean") output[key] = value;
    else if (micros && Number.isFinite(Number(value))) output[key] = Number(value) / 1_000_000;
    else if (path[0] === "metrics" && Number.isFinite(Number(value))) output[key] = Number(value);
    else output[key] = String(value ?? "");
  };
  visit(row, []);
  return output;
}

export class GoogleAdsConnector implements Connector {
  readonly descriptor: ConnectorDescriptor;
  readonly #adapter: GoogleAdsAdapter | undefined;
  readonly #version: string;
  readonly #customerId: string | undefined;
  readonly #loginCustomerId: string | undefined;
  readonly #developerToken: string | undefined;
  readonly #timeoutMs: number;
  readonly #writeEnabled: boolean;
  readonly maxRows: number;

  constructor(options: { config: AppConfig; adapter?: GoogleAdsAdapter }) {
    this.#adapter = options.adapter;
    this.#version = options.config.GOOGLE_ADS_API_VERSION;
    this.#customerId = options.config.GOOGLE_ADS_CUSTOMER_ID;
    this.#loginCustomerId = options.config.GOOGLE_ADS_LOGIN_CUSTOMER_ID;
    this.#developerToken = options.config.GOOGLE_ADS_DEVELOPER_TOKEN;
    this.#timeoutMs = options.config.GOOGLE_ADS_TIMEOUT_MS;
    this.#writeEnabled = options.config.GOOGLE_ADS_WRITE_ENABLED;
    this.maxRows = options.config.GOOGLE_ADS_MAX_ROWS;
    const configured = Boolean(this.#adapter && this.#customerId);
    this.descriptor = {
      provider: "google_ads",
      status: configured ? "configured" : "not_configured",
      permissions: ["https://www.googleapis.com/auth/adwords", options.config.GOOGLE_ADS_WRITE_ENABLED ? "full_api_access" : "read_only_tools"],
      ...(this.#customerId ? { accountId: this.#customerId } : {}),
      accountName: options.config.TENANT_NAME,
    };
  }

  async healthCheck(): Promise<{ ok: boolean; message?: string }> {
    return this.descriptor.status === "configured"
      ? { ok: true }
      : { ok: false, message: "Google Ads customer and OAuth credentials not configured" };
  }

  async mutateCampaignResources(operations: GoogleAdsRecord[], validateOnly: boolean): Promise<GoogleAdsRecord> {
    if (!validateOnly && !this.#writeEnabled) throw new Error("Google Ads writes are disabled");
    const adapter = this.#client();
    if (!adapter.mutate) throw new Error("Google Ads mutation adapter is unavailable");
    return adapter.mutate({ version: this.#version, customerId: this.#customerId!, query: "",
      ...(this.#loginCustomerId ? { loginCustomerId: this.#loginCustomerId } : {}),
      ...(this.#developerToken ? { developerToken: this.#developerToken } : {}),
      timeoutMs: this.#timeoutMs, operations, validateOnly });
  }

  async apiRequest(request: GoogleAdsRequest): Promise<GoogleAdsRecord> {
    // POST includes both reads and arbitrary actions. Require write access for
    // this general-purpose entry point rather than guessing from a method name.
    if (request.method !== "GET" && !this.#writeEnabled) throw new Error("Google Ads writes are disabled");
    const adapter = this.#client();
    if (!adapter.request) throw new Error("Google Ads REST adapter is unavailable");
    return adapter.request({ ...request, version: this.#version,
      ...(this.#loginCustomerId ? { loginCustomerId: this.#loginCustomerId } : {}),
      ...(this.#developerToken ? { developerToken: this.#developerToken } : {}),
      timeoutMs: this.#timeoutMs });
  }

  async query(query: string, pageToken?: string): Promise<GoogleAdsRecord> {
    const adapter = this.#client();
    return adapter.search({ version: this.#version, customerId: this.#customerId!, query,
      ...(pageToken ? { pageToken } : {}),
      ...(this.#loginCustomerId ? { loginCustomerId: this.#loginCustomerId } : {}),
      ...(this.#developerToken ? { developerToken: this.#developerToken } : {}),
      timeoutMs: this.#timeoutMs });
  }

  accountInfo() {
    return this.#query("SELECT customer.id, customer.currency_code, customer.time_zone FROM customer", 1);
  }

  async campaignConfig(id: string) {
    if (!/^[1-9]\d*$/.test(id)) throw new Error("Invalid campaign ID");
    const queries = {
      campaign: `SELECT campaign.id, campaign.name, campaign.status, campaign.advertising_channel_type,
        campaign.bidding_strategy, campaign.bidding_strategy_type, campaign.manual_cpc.enhanced_cpc_enabled,
        campaign.target_spend.cpc_bid_ceiling_micros, campaign.maximize_conversions.target_cpa_micros,
        campaign.maximize_conversion_value.target_roas, campaign.target_cpa.target_cpa_micros,
        campaign.target_roas.target_roas, campaign.network_settings.target_google_search,
        campaign.network_settings.target_search_network, campaign.network_settings.target_content_network,
        campaign.network_settings.target_partner_search_network,
        campaign.geo_target_type_setting.positive_geo_target_type,
        campaign.geo_target_type_setting.negative_geo_target_type, campaign.start_date_time, campaign.end_date_time,
        campaign_budget.amount_micros, campaign_budget.total_amount_micros,
        campaign_budget.period, campaign_budget.explicitly_shared, customer.currency_code
        FROM campaign WHERE campaign.id = ${id}`,
      criteria: `SELECT campaign_criterion.resource_name, campaign_criterion.type, campaign_criterion.negative,
        campaign_criterion.location.geo_target_constant, campaign_criterion.proximity.radius,
        campaign_criterion.proximity.radius_units, campaign_criterion.proximity.geo_point.latitude_in_micro_degrees,
        campaign_criterion.proximity.geo_point.longitude_in_micro_degrees,
        campaign_criterion.language.language_constant, campaign_criterion.ad_schedule.day_of_week,
        campaign_criterion.ad_schedule.start_hour, campaign_criterion.ad_schedule.end_hour,
        campaign_criterion.ad_schedule.start_minute, campaign_criterion.ad_schedule.end_minute,
        campaign_criterion.keyword.text, campaign_criterion.keyword.match_type, campaign_criterion.bid_modifier
        FROM campaign_criterion WHERE campaign.id = ${id} AND campaign_criterion.status != 'REMOVED'`,
      ad_groups: `SELECT ad_group.id, ad_group.name, ad_group.status, ad_group.cpc_bid_micros,
        ad_group.type FROM ad_group WHERE campaign.id = ${id} AND ad_group.status != 'REMOVED'`,
      keywords: `SELECT ad_group.id, ad_group_criterion.status, ad_group_criterion.negative,
        ad_group_criterion.keyword.text, ad_group_criterion.keyword.match_type, ad_group_criterion.cpc_bid_micros FROM ad_group_criterion
        WHERE campaign.id = ${id} AND ad_group_criterion.type = 'KEYWORD' AND ad_group_criterion.status != 'REMOVED'`,
      ads: `SELECT ad_group.id, ad_group_ad.status, ad_group_ad.ad.type,
        ad_group_ad.ad.final_urls, ad_group_ad.ad.responsive_search_ad.headlines,
        ad_group_ad.ad.responsive_search_ad.descriptions, ad_group_ad.ad.responsive_search_ad.path1,
        ad_group_ad.ad.responsive_search_ad.path2 FROM ad_group_ad
        WHERE campaign.id = ${id} AND ad_group_ad.status != 'REMOVED'`,
    };
    const entries = await Promise.all(Object.entries(queries).map(async ([key, query]) => [key, await this.#query(query)] as const));
    const result = Object.fromEntries(entries);
    if (!result.campaign?.length) throw new Error("Campaign not found in configured account");
    return { campaign: result.campaign, criteria: result.criteria ?? [], ad_groups: result.ad_groups ?? [],
      keywords: result.keywords ?? [], ads: result.ads ?? [], partial: entries.some(([, rows]) => rows.length >= this.maxRows),
      scope: "Campaign settings, budget, criteria, ad groups, keywords and ads; shared assets and account-level settings are not included." };
  }

  #client(): GoogleAdsAdapter {
    if (!this.#adapter || !this.#customerId) throw new ConnectorNotConfiguredError("google_ads");
    return this.#adapter;
  }

  async #query(query: string, maxRows?: number): Promise<GoogleAdsRecord[]> {
    const limit = Math.min(maxRows ?? this.maxRows, this.maxRows);
    const output: GoogleAdsRecord[] = [];
    let pageToken: string | undefined;
    while (output.length < limit) {
      const response = await this.#client().search({
        version: this.#version,
        customerId: this.#customerId!,
        ...(this.#loginCustomerId ? { loginCustomerId: this.#loginCustomerId } : {}),
        ...(this.#developerToken ? { developerToken: this.#developerToken } : {}),
        query,
        ...(pageToken ? { pageToken } : {}),
        timeoutMs: this.#timeoutMs,
      });
      const batch = records(response.results);
      output.push(...batch);
      const next = typeof response.nextPageToken === "string" ? response.nextPageToken : undefined;
      if (!next || next === pageToken || !batch.length) break;
      pageToken = next;
    }
    return output.slice(0, limit);
  }

  overview(from: string, to: string) {
    return this.#query(`SELECT customer.id, customer.descriptive_name, customer.currency_code,
      metrics.impressions, metrics.clicks, metrics.ctr, metrics.average_cpc, metrics.cost_micros,
      metrics.conversions, metrics.conversions_value
      FROM customer WHERE segments.date BETWEEN '${from}' AND '${to}'`, 1);
  }

  campaigns(from: string, to: string, maxRows?: number, status?: "ENABLED" | "PAUSED" | "REMOVED") {
    return this.#query(`SELECT campaign.id, campaign.name, campaign.status, campaign.advertising_channel_type,
      campaign.bidding_strategy_type, metrics.impressions, metrics.clicks, metrics.ctr, metrics.average_cpc,
      metrics.cost_micros, metrics.conversions, metrics.conversions_value
      FROM campaign WHERE segments.date BETWEEN '${from}' AND '${to}'${status ? ` AND campaign.status = '${status}'` : ""}
      ORDER BY metrics.cost_micros DESC`, maxRows);
  }

  keywords(from: string, to: string, maxRows?: number) {
    return this.#query(`SELECT campaign.id, campaign.name, ad_group.id, ad_group.name,
      ad_group_criterion.criterion_id, ad_group_criterion.keyword.text,
      ad_group_criterion.keyword.match_type, ad_group_criterion.status,
      metrics.impressions, metrics.clicks, metrics.ctr, metrics.average_cpc,
      metrics.cost_micros, metrics.conversions, metrics.conversions_value
      FROM keyword_view WHERE segments.date BETWEEN '${from}' AND '${to}'
      ORDER BY metrics.cost_micros DESC`, maxRows);
  }

  searchTerms(from: string, to: string, maxRows?: number) {
    return this.#query(`SELECT campaign.id, campaign.name, ad_group.id, ad_group.name,
      campaign_search_term_view.search_term, segments.keyword.info.text,
      segments.keyword.info.match_type, segments.device,
      metrics.impressions, metrics.clicks, metrics.ctr, metrics.average_cpc,
      metrics.cost_micros, metrics.conversions, metrics.conversions_value
      FROM campaign_search_term_view WHERE segments.date BETWEEN '${from}' AND '${to}'
      ORDER BY metrics.cost_micros DESC`, maxRows);
  }

  locations(from: string, to: string, maxRows?: number) {
    return this.#query(`SELECT user_location_view.country_criterion_id, user_location_view.targeting_location,
      metrics.impressions, metrics.clicks, metrics.ctr, metrics.average_cpc,
      metrics.cost_micros, metrics.conversions, metrics.conversions_value
      FROM user_location_view WHERE segments.date BETWEEN '${from}' AND '${to}'
      ORDER BY metrics.cost_micros DESC`, maxRows);
  }

  clicksForDate(date: string, maxRows?: number) {
    return this.#query(`SELECT click_view.gclid, campaign.id, campaign.name, ad_group.id, ad_group.name,
      click_view.keyword_info.text, click_view.keyword_info.match_type, segments.date, segments.device
      FROM click_view WHERE segments.date = '${date}'`, maxRows);
  }
}
