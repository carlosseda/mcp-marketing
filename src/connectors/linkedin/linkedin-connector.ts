import type { AppConfig } from "../../config/env.js";
import { ConnectorNotConfiguredError } from "../errors.js";
import type { Connector, ConnectorDescriptor } from "../types.js";

export type LinkedInRecord = Record<string, unknown>;
export type LinkedInParameters = Record<string, string | number>;
export interface LinkedInAdapter {
  get(options: { path: string; parameters: LinkedInParameters; accessToken: string; version: string; timeoutMs: number }): Promise<LinkedInRecord>;
}
export const linkedInReadScopes = ["rw_organization_admin", "r_organization_social"] as const;

function isRecord(value: unknown): value is LinkedInRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export class FetchLinkedInAdapter implements LinkedInAdapter {
  constructor(private readonly request: typeof fetch = fetch) {}
  async get(options: Parameters<LinkedInAdapter["get"]>[0]): Promise<LinkedInRecord> {
    if (!/^(organizationAcls|organizations\/[0-9]+|posts|organizationalEntityShareStatistics|organizationalEntityFollowerStatistics|organizationPageStatistics)$/.test(options.path)) {
      throw new Error("Unsupported LinkedIn read endpoint");
    }
    const url = new URL("https://api.linkedin.com/rest/" + options.path);
    // Rest.li 2 requires structural delimiters to remain literal in objects/lists.
    url.search = Object.entries(options.parameters).map(([key, value]) => {
      const text = String(value);
      if (key === "timeIntervals") {
        if (!/^\(timeRange:\(start:-?\d+,end:-?\d+\),timeGranularityType:DAY\)$/.test(text)) throw new Error("Invalid LinkedIn time interval");
        return "timeIntervals=" + text;
      }
      if (key === "shares" || key === "ugcPosts") {
        if (!/^List\(urn:li:(share|ugcPost):\d+\)$/.test(text)) throw new Error("Invalid LinkedIn post list");
        return key + "=List(" + encodeURIComponent(text.slice(5, -1)) + ")";
      }
      return encodeURIComponent(key) + "=" + encodeURIComponent(text);
    }).join("&");
    let response: Response;
    try {
      response = await this.request(url, {
        method: "GET", redirect: "error",
        headers: { Authorization: "Bearer " + options.accessToken, "LinkedIn-Version": options.version,
          "X-Restli-Protocol-Version": "2.0.0", Accept: "application/json",
          ...(options.parameters.q ? { "X-RestLi-Method": "FINDER" } : {}) },
        signal: AbortSignal.timeout(options.timeoutMs),
      });
    } catch { throw new Error("LinkedIn connection failed or timed out"); }
    // Never propagate provider error bodies, which may contain credentials or URLs.
    if (!response.ok) {
      const hint = response.status === 401 ? "Token expired or invalid; authorize LinkedIn again" :
        response.status === 403 ? "Check app approval, granted scopes and Page administrator role" :
        response.status === 429 ? "LinkedIn rate limit reached; retry later" : "Check the configured API version and request";
      throw new Error("LinkedIn API failed (" + response.status + "): " + hint);
    }
    const payload: unknown = await response.json().catch(() => null);
    if (!isRecord(payload)) throw new Error("LinkedIn returned an invalid response");
    return payload;
  }
}

export class LinkedInConnector implements Connector {
  readonly descriptor: ConnectorDescriptor;
  constructor(private readonly options: { config: AppConfig; adapter?: LinkedInAdapter }) {
    const { config, adapter } = options;
    this.descriptor = { provider: "linkedin",
      status: config.LINKEDIN_ACCESS_TOKEN && config.LINKEDIN_ORGANIZATION_ID && adapter ? "configured" : "not_configured",
      permissions: linkedInReadScopes, accountName: config.TENANT_NAME,
      ...(config.LINKEDIN_ORGANIZATION_ID ? { accountId: config.LINKEDIN_ORGANIZATION_ID } : {}) };
  }
  async #get(path: string, parameters: LinkedInParameters = {}): Promise<LinkedInRecord> {
    const { config, adapter } = this.options;
    if (!adapter || !config.LINKEDIN_ACCESS_TOKEN) throw new ConnectorNotConfiguredError("linkedin");
    if (config.LINKEDIN_TOKEN_EXPIRES_AT && Date.parse(config.LINKEDIN_TOKEN_EXPIRES_AT) <= Date.now()) {
      throw new Error("LinkedIn token expired; run npm run linkedin -- oauth");
    }
    return adapter.get({ path, parameters, accessToken: config.LINKEDIN_ACCESS_TOKEN,
      version: config.LINKEDIN_API_VERSION, timeoutMs: config.LINKEDIN_TIMEOUT_MS });
  }
  #organization(): string {
    const id = this.options.config.LINKEDIN_ORGANIZATION_ID;
    if (!id) throw new ConnectorNotConfiguredError("linkedin");
    return "urn:li:organization:" + id;
  }
  async organization(): Promise<LinkedInRecord> {
    this.#organization();
    return this.#get("organizations/" + this.options.config.LINKEDIN_ORGANIZATION_ID);
  }
  async healthCheck(): Promise<{ ok: boolean; message?: string }> {
    if (this.descriptor.status !== "configured") return { ok: false, message: "LinkedIn token and organization ID not configured" };
    try { await this.organization(); return { ok: true }; }
    catch (error) { return { ok: false, message: error instanceof Error ? error.message : "LinkedIn unavailable" }; }
  }
  async #list(path: string, parameters: LinkedInParameters, maximum?: number) {
    const limit = Math.min(maximum ?? this.options.config.LINKEDIN_MAX_ROWS, this.options.config.LINKEDIN_MAX_ROWS);
    if (!Number.isInteger(limit) || limit < 1) throw new Error("max_rows must be a positive integer");
    const rows: LinkedInRecord[] = [];
    let start = 0;
    let pages = 0;
    while (rows.length < limit) {
      if (++pages > 100) return { rows, truncated: true };
      const count = Math.min(100, limit - rows.length);
      const payload = await this.#get(path, { ...parameters, start, count });
      const elements = payload.elements;
      if (!Array.isArray(elements) || elements.some(row => !isRecord(row))) throw new Error("Invalid LinkedIn elements");
      const page = elements as LinkedInRecord[];
      const paging = isRecord(payload.paging) ? payload.paging : {};
      const links = Array.isArray(paging.links) ? paging.links : [];
      const next = links.some(link => isRecord(link) && link.rel === "next");
      // LinkedIn can filter elements out of a requested offset window. Its
      // next link may even repeat start on an empty window. Advance by the
      // reported window size, never by the number of visible elements or URLs.
      if (typeof paging.start === "number" && paging.start !== start) throw new Error("LinkedIn pagination did not advance");
      const windowSize = typeof paging.count === "number" ? paging.count : count;
      if (!Number.isSafeInteger(windowSize) || windowSize < 1 || windowSize > count || page.length > windowSize) {
        throw new Error("Invalid LinkedIn pagination size");
      }
      const nextStart = start + windowSize;
      const hasMore = next || (typeof paging.total === "number" ? nextStart < paging.total : page.length >= windowSize);
      rows.push(...page);
      if (rows.length >= limit) return { rows: rows.slice(0, limit), truncated: hasMore || rows.length > limit };
      if (!hasMore) return { rows, truncated: false };
      start = nextStart;
    }
    return { rows, truncated: true };
  }
  organizations(maximum?: number) {
    return this.#list("organizationAcls", { q: "roleAssignee", role: "ADMINISTRATOR", state: "APPROVED" }, maximum);
  }
  posts(maximum?: number) {
    return this.#list("posts", { q: "author", author: this.#organization(), sortBy: "LAST_MODIFIED" }, maximum);
  }
  async statistics(kind: "content" | "followers" | "page", request: { from?: string; to?: string; postUrn?: string } = {}) {
    const parameters: LinkedInParameters = kind === "page" ?
      { q: "organization", organization: this.#organization() } :
      { q: "organizationalEntity", organizationalEntity: this.#organization() };
    if (request.from !== undefined || request.to !== undefined) {
      const valid = (date: string | undefined): date is string =>
        typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date) &&
        Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0, 10) === date;
      if (!valid(request.from) || !valid(request.to) || request.from > request.to) throw new Error("Provide valid from and to dates in order");
      const start = Date.parse(request.from);
      const end = Date.parse(request.to) + 86_400_000;
      if ((end - start) / 86_400_000 > this.options.config.LINKEDIN_MAX_ROWS) throw new Error("Date range exceeds LINKEDIN_MAX_ROWS daily buckets; split the range");
      parameters.timeIntervals = "(timeRange:(start:" + start + ",end:" + end + "),timeGranularityType:DAY)";
    }
    if (request.postUrn) {
      if (kind !== "content" || !/^urn:li:(share|ugcPost):[0-9]+$/.test(request.postUrn)) throw new Error("Invalid LinkedIn post URN");
      parameters[request.postUrn.startsWith("urn:li:share:") ? "shares" : "ugcPosts"] = "List(" + request.postUrn + ")";
    }
    const paths = { content: "organizationalEntityShareStatistics", followers: "organizationalEntityFollowerStatistics", page: "organizationPageStatistics" };
    // Statistics endpoints return a single unpaginated response.
    const payload = await this.#get(paths[kind], parameters);
    if (!Array.isArray(payload.elements) || payload.elements.some(row => !isRecord(row))) throw new Error("Invalid LinkedIn statistics response");
    if (isRecord(payload.paging) && Array.isArray(payload.paging.links) &&
      payload.paging.links.some(link => isRecord(link) && link.rel === "next")) throw new Error("Unexpected LinkedIn statistics pagination; result incomplete");
    const rows = payload.elements as LinkedInRecord[];
    return { rows: rows.slice(0, this.options.config.LINKEDIN_MAX_ROWS), truncated: rows.length > this.options.config.LINKEDIN_MAX_ROWS,
      period: request.from ? { from: request.from, to: request.to, timezone: "UTC", end_date_inclusive: kind !== "page" } : { lifetime: true },
      scope: kind === "content" ? "organic_only" : "provider_reported",
      // LinkedIn Page Statistics documents differing start/end semantics.
      date_boundary_note: kind === "page" ? "Requested UTC day boundaries; LinkedIn Page Statistics defines start as exclusive and end as inclusive." : "UTC start inclusive, end exclusive (day after to).",
    };
  }
}
