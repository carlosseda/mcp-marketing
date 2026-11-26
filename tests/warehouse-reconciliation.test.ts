import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config/env.js";
import { BookingsConnector } from "../src/connectors/bookings/bookings-connector.js";
import { SearchConsoleConnector } from "../src/connectors/search-console/search-console-connector.js";
import { ConnectorRegistry } from "../src/connectors/registry.js";
import { WarehouseSyncRunner } from "../src/warehouse/sync/runner.js";
import { createWarehouseSources } from "../src/warehouse/sync/sources.js";
import type { SyncRun, SyncRunResult, SyncWindow, WarehouseBatch, WarehouseRow, WarehouseWriter } from "../src/warehouse/sync/types.js";

class MemoryWriter implements WarehouseWriter {
  cursor: string | undefined;
  stored: WarehouseRow[] = [];
  writes: SyncWindow[] = [];
  async lastSuccessfulCursor() { return this.cursor; }
  async earliestStoredDate() { return this.stored.map(row => String(row.booking_date).slice(0, 10)).sort()[0]; }
  async startRun() {}
  async replaceWindow(batch: WarehouseBatch, window: SyncWindow) {
    this.writes.push(window);
    this.stored = this.stored.filter(row => {
      const date = String(row[batch.partitionColumn]).slice(0, 10);
      return date < window.from || date > window.to;
    });
    this.stored.push(...batch.rows);
    return batch.rows.length;
  }
  async finishRun(run: SyncRun, result: Omit<SyncRunResult, "syncId" | "provider" | "window">) {
    if (result.status === "success") this.cursor = run.window.to;
  }
}

function bookingFixture() {
  const config = loadConfig({ NODE_ENV: "test", AUTH_MODE: "none", BOOKINGS_DATABASE_URL: "mysql://localhost/example", BOOKINGS_MAX_ROWS: "2" });
  const state: { rows: Record<string, unknown>[] } = { rows: [] };
  const registry = new ConnectorRegistry();
  registry.register(new BookingsConnector({ config, adapter: { async select(sql, parameters) {
    if (sql.includes("MIN(b.bookingDateTime)")) return [{ earliest_date: state.rows.map(row => String(row.booking_date).slice(0, 10)).sort()[0] ?? null }];
    expect(sql).toContain("b.deletedAt IS NULL");
    return state.rows.filter(row => {
      const date = String(row.booking_date).slice(0, 10);
      return date >= String(parameters[0]) && date <= String(parameters[1]);
    }).sort((a, b) => String(a.booking_date).localeCompare(String(b.booking_date))).slice(0, Number(parameters[2]));
  } } }));
  const writer = new MemoryWriter();
  const runner = new WarehouseSyncRunner({ writer, overlapDays: 2, initialLookbackDays: 7 });
  return { state, writer, runner, source: createWarehouseSources(registry)[0]! };
}

function booking(id: number, date: string, total = 100) {
  return { booking_id: id, booking_date: `${date}T12:00:00Z`, booking_total: total, cancelled: 0 };
}

describe("full booking reconciliation", () => {
  it("reconciles old cancellations, edited amounts and deletions after the cursor advances", async () => {
    const { state, writer, runner, source } = bookingFixture();
    state.rows = [booking(1, "2026-09-01"), booking(2, "2026-09-02"), booking(3, "2026-09-03")];
    expect((await runner.run(source, { to: "2026-09-20" })).status).toBe("success");
    expect(writer.stored).toHaveLength(3);
    state.rows = [{ ...booking(1, "2026-09-01"), cancelled: 1 }, booking(2, "2026-09-02", 250)];
    const result = await runner.run(source, { to: "2026-09-21" });
    expect(result.window.from).toBe("2026-09-01");
    expect(writer.stored).toHaveLength(2);
    expect(writer.stored.find(row => row.booking_id === 1)?.cancelled).toBe(true);
    expect(writer.stored.find(row => row.booking_id === 2)?.booking_total).toBe(250);
    expect(writer.stored.find(row => row.booking_id === 3)).toBeUndefined();
    await runner.run(source, { to: "2026-09-21" });
    expect(writer.stored).toHaveLength(2);
  });

  it("clears the warehouse when every source reservation has been deleted", async () => {
    const { state, writer, runner, source } = bookingFixture();
    state.rows = [booking(1, "2026-01-01")];
    await runner.run(source, { to: "2026-09-20" });
    state.rows = [];
    const result = await runner.run(source, { to: "2026-09-21" });
    expect(result.window.from).toBe("2026-01-01");
    expect(result.status).toBe("success");
    expect(writer.stored).toHaveLength(0);
  });

  it("splits oversized windows into disjoint batches without dropping or duplicating rows", async () => {
    const { state, writer, runner, source } = bookingFixture();
    state.rows = [1, 2, 3, 4, 5].map(id => booking(id, `2026-09-0${id}`));
    const result = await runner.run(source, { from: "2026-09-01", to: "2026-09-05" });
    expect(result).toMatchObject({ status: "success", rowsWritten: 5 });
    expect(writer.stored.map(row => row.booking_id).sort()).toEqual([1, 2, 3, 4, 5]);
    expect(writer.writes.length).toBeGreaterThan(1);
    for (let i = 1; i < writer.writes.length; i++) expect(writer.writes[i]!.from > writer.writes[i - 1]!.to).toBe(true);
  });

  it("does not write any partitions or advance the cursor if even one day exceeds the safe cap", async () => {
    const { state, writer, runner, source } = bookingFixture();
    writer.cursor = "2026-09-10";
    state.rows = [booking(1, "2026-09-01"), ...[2, 3, 4].map(id => booking(id, "2026-09-20"))];
    const result = await runner.run(source, { to: "2026-09-20" });
    expect(result.status).toBe("error");
    expect(writer.writes).toEqual([]);
    expect(writer.cursor).toBe("2026-09-10");
  });

  it("honors an explicit backfill start instead of expanding it", async () => {
    const { state, runner, source } = bookingFixture();
    state.rows = [booking(1, "2026-01-01")];
    const result = await runner.run(source, { from: "2026-09-01", to: "2026-09-20" });
    expect(result.window.from).toBe("2026-09-01");
    expect(result.rowsWritten).toBe(0);
  });
});

describe("Search Console warehouse completeness", () => {
  it.each([0, 1, 2, 3])("handles %i available rows with a two-row cap before any write", async count => {
    const config = loadConfig({ NODE_ENV: "test", AUTH_MODE: "none", SEARCH_CONSOLE_SITE_URL: "sc-domain:example.com", SEARCH_CONSOLE_MAX_ROWS: "2" });
    const registry = new ConnectorRegistry();
    registry.register(new SearchConsoleConnector({ config, adapter: { async query(_site, request) {
      return { rows: Array.from({ length: count }, (_, id) => ({ dimensions: { date: "2026-09-19", query: String(id) }, clicks: 1, impressions: 2, ctr: 0.5, position: 1 })).slice(0, request.rowLimit) };
    } } }));
    const writer = new MemoryWriter();
    const runner = new WarehouseSyncRunner({ writer, overlapDays: 2, initialLookbackDays: 7 });
    const result = await runner.run(createWarehouseSources(registry)[0]!, { from: "2026-09-19", to: "2026-09-19" });
    expect(result.status).toBe(count >= 2 ? "error" : "success");
    if (count >= 2) {
      expect(writer.writes).toEqual([]);
      expect(writer.cursor).toBeUndefined();
    } else expect(result.rowsWritten).toBe(count);
  });
});
