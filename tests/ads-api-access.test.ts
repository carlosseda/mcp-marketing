import { afterEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/config/env.js";
import { GoogleAdsConnector, GoogleAdsFetchAdapter } from "../src/connectors/google-ads/google-ads-connector.js";
import { ConnectorRegistry } from "../src/connectors/registry.js";
import { registerAdsTools } from "../src/tools/ads/register-ads-tools.js";
import { toolHarness } from "./helpers/tool-harness.js";

afterEach(() => vi.unstubAllGlobals());
const config = (enabled = true) => loadConfig({ AUTH_MODE: "bearer", MCP_BEARER_TOKEN: "x".repeat(32),
  GOOGLE_ADS_CUSTOMER_ID: "1234567890", GOOGLE_ADS_LOGIN_CUSTOMER_ID: "9876543210",
  GOOGLE_ADS_WRITE_ENABLED: String(enabled) });

function setup(enabled = true) {
  const fetchMock = vi.fn().mockImplementation(async () => new Response(JSON.stringify({ results: [] })));
  vi.stubGlobal("fetch", fetchMock);
  const c = config(enabled);
  const connector = new GoogleAdsConnector({ config: c, adapter: new GoogleAdsFetchAdapter(async () => "secret-token") });
  const connectors = new ConnectorRegistry();
  connectors.register(connector);
  return { fetchMock, connector, call: toolHarness(registerAdsTools, c, connectors) };
}

describe("general Google Ads API access", () => {
  it("exposes arbitrary GAQL and preserves raw fields and page tokens", async () => {
    const { call, fetchMock } = setup(false);
    const result = { results: [{ campaign: { resourceName: "customers/1234567890/campaigns/42" }, metrics: { costMicros: "123" } }], nextPageToken: "next" };
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(result)));
    expect(await call("ads_query", { query: "SELECT campaign.resource_name FROM campaign", page_token: "previous" })).toEqual(result);
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body)).toEqual({ query: "SELECT campaign.resource_name FROM campaign", pageToken: "previous" });
  });

  it("allows real edits, activation, removal and budgets without local draft or amount restrictions", async () => {
    const { call, fetchMock } = setup();
    const body = { operations: [
      { update: { resourceName: "customers/1234567890/campaigns/42", status: "ENABLED" }, updateMask: "status" },
      { remove: "customers/1234567890/campaigns/43" },
    ], validateOnly: false };
    await call("ads_api_request", { path: "customers/1234567890/campaigns:mutate", body });
    await call("ads_api_request", { path: "customers/1234567890/campaignBudgets:mutate", body: {
      operations: [{ update: { resourceName: "customers/1234567890/campaignBudgets/1", amountMicros: "99999999999" }, updateMask: "amount_micros" }],
    } });
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body)).toEqual(body);
    expect(fetchMock.mock.calls[0]![1]).toMatchObject({ method: "POST", redirect: "error", headers: { Authorization: "Bearer secret-token", "login-customer-id": "9876543210" } });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("supports other services, GET/query parameters, streams and partial failure details", async () => {
    const { call, fetchMock } = setup();
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify([{ results: [] }])));
    expect(await call("ads_api_request", { path: "customers/1234567890/googleAds:searchStream", body: { query: "SELECT customer.id FROM customer" } })).toEqual({ response: [{ results: [] }] });
    const partial = { partialFailureError: { code: 3, message: "some operations failed" }, results: [{}] };
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(partial)));
    expect(await call("ads_api_request", { path: "customers/1234567890/conversionUploads:uploadClickConversions", body: {} })).toEqual(partial);
    await call("ads_api_request", { path: "customers:listAccessibleCustomers", method: "GET", query: { pageToken: "a+b/c" } });
    expect(fetchMock.mock.calls[2]![0]).toContain("customers:listAccessibleCustomers?pageToken=a%2Bb%2Fc");
  });

  it("retains authentication controls and rejects URL injection before fetching", async () => {
    const { call, fetchMock } = setup(false);
    await expect(call("ads_api_request", { path: "customers/1234567890/campaigns:mutate", body: {} })).rejects.toThrow("disabled");
    for (const path of ["https://evil.example", "//evil.example", "customers/../other", "customers/%2e%2e", "customers/1?key=x", "customers/1#x", "customers\\1"]) {
      await expect(call("ads_api_request", { path, method: "GET" })).rejects.toThrow();
    }
    await expect(call("ads_api_request", { path: "customers/1", method: "GET", body: {} })).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns provider error details and never retries writes", async () => {
    const { call, fetchMock } = setup();
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: { message: "permission denied", details: [{ code: "AUTHORIZATION_ERROR" }] } }), { status: 403, headers: { "request-id": "req42" } }));
    await expect(call("ads_api_request", { path: "customers/1234567890/campaigns:mutate", body: {} })).rejects.toThrow("AUTHORIZATION_ERROR");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
