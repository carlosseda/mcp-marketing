import { describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/config/env.js";
import { ConnectorRegistry } from "../src/connectors/registry.js";
import { Ga4Connector, type Ga4ReportRequest } from "../src/connectors/ga4/ga4-connector.js";
import { audienceSchema, registerSegmentationTools } from "../src/tools/analytics/register-segmentation-tools.js";
import { toolHarness } from "./helpers/tool-harness.js";

const audience = {
  displayName: "Booking abandoners", description: "Opened booking, excluding purchasers",
  membershipDurationDays: 7, exclusionDurationMode: "EXCLUDE_PERMANENTLY",
  filterClauses: [
    { clauseType: "INCLUDE", simpleFilter: { scope: "AUDIENCE_FILTER_SCOPE_ACROSS_ALL_SESSIONS", filterExpression: { andGroup: { filterExpressions: [{ orGroup: { filterExpressions: [{ eventFilter: { eventName: "open_booking" } }] } }] } } } },
    { clauseType: "EXCLUDE", simpleFilter: { scope: "AUDIENCE_FILTER_SCOPE_ACROSS_ALL_SESSIONS", filterExpression: { andGroup: { filterExpressions: [{ orGroup: { filterExpressions: [{ eventFilter: { eventName: "purchase" } }] } }] } } } },
  ],
};
function setup(write = false) {
  const config = loadConfig({ NODE_ENV: "test", AUTH_MODE: "none", GA4_PROPERTY_ID: "123", GA4_WRITE_ENABLED: String(write) });
  const create = vi.fn().mockResolvedValue({ name: "properties/123/audiences/456", ...audience });
  const get = vi.fn().mockResolvedValue(audience);
  const list = vi.fn().mockResolvedValue({ audiences: [audience], nextPageToken: "next" });
  const requests: Ga4ReportRequest[] = [];
  const registry = new ConnectorRegistry();
  const connector = new Ga4Connector({ config, audienceAdapter: { create, get, list }, adapter: {
    async runReport(_id, request) { requests.push(request); return { rows: [{ dimensions: { country: "Germany" }, metrics: { sessions: "2" } }], rowCount: 4 }; },
  } });
  registry.register(connector);
  return { call: toolHarness(registerSegmentationTools, config, registry), connector, create, get, list, requests };
}
describe("GA4 segmentation", () => {
  it("lists with pagination and confines audience reads to the configured property", async () => {
    const { call, get, list, connector } = setup();
    expect(await call("analytics_audiences_list", { page_size: 10, page_token: "previous" })).toMatchObject({ nextPageToken: "next" });
    expect(list).toHaveBeenCalledWith("properties/123", 10, "previous");
    await call("analytics_audience_get", { audience_id: "456" });
    expect(get).toHaveBeenCalledWith("properties/123/audiences/456");
    await expect(connector.getAudience("properties/999/audiences/1")).rejects.toThrow(/numeric ID/);
  });
  it("blocks writes by default before calling Google", async () => {
    const { call, create } = setup();
    await expect(call("analytics_audience_create", { audience })).rejects.toThrow(/GA4_WRITE_ENABLED/);
    expect(create).not.toHaveBeenCalled();
  });
  it("creates exact include/exclude conditions and never retries an ambiguous failure", async () => {
    const { call, create } = setup(true);
    await call("analytics_audience_create", { audience });
    expect(create).toHaveBeenCalledWith("properties/123", audience);
    create.mockRejectedValueOnce(new Error("timeout; reconcile audiences before retry"));
    await expect(call("analytics_audience_create", { audience })).rejects.toThrow(/timeout/);
    expect(create).toHaveBeenCalledTimes(2);
  });
  it("validates duration, inclusion and exclusion mode, preserving sequence conditions", () => {
    expect(audienceSchema.safeParse({ ...audience, filterClauses: [{ clauseType: "INCLUDE", simpleFilter: { scope: "AUDIENCE_FILTER_SCOPE_ACROSS_ALL_SESSIONS", filterExpression: { eventFilter: { eventName: "purchase" } } } }] }).success).toBe(false);
    expect(audienceSchema.safeParse({ ...audience, membershipDurationDays: 541 }).success).toBe(false);
    expect(audienceSchema.safeParse({ ...audience, exclusionDurationMode: undefined }).success).toBe(false);
    expect(audienceSchema.safeParse({ ...audience, filterClauses: [audience.filterClauses[1]] }).success).toBe(false);
    const sequence = { clauseType: "INCLUDE", sequenceFilter: { scope: "AUDIENCE_FILTER_SCOPE_ACROSS_ALL_SESSIONS", sequenceMaximumDuration: "3600s", sequenceSteps: [
      { scope: "AUDIENCE_FILTER_SCOPE_WITHIN_SAME_EVENT", filterExpression: { andGroup: { filterExpressions: [{ orGroup: { filterExpressions: [{ eventFilter: { eventName: "open_booking" } }] } }] } } },
      { scope: "AUDIENCE_FILTER_SCOPE_WITHIN_SAME_EVENT", filterExpression: { andGroup: { filterExpressions: [{ orGroup: { filterExpressions: [{ eventFilter: { eventName: "begin_checkout" } }] } }] } }, immediatelyFollows: false, constraintDuration: "600s" },
    ] } };
    expect(audienceSchema.parse({ ...audience, filterClauses: [sequence] }).filterClauses).toEqual([sequence]);
  });
  it("combines report filters with OR, per-filter exclusions and explicit pagination", async () => {
    const { call, requests } = setup();
    const result = await call("analytics_segment_report", { start_date: "2026-10-01", end_date: "2026-10-07", dimensions: ["country", "deviceCategory"], metrics: ["sessions"], offset: 1, limit: 1, filter_logic: "OR", filters: [
      { field: "country", values: ["Germany", "France"] },
      { field: "deviceCategory", values: ["desktop"], exclude: true },
    ] });
    expect(result).toMatchObject({ row_count: 4, next_offset: 2, has_more: true });
    expect(requests[0]?.offset).toBe(1);
    const expressions = requests[0]?.dimensionFilter?.orGroup?.expressions;
    expect(expressions?.[0]?.orGroup?.expressions).toHaveLength(2);
    expect(expressions?.[1]?.notExpression?.filter?.fieldName).toBe("deviceCategory");
    await expect(call("analytics_segment_report", { start_date: "2026-10-08", end_date: "2026-10-07", dimensions: [], metrics: ["sessions"] })).rejects.toThrow(/start_date/);
    expect(requests).toHaveLength(1);
  });
});
