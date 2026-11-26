import { BetaAnalyticsDataClient, protos } from "@google-analytics/data";
import type { AppConfig } from "../../config/env.js";
import { ConnectorNotConfiguredError } from "../errors.js";
import type { Connector, ConnectorDescriptor } from "../types.js";
import type { Audience, Ga4AudienceAdapter } from "./ga4-audiences.js";

export type Ga4DateRange = { startDate: string; endDate: string; name?: string };
export type Ga4Filter = { field: string; values: readonly string[] };
export type Ga4ReportRequest = {
  dimensions: readonly string[];
  metrics: readonly string[];
  dateRanges: readonly Ga4DateRange[];
  filters?: readonly Ga4Filter[];
  limit?: number;
  offset?: number;
  dimensionFilter?: protos.google.analytics.data.v1beta.IFilterExpression;
};
export type Ga4ReportRow = {
  dimensions: Record<string, string>;
  metrics: Record<string, string>;
};
export type Ga4Report = {
  rows: readonly Ga4ReportRow[];
  rowCount: number;
  currencyCode?: string;
  timeZone?: string;
};

export interface Ga4Adapter {
  runReport(propertyId: string, request: Ga4ReportRequest, timeoutMs: number): Promise<Ga4Report>;
}

function filterExpression(
  filters: readonly Ga4Filter[] | undefined,
): protos.google.analytics.data.v1beta.IFilterExpression | undefined {
  if (!filters?.length) return undefined;
  const expressions: protos.google.analytics.data.v1beta.IFilterExpression[] = filters.map(
    ({ field, values }) => ({
      filter: {
        fieldName: field,
        ...(values.length === 1
          ? { stringFilter: { value: values[0]!, matchType: "EXACT" as const, caseSensitive: false } }
          : { inListFilter: { values: [...values], caseSensitive: false } }),
      },
    }),
  );
  return expressions.length === 1 ? expressions[0]! : { andGroup: { expressions } };
}

export class GoogleAnalyticsDataAdapter implements Ga4Adapter {
  readonly #client: BetaAnalyticsDataClient;

  constructor(options: { keyFilename?: string } = {}) {
    this.#client = new BetaAnalyticsDataClient(
      options.keyFilename ? { keyFilename: options.keyFilename } : {},
    );
  }

  async runReport(propertyId: string, request: Ga4ReportRequest, timeoutMs: number): Promise<Ga4Report> {
    const apiRequest: protos.google.analytics.data.v1beta.IRunReportRequest = {
      property: `properties/${propertyId}`,
      dimensions: request.dimensions.map((name) => ({ name })),
      metrics: request.metrics.map((name) => ({ name })),
      dateRanges: request.dateRanges.map((range) => ({ ...range })),
      limit: String(request.limit ?? 1_000),
      keepEmptyRows: true,
      returnPropertyQuota: true,
      offset: String(request.offset ?? 0),
    };
    const dimensionFilter = filterExpression(request.filters);
    apiRequest.dimensionFilter = dimensionFilter && request.dimensionFilter
      ? { andGroup: { expressions: [dimensionFilter, request.dimensionFilter] } }
      : dimensionFilter ?? request.dimensionFilter ?? null;
    const [response] = await this.#client.runReport(apiRequest, { timeout: timeoutMs });

    const dimensionNames = (response.dimensionHeaders ?? []).map((header) => header.name ?? "");
    const metricNames = (response.metricHeaders ?? []).map((header) => header.name ?? "");
    const rows = (response.rows ?? []).map((row) => ({
      dimensions: Object.fromEntries(
        dimensionNames.map((name, index) => [name, row.dimensionValues?.[index]?.value ?? ""]),
      ),
      metrics: Object.fromEntries(
        metricNames.map((name, index) => [name, row.metricValues?.[index]?.value ?? "0"]),
      ),
    }));
    return {
      rows,
      rowCount: response.rowCount ?? rows.length,
      ...(response.metadata?.currencyCode ? { currencyCode: response.metadata.currencyCode } : {}),
      ...(response.metadata?.timeZone ? { timeZone: response.metadata.timeZone } : {}),
    };
  }
}

export class Ga4Connector implements Connector {
  readonly descriptor: ConnectorDescriptor;
  readonly #propertyId: string | undefined;
  readonly #adapter: Ga4Adapter | undefined;
  readonly #timeoutMs: number;
  readonly maxRows: number;
  readonly bookingTotalMetric: string;
  readonly #audiences: Ga4AudienceAdapter | undefined;
  readonly #writeEnabled: boolean;
  /**
   * Revenue is filtered to completed purchase events. A custom metric may also
   * be emitted on intermediate steps; an unfiltered sum can double-count it.
   */
  readonly bookingTotalEvent = "purchase";

  constructor(options: { config: AppConfig; adapter?: Ga4Adapter; audienceAdapter?: Ga4AudienceAdapter }) {
    this.#audiences = options.audienceAdapter;
    this.#writeEnabled = options.config.GA4_WRITE_ENABLED;
    this.#propertyId = options.config.GA4_PROPERTY_ID;
    this.#adapter = options.adapter;
    this.#timeoutMs = options.config.GA4_TIMEOUT_MS;
    this.maxRows = options.config.GA4_MAX_ROWS;
    this.bookingTotalMetric = options.config.GA4_BOOKING_TOTAL_METRIC;
    this.descriptor = {
      provider: "ga4",
      status: this.#propertyId && this.#adapter ? "configured" : "not_configured",
      permissions: ["analytics.readonly", ...(this.#writeEnabled ? ["analytics.edit"] : [])],
      ...(this.#propertyId ? { accountId: this.#propertyId } : {}),
      accountName: options.config.TENANT_NAME,
    };
  }

  async healthCheck(): Promise<{ ok: boolean; message?: string }> {
    return this.descriptor.status === "configured"
      ? { ok: true }
      : { ok: false, message: "GA4_PROPERTY_ID or application credentials not configured" };
  }

  async report(request: Ga4ReportRequest): Promise<Ga4Report> {
    if (!this.#propertyId || !this.#adapter) throw new ConnectorNotConfiguredError("ga4");
    return this.#adapter.runReport(this.#propertyId, {
      ...request,
      limit: Math.min(request.limit ?? this.maxRows, this.maxRows),
    }, this.#timeoutMs);
  }

  private audienceContext() {
    if (!this.#propertyId || !this.#audiences) throw new Error("GA4 audience connector is not configured");
    return { parent: `properties/${this.#propertyId}`, adapter: this.#audiences };
  }

  async listAudiences(pageSize = 50, pageToken?: string) {
    const { parent, adapter } = this.audienceContext();
    return adapter.list(parent, pageSize, pageToken);
  }

  async getAudience(audienceId: string) {
    if (!/^\d+$/.test(audienceId)) throw new Error("audience_id must be a numeric ID from the configured property");
    const { parent, adapter } = this.audienceContext();
    return adapter.get(`${parent}/audiences/${audienceId}`);
  }

  async createAudience(audience: Audience) {
    if (!this.#writeEnabled) throw new Error("Audience creation requires GA4_WRITE_ENABLED=true and analytics.edit credentials with Editor access");
    const { parent, adapter } = this.audienceContext();
    return adapter.create(parent, audience);
  }
}
