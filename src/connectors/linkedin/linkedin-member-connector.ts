import type { AppConfig } from "../../config/env.js";
import { ConnectorNotConfiguredError } from "../errors.js";
import type { Connector, ConnectorDescriptor } from "../types.js";
import type { LinkedInAdapter, LinkedInParameters, LinkedInRecord } from "./linkedin-connector.js";

export const linkedInMemberScopes = ["r_basicprofile", "r_member_postAnalytics", "r_member_profileAnalytics"] as const;
export const memberPostMetrics = ["IMPRESSION", "MEMBERS_REACHED", "RESHARE", "REACTION", "COMMENT", "POST_SAVE", "POST_SEND",
  "LINK_CLICKS", "PREMIUM_CTA_CLICKS", "FOLLOWER_GAINED_FROM_CONTENT", "PROFILE_VIEW_FROM_CONTENT"] as const;
export type MemberPostMetric = typeof memberPostMetrics[number];
const totalOnly = new Set<MemberPostMetric>(["MEMBERS_REACHED", "LINK_CLICKS", "FOLLOWER_GAINED_FROM_CONTENT", "PROFILE_VIEW_FROM_CONTENT"]);
const isRecord = (value: unknown): value is LinkedInRecord => value !== null && typeof value === "object" && !Array.isArray(value);

export class FetchLinkedInMemberAdapter implements LinkedInAdapter {
  constructor(private readonly request: typeof fetch = fetch) {}
  async get(options: Parameters<LinkedInAdapter["get"]>[0]): Promise<LinkedInRecord> {
    if (!["memberProfile", "memberCreatorPostAnalytics", "memberFollowersCount"].includes(options.path)) {
      throw new Error("Unsupported LinkedIn member read endpoint");
    }
    const profile = options.path === "memberProfile";
    const url = new URL("https://api.linkedin.com/" + (profile ? "v2/me" : "rest/" + options.path));
    if (profile) url.search = "projection=(id,localizedFirstName,localizedLastName,vanityName)";
    else url.search = Object.entries(options.parameters).map(([key, value]) => {
      const text = String(value);
      if (key === "dateRange") {
        if (!/^\(start:\(day:\d+,month:\d+,year:\d{4}\),end:\(day:\d+,month:\d+,year:\d{4}\)\)$/.test(text)) {
          throw new Error("Invalid LinkedIn member date range");
        }
        return "dateRange=" + text;
      }
      return encodeURIComponent(key) + "=" + encodeURIComponent(text);
    }).join("&");
    let response: Response;
    try {
      response = await this.request(url, { method: "GET", redirect: "error",
        headers: { Authorization: "Bearer " + options.accessToken, Accept: "application/json",
          "X-Restli-Protocol-Version": "2.0.0", ...(!profile ? { "LinkedIn-Version": options.version,
            "X-RestLi-Method": "FINDER" } : {}) },
        signal: AbortSignal.timeout(options.timeoutMs) });
    } catch { throw new Error("LinkedIn member connection failed or timed out"); }
    if (!response.ok) throw new Error("LinkedIn member API failed (" + response.status + "): " +
      (response.status === 401 ? "Authorize the personal profile again" :
        response.status === 403 ? "Check member consent, app approval and member analytics scopes" :
        response.status === 429 ? "Rate limit reached; retry later" : "Check API version and request"));
    const payload: unknown = await response.json().catch(() => null);
    if (!isRecord(payload)) throw new Error("Invalid LinkedIn member response");
    return payload;
  }
}

export class LinkedInMemberConnector implements Connector {
  readonly descriptor: ConnectorDescriptor;
  constructor(private readonly options: { config: AppConfig; adapter?: LinkedInAdapter }) {
    const { config, adapter } = options;
    this.descriptor = { provider: "linkedin_member", permissions: linkedInMemberScopes,
      status: config.LINKEDIN_MEMBER_ACCESS_TOKEN && config.LINKEDIN_MEMBER_ID && config.LINKEDIN_MEMBER_EXPECTED_VANITY && adapter
        ? "configured" : "not_configured",
      ...(config.LINKEDIN_MEMBER_ID ? { accountId: config.LINKEDIN_MEMBER_ID } : {}),
      ...(config.LINKEDIN_MEMBER_EXPECTED_VANITY ? { accountName: config.LINKEDIN_MEMBER_EXPECTED_VANITY } : {}) };
  }
  async #get(path: string, parameters: LinkedInParameters = {}): Promise<LinkedInRecord> {
    const { config, adapter } = this.options;
    if (!adapter || !config.LINKEDIN_MEMBER_ACCESS_TOKEN || !config.LINKEDIN_MEMBER_EXPECTED_VANITY) {
      throw new ConnectorNotConfiguredError("linkedin_member");
    }
    if (config.LINKEDIN_MEMBER_TOKEN_EXPIRES_AT && Date.parse(config.LINKEDIN_MEMBER_TOKEN_EXPIRES_AT) <= Date.now()) {
      throw new Error("LinkedIn personal token expired; run npm run linkedin -- member-oauth --expected-vanity=PROFILE");
    }
    return adapter.get({ path, parameters, accessToken: config.LINKEDIN_MEMBER_ACCESS_TOKEN,
      version: config.LINKEDIN_API_VERSION, timeoutMs: config.LINKEDIN_TIMEOUT_MS });
  }
  async profile(): Promise<LinkedInRecord> {
    const profile = await this.#get("memberProfile");
    if (typeof profile.id !== "string" || !profile.id || profile.vanityName !== this.options.config.LINKEDIN_MEMBER_EXPECTED_VANITY ||
        (this.options.config.LINKEDIN_MEMBER_ID && profile.id !== this.options.config.LINKEDIN_MEMBER_ID)) {
      throw new Error("The authorized LinkedIn member does not match the expected personal profile; no analytics requested");
    }
    return { id: profile.id, vanityName: profile.vanityName,
      ...(typeof profile.localizedFirstName === "string" ? { firstName: profile.localizedFirstName } : {}),
      ...(typeof profile.localizedLastName === "string" ? { lastName: profile.localizedLastName } : {}) };
  }
  async healthCheck(): Promise<{ ok: boolean; message?: string }> {
    if (this.descriptor.status !== "configured") return { ok: false, message: "Personal LinkedIn authorization and identity not configured" };
    try { await this.profile(); return { ok: true }; }
    catch (error) { return { ok: false, message: error instanceof Error ? error.message : "LinkedIn member unavailable" }; }
  }
  #range(from?: string, to?: string): { dateRange?: string; days?: number } {
    if (from === undefined && to === undefined) return {};
    if (!from || !to || !/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) {
      throw new Error("Supply both from and to as valid UTC dates");
    }
    const start = new Date(from + "T00:00:00Z"), end = new Date(to + "T00:00:00Z");
    if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) ||
        start.toISOString().slice(0, 10) !== from || end.toISOString().slice(0, 10) !== to || from > to) {
      throw new Error("Invalid LinkedIn member date range");
    }
    const days = Math.round((end.getTime() - start.getTime()) / 86400000) + 1;
    end.setUTCDate(end.getUTCDate() + 1);
    if (end.getUTCFullYear() > 9999) throw new Error("LinkedIn member date range exceeds supported years");
    const part = (date: Date) => "(day:" + date.getUTCDate() + ",month:" + (date.getUTCMonth() + 1) + ",year:" + date.getUTCFullYear() + ")";
    return { dateRange: "(start:" + part(start) + ",end:" + part(end) + ")", days };
  }
  #rows(payload: LinkedInRecord, from?: string, to?: string) {
    if (!Array.isArray(payload.elements) || payload.elements.some(row => !isRecord(row))) throw new Error("Invalid LinkedIn member elements");
    const rows = payload.elements as LinkedInRecord[], paging = isRecord(payload.paging) ? payload.paging : {};
    if ((typeof paging.total === "number" && paging.total > rows.length) ||
        (Array.isArray(paging.links) && paging.links.some(link => isRecord(link) && link.rel === "next"))) {
      throw new Error("LinkedIn member report is incomplete; reduce the date range");
    }
    const limit = this.options.config.LINKEDIN_MAX_ROWS;
    return { rows: rows.slice(0, limit), truncated: rows.length > limit,
      member_id: this.options.config.LINKEDIN_MEMBER_ID ?? null,
      period: from && to ? { from, to, timezone: "UTC", end_date_inclusive: true } : null };
  }
  async postStatistics(request: { metric: MemberPostMetric; aggregation: "TOTAL" | "DAILY"; from?: string; to?: string }) {
    if (!memberPostMetrics.includes(request.metric) || !["TOTAL", "DAILY"].includes(request.aggregation)) throw new Error("Invalid member metric or aggregation");
    if (request.aggregation === "DAILY" && totalOnly.has(request.metric)) throw new Error("This member metric supports TOTAL only");
    const range = this.#range(request.from, request.to);
    if (request.aggregation === "DAILY" && (!range.days || range.days > this.options.config.LINKEDIN_MAX_ROWS)) {
      throw new Error("Daily member reports require dates within LINKEDIN_MAX_ROWS days");
    }
    if (!this.options.config.LINKEDIN_MEMBER_ID) throw new ConnectorNotConfiguredError("linkedin_member");
    await this.profile();
    const payload = await this.#get("memberCreatorPostAnalytics", { q: "me", queryType: request.metric, aggregation: request.aggregation,
      ...(range.dateRange ? { dateRange: range.dateRange } : {}) });
    return { ...this.#rows(payload, request.from, request.to), metric: request.metric, aggregation: request.aggregation,
      date_boundary_note: "UTC start inclusive; provider end is the day after to, exclusive. Lifetime is limited to retained provider data." };
  }
  async followers(request: { from?: string; to?: string } = {}) {
    const range = this.#range(request.from, request.to);
    if (range.days && range.days > this.options.config.LINKEDIN_MAX_ROWS) throw new Error("Reduce follower report to LINKEDIN_MAX_ROWS days");
    if (!this.options.config.LINKEDIN_MEMBER_ID) throw new ConnectorNotConfiguredError("linkedin_member");
    await this.profile();
    const payload = await this.#get("memberFollowersCount", { q: range.dateRange ? "dateRange" : "me",
      ...(range.dateRange ? { dateRange: range.dateRange } : {}) });
    return { ...this.#rows(payload, request.from, request.to),
      date_boundary_note: "UTC start inclusive; provider end is the day after to, exclusive. Do not sum follower counts across days." };
  }
}
