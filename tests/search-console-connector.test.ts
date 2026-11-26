import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config/env.js";
import {
  SearchConsoleConnector,
  type SearchConsoleAdapter,
  type SearchConsoleReport,
  type SearchConsoleRequest,
} from "../src/connectors/search-console/search-console-connector.js";

class FakeSearchConsoleAdapter implements SearchConsoleAdapter {
  calls: Array<{ siteUrl: string; request: SearchConsoleRequest; timeoutMs: number }> = [];
  response: SearchConsoleReport = { rows: [] };

  async query(siteUrl: string, request: SearchConsoleRequest, timeoutMs: number) {
    this.calls.push({ siteUrl, request, timeoutMs });
    return this.response;
  }
}

describe("SearchConsoleConnector", () => {
  it("uses the configured property and caps rows", async () => {
    const adapter = new FakeSearchConsoleAdapter();
    const config = loadConfig({
      NODE_ENV: "test",
      AUTH_MODE: "none",
      SEARCH_CONSOLE_SITE_URL: "sc-domain:example.com",
      SEARCH_CONSOLE_MAX_ROWS: "50",
      SEARCH_CONSOLE_TIMEOUT_MS: "5000",
    });
    const connector = new SearchConsoleConnector({ config, adapter });
    await connector.report({
      startDate: "2026-09-01",
      endDate: "2026-09-07",
      dimensions: ["query"],
      rowLimit: 500,
    });
    expect(adapter.calls[0]?.siteUrl).toBe("sc-domain:example.com");
    expect(adapter.calls[0]?.request.rowLimit).toBe(50);
    expect(adapter.calls[0]?.timeoutMs).toBe(5_000);
  });

  it("rejects requests when no property is configured", async () => {
    const config = loadConfig({ NODE_ENV: "test", AUTH_MODE: "none" });
    const connector = new SearchConsoleConnector({ config });
    await expect(connector.report({ startDate: "2026-09-01", endDate: "2026-09-07", dimensions: ["query"] }))
      .rejects.toThrow(/search_console connector is not configured/);
  });
});

