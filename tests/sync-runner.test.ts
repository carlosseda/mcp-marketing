import { describe, expect, it } from "vitest";
import { WarehouseSyncRunner } from "../src/warehouse/sync/runner.js";
import type {
  SyncRun,
  SyncRunResult,
  WarehouseBatch,
  WarehouseSyncSource,
  WarehouseWriter,
} from "../src/warehouse/sync/types.js";

class MemoryWriter implements WarehouseWriter {
  async earliestStoredDate() { return undefined; }
  cursor: string | undefined;
  runs: SyncRun[] = [];
  finished: Array<{ run: SyncRun; result: Omit<SyncRunResult, "syncId" | "provider" | "window"> }> = [];
  batches: WarehouseBatch[] = [];

  async lastSuccessfulCursor() { return this.cursor; }
  async startRun(run: SyncRun) { this.runs.push(run); }
  async replaceWindow(batch: WarehouseBatch) { this.batches.push(batch); return batch.rows.length; }
  async finishRun(run: SyncRun, result: Omit<SyncRunResult, "syncId" | "provider" | "window">) {
    this.finished.push({ run, result });
  }
}

function source(fetch: WarehouseSyncSource["fetch"]): WarehouseSyncSource {
  return { provider: "test_provider", accountId: "account-1", fetch };
}

describe("WarehouseSyncRunner", () => {
  it("rejects impossible calendar dates before fetching a source", async () => {
    const runner = new WarehouseSyncRunner({ writer: new MemoryWriter(), overlapDays: 2, initialLookbackDays: 7 });
    await expect(runner.windowFor("bookings", { from: "2026-02-30", to: "2026-03-01" })).rejects.toThrow(/YYYY-MM-DD/);
  });
  it("reprocesses an overlap window and writes every batch", async () => {
    const writer = new MemoryWriter();
    writer.cursor = "2026-09-18";
    const runner = new WarehouseSyncRunner({ writer, overlapDays: 2, initialLookbackDays: 7 });
    const batch: WarehouseBatch = {
      table: "daily", partitionColumn: "date",
      columns: [{ name: "date", type: "DATE" }, { name: "value", type: "INT64" }],
      rows: [{ date: "2026-09-17", value: 2 }],
    };

    const result = await runner.run(source(async () => [batch]), { to: "2026-09-19" });

    expect(result).toMatchObject({ status: "success", rowsRead: 1, rowsWritten: 1, window: { from: "2026-09-16", to: "2026-09-19" } });
    expect(writer.batches).toEqual([batch]);
    expect(writer.finished[0]?.result.status).toBe("success");
  });

  it("uses the configured initial lookback when no cursor exists", async () => {
    const writer = new MemoryWriter();
    const runner = new WarehouseSyncRunner({ writer, overlapDays: 2, initialLookbackDays: 7 });

    await expect(runner.windowFor("new_provider", { to: "2026-09-20" }))
      .resolves.toEqual({ from: "2026-09-14", to: "2026-09-20" });
  });

  it("records source failures without replacing warehouse partitions", async () => {
    const writer = new MemoryWriter();
    const runner = new WarehouseSyncRunner({ writer, overlapDays: 1, initialLookbackDays: 2 });

    const result = await runner.run(source(async () => { throw new Error("provider unavailable"); }), {
      from: "2026-09-18", to: "2026-09-19",
    });

    expect(result).toMatchObject({ status: "error", error: "provider unavailable", rowsWritten: 0 });
    expect(writer.batches).toHaveLength(0);
    expect(writer.finished[0]?.result.status).toBe("error");
  });
});
