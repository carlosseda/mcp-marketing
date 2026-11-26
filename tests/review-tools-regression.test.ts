import { afterEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/config/env.js";
import { ConnectorRegistry } from "../src/connectors/registry.js";
import { Ga4Connector } from "../src/connectors/ga4/ga4-connector.js";
import { BookingsConnector } from "../src/connectors/bookings/bookings-connector.js";
import { BigQueryConnector, GoogleBigQueryAdapter } from "../src/connectors/bigquery/bigquery-connector.js";
import { BigQuery } from "@google-cloud/bigquery";
import { GoogleAdsConnector, GoogleAdsFetchAdapter, type GoogleAdsRecord } from "../src/connectors/google-ads/google-ads-connector.js";
import { registerMetaTools } from "../src/tools/social/register-meta-tools.js";
import { registerMarketingDatasetTool } from "../src/tools/business/register-marketing-dataset.js";
import { registerAdsTools } from "../src/tools/ads/register-ads-tools.js";
import { toolHarness } from "./helpers/tool-harness.js";

const config = loadConfig({ NODE_ENV: "test", AUTH_MODE: "none", GA4_PROPERTY_ID: "123",
  GA4_BOOKING_TOTAL_METRIC: "customEvent:booking_total",
  GOOGLE_CLOUD_PROJECT: "review-project", BOOKINGS_DATABASE_URL: "mysql://localhost/example",
  GOOGLE_ADS_CUSTOMER_ID: "1234567890" });
const range = { from: "2026-09-01", to: "2026-09-20" };
const campaign = { campaign: { id: "1", name: "Brand" }, metrics: { costMicros: "100000000" } };
type Output = { rows: Record<string, unknown>[]; partial: boolean; warnings: string[] };
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

function adsFixture(rows: Record<string, unknown>[] | Error, clickResponse?: (query: string) => GoogleAdsRecord[]) {
  const queries: string[] = [];
  const registry = new ConnectorRegistry();
  registry.register(new GoogleAdsConnector({ config, adapter: { async search({ query }) {
    queries.push(query);
    return { results: query.includes("FROM click_view") ? clickResponse?.(query) ?? [] : [campaign] };
  } } }));
  registry.register(new BookingsConnector({ config, adapter: { async select() {
    if (rows instanceof Error) throw rows;
    return rows;
  } } }));
  return { queries, call: toolHarness(registerAdsTools, config, registry) };
}

describe("review regressions in commercial tools", () => {
  it("does not request the rejected plays metric by default for Instagram media", () => {
    let inputSchema: { parse(value: unknown): { metrics: string[] } } | undefined;
    registerMetaTools({
      server: { registerTool(name: string, definition: unknown) {
        if (name === "meta_content_performance") {
          inputSchema = (definition as { inputSchema: typeof inputSchema }).inputSchema;
        }
      } } as unknown as Parameters<typeof registerMetaTools>[0]["server"],
      config,
      connectors: new ConnectorRegistry(),
      audit: { write() {} },
    });
    expect(inputSchema?.parse(range).metrics).toEqual([
      "reach", "views", "total_interactions", "likes", "comments", "saved", "shares",
    ]);
  });

  it("keeps referral traffic and purchase-only revenue separate, joining by source AND medium", async () => {
    const registry = new ConnectorRegistry();
    registry.register(new Ga4Connector({ config, adapter: { async runReport(_id, request) {
      const isPurchase = request.filters?.some(f => f.field === "eventName" && f.values.includes("purchase"));
      if (!isPurchase) expect(request.metrics).not.toContain("customEvent:booking_total");
      return isPurchase ? { rowCount: 1, rows: [{ dimensions: { sessionSource: "instagram", sessionMedium: "paid" }, metrics: { "customEvent:booking_total": "100" } }] }
        : { rowCount: 2, rows: ["organic", "paid"].map(medium => ({ dimensions: { sessionSource: "instagram", sessionMedium: medium }, metrics: { sessions: "20" } })) };
    } } }));
    registry.register(new BookingsConnector({ config, adapter: { async select() { return []; } } }));
    const result = await toolHarness(registerMetaTools, config, registry)<{ analytics_rows: Record<string, unknown>[]; partial: boolean }>(
      "meta_referral_traffic", { ...range, sources: ["instagram"] });
    expect(result.partial).toBe(false);
    expect(result.analytics_rows.map(row => row["customEvent:booking_total"])).toEqual(["0", "100"]);
    expect(result.analytics_rows.map(row => row.sessions)).toEqual(["20", "20"]);
  });

  it("requests a sentinel row and reports a capped marketing dataset as truncated", async () => {
    const registry = new ConnectorRegistry();
    registry.register(new BigQueryConnector({ config, adapter: {
      async dryRun() { return { estimatedBytesProcessed: "0", referencedTables: [] }; },
      async run(options) {
        expect(options.parameters?.result_limit).toBe(2);
        return { rows: [{ booking_id: 1 }, { booking_id: 2 }].slice(0, Number(options.parameters?.result_limit)) };
      },
    } }));
    const result = await toolHarness(registerMarketingDatasetTool, config, registry)<{ rows: unknown[]; truncated: boolean }>(
      "marketing_analysis_dataset", { ...range, columns: ["booking_id"], max_rows: 1 });
    expect(result.rows).toHaveLength(1);
    expect(result.truncated).toBe(true);
  });

  it.each(["traffic", "revenue"])("marks truncated referral %s as partial instead of returning false totals", async truncated => {
    const registry = new ConnectorRegistry();
    registry.register(new Ga4Connector({ config, adapter: { async runReport(_id, request) {
      const kind = request.filters?.some(f => f.field === "eventName") ? "revenue" : "traffic";
      return { rows: [], rowCount: kind === truncated ? 10 : 0 };
    } } }));
    registry.register(new BookingsConnector({ config, adapter: { async select() { return []; } } }));
    const result = await toolHarness(registerMetaTools, config, registry)<{ analytics_rows: unknown[]; partial: boolean; warnings: string[] }>(
      "meta_referral_traffic", { ...range, sources: ["instagram"] });
    expect(result.partial).toBe(true);
    expect(result.analytics_rows).toEqual([]);
    expect(result.warnings.join(" ")).toContain("truncated");
  });

  it("preserves BigQuery pagination when a byte-limited page is shorter than the row cap", async () => {
    const job = { getQueryResults: vi.fn().mockResolvedValue([[{ id: 1 }], { pageToken: "next" }]),
      getMetadata: vi.fn().mockResolvedValue([{}]) };
    vi.spyOn(BigQuery.prototype, "createQueryJob").mockResolvedValue([job] as never);
    const adapter = new GoogleBigQueryAdapter({ projectId: "review-project" });
    const dryRun = vi.spyOn(adapter, "dryRun").mockResolvedValue({ estimatedBytesProcessed: "0", referencedTables: [] });
    const result = await new BigQueryConnector({ config, adapter }).queryReadOnly({ query: "SELECT 1", maxRows: 10 });
    expect(dryRun).toHaveBeenCalledOnce();
    expect(result.truncated).toBe(true);
    expect(result.rowCount).toBe(1);
  });

  it("does not send the forbidden pageSize field to Google Ads v25", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ results: [] }), { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    const ads = new GoogleAdsConnector({ config, adapter: new GoogleAdsFetchAdapter(async () => "test-token") });
    await ads.overview(range.from, range.to);
    const body = JSON.parse(fetch.mock.calls[0]![1].body as string) as Record<string, unknown>;
    expect(body).not.toHaveProperty("pageSize");
    expect(body.query).toContain("FROM customer");
  });

  it("returns null commercial figures when bookings are unavailable", async () => {
    const { call } = adsFixture(new Error("offline"));
    const result = await call<Output>("ads_conversion_performance", range);
    expect(result.partial).toBe(true);
    expect(result.rows[0]).toMatchObject({ real_bookings: null, booking_total: null, real_cpa: null, real_roas: null });
  });

  it("keeps a measured zero when the complete booking result is genuinely empty", async () => {
    const result = await adsFixture([]).call<Output>("ads_conversion_performance", range);
    expect(result.partial).toBe(false);
    expect(result.rows[0]).toMatchObject({ real_bookings: 0, booking_total: 0, real_roas: 0 });
  });

  it("does not present truncated booking attribution as complete commercial totals", async () => {
    const result = await adsFixture([{ campaign: "Brand", bookings: 1, booking_total: 100 }]).call<Output>(
      "ads_conversion_performance", { ...range, max_rows: 1 });
    expect(result.partial).toBe(true);
    expect(result.rows[0]?.booking_total).toBeNull();
  });

  it("matches a click before the booking date and even before the requested booking range", async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date("2026-09-21T12:00:00Z"));
    const { call, queries } = adsFixture([{ booking_date: "2026-09-20", campaign: "", gclid: "click-1", bookings: 1, booking_total: 250 }],
      query => query.includes("'2026-09-19'") ? [{ clickView: { gclid: "click-1" }, campaign: campaign.campaign }] : []);
    const result = await call<Output>("ads_conversion_performance", { from: "2026-09-20", to: "2026-09-20" });
    expect(queries.filter(query => query.includes("FROM click_view"))).toHaveLength(2);
    expect(result.partial).toBe(false);
    expect(result.rows[0]).toMatchObject({ real_bookings: 1, booking_total: 250, real_roas: 2.5, gclid_matched_bookings: 1 });
  });

  it("marks unresolved clicks partial, without manufacturing campaign zeros, and bounds lookup history", async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date("2026-09-21T12:00:00Z"));
    const { call, queries } = adsFixture([{ booking_date: "2026-09-20", campaign: "", gclid: "missing", bookings: 1, booking_total: 250 }]);
    const result = await call<Output>("ads_conversion_performance", range);
    expect(queries.filter(query => query.includes("FROM click_view"))).toHaveLength(89);
    expect(result.partial).toBe(true);
    expect(result.rows[0]?.real_roas).toBeNull();
    expect(result.warnings.join(" ")).toContain("could not be resolved");
  });

  it("does not query expired click dates or retry every date after a provider failure", async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date("2026-09-21T12:00:00Z"));
    const old = adsFixture([{ booking_date: "2025-01-01", campaign: "", gclid: "old", bookings: 1, booking_total: 250 }]);
    expect((await old.call<Output>("ads_conversion_performance", range)).partial).toBe(true);
    expect(old.queries).toHaveLength(1);
    const failed = adsFixture([{ booking_date: "2026-09-20", campaign: "Brand", gclid: "missing", bookings: 1, booking_total: 250 }], () => { throw new Error("access denied"); });
    const result = await failed.call<Output>("ads_conversion_performance", range);
    expect(failed.queries).toHaveLength(2);
    expect(result.partial).toBe(true);
    expect(result.rows[0]?.campaign_fallback_bookings).toBe(1);
  });
});
