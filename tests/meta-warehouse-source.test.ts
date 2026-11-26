import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config/env.js";
import { MetaConnector, type MetaAdapter } from "../src/connectors/meta/meta-connector.js";
import { ConnectorRegistry } from "../src/connectors/registry.js";
import { createWarehouseSources } from "../src/warehouse/sync/sources.js";

function source(timestamp: unknown) {
  const config = loadConfig({ NODE_ENV: "test", AUTH_MODE: "none", META_ACCESS_TOKEN: "test-token", META_INSTAGRAM_ACCOUNT_ID: "123" });
  const adapter: MetaAdapter = { async get({ path }) {
    return path.endsWith("/media") ? { data: [{ id: "456", timestamp, like_count: 1, comments_count: 2 }] } : { data: [] };
  } };
  const registry = new ConnectorRegistry();
  registry.register(new MetaConnector({ config, adapter }));
  return createWarehouseSources(registry).find(item => item.provider === "meta")!;
}

describe("Instagram historical publication dates", () => {
  it("normalizes the real +0000 offset to a BigQuery-compatible UTC timestamp", async () => {
    const batches = await source("2026-11-03T12:43:17+0000").fetch({ from: "2026-11-03", to: "2026-11-03" });
    expect(batches.find(batch => batch.table === "meta_content_daily")!.rows[0]).toMatchObject({
      date: "2026-11-03", published_at: "2026-11-03T12:43:17.000Z", engagement: 3,
    });
  });
  it("uses the normalized UTC date for the partition when the offset crosses midnight", async () => {
    const batches = await source("2026-11-04T00:30:00+0200").fetch({ from: "2026-11-03", to: "2026-11-03" });
    expect(batches.find(batch => batch.table === "meta_content_daily")!.rows[0]).toMatchObject({
      date: "2026-11-03", published_at: "2026-11-03T22:30:00.000Z",
    });
  });
  it.each([undefined, "invalid", "2026-11-03"])("rejects invalid or ambiguous timestamps before any batch is written: %s", async timestamp => {
    await expect(source(timestamp).fetch({ from: "2026-11-03", to: "2026-11-03" })).rejects.toThrow("Invalid Instagram");
  });
});
