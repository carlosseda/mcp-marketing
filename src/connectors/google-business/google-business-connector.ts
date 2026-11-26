import type { AppConfig } from "../../config/env.js";
import { ConnectorNotConfiguredError } from "../errors.js";
import type { Connector, ConnectorDescriptor } from "../types.js";

type Scalar = string | number | boolean;
export type GoogleBusinessParameters = Readonly<Record<string, Scalar | readonly Scalar[] | undefined>>;
export type GoogleBusinessRecord = Record<string, unknown>;
export type GoogleBusinessService = "account_management" | "business_information" | "performance" | "legacy";

export interface GoogleBusinessAdapter {
  get(options: {
    service: GoogleBusinessService;
    path: string;
    parameters?: GoogleBusinessParameters;
    timeoutMs: number;
  }): Promise<GoogleBusinessRecord>;
}

const serviceOrigins: Record<GoogleBusinessService, string> = {
  account_management: "https://mybusinessaccountmanagement.googleapis.com",
  business_information: "https://mybusinessbusinessinformation.googleapis.com",
  performance: "https://businessprofileperformance.googleapis.com",
  legacy: "https://mybusiness.googleapis.com",
};

function isRecord(value: unknown): value is GoogleBusinessRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function records(value: unknown): GoogleBusinessRecord[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

export class GoogleBusinessFetchAdapter implements GoogleBusinessAdapter {
  readonly #accessToken: () => Promise<string>;

  constructor(accessToken: () => Promise<string>) {
    this.#accessToken = accessToken;
  }

  async get(options: {
    service: GoogleBusinessService;
    path: string;
    parameters?: GoogleBusinessParameters;
    timeoutMs: number;
  }): Promise<GoogleBusinessRecord> {
    if (!/^\/[A-Za-z0-9_./:-]+$/.test(options.path) || options.path.includes("..")) {
      throw new Error("Invalid Google Business Profile API path");
    }
    const url = new URL(options.path, serviceOrigins[options.service]);
    for (const [name, value] of Object.entries(options.parameters ?? {})) {
      if (value === undefined) continue;
      if (Array.isArray(value)) {
        for (const item of value) url.searchParams.append(name, String(item));
      } else {
        url.searchParams.set(name, String(value));
      }
    }
    const token = await this.#accessToken();
    if (!token) throw new Error("Google Business Profile OAuth did not return an access token");
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      signal: AbortSignal.timeout(options.timeoutMs),
    });
    const payload: unknown = await response.json().catch(() => ({}));
    if (!response.ok) {
      const message = isRecord(payload) && isRecord(payload.error) && typeof payload.error.message === "string"
        ? payload.error.message
        : "Provider returned an unreadable error";
      throw new Error(`Google Business Profile API request failed (${response.status}): ${message}`);
    }
    if (!isRecord(payload)) throw new Error("Google Business Profile API returned an invalid response");
    return payload;
  }
}

export const googleBusinessDailyMetrics = [
  "BUSINESS_IMPRESSIONS_DESKTOP_MAPS",
  "BUSINESS_IMPRESSIONS_DESKTOP_SEARCH",
  "BUSINESS_IMPRESSIONS_MOBILE_MAPS",
  "BUSINESS_IMPRESSIONS_MOBILE_SEARCH",
  "BUSINESS_CONVERSATIONS",
  "BUSINESS_DIRECTION_REQUESTS",
  "CALL_CLICKS",
  "WEBSITE_CLICKS",
  "BUSINESS_BOOKINGS",
  "BUSINESS_FOOD_ORDERS",
  "BUSINESS_FOOD_MENU_CLICKS",
] as const;
export type GoogleBusinessDailyMetric = (typeof googleBusinessDailyMetrics)[number];

function dateParts(date: string) {
  const [year, month, day] = date.split("-").map(Number);
  return { year: year!, month: month!, day: day! };
}

function monthParts(month: string) {
  const [year, monthNumber] = month.split("-").map(Number);
  return { year: year!, month: monthNumber! };
}

export class GoogleBusinessConnector implements Connector {
  readonly descriptor: ConnectorDescriptor;
  readonly #adapter: GoogleBusinessAdapter | undefined;
  readonly #accountId: string | undefined;
  readonly #locationId: string | undefined;
  readonly #timeoutMs: number;
  readonly maxRows: number;

  constructor(options: { config: AppConfig; adapter?: GoogleBusinessAdapter }) {
    this.#adapter = options.adapter;
    this.#accountId = options.config.GOOGLE_BUSINESS_ACCOUNT_ID;
    this.#locationId = options.config.GOOGLE_BUSINESS_LOCATION_ID;
    this.#timeoutMs = options.config.GOOGLE_BUSINESS_TIMEOUT_MS;
    this.maxRows = options.config.GOOGLE_BUSINESS_MAX_ROWS;
    const configured = Boolean(this.#adapter && this.#accountId && this.#locationId);
    this.descriptor = {
      provider: "google_business",
      status: configured ? "configured" : "not_configured",
      permissions: ["https://www.googleapis.com/auth/business.manage"],
      ...(this.#locationId ? { accountId: this.#locationId } : {}),
      accountName: options.config.TENANT_NAME,
    };
  }

  async healthCheck(): Promise<{ ok: boolean; message?: string }> {
    return this.descriptor.status === "configured"
      ? { ok: true }
      : { ok: false, message: "Google Business account, location, and OAuth credentials not configured" };
  }

  #client(): GoogleBusinessAdapter {
    if (!this.#adapter || !this.#accountId || !this.#locationId) {
      throw new ConnectorNotConfiguredError("google_business");
    }
    return this.#adapter;
  }

  async profile(): Promise<GoogleBusinessRecord> {
    const client = this.#client();
    return client.get({
      service: "business_information",
      path: `/v1/locations/${this.#locationId}`,
      parameters: {
        readMask: "name,title,storeCode,websiteUri,phoneNumbers,categories,storefrontAddress,regularHours,specialHours,serviceArea,profile,metadata,languageCode,latlng,openInfo",
      },
      timeoutMs: this.#timeoutMs,
    });
  }

  async performance(request: { from: string; to: string; metrics: readonly GoogleBusinessDailyMetric[] }): Promise<GoogleBusinessRecord[]> {
    const start = dateParts(request.from);
    const end = dateParts(request.to);
    const response = await this.#client().get({
      service: "performance",
      path: `/v1/locations/${this.#locationId}:fetchMultiDailyMetricsTimeSeries`,
      parameters: {
        dailyMetrics: request.metrics,
        "dailyRange.startDate.year": start.year,
        "dailyRange.startDate.month": start.month,
        "dailyRange.startDate.day": start.day,
        "dailyRange.endDate.year": end.year,
        "dailyRange.endDate.month": end.month,
        "dailyRange.endDate.day": end.day,
      },
      timeoutMs: this.#timeoutMs,
    });
    return records(response.multiDailyMetricTimeSeries);
  }

  async searches(request: { startMonth: string; endMonth: string; maxRows?: number }): Promise<GoogleBusinessRecord[]> {
    const start = monthParts(request.startMonth);
    const end = monthParts(request.endMonth);
    const limit = Math.min(request.maxRows ?? this.maxRows, this.maxRows);
    const output: GoogleBusinessRecord[] = [];
    let pageToken: string | undefined;
    while (output.length < limit) {
      const response = await this.#client().get({
        service: "performance",
        path: `/v1/locations/${this.#locationId}/searchkeywords/impressions/monthly`,
        parameters: {
          "monthlyRange.startMonth.year": start.year,
          "monthlyRange.startMonth.month": start.month,
          "monthlyRange.endMonth.year": end.year,
          "monthlyRange.endMonth.month": end.month,
          pageSize: Math.min(100, limit - output.length),
          pageToken,
        },
        timeoutMs: this.#timeoutMs,
      });
      const batch = records(response.searchKeywordsCounts);
      output.push(...batch);
      const next = typeof response.nextPageToken === "string" ? response.nextPageToken : undefined;
      if (!next || next === pageToken || !batch.length) break;
      pageToken = next;
    }
    return output.slice(0, limit);
  }

  async reviews(request: { maxRows?: number; orderBy?: "rating" | "rating desc" | "updateTime desc" }) {
    const limit = Math.min(request.maxRows ?? this.maxRows, this.maxRows);
    const reviews: GoogleBusinessRecord[] = [];
    let pageToken: string | undefined;
    let averageRating = 0;
    let totalReviewCount = 0;
    while (reviews.length < limit) {
      const response = await this.#client().get({
        service: "legacy",
        path: `/v4/accounts/${this.#accountId}/locations/${this.#locationId}/reviews`,
        parameters: {
          pageSize: Math.min(50, limit - reviews.length),
          orderBy: request.orderBy ?? "updateTime desc",
          pageToken,
        },
        timeoutMs: this.#timeoutMs,
      });
      if (typeof response.averageRating === "number") averageRating = response.averageRating;
      totalReviewCount = Number(response.totalReviewCount ?? totalReviewCount);
      const batch = records(response.reviews).map((review) => ({
        reviewId: review.reviewId,
        starRating: review.starRating,
        comment: review.comment,
        createTime: review.createTime,
        updateTime: review.updateTime,
        reviewReply: review.reviewReply,
        reviewer_anonymized: true,
      }));
      reviews.push(...batch);
      const next = typeof response.nextPageToken === "string" ? response.nextPageToken : undefined;
      if (!next || next === pageToken || !batch.length) break;
      pageToken = next;
    }
    return { averageRating, totalReviewCount, reviews: reviews.slice(0, limit) };
  }
}
