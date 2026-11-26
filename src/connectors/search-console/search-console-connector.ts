import { google, type webmasters_v3 } from "googleapis";
import type { AppConfig } from "../../config/env.js";
import { ConnectorNotConfiguredError } from "../errors.js";
import type { Connector, ConnectorDescriptor } from "../types.js";

export type SeoDimension = "date" | "query" | "page" | "country" | "device" | "searchAppearance";
export type SeoFilter = { dimension: Exclude<SeoDimension, "date">; expression: string; operator?: "equals" | "contains" };
export type SearchConsoleRequest = {
  startDate: string;
  endDate: string;
  dimensions: readonly SeoDimension[];
  filters?: readonly SeoFilter[];
  rowLimit?: number;
  dataState?: "final" | "all";
  type?: "web" | "image" | "video" | "news" | "discover" | "googleNews";
};
export type SearchConsoleRow = {
  dimensions: Partial<Record<SeoDimension, string>>;
  clicks: number;
  impressions: number;
  ctr: number;
  position: number;
};
export type SearchConsoleReport = { rows: readonly SearchConsoleRow[]; aggregationType?: string };

export interface SearchConsoleAdapter {
  query(siteUrl: string, request: SearchConsoleRequest, timeoutMs: number): Promise<SearchConsoleReport>;
}

export class GoogleSearchConsoleAdapter implements SearchConsoleAdapter {
  readonly #client: webmasters_v3.Webmasters;

  constructor(options: { keyFilename?: string } = {}) {
    const auth = new google.auth.GoogleAuth({
      scopes: ["https://www.googleapis.com/auth/webmasters.readonly"],
      ...(options.keyFilename ? { keyFilename: options.keyFilename } : {}),
    });
    this.#client = google.webmasters({ version: "v3", auth });
  }

  async query(siteUrl: string, request: SearchConsoleRequest, timeoutMs: number): Promise<SearchConsoleReport> {
    const response = await this.#client.searchanalytics.query(
      {
        siteUrl,
        requestBody: {
          startDate: request.startDate,
          endDate: request.endDate,
          dimensions: [...request.dimensions],
          rowLimit: request.rowLimit ?? 1_000,
          startRow: 0,
          dataState: request.dataState ?? "final",
          searchType: request.type ?? "web",
          aggregationType: "auto",
          ...(request.filters?.length
            ? {
                dimensionFilterGroups: [{
                  groupType: "and",
                  filters: request.filters.map((filter) => ({
                    dimension: filter.dimension,
                    expression: filter.expression,
                    operator: filter.operator ?? "equals",
                  })),
                }],
              }
            : {}),
        },
      },
      { timeout: timeoutMs },
    );
    return {
      rows: (response.data.rows ?? []).map((row) => ({
        dimensions: Object.fromEntries(
          request.dimensions.map((dimension, index) => [dimension, row.keys?.[index] ?? ""]),
        ),
        clicks: row.clicks ?? 0,
        impressions: row.impressions ?? 0,
        ctr: row.ctr ?? 0,
        position: row.position ?? 0,
      })),
      ...(response.data.responseAggregationType
        ? { aggregationType: response.data.responseAggregationType }
        : {}),
    };
  }
}

export class SearchConsoleConnector implements Connector {
  readonly descriptor: ConnectorDescriptor;
  readonly #siteUrl: string | undefined;
  readonly #adapter: SearchConsoleAdapter | undefined;
  readonly #timeoutMs: number;
  readonly maxRows: number;

  constructor(options: { config: AppConfig; adapter?: SearchConsoleAdapter }) {
    this.#siteUrl = options.config.SEARCH_CONSOLE_SITE_URL;
    this.#adapter = options.adapter;
    this.#timeoutMs = options.config.SEARCH_CONSOLE_TIMEOUT_MS;
    this.maxRows = options.config.SEARCH_CONSOLE_MAX_ROWS;
    this.descriptor = {
      provider: "search_console",
      status: this.#siteUrl && this.#adapter ? "configured" : "not_configured",
      permissions: ["webmasters.readonly"],
      ...(this.#siteUrl ? { accountId: this.#siteUrl } : {}),
      accountName: options.config.TENANT_NAME,
    };
  }

  async healthCheck(): Promise<{ ok: boolean; message?: string }> {
    return this.descriptor.status === "configured"
      ? { ok: true }
      : { ok: false, message: "SEARCH_CONSOLE_SITE_URL or application credentials not configured" };
  }

  async report(request: SearchConsoleRequest): Promise<SearchConsoleReport> {
    if (!this.#siteUrl || !this.#adapter) throw new ConnectorNotConfiguredError("search_console");
    return this.#adapter.query(this.#siteUrl, {
      ...request,
      rowLimit: Math.min(request.rowLimit ?? this.maxRows, this.maxRows),
    }, this.#timeoutMs);
  }
}
