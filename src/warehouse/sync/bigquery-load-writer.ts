import { BigQuery } from "@google-cloud/bigquery";
import { mkdtemp, writeFile, unlink, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { GoogleBigQueryWarehouseWriter } from "./bigquery-writer.js";
import type { WarehouseBatch, WarehouseRow, SyncRun, SyncRunResult } from "./types.js";

export interface WarehouseLoadAdapter {
  load(table: string, rows: readonly WarehouseRow[], disposition: "WRITE_APPEND" | "WRITE_TRUNCATE"): Promise<void>;
  deletePartition(table: string): Promise<void>;
}

class GoogleWarehouseLoadAdapter implements WarehouseLoadAdapter {
  readonly #client: BigQuery;
  readonly #dataset: string;
  readonly #location: string;
  constructor(options: { projectId: string; datasetId: string; location: string; keyFilename?: string }) {
    this.#client = new BigQuery({ projectId: options.projectId, ...(options.keyFilename ? { keyFilename: options.keyFilename } : {}) });
    this.#dataset = options.datasetId;
    this.#location = options.location;
  }
  async load(table: string, rows: readonly WarehouseRow[], disposition: "WRITE_APPEND" | "WRITE_TRUNCATE"): Promise<void> {
    const directory = await mkdtemp(join(tmpdir(), "marketing-bigquery-load-"));
    const file = join(directory, "rows.ndjson");
    try {
      await writeFile(file, rows.map(row => JSON.stringify(row)).join("\n") + "\n", { mode: 0o600 });
      const [job] = await this.#client.dataset(this.#dataset).table(table).load(file, {
        sourceFormat: "NEWLINE_DELIMITED_JSON", writeDisposition: disposition,
        createDisposition: "CREATE_NEVER", location: this.#location,
        maxBadRecords: 0, ignoreUnknownValues: false,
      });
      if (job.status?.errorResult) throw new Error(job.status.errorResult.message ?? "BigQuery batch load failed");
    } finally {
      await unlink(file).catch(() => undefined);
      await rmdir(directory).catch(() => undefined);
    }
  }
  async deletePartition(table: string): Promise<void> {
    if (!/^[A-Za-z_][A-Za-z0-9_]*\$[0-9]{8}$/.test(table)) throw new Error("Expected a single daily partition, never a whole table");
    await this.#client.dataset(this.#dataset).table(table).delete({ ignoreNotFound: true });
  }
}

function identifier(value: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]{0,1023}$/.test(value)) throw new Error("Invalid warehouse identifier");
  return value;
}
function redact(value: string): string {
  return value.replace(/Bearer\s+[A-Za-z0-9._~-]+/gi, "Bearer [REDACTED]")
    .replace(/((?:access|refresh|developer)[_-]?token["'=:\s]+)[^\s,"']+/gi, "$1[REDACTED]").slice(0, 500);
}

/** Sandbox-compatible batch loads. SELECT cursor reads are inherited; no DML is executed. */
export class GoogleBigQueryLoadWarehouseWriter extends GoogleBigQueryWarehouseWriter {
  readonly #load: WarehouseLoadAdapter;
  constructor(options: ConstructorParameters<typeof GoogleBigQueryWarehouseWriter>[0] & { loadAdapter?: WarehouseLoadAdapter }) {
    super(options);
    identifier(options.datasetId);
    this.#load = options.loadAdapter ?? new GoogleWarehouseLoadAdapter(options);
  }
  override async startRun(run: SyncRun): Promise<void> {
    await this.#log(run, { status: "running", rowsRead: 0, rowsWritten: 0 });
  }
  override async finishRun(run: SyncRun, result: Omit<SyncRunResult, "syncId" | "provider" | "window">): Promise<void> {
    // Append the terminal event. Existing cursor reads filter status=success and
    // finished_at, so a failed/partial run never advances the successful cursor.
    await this.#log(run, result);
  }
  async #log(run: SyncRun, result: { status: string; rowsRead: number; rowsWritten: number; error?: string }): Promise<void> {
    await this.#load.load("sync_log", [{
      sync_id: run.syncId, provider: run.provider, account_id: run.accountId ?? null,
      started_at: run.startedAt, finished_at: result.status === "running" ? null : new Date().toISOString(),
      status: result.status, rows_read: result.rowsRead, rows_written: result.rowsWritten,
      cursor_start: run.window.from, cursor_end: run.window.to,
      error_code: result.error ? "SyncError" : null, error_message_redacted: result.error ? redact(result.error) : null,
    }], "WRITE_APPEND");
  }
  override async replaceWindow(batch: WarehouseBatch, window: { from: string; to: string }): Promise<number> {
    const table = identifier(batch.table);
    identifier(batch.partitionColumn);
    if (!z.iso.date().safeParse(window.from).success || !z.iso.date().safeParse(window.to).success || window.from > window.to) throw new Error("Invalid batch window");
    const first = Date.parse(window.from + "T00:00:00Z"), last = Date.parse(window.to + "T00:00:00Z");
    if ((last - first) / 86400000 > 365) throw new Error("Batch window exceeds 366 days");
    const grouped = new Map<string, WarehouseRow[]>();
    // Validate the entire batch before replacing any partition.
    for (const row of batch.rows) {
      for (const column of batch.columns) {
        if (!(column.name in row)) throw new Error(`Warehouse row is missing ${column.name}`);
      }
      const value = row[batch.partitionColumn];
      if (typeof value !== "string") throw new Error("Missing partition date");
      const date = value.slice(0, 10);
      if (!z.iso.date().safeParse(date).success || date < window.from || date > window.to) throw new Error("Row falls outside the replacement window");
      grouped.set(date, [...(grouped.get(date) ?? []), row]);
    }
    for (let timestamp = first; timestamp <= last; timestamp += 86400000) {
      const date = new Date(timestamp).toISOString().slice(0, 10);
      const partition = `${table}$${date.replaceAll("-", "")}`;
      const rows = grouped.get(date) ?? [];
      if (rows.length) await this.#load.load(partition, rows, "WRITE_TRUNCATE");
      else await this.#load.deletePartition(partition);
    }
    return batch.rows.length;
  }
}
