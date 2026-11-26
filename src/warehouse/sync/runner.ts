import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { SyncRunResult, SyncWindow, WarehouseSyncSource, WarehouseWriter } from "./types.js";

const runningProviders = new Set<string>();

function isoDate(value: Date): string {
  return value.toISOString().slice(0, 10);
}

function moveDays(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return isoDate(value);
}

function validateWindow(window: SyncWindow): void {
  if (!z.iso.date().safeParse(window.from).success || !z.iso.date().safeParse(window.to).success) {
    throw new Error("Sync cursors must use YYYY-MM-DD dates");
  }
  if (window.from > window.to) throw new Error("Sync start must be on or before end");
}

export class WarehouseSyncRunner {
  readonly #writer: WarehouseWriter;
  readonly #overlapDays: number;
  readonly #initialLookbackDays: number;

  constructor(options: { writer: WarehouseWriter; overlapDays: number; initialLookbackDays: number }) {
    this.#writer = options.writer;
    this.#overlapDays = options.overlapDays;
    this.#initialLookbackDays = options.initialLookbackDays;
  }

  async windowFor(provider: string, explicit?: Partial<SyncWindow>): Promise<SyncWindow> {
    const yesterday = new Date();
    yesterday.setUTCDate(yesterday.getUTCDate() - 1);
    const to = explicit?.to ?? isoDate(yesterday);
    const cursor = await this.#writer.lastSuccessfulCursor(provider);
    const from = explicit?.from ?? (cursor
      ? moveDays(cursor, -this.#overlapDays)
      : moveDays(to, -(this.#initialLookbackDays - 1)));
    const window = { from, to };
    validateWindow(window);
    return window;
  }

  async run(source: WarehouseSyncSource, explicit?: Partial<SyncWindow>): Promise<SyncRunResult> {
    const window = await this.windowFor(source.provider, explicit);
    if (source.reconciliation && !explicit?.from) {
      const history = source.reconciliation;
      const starts = await Promise.all([
        history.earliestSourceDate(),
        this.#writer.earliestStoredDate(history.table, history.partitionColumn),
      ]);
      for (const start of starts) {
        if (start && start < window.from) window.from = start;
      }
      validateWindow(window);
    }
    if (runningProviders.has(source.provider)) {
      return { syncId: "", provider: source.provider, window, status: "skipped", rowsRead: 0, rowsWritten: 0, error: "Provider sync already running in this process" };
    }
    runningProviders.add(source.provider);
    const run = {
      syncId: randomUUID(),
      provider: source.provider,
      ...(source.accountId ? { accountId: source.accountId } : {}),
      startedAt: new Date().toISOString(),
      window,
    };
    let rowsRead = 0;
    let rowsWritten = 0;
    try {
      await this.#writer.startRun(run);
      const batches = await source.fetch(window);
      rowsRead = batches.reduce((total, batch) => total + batch.rows.length, 0);
      for (const batch of batches) rowsWritten += await this.#writer.replaceWindow(batch, batch.window ?? window);
      const result = { status: "success" as const, rowsRead, rowsWritten };
      await this.#writer.finishRun(run, result);
      return { syncId: run.syncId, provider: source.provider, window, ...result };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown sync error";
      const result = { status: "error" as const, rowsRead, rowsWritten, error: message };
      await this.#writer.finishRun(run, result).catch(() => undefined);
      return { syncId: run.syncId, provider: source.provider, window, ...result };
    } finally {
      runningProviders.delete(source.provider);
    }
  }
}
