import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config/env.js";
import {
  GoogleAdsConnector,
  flattenGoogleAdsRow,
  type GoogleAdsAdapter,
  type GoogleAdsRecord,
} from "../src/connectors/google-ads/google-ads-connector.js";

class FakeGoogleAdsAdapter implements GoogleAdsAdapter {
  calls: Array<Parameters<GoogleAdsAdapter["search"]>[0]> = [];
  responses: GoogleAdsRecord[] = [];

  async search(options: Parameters<GoogleAdsAdapter["search"]>[0]): Promise<GoogleAdsRecord> {
    this.calls.push(options);
    return this.responses.shift() ?? {};
  }
}

function config() {
  return loadConfig({
    NODE_ENV: "test",
    AUTH_MODE: "none",
    GOOGLE_ADS_CUSTOMER_ID: "1234567890",
    GOOGLE_ADS_LOGIN_CUSTOMER_ID: "9876543210",
    GOOGLE_ADS_MAX_ROWS: "3",
    GOOGLE_ADS_TIMEOUT_MS: "5000",
  });
}

describe("GoogleAdsConnector", () => {
  it("reads campaign configuration with selectable v25 subfields and reports incomplete results", async () => {
    const adapter = new FakeGoogleAdsAdapter();
    adapter.responses = [{ results: [{ campaign: { id: "12345678901" } }] },
      { results: [{ campaignCriterion: {} }, { campaignCriterion: {} }, { campaignCriterion: {} }] },
      { results: [] }, { results: [] }, { results: [] }];
    const connector = new GoogleAdsConnector({ config: config(), adapter });
    const result = await connector.campaignConfig("12345678901");
    expect(result.partial).toBe(true);
    expect(adapter.calls).toHaveLength(5);
    for (const call of adapter.calls) {
      const fields = call.query.split("FROM")[0]!.replace("SELECT", "").split(",").map(field => field.trim());
      for (const prohibited of ["campaign.start_date", "campaign.end_date", "campaign.manual_cpc", "campaign.target_spend",
        "campaign.network_settings", "campaign.geo_target_type_setting", "campaign_criterion.location", "campaign_criterion.proximity",
        "campaign_criterion.language", "campaign_criterion.ad_schedule", "campaign_criterion.keyword", "ad_group_criterion.keyword", "ad_group_ad.ad.responsive_search_ad"]) {
        expect(fields).not.toContain(prohibited);
      }
    }
    expect(adapter.calls[0]?.query).toContain("campaign.start_date_time");
    expect(adapter.calls[1]?.query).toContain("campaign_criterion.proximity.radius");
    await expect(connector.campaignConfig("1 OR 1=1")).rejects.toThrow("Invalid campaign ID");
    expect(adapter.calls).toHaveLength(5);
  });
  it("uses fixed GAQL and paginates within the configured row cap", async () => {
    const adapter = new FakeGoogleAdsAdapter();
    adapter.responses = [
      { results: [{ campaign: { id: "1" } }, { campaign: { id: "2" } }], nextPageToken: "next" },
      { results: [{ campaign: { id: "3" } }] },
    ];
    const connector = new GoogleAdsConnector({ config: config(), adapter });

    const rows = await connector.campaigns("2026-09-01", "2026-09-20", 100, "ENABLED");

    expect(rows).toHaveLength(3);
    expect(adapter.calls).toHaveLength(2);
    expect(adapter.calls[0]?.version).toBe("v25");
    expect(adapter.calls[0]?.customerId).toBe("1234567890");
    expect(adapter.calls[0]?.loginCustomerId).toBe("9876543210");
    expect(adapter.calls[0]?.query).toContain("FROM campaign");
    expect(adapter.calls[0]?.query).toContain("campaign.status = 'ENABLED'");
    expect(adapter.calls[1]?.pageToken).toBe("next");
    expect(adapter.calls[1]).not.toHaveProperty("pageSize");
  });

  it("converts currency micros without converting resource identifiers", () => {
    const row = flattenGoogleAdsRow({
      campaign: { id: "999999999999", name: "Brand" },
      metrics: { costMicros: "125000000", averageCpc: "2500000", clicks: "50" },
    });

    expect(row).toMatchObject({
      campaign_id: "999999999999",
      campaign_name: "Brand",
      metrics_cost: 125,
      metrics_average_cpc: 2.5,
      metrics_clicks: 50,
    });
  });

  it("generates click-view queries limited to exactly one date", async () => {
    const adapter = new FakeGoogleAdsAdapter();
    adapter.responses = [{ results: [] }];
    const connector = new GoogleAdsConnector({ config: config(), adapter });

    await connector.clicksForDate("2026-09-20");

    expect(adapter.calls[0]?.query).toContain("FROM click_view");
    expect(adapter.calls[0]?.query).toContain("segments.date = '2026-09-20'");
    expect(adapter.calls[0]?.query).not.toContain("BETWEEN");
  });

  it("rejects reads when the customer or OAuth adapter is absent", async () => {
    const connector = new GoogleAdsConnector({
      config: loadConfig({ NODE_ENV: "test", AUTH_MODE: "none" }),
    });

    await expect(connector.overview("2026-09-01", "2026-09-20")).rejects.toThrow(/google_ads connector is not configured/);
  });
});
