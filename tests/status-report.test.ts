import { describe, expect, it } from "vitest";
import { escapeHtml, summarizeProbe, withExpiry, type StatusRow } from "../src/diagnostics/status-report.js";

describe("private status report", () => {
  it("does not report partial responses or inactive advertising accounts as verified", () => {
    expect(summarizeProbe("meta", { structuredContent: { partial: true } }).status).toBe("attention");
    expect(summarizeProbe("meta_ads", { structuredContent: { account: { account_status: 2 } } }).status).toBe("attention");
    expect(summarizeProbe("meta_ads", { structuredContent: { account: { account_status: 1 } } }).status).toBe("verified");
  });
  it("distinguishes an empty GA4 property from broken authorization", () => {
    expect(summarizeProbe("ga4", { structuredContent: { current: { sessions: 0 } } }).status).toBe("attention");
    expect(summarizeProbe("ga4", { isError: true }).status).toBe("failed");
    expect(summarizeProbe("ga4", {}).status).toBe("unverified");
    expect(summarizeProbe("linkedin", { structuredContent: {} }).status).toBe("unverified");
    expect(summarizeProbe("meta", { structuredContent: { accounts: [], insights: [] } }).status).toBe("unverified");
  });
  it("requires an executed zero-byte BigQuery probe instead of configuration alone", () => {
    expect(summarizeProbe("bigquery", { structuredContent: {} }).status).toBe("unverified");
    expect(summarizeProbe("bigquery", { structuredContent: { rows: [{ connection_ok: 1 }], actual_bytes_processed: "0" } }).status).toBe("verified");
    expect(summarizeProbe("bigquery", { isError: true }).status).toBe("failed");
  });
  const row: StatusRow = { provider: "linkedin", label: "LinkedIn", checkedAt: "2026-11-23T10:00:00Z", status: "verified", detail: "Consulta correcta." };
  const now = new Date(row.checkedAt);
  it("warns before expiry and treats the exact expiry instant as expired", () => {
    expect(withExpiry(row, "2026-12-01T10:00:00Z", now).status).toBe("attention");
    expect(withExpiry(row, row.checkedAt, now).status).toBe("failed");
    expect(withExpiry({ ...row, status: "failed" }, "2026-12-01T10:00:00Z", now).status).toBe("failed");
    expect(withExpiry(row, "2027-01-22T10:00:00Z", now).status).toBe("verified");
  });
  it("escapes provider-controlled HTML and discards raw errors", () => {
    expect(escapeHtml('<img src="x" onerror=\'secret\'>&')).toBe("&lt;img src=&quot;x&quot; onerror=&#39;secret&#39;&gt;&amp;");
    const result = summarizeProbe("meta", { isError: true, structuredContent: { error: "secret-access-token" } });
    expect(JSON.stringify(result)).not.toContain("secret-access-token");
  });
});
