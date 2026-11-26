import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config/env.js";
import { BookingsConnector, type BookingsAdapter } from "../src/connectors/bookings/bookings-connector.js";

class FakeBookingsAdapter implements BookingsAdapter {
  calls: Array<{ sql: string; parameters: readonly unknown[]; timeoutMs: number }> = [];
  rows: Record<string, unknown>[] = [];

  async select(sql: string, parameters: readonly (string | number | boolean | Date | null)[], timeoutMs: number) {
    this.calls.push({ sql, parameters, timeoutMs });
    return this.rows;
  }
}

function fixture() {
  const adapter = new FakeBookingsAdapter();
  const config = loadConfig({
    NODE_ENV: "test",
    AUTH_MODE: "none",
    BOOKINGS_DATABASE_URL: "mysql://readonly:secret@localhost/local_database",
    BOOKINGS_MAX_ROWS: "2",
    BOOKINGS_TIMEOUT_MS: "5000",
  });
  return { adapter, connector: new BookingsConnector({ config, adapter }) };
}

describe("BookingsConnector", () => {
  it("reads the active MySQL database for warehouse preflight", async () => {
    const { adapter, connector } = fixture();
    adapter.rows = [{ database_name: "app_database" }];
    await expect(connector.connectedDatabase()).resolves.toBe("app_database");
    expect(adapter.calls[0]).toMatchObject({ sql: "SELECT DATABASE() AS database_name", parameters: [] });
  });

  it("returns commercial totals through a parameterized aggregate", async () => {
    const { adapter, connector } = fixture();
    adapter.rows = [{ bookings: 12, booking_total: "3500.00", average_booking: "291.67", participants: 40 }];
    const result = await connector.overview({ from: "2026-09-01", to: "2026-09-07", channel: "instagram" });
    expect(result).toMatchObject({ bookings: 12, booking_total: 3500, average_booking: 291.67, participants: 40 });
    expect(adapter.calls[0]?.parameters).toEqual(["2026-09-01", "2026-09-07", "instagram"]);
    expect(adapter.calls[0]?.sql).not.toContain("START");
    expect(adapter.calls[0]?.timeoutMs).toBe(5_000);
  });

  it("counts bookings by primary key, because transactionId is null on real rows", async () => {
    const { adapter, connector } = fixture();
    adapter.rows = [{ bookings: 11, booking_total: "1275.00", average_booking: "115.90", participants: 30 }];
    await connector.overview({ from: "2026-05-01", to: "2026-05-31" });
    // COUNT(DISTINCT transactionId) reported zero reservations against the real table.
    expect(adapter.calls[0]?.sql).toContain("COUNT(*)");
    expect(adapter.calls[0]?.sql).not.toContain("COUNT(DISTINCT");
  });

  it("keeps cancelled and soft-deleted reservations out of commercial totals", async () => {
    const { adapter, connector } = fixture();
    adapter.rows = [{ bookings: 3, booking_total: 300, average_booking: 100, participants: 9 }];
    await connector.overview({ from: "2026-09-01", to: "2026-09-07" });
    const sql = adapter.calls[0]?.sql ?? "";
    expect(sql).toContain("b.deletedAt IS NULL");
    expect(sql).toContain("b.cancelled = 0");
  });

  it("does not join a booking_attribution table, which does not exist", async () => {
    const { adapter, connector } = fixture();
    adapter.rows = [];
    await connector.attribution({ from: "2026-09-01", to: "2026-09-07" });
    expect(adapter.calls[0]?.sql).not.toContain("booking_attribution");
    expect(adapter.calls[0]?.sql).toContain("b.utmSource");
  });

  it("limits attribution output and keeps filters parameterized", async () => {
    const { adapter, connector } = fixture();
    adapter.rows = [{ source: "instagram", bookings: 2, booking_total: 570, average_booking: 285 }];
    const result = await connector.attribution({ from: "2026-09-01", to: "2026-09-07", source: "instagram" }, 99);
    expect(result).toHaveLength(1);
    expect(adapter.calls[0]?.parameters).toEqual(["2026-09-01", "2026-09-07", "instagram", 2]);
    // The business channel and the UTM source are different facts and stay apart.
    expect(adapter.calls[0]?.sql).toContain("AS channel");
    expect(adapter.calls[0]?.sql).toContain("AS utm_source");
  });

  it("selects no direct customer contact fields in booking detail", async () => {
    const { adapter, connector } = fixture();
    adapter.rows = [{ transaction_id: "T-1", booking_total: 200 }];
    await expect(connector.detail("T-1")).resolves.toMatchObject({ transaction_id: "T-1" });
    const sql = adapter.calls[0]?.sql ?? "";
    expect(sql).not.toMatch(/\b(email|phone|customer_name|address)\b/i);
    // Matched against transaction id, reference and uuid alike.
    expect(adapter.calls[0]?.parameters).toEqual(["T-1", "T-1", "T-1"]);
  });

  it("returns GCLID attribution without customer identity for Ads reconciliation", async () => {
    const { adapter, connector } = fixture();
    adapter.rows = [{ booking_date: "2026-09-07", campaign: "Search DE", gclid: "click-1", bookings: 2, booking_total: 600 }];

    const result = await connector.adsAttribution("2026-09-01", "2026-09-07", 99);

    expect(result[0]).toEqual({ booking_date: "2026-09-07", campaign: "Search DE", gclid: "click-1", bookings: 2, booking_total: 600 });
    expect(adapter.calls[0]?.parameters).toEqual(["2026-09-01", "2026-09-07", 2]);
    expect(adapter.calls[0]?.sql).not.toMatch(/\b(email|phone|customer_name|address)\b/i);
  });

  it("fails closed when a warehouse window exceeds the safe row cap", async () => {
    const { adapter, connector } = fixture();
    adapter.rows = [
      { transaction_id: "T-1" },
      { transaction_id: "T-2" },
      { transaction_id: "T-3" },
    ];

    const result = await connector.warehouseRows("2026-09-01", "2026-09-07");

    expect(result.truncated).toBe(true);
    expect(result.rows).toHaveLength(2);
    expect(adapter.calls[0]?.parameters).toEqual(["2026-09-01", "2026-09-07", 3]);
  });

  it("rejects access when the booking source is not configured", async () => {
    const config = loadConfig({ NODE_ENV: "test", AUTH_MODE: "none" });
    const connector = new BookingsConnector({ config });
    await expect(connector.detail("T-1")).rejects.toThrow(/bookings connector is not configured/);
  });
});
