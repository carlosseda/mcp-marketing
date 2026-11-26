import { readFileSync } from "node:fs";
import { parse } from "dotenv";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config/env.js";
import { createConnectorRegistry } from "../src/connectors/configured-connectors.js";
import { ConnectorRegistry } from "../src/connectors/registry.js";
import { Ga4Connector, type Ga4ReportRequest } from "../src/connectors/ga4/ga4-connector.js";
import { createApp } from "../src/server/app.js";
import { registerAnalyticsTools } from "../src/tools/analytics/register-analytics-tools.js";
import { toolHarness } from "./helpers/tool-harness.js";

describe("reusable project configuration", () => {
  it("starts from the example environment with no external accounts configured", async () => {
    const config = loadConfig(parse(readFileSync(new URL("../.env.example", import.meta.url))));
    const connectors = createConnectorRegistry(config);
    expect(connectors.list().length).toBeGreaterThan(0);
    expect(connectors.list().every(item => item.status === "not_configured")).toBe(true);
    expect(config.BOOKINGS_EXPECTED_DATABASE).toBeUndefined();
    expect(config.GA4_BOOKING_TOTAL_METRIC).toBe("purchaseRevenue");
    expect(config.GOOGLE_ADS_WRITE_ENABLED || config.GA4_WRITE_ENABLED || config.WAREHOUSE_SYNC_ENABLED).toBe(false);
    const app = createApp({ config, connectors, audit: { write() {} } });
    const response = await request(app).get("/readyz").set("Host", "localhost");
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: "ready", configuredConnectors: 0 });
  });

  it("uses project-specific funnel steps and section paths and labels", async () => {
    const config = loadConfig({
      AUTH_MODE: "none", GA4_PROPERTY_ID: "123456789",
      TENANT_ID: "example-studio", TENANT_NAME: "Example Studio",
      GA4_CUSTOM_EVENTS: "page_view,generate_lead,sign_up",
      GA4_FUNNEL_EVENTS: "page_view,generate_lead,sign_up",
      GA4_SECTION_PATHS: "/services/,/about/", GA4_SECTION_LABELS: "Welcome,Services",
    });
    const requests: Ga4ReportRequest[] = [];
    const connectors = new ConnectorRegistry();
    connectors.register(new Ga4Connector({ config, adapter: { async runReport(_id, input) {
      requests.push(input);
      if (input.dimensions.includes("pagePath")) return { rowCount: 1, rows: [{
        dimensions: { pagePath: "/services/", "customEvent:section_index": "2" },
        metrics: { eventCount: "2", "customEvent:time_to_view": "1000" },
      }] };
      return { rowCount: 2, rows: ["page_view", "generate_lead"].map(eventName => ({
        dimensions: { eventName }, metrics: { eventCount: eventName === "page_view" ? "10" : "2" },
      })) };
    } } }));
    const call = toolHarness(registerAnalyticsTools, config, connectors);
    const range = { start_date: "2026-10-01", end_date: "2026-10-07" };
    const funnel = await call<{ segments: { steps: { event: string; count: number }[] }[] }>("analytics_funnel", range);
    expect(funnel.segments[0]?.steps.map(step => step.event)).toEqual(["page_view", "generate_lead", "sign_up"]);
    expect(requests[0]?.filters).toContainEqual({ field: "eventName", values: config.GA4_FUNNEL_EVENTS });
    const sections = await call<{ rows: { section_label: string }[] }>("analytics_sections", range);
    expect(requests[1]?.filters).toContainEqual({ field: "pagePath", values: ["/services/", "/about/"] });
    expect(sections.rows[0]?.section_label).toBe("Services");
    await call("analytics_sections", { ...range, page_path: "/products/" });
    expect(requests[2]?.filters).toContainEqual({ field: "pagePath", values: ["/products/"] });
  });
});
