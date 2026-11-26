import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config/env.js";
import { Ga4Connector, type Ga4Adapter, type Ga4Report, type Ga4ReportRequest } from "../src/connectors/ga4/ga4-connector.js";
import { ConnectorRegistry } from "../src/connectors/registry.js";
import { createWarehouseSources } from "../src/warehouse/sync/sources.js";

/**
 * The warehouse has to record the same revenue the read tools report. A single
 * unfiltered report can sum the same booking_total on several funnel steps.
 * This fixture deliberately makes the unfiltered and purchase-only totals differ.
 */
class FunnelGa4Adapter implements Ga4Adapter {
  requests: Ga4ReportRequest[] = [];

  async runReport(_propertyId: string, request: Ga4ReportRequest): Promise<Ga4Report> {
    this.requests.push(request);
    const dimensions = { date: "20260918", country: "Spain", language: "es", deviceCategory: "mobile", sessionSource: "google", sessionMedium: "organic", sessionCampaignName: "(not set)" };
    const isRevenue = request.filters?.some((filter) => filter.field === "eventName");
    return isRevenue
      ? { rows: [{ dimensions, metrics: { "customEvent:booking_total": "1380" } }], rowCount: 1 }
      : {
          rows: [{ dimensions, metrics: { activeUsers: "417", newUsers: "380", sessions: "529", engagedSessions: "276", eventCount: "4120", keyEvents: "6", "customEvent:booking_total": "71510" } }],
          rowCount: 1,
        };
  }
}

function ga4Source(adapter: Ga4Adapter) {
  const config = loadConfig({ NODE_ENV: "test", AUTH_MODE: "none", GA4_PROPERTY_ID: "123456789", GA4_BOOKING_TOTAL_METRIC: "customEvent:booking_total" });
  const registry = new ConnectorRegistry();
  registry.register(new Ga4Connector({ config, adapter }));
  const source = createWarehouseSources(registry).find((candidate) => candidate.provider === "ga4");
  if (!source) throw new Error("GA4 warehouse source was not created");
  return source;
}

describe("GA4 warehouse source", () => {
  it("writes purchase revenue, not the sum across funnel steps", async () => {
    const adapter = new FunnelGa4Adapter();
    const batches = await ga4Source(adapter).fetch({ from: "2026-09-18", to: "2026-09-18" });

    const row = batches[0]!.rows[0]!;
    expect(row.booking_total).toBe(1380);
    expect(row.sessions).toBe(529);
    expect(row.date).toBe("2026-09-18");
  });

  it("asks for revenue in a separate purchase-filtered report", async () => {
    const adapter = new FunnelGa4Adapter();
    await ga4Source(adapter).fetch({ from: "2026-09-18", to: "2026-09-18" });

    const [traffic, revenue] = adapter.requests;
    expect(traffic!.metrics).not.toContain("customEvent:booking_total");
    expect(traffic!.filters ?? []).toHaveLength(0);
    expect(revenue!.filters).toEqual([{ field: "eventName", values: ["purchase"] }]);
    expect(revenue!.dimensions).toEqual(traffic!.dimensions);
  });

  it("records no revenue for a dimension combination without a purchase", async () => {
    const adapter: Ga4Adapter = {
      async runReport(_propertyId, request) {
        const isRevenue = request.filters?.some((filter) => filter.field === "eventName");
        if (isRevenue) return { rows: [], rowCount: 0 };
        return {
          rows: [{ dimensions: { date: "20260918", country: "Germany", language: "de", deviceCategory: "desktop", sessionSource: "bing", sessionMedium: "organic", sessionCampaignName: "(not set)" }, metrics: { activeUsers: "12", sessions: "14" } }],
          rowCount: 1,
        };
      },
    };
    const batches = await ga4Source(adapter).fetch({ from: "2026-09-18", to: "2026-09-18" });
    expect(batches[0]!.rows[0]!.booking_total).toBe(0);
  });
});
