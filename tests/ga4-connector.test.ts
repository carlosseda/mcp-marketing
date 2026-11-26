import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config/env.js";
import {
  Ga4Connector,
  type Ga4Adapter,
  type Ga4Report,
  type Ga4ReportRequest,
} from "../src/connectors/ga4/ga4-connector.js";

class FakeGa4Adapter implements Ga4Adapter {
  calls: Array<{ propertyId: string; request: Ga4ReportRequest; timeoutMs: number }> = [];
  response: Ga4Report = { rows: [], rowCount: 0 };

  async runReport(propertyId: string, request: Ga4ReportRequest, timeoutMs: number): Promise<Ga4Report> {
    this.calls.push({ propertyId, request, timeoutMs });
    return this.response;
  }
}

describe("Ga4Connector", () => {
  it("uses the configured property and caps report rows", async () => {
    const adapter = new FakeGa4Adapter();
    const config = loadConfig({
      NODE_ENV: "test",
      AUTH_MODE: "none",
      GA4_PROPERTY_ID: "123456789",
      GA4_MAX_ROWS: "25",
      GA4_TIMEOUT_MS: "5000",
    });
    const connector = new Ga4Connector({ config, adapter });

    await connector.report({
      dimensions: ["country"],
      metrics: ["activeUsers"],
      dateRanges: [{ startDate: "2026-09-01", endDate: "2026-09-07" }],
      limit: 100,
    });

    expect(adapter.calls[0]?.propertyId).toBe("123456789");
    expect(adapter.calls[0]?.request.limit).toBe(25);
    expect(adapter.calls[0]?.timeoutMs).toBe(5_000);
  });

  it("treats only purchase as completed revenue", () => {
    const config = loadConfig({
      NODE_ENV: "test",
      AUTH_MODE: "none",
      GA4_PROPERTY_ID: "123456789",
    });
    const connector = new Ga4Connector({ config, adapter: new FakeGa4Adapter() });

    // Intermediate funnel events must not be counted as completed revenue.
    expect(connector.bookingTotalEvent).toBe("purchase");
  });

  it("does not turn a missing connection into an empty report", async () => {
    const config = loadConfig({ NODE_ENV: "test", AUTH_MODE: "none" });
    const connector = new Ga4Connector({ config });
    await expect(
      connector.report({ dimensions: [], metrics: ["sessions"], dateRanges: [{ startDate: "2026-09-01", endDate: "2026-09-07" }] }),
    ).rejects.toThrow(/ga4 connector is not configured/);
  });
});

