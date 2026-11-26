import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config/env.js";
import {
  MetaConnector,
  type MetaAdapter,
  type MetaParameters,
  type MetaRecord,
} from "../src/connectors/meta/meta-connector.js";

class FakeMetaAdapter implements MetaAdapter {
  calls: Array<{ version: string; path: string; parameters?: MetaParameters; accessToken: string; timeoutMs: number }> = [];
  responses: MetaRecord[] = [];

  async get(options: {
    version: string;
    path: string;
    parameters?: MetaParameters;
    accessToken: string;
    timeoutMs: number;
  }): Promise<MetaRecord> {
    this.calls.push(options);
    return this.responses.shift() ?? {};
  }
}

function config(extra: NodeJS.ProcessEnv = {}) {
  return loadConfig({
    NODE_ENV: "test",
    AUTH_MODE: "none",
    META_ACCESS_TOKEN: "secret-meta-token",
    META_INSTAGRAM_ACCOUNT_ID: "123456789",
    META_MAX_ROWS: "3",
    META_TIMEOUT_MS: "5000",
    ...extra,
  });
}

describe("MetaConnector", () => {
  it("keeps the access token out of its public descriptor", async () => {
    const adapter = new FakeMetaAdapter();
    adapter.responses = [{ id: "123456789", username: "example_business" }];
    const connector = new MetaConnector({ config: config(), adapter });

    const accounts = await connector.accountOverview();

    expect(accounts[0]).toMatchObject({ platform: "instagram", username: "example_business" });
    expect(JSON.stringify(connector.descriptor)).not.toContain("secret-meta-token");
    expect(adapter.calls[0]?.accessToken).toBe("secret-meta-token");
    expect(adapter.calls[0]?.timeoutMs).toBe(5_000);
  });

  it("paginates through media using cursors and enforces the configured row cap", async () => {
    const adapter = new FakeMetaAdapter();
    adapter.responses = [
      { data: [{ id: "1" }, { id: "2" }], paging: { cursors: { after: "cursor-1" } } },
      { data: [{ id: "3" }], paging: { cursors: { after: "cursor-2" } } },
    ];
    const connector = new MetaConnector({ config: config(), adapter });

    const rows = await connector.content({ from: "2026-09-01", to: "2026-09-20", maxRows: 99 });

    expect(rows.map((row) => row.id)).toEqual(["1", "2", "3"]);
    expect(adapter.calls).toHaveLength(2);
    expect(adapter.calls[1]?.parameters?.after).toBe("cursor-1");
    expect(adapter.calls[1]?.parameters?.limit).toBe(1);
  });

  it("rejects data requests when credentials are absent", async () => {
    const connector = new MetaConnector({
      config: loadConfig({ NODE_ENV: "test", AUTH_MODE: "none" }),
    });

    await expect(connector.accountOverview()).rejects.toThrow(/meta connector is not configured/);
  });
});

describe("Instagram account insights", () => {
  it("splits the metrics the API only serves as a total value", async () => {
    const adapter = new FakeMetaAdapter();
    adapter.responses = [
      { data: [{ name: "reach", period: "day", values: [{ value: 120, end_time: "2026-09-18T07:00:00+0000" }] }] },
      { data: [{ name: "views", period: "day", total_value: { value: 4200 } }] },
    ];
    const connector = new MetaConnector({ config: config(), adapter });

    const insights = await connector.accountInsights({
      from: "2026-09-14",
      to: "2026-09-20",
      metrics: ["reach", "views", "total_interactions"],
    });

    const [timeSeries, totalValue] = adapter.calls;
    expect(timeSeries?.parameters?.metric).toEqual(["reach"]);
    expect(timeSeries?.parameters?.metric_type).toBe("time_series");
    expect(totalValue?.parameters?.metric).toEqual(["views", "total_interactions"]);
    expect(totalValue?.parameters?.metric_type).toBe("total_value");
    expect(insights.map((record) => record.name)).toEqual(["reach", "views"]);
  });

  it("asks only once when every metric is of the same kind", async () => {
    const adapter = new FakeMetaAdapter();
    adapter.responses = [{ data: [{ name: "reach", values: [] }] }];
    const connector = new MetaConnector({ config: config(), adapter });

    await connector.accountInsights({ from: "2026-09-14", to: "2026-09-20", metrics: ["reach"] });

    expect(adapter.calls).toHaveLength(1);
    expect(adapter.calls[0]?.parameters?.metric_type).toBe("time_series");
  });

  it("sends an explicitly requested metric type untouched", async () => {
    const adapter = new FakeMetaAdapter();
    adapter.responses = [{ data: [] }];
    const connector = new MetaConnector({ config: config(), adapter });

    await connector.accountInsights({
      from: "2026-09-14", to: "2026-09-20",
      metrics: ["reach", "views"], metricType: "total_value",
    });

    expect(adapter.calls).toHaveLength(1);
    expect(adapter.calls[0]?.parameters?.metric).toEqual(["reach", "views"]);
    expect(adapter.calls[0]?.parameters?.metric_type).toBe("total_value");
  });
});
