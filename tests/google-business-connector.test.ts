import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config/env.js";
import {
  GoogleBusinessConnector,
  type GoogleBusinessAdapter,
  type GoogleBusinessParameters,
  type GoogleBusinessRecord,
  type GoogleBusinessService,
} from "../src/connectors/google-business/google-business-connector.js";

class FakeGoogleBusinessAdapter implements GoogleBusinessAdapter {
  calls: Array<{ service: GoogleBusinessService; path: string; parameters?: GoogleBusinessParameters; timeoutMs: number }> = [];
  responses: GoogleBusinessRecord[] = [];

  async get(options: {
    service: GoogleBusinessService;
    path: string;
    parameters?: GoogleBusinessParameters;
    timeoutMs: number;
  }): Promise<GoogleBusinessRecord> {
    this.calls.push(options);
    return this.responses.shift() ?? {};
  }
}

function config(extra: NodeJS.ProcessEnv = {}) {
  return loadConfig({
    NODE_ENV: "test",
    AUTH_MODE: "none",
    GOOGLE_BUSINESS_ACCOUNT_ID: "123456",
    GOOGLE_BUSINESS_LOCATION_ID: "987654",
    GOOGLE_BUSINESS_MAX_ROWS: "3",
    GOOGLE_BUSINESS_TIMEOUT_MS: "5000",
    ...extra,
  });
}

describe("GoogleBusinessConnector", () => {
  it("uses the Performance v1 endpoint with explicit daily metrics and date parts", async () => {
    const adapter = new FakeGoogleBusinessAdapter();
    adapter.responses = [{ multiDailyMetricTimeSeries: [{ dailyMetricTimeSeries: [] }] }];
    const connector = new GoogleBusinessConnector({ config: config(), adapter });

    const series = await connector.performance({
      from: "2026-09-01",
      to: "2026-09-20",
      metrics: ["WEBSITE_CLICKS", "CALL_CLICKS"],
    });

    expect(series).toHaveLength(1);
    expect(adapter.calls[0]).toMatchObject({
      service: "performance",
      path: "/v1/locations/987654:fetchMultiDailyMetricsTimeSeries",
      timeoutMs: 5_000,
    });
    expect(adapter.calls[0]?.parameters?.dailyMetrics).toEqual(["WEBSITE_CLICKS", "CALL_CLICKS"]);
    expect(adapter.calls[0]?.parameters?.["dailyRange.startDate.year"]).toBe(2026);
  });

  it("paginates search keywords and enforces the configured cap", async () => {
    const adapter = new FakeGoogleBusinessAdapter();
    adapter.responses = [
      { searchKeywordsCounts: [{ searchKeyword: "local services" }, { searchKeyword: "appointments" }], nextPageToken: "next" },
      { searchKeywordsCounts: [{ searchKeyword: "group activities" }] },
    ];
    const connector = new GoogleBusinessConnector({ config: config(), adapter });

    const rows = await connector.searches({ startMonth: "2026-07", endMonth: "2026-09", maxRows: 20 });

    expect(rows.map((row) => row.searchKeyword)).toEqual(["local services", "appointments", "group activities"]);
    expect(adapter.calls).toHaveLength(2);
    expect(adapter.calls[1]?.parameters?.pageToken).toBe("next");
    expect(adapter.calls[1]?.parameters?.pageSize).toBe(1);
  });

  it("removes reviewer identity while preserving commercial review data", async () => {
    const adapter = new FakeGoogleBusinessAdapter();
    adapter.responses = [{
      averageRating: 4.8,
      totalReviewCount: 25,
      reviews: [{
        reviewId: "review-1",
        reviewer: { displayName: "Private name", profilePhotoUrl: "https://example.test/photo" },
        starRating: "FIVE",
        comment: "Great",
      }],
    }];
    const connector = new GoogleBusinessConnector({ config: config(), adapter });

    const result = await connector.reviews({ maxRows: 1 });

    expect(result.averageRating).toBe(4.8);
    expect(result.reviews[0]).toMatchObject({ reviewId: "review-1", starRating: "FIVE", reviewer_anonymized: true });
    expect(JSON.stringify(result)).not.toContain("Private name");
    expect(JSON.stringify(result)).not.toContain("profilePhotoUrl");
  });

  it("rejects profile reads when the connector is not configured", async () => {
    const connector = new GoogleBusinessConnector({
      config: loadConfig({ NODE_ENV: "test", AUTH_MODE: "none" }),
    });

    await expect(connector.profile()).rejects.toThrow(/google_business connector is not configured/);
  });
});
