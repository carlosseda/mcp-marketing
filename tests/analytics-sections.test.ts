import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config/env.js";
import { ConnectorRegistry } from "../src/connectors/registry.js";
import { Ga4Connector, type Ga4ReportRequest } from "../src/connectors/ga4/ga4-connector.js";
import { registerAnalyticsTools } from "../src/tools/analytics/register-analytics-tools.js";
import { toolHarness } from "./helpers/tool-harness.js";

describe("analytics_sections", () => {
  it("groups actual GA4 section indices and converts mean time from milliseconds", async () => {
    const requests: Ga4ReportRequest[] = [];
    const config = loadConfig({ NODE_ENV: "test", AUTH_MODE: "none", GA4_PROPERTY_ID: "123456789", GA4_SECTION_LABELS: "Hero,Pricing" });
    const registry = new ConnectorRegistry();
    registry.register(new Ga4Connector({ config, adapter: {
      async runReport(_id, request) {
        requests.push(request);
        return {
          rowCount: 2,
          rows: [
            { dimensions: { pagePath: "/es/", "customEvent:section_index": "2" }, metrics: { eventCount: "4", "customEvent:time_to_view": "12000" } },
            { dimensions: { pagePath: "/es/", "customEvent:section_index": "1" }, metrics: { eventCount: "10", "customEvent:time_to_view": "15000" } },
          ],
        };
      },
    } }));
    const call = toolHarness(registerAnalyticsTools, config, registry);
    const result = await call<{ rows: Array<{ section_index: number; section_label: string; event_count: number; average_time_to_view_ms: number | null; average_time_to_view_seconds: number | null }> }>(
      "analytics_sections", { start_date: "2026-10-04", end_date: "2026-10-10", page_path: "/es/" });
    expect(requests[0]?.dimensions).toEqual(["pagePath", "customEvent:section_index"]);
    expect(requests[0]?.metrics).toEqual(["eventCount", "customEvent:time_to_view"]);
    expect(requests[0]?.filters).toEqual([
      { field: "eventName", values: ["section_view"] },
      { field: "pagePath", values: ["/es/"] },
    ]);
    expect(result.rows).toEqual([
      { page_path: "/es/", section_index: 1, section_label: "Hero", event_count: 10, average_time_to_view_ms: 1500, average_time_to_view_seconds: 1.5 },
      { page_path: "/es/", section_index: 2, section_label: "Pricing", event_count: 4, average_time_to_view_ms: 3000, average_time_to_view_seconds: 3 },
    ]);
  });

  it("rejects truncated results rather than presenting incomplete counts", async () => {
    const config = loadConfig({ NODE_ENV: "test", AUTH_MODE: "none", GA4_PROPERTY_ID: "123456789" });
    const registry = new ConnectorRegistry();
    registry.register(new Ga4Connector({ config, adapter: {
      async runReport() { return { rowCount: 1001, rows: [] }; },
    } }));
    await expect(toolHarness(registerAnalyticsTools, config, registry)(
      "analytics_sections", { start_date: "2026-10-04", end_date: "2026-10-10" },
    )).rejects.toThrow(/truncated/);
  });
});
