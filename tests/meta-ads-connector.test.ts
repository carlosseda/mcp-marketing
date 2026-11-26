import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config/env.js";
import { MetaAdsConnector } from "../src/connectors/meta/meta-ads-connector.js";
import type { MetaAdapter, MetaRecord } from "../src/connectors/meta/meta-connector.js";
import { ConnectorRegistry } from "../src/connectors/registry.js";
import { registerMetaAdsTools } from "../src/tools/ads/register-meta-ads-tools.js";
import { toolHarness } from "./helpers/tool-harness.js";

const config = loadConfig({ NODE_ENV: "test", AUTH_MODE: "none", META_ACCESS_TOKEN: "page-token",
  META_ADS_ACCESS_TOKEN: "ads-token", META_ADS_ACCOUNT_ID: "act_123", META_MAX_ROWS: "3" });
function fixture(responses: MetaRecord[]) {
  const calls: Parameters<MetaAdapter["get"]>[0][] = [];
  const connector = new MetaAdsConnector({ config, adapter: { async get(options) {
    calls.push(options); return responses.shift() ?? {};
  } } });
  return { connector, calls };
}

describe("Meta Ads", () => {
  it("requires advertising credentials independently of the Page token", async () => {
    const connector = new MetaAdsConnector({ config: loadConfig({ NODE_ENV: "test", AUTH_MODE: "none",
      META_ACCESS_TOKEN: "page-token", META_INSTAGRAM_ACCOUNT_ID: "456" }), adapter: { async get() { throw new Error("must not call"); } } });
    expect(connector.descriptor.status).toBe("not_configured");
    await expect(connector.account()).rejects.toThrow(/not configured/);
  });
  it("uses the separate token and reports live health failures", async () => {
    const { connector, calls } = fixture([{ id: "act_123", currency: "EUR" }]);
    expect(await connector.healthCheck()).toEqual({ ok: true });
    expect(calls[0]?.path).toBe("/act_123");
    expect(calls[0]?.accessToken).toBe("ads-token");
    expect(JSON.stringify(connector.descriptor)).not.toContain("token");
    const failing = new MetaAdsConnector({ config, adapter: { async get() { throw new Error("Missing ads_read"); } } });
    expect(await failing.healthCheck()).toEqual({ ok: false, message: "Missing ads_read" });
  });
  it("follows cursors without following provider URLs and reports truncation", async () => {
    const { connector, calls } = fixture([
      { data: [{ id: "1" }], paging: { next: "https://untrusted.invalid", cursors: { after: "a" } } },
      { data: [{ id: "2" }, { id: "3" }], paging: { next: "more", cursors: { after: "b" } } },
    ]);
    const result = await connector.entities("campaigns", true, 99);
    expect(result.rows.map(row => row.id)).toEqual(["1", "2", "3"]);
    expect(result.truncated).toBe(true);
    expect(calls[1]?.parameters?.after).toBe("a");
    expect(calls[1]?.parameters?.limit).toBe(2);
    expect(calls[0]?.parameters?.effective_status).toBe('["ACTIVE"]');
    expect(calls.every(call => call.path === "/act_123/campaigns")).toBe(true);
  });
  it("fails on repeated cursors rather than returning incomplete totals", async () => {
    const page = { data: [{ id: "1" }], paging: { next: "more", cursors: { after: "same" } } };
    const { connector } = fixture([page, page]);
    await expect(connector.entities("ads", false)).rejects.toThrow(/pagination/);
  });
  it("sends Instagram breakdown and date filters through the MCP tool", async () => {
    const { connector, calls } = fixture([{ data: [{ publisher_platform: "instagram", spend: "12.34" }] }]);
    const registry = new ConnectorRegistry(); registry.register(connector);
    const result = await toolHarness(registerMetaAdsTools, config, registry)<{ rows: MetaRecord[]; truncated: boolean }>(
      "meta_ads_insights", { from: "2026-10-01", to: "2026-10-10", platform: "instagram", level: "campaign", daily: false });
    expect(result.rows[0]?.spend).toBe("12.34");
    expect(result.truncated).toBe(false);
    expect(calls[0]?.parameters).toMatchObject({ level: "campaign", breakdowns: "publisher_platform", time_increment: "all_days" });
    expect(JSON.parse(String(calls[0]?.parameters?.filtering))).toEqual([{ field: "publisher_platform", operator: "IN", value: ["instagram"] }]);
    expect(JSON.parse(String(calls[0]?.parameters?.time_range))).toEqual({ since: "2026-10-01", until: "2026-10-10" });
  });
  it("rejects inverted dates before contacting Meta", async () => {
    const { connector, calls } = fixture([]);
    await expect(connector.insights({ from: "2026-10-10", to: "2026-10-01", level: "ad", platform: "all", daily: true })).rejects.toThrow(/date range/);
    expect(calls).toHaveLength(0);
  });
});
