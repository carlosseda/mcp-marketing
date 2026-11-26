import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config/env.js";
import { MetaConnector, type MetaAdapter, type MetaRecord } from "../src/connectors/meta/meta-connector.js";
import { ConnectorRegistry } from "../src/connectors/registry.js";
import { toolHarness } from "./helpers/tool-harness.js";
import { registerMetaTools } from "../src/tools/social/register-meta-tools.js";

const config = loadConfig({ NODE_ENV: "test", AUTH_MODE: "none", META_ACCESS_TOKEN: "private-token", META_FACEBOOK_PAGE_ID: "123", META_MAX_ROWS: "2" });
const range = { from: "2026-11-16", to: "2026-11-22" };
const post = (id: string, date = "2026-11-20T10:00:00+0000") => ({ id, created_time: date, message: "example" });
function fixture(responses: MetaRecord[]) {
  const calls: Parameters<MetaAdapter["get"]>[0][] = [];
  const connector = new MetaConnector({ config, adapter: { async get(options) {
    calls.push(options); return responses.shift() ?? { data: [] };
  } } });
  return { connector, calls };
}
describe("Facebook posts", () => {
  it("paginates only the configured Page with a cursor, deduplicating posts and enforcing inclusive UTC dates", async () => {
    const { connector, calls } = fixture([
      { data: [post("1", "2026-11-16T00:00:00Z")], paging: { next: "https://evil.invalid?access_token=private-token", cursors: { after: "c1" } } },
      { data: [post("1"), post("2", "2026-11-22T23:59:59Z"), post("3", "2026-11-23T00:00:00Z")] },
    ]);
    const result = await connector.facebookPosts(range);
    expect(result.items.map(item => item.id)).toEqual(["1", "2"]);
    expect(result.truncated).toBe(false);
    expect(calls.map(call => call.path)).toEqual(["/123/published_posts", "/123/published_posts"]);
    expect(calls[1]?.parameters?.after).toBe("c1");
    expect(calls[0]?.parameters?.fields).toBe("id,message,created_time,permalink_url");
    expect(calls[0]?.parameters?.until).toBe(String(Date.parse("2026-11-23T00:00:00Z") / 1000));
  });
  it("reports truncation with lookahead instead of assuming a full page is complete", async () => {
    const { connector } = fixture([{ data: [post("1"), post("2"), post("3")] }]);
    expect(await connector.facebookPosts(range)).toMatchObject({ items: [post("1"), post("2")], truncated: true });
  });
  it("rejects broken pagination and malformed payloads instead of returning a false empty result", async () => {
    const first = { data: [post("1")], paging: { next: "next", cursors: { after: "repeat" } } };
    await expect(fixture([first, first]).connector.facebookPosts(range)).rejects.toThrow(/pagination/);
    await expect(fixture([{}]).connector.facebookPosts(range)).rejects.toThrow(/response/);
    await expect(fixture([{ data: [{ id: "1" }] }]).connector.facebookPosts(range)).rejects.toThrow(/timestamp/);
  });
  it("rejects invalid dates, limits and missing Facebook configuration before requesting data", async () => {
    const { connector, calls } = fixture([]);
    await expect(connector.facebookPosts({ ...range, from: "2026-02-30" })).rejects.toThrow(/date/);
    await expect(connector.facebookPosts({ ...range, maxRows: 0 })).rejects.toThrow(/limit/);
    expect(calls).toHaveLength(0);
    const missing = new MetaConnector({ config: loadConfig({ AUTH_MODE: "none" }) });
    await expect(missing.facebookPosts(range)).rejects.toThrow(/META_FACEBOOK_PAGE_ID/);
  });
  it("returns posts without inventing engagement counters or leaking credentials", async () => {
    const { connector } = fixture([{ data: [post("1")] }]);
    const registry = new ConnectorRegistry(); registry.register(connector);
    const result = await toolHarness(registerMetaTools, config, registry)<{ items: MetaRecord[]; date_timezone: string }>("facebook_posts", { ...range, max_rows: 2 });
    expect(result.date_timezone).toBe("UTC");
    expect(result.items[0]).not.toHaveProperty("reactions");
    expect(JSON.stringify(result)).not.toContain("private-token");
  });
});
