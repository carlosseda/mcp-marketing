import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/config/env.js";
import { GoogleAdsConnector, GoogleAdsFetchAdapter, type GoogleAdsAdapter, type GoogleAdsRecord } from "../src/connectors/google-ads/google-ads-connector.js";
import { CampaignDrafts, campaignPlanSchema, campaignOperations } from "../src/tools/ads/campaign-drafts.js";

const plan = campaignPlanSchema.parse({ name: "English Search", currency: "EUR", daily_budget: 7.70, language_ids: ["1000"],
  bidding: "MANUAL_CPC", cpc_bid: 1, proximity: { latitude: 39.53, longitude: 2.72, radius_km: 12 },
  ad_groups: [{ name: "Services", keywords: [{ text: "book local services", match_type: "PHRASE" }],
    ads: [{ final_url: "https://example.com/en/", headlines: ["Local Services", "Find Your Next Experience", "Book Your Appointment"], descriptions: ["Explore our available services.", "Book your next appointment."] }] }] });
class Adapter implements GoogleAdsAdapter {
  mutations: Array<{ operations: GoogleAdsRecord[]; validateOnly: boolean }> = [];
  fail = false;
  async search(options: Parameters<GoogleAdsAdapter["search"]>[0]) {
    if (options.query.includes("FROM customer")) return { results: [{ customer: { currencyCode: "EUR" } }] };
    if (options.query.includes("FROM campaign WHERE")) return { results: [{ campaign: { status: "PAUSED" } }] };
    return { results: [] };
  }
  async mutate(options: Parameters<NonNullable<GoogleAdsAdapter["mutate"]>>[0]) {
    this.mutations.push(options);
    if (this.fail) throw new Error("timeout");
    return options.validateOnly ? {} : { mutateOperationResponses: [{ campaignResult: { resourceName: "customers/1234567890/campaigns/42" } }] };
  }
}
const directories: string[] = [];
afterEach(async () => { vi.unstubAllGlobals(); await Promise.all(directories.splice(0).map(path => rm(path, { recursive: true, force: true }))); });
async function setup() {
  const directory = await mkdtemp(join(tmpdir(), "ads-drafts-"));
  directories.push(directory);
  const config = loadConfig({ AUTH_MODE: "bearer", MCP_BEARER_TOKEN: "x".repeat(32), GOOGLE_ADS_CUSTOMER_ID: "1234567890", GOOGLE_ADS_WRITE_ENABLED: "true", GOOGLE_ADS_DRAFT_DIR: directory });
  const adapter = new Adapter();
  const ads = new GoogleAdsConnector({ config, adapter });
  return { drafts: new CampaignDrafts(config, () => ads), adapter, config, ads, directory };
}
describe("paused campaign creation", () => {
  it("sends atomic REST mutations with validation and the configured credentials", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const adapter = new GoogleAdsFetchAdapter(async () => "private-token");
    await adapter.mutate({ version: "v25", customerId: "1234567890", loginCustomerId: "9876543210", developerToken: "developer",
      timeoutMs: 5000, query: "", operations: campaignOperations("1234567890", plan), validateOnly: true });
    const [url, options] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://googleads.googleapis.com/v25/customers/1234567890/googleAds:mutate");
    expect(options.headers).toMatchObject({ Authorization: "Bearer private-token", "login-customer-id": "9876543210", "developer-token": "developer" });
    expect(JSON.parse(options.body)).toMatchObject({ validateOnly: true, partialFailure: false });
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ error: { message: "permission denied" } }), { status: 403, headers: { "request-id": "req-1" } }));
    await expect(adapter.mutate({ version: "v25", customerId: "1234567890", query: "", timeoutMs: 5000, operations: [], validateOnly: true })).rejects.toThrow("req-1");
  });
  it("validates only, persists across service instances, requires exact approval and creates once", async () => {
    const { drafts, adapter, config, ads } = await setup();
    const draft = await drafts.prepare(plan);
    expect(adapter.mutations.map(m => m.validateOnly)).toEqual([true]);
    await expect(drafts.create(draft.draft_id, "yes")).rejects.toThrow("confirmation");
    const restarted = new CampaignDrafts(config, () => ads);
    const results = await Promise.allSettled([restarted.create(draft.draft_id, draft.confirmation), drafts.create(draft.draft_id, draft.confirmation)]);
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect(adapter.mutations.filter(m => !m.validateOnly)).toHaveLength(1);
    expect(adapter.mutations[1]?.operations[1]).toMatchObject({ campaignOperation: { create: { status: "PAUSED" } } });
    await expect(drafts.create(draft.draft_id, draft.confirmation)).rejects.toThrow();
  });
  it("allows only one submission while the provider is still processing across many instances", async () => {
    const { drafts, adapter, config, ads } = await setup();
    const draft = await drafts.prepare(plan);
    let release!: () => void;
    let entered!: () => void;
    let losersDone!: () => void;
    const waiting = new Promise<void>(resolve => { release = resolve; });
    const providerEntered = new Promise<void>(resolve => { entered = resolve; });
    const losersFinished = new Promise<void>(resolve => { losersDone = resolve; });
    const mutate = adapter.mutate.bind(adapter);
    vi.spyOn(adapter, "mutate").mockImplementation(async options => {
      const result = await mutate(options);
      if (!options.validateOnly) { entered(); await waiting; }
      return result;
    });
    let rejected = 0;
    const attempts = Array.from({ length: 16 }, () => new CampaignDrafts(config, () => ads)
      .create(draft.draft_id, draft.confirmation).catch(error => {
        if (++rejected === 15) losersDone();
        throw error;
      }));
    const all = Promise.allSettled(attempts);
    try {
      await providerEntered;
      await losersFinished;
      expect(adapter.mutations.filter(m => !m.validateOnly)).toHaveLength(1);
    } finally { release(); }
    const results = await all;
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter(result => result.status === "rejected")).toHaveLength(15);
    expect(adapter.mutations.filter(m => !m.validateOnly)).toHaveLength(1);
  });
  it("never overwrites an existing submission record, including a crash before a result was saved", async () => {
    const { drafts, adapter, directory, config, ads } = await setup();
    const draft = await drafts.prepare(plan);
    const submitted = join(directory, draft.draft_id + ".submitted.json");
    const existing = JSON.stringify({ note: "Previous submission requires reconciliation" });
    await writeFile(submitted, existing);
    await expect(new CampaignDrafts(config, () => ads).create(draft.draft_id, draft.confirmation))
      .rejects.toThrow("already submitted");
    expect(await readFile(submitted, "utf8")).toBe(existing);
    expect(adapter.mutations.filter(m => !m.validateOnly)).toHaveLength(0);
  });
  it("blocks disabled writes, unauthenticated writes, over-budget and currency mismatch", async () => {
    const { drafts, config, ads, adapter } = await setup();
    await expect(new CampaignDrafts({ ...config, GOOGLE_ADS_WRITE_ENABLED: false }, () => ads).prepare(plan)).rejects.toThrow("disabled");
    expect(() => loadConfig({ AUTH_MODE: "none", GOOGLE_ADS_WRITE_ENABLED: "true" })).toThrow();
    await expect(drafts.prepare({ ...plan, daily_budget: 11 })).rejects.toThrow("cap");
    await expect(drafts.prepare({ ...plan, currency: "USD" })).rejects.toThrow("Currency");
    expect(adapter.mutations).toHaveLength(0);
  });
  it("blocks expired drafts and changed accounts", async () => {
    const { drafts, directory, config, ads, adapter } = await setup();
    const draft = await drafts.prepare(plan);
    await expect(new CampaignDrafts({ ...config, GOOGLE_ADS_CUSTOMER_ID: "9999999999" }, () => ads).create(draft.draft_id, draft.confirmation)).rejects.toThrow("account");
    const path = join(directory, `${draft.draft_id}.json`);
    const stored = JSON.parse(await readFile(path, "utf8"));
    await writeFile(path, JSON.stringify({ ...stored, expires: 1 }));
    await expect(drafts.create(draft.draft_id, draft.confirmation)).rejects.toThrow("expired");
    expect(adapter.mutations).toHaveLength(1);
  });
  it("consumes a draft even when the provider outcome is ambiguous", async () => {
    const { drafts, adapter } = await setup();
    const draft = await drafts.prepare(plan);
    adapter.fail = true;
    await expect(drafts.create(draft.draft_id, draft.confirmation)).rejects.toThrow("Reconcile");
    await expect(drafts.create(draft.draft_id, draft.confirmation)).rejects.toThrow();
    expect(adapter.mutations).toHaveLength(2);
  });
  it("does not save drafts when provider validation fails", async () => {
    const { drafts, adapter } = await setup();
    adapter.fail = true;
    await expect(drafts.prepare(plan)).rejects.toThrow("timeout");
    expect(adapter.mutations.every(m => m.validateOnly)).toBe(true);
  });
  it("builds isolated budgets and exact micros with presence targeting and no update operations", () => {
    const operations = campaignOperations("1234567890", plan);
    expect(operations[0]).toMatchObject({ campaignBudgetOperation: { create: { amountMicros: "7700000", explicitlyShared: false } } });
    expect(operations[1]).toMatchObject({ campaignOperation: { create: { geoTargetTypeSetting: { positiveGeoTargetType: "PRESENCE" }, networkSettings: { targetContentNetwork: false } } } });
    expect(JSON.stringify(operations)).not.toContain('"update"');
    expect(() => campaignPlanSchema.parse({ ...plan, operations: [] })).toThrow();
    expect(() => campaignPlanSchema.parse({ ...plan, ad_groups: [{ ...plan.ad_groups[0], ads: [{ ...plan.ad_groups[0]!.ads[0], headlines: ["x"] }] }] })).toThrow();
  });
});
