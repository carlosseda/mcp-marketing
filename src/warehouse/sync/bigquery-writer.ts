import { BigQuery, type Query } from "@google-cloud/bigquery";
import type { WarehouseBatch, WarehouseWriter, SyncRun, SyncRunResult } from "./types.js";

function identifier(value: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]{0,1023}$/.test(value)) throw new Error(`Invalid warehouse identifier: ${value}`);
  return value;
}

/**
 * A query parameter declared as DATE or TIMESTAMP must carry a BigQuery date or
 * timestamp value, not a string. The client silently sends NULL for a string
 * once the type is declared, which BigQuery then rejects on a required column
 * ("Required field started_at cannot be null") or, worse, accepts: a DELETE
 * bounded by NULL dates removes nothing and the partition is appended to
 * instead of replaced. Coercion happens here so every writer query, including
 * the struct fields inside an ARRAY<STRUCT> of rows, is converted in one place.
 */
export function coerceParameterValue(value: unknown, type: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (typeof type === "string") {
    if (typeof value !== "string") return value;
    if (type === "TIMESTAMP") return BigQuery.timestamp(value);
    if (type === "DATE") return BigQuery.date(value);
    if (type === "DATETIME") return BigQuery.datetime(value);
    if (type === "TIME") return BigQuery.time(value);
    return value;
  }
  if (Array.isArray(type)) {
    if (!Array.isArray(value)) return value;
    const [elementType] = type;
    return value.map((item) => coerceParameterValue(item, elementType));
  }
  if (type && typeof type === "object" && typeof value === "object") {
    const fieldTypes = type as Record<string, unknown>;
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([field, fieldValue]) => [
        field,
        coerceParameterValue(fieldValue, fieldTypes[field]),
      ]),
    );
  }
  return value;
}

function coerceParameters(
  params: Record<string, unknown>,
  types: Query["types"],
): Record<string, unknown> {
  if (!types || Array.isArray(types) || typeof types !== "object") return params;
  const fieldTypes = types as Record<string, unknown>;
  return Object.fromEntries(
    Object.entries(params).map(([name, value]) => [name, coerceParameterValue(value, fieldTypes[name])]),
  );
}

function redact(message: string): string {
  return message
    .replace(/Bearer\s+[A-Za-z0-9._~-]+/gi, "Bearer [REDACTED]")
    .replace(/((?:access|refresh|developer)[_-]?token["'=:\s]+)[^\s,"']+/gi, "$1[REDACTED]")
    .slice(0, 500);
}

export class GoogleBigQueryWarehouseWriter implements WarehouseWriter {
  readonly #client: BigQuery;
  readonly #projectId: string;
  readonly #datasetId: string;
  readonly #location: string;
  readonly #maximumBytesBilled: number;
  readonly #timeoutMs: number;

  constructor(options: {
    projectId: string;
    datasetId: string;
    location: string;
    maximumBytesBilled: number;
    timeoutMs: number;
    keyFilename?: string;
  }) {
    this.#projectId = options.projectId;
    this.#datasetId = identifier(options.datasetId);
    this.#location = options.location;
    this.#maximumBytesBilled = options.maximumBytesBilled;
    this.#timeoutMs = options.timeoutMs;
    this.#client = new BigQuery({
      projectId: options.projectId,
      ...(options.keyFilename ? { keyFilename: options.keyFilename } : {}),
    });
  }

  #table(table: string): string {
    return `\`${this.#projectId}.${this.#datasetId}.${identifier(table)}\``;
  }

  async #query(query: string, params: Record<string, unknown>, types?: Query["types"]): Promise<Record<string, unknown>[]> {
    const [job] = await this.#client.createQueryJob({
      query,
      params: coerceParameters(params, types),
      ...(types ? { types } : {}),
      location: this.#location,
      useLegacySql: false,
      maximumBytesBilled: String(this.#maximumBytesBilled),
      jobTimeoutMs: this.#timeoutMs,
      labels: { application: "mcp_marketing_sync", access: "warehouse_writer" },
    });
    const [rows] = await job.getQueryResults();
    return rows as Record<string, unknown>[];
  }

  async lastSuccessfulCursor(provider: string): Promise<string | undefined> {
    const rows = await this.#query(
      `SELECT cursor_end FROM ${this.#table("sync_log")}
        WHERE provider = @provider AND status = 'success' AND cursor_end IS NOT NULL
        ORDER BY finished_at DESC LIMIT 1`,
      { provider },
      { provider: "STRING" },
    );
    return typeof rows[0]?.cursor_end === "string" ? rows[0].cursor_end : undefined;
  }

  async earliestStoredDate(table: string, partitionColumn: string): Promise<string | undefined> {
    const rows = await this.#query(
      `SELECT CAST(MIN(DATE(\`${identifier(partitionColumn)}\`)) AS STRING) AS earliest_date FROM ${this.#table(table)}`,
      {},
    );
    return typeof rows[0]?.earliest_date === "string" ? rows[0].earliest_date : undefined;
  }

  async startRun(run: SyncRun): Promise<void> {
    await this.#query(
      `INSERT INTO ${this.#table("sync_log")}
       (sync_id, provider, account_id, started_at, status, rows_read, rows_written, cursor_start, cursor_end)
       VALUES (@sync_id, @provider, @account_id, @started_at, 'running', 0, 0, @cursor_start, @cursor_end)`,
      {
        sync_id: run.syncId,
        provider: run.provider,
        account_id: run.accountId ?? null,
        started_at: run.startedAt,
        cursor_start: run.window.from,
        cursor_end: run.window.to,
      },
      { sync_id: "STRING", provider: "STRING", account_id: "STRING", started_at: "TIMESTAMP", cursor_start: "STRING", cursor_end: "STRING" },
    );
  }

  async replaceWindow(batch: WarehouseBatch, window: { from: string; to: string }): Promise<number> {
    const table = this.#table(batch.table);
    const partitionColumn = identifier(batch.partitionColumn);
    const columns = batch.columns.map((column) => identifier(column.name));
    for (const row of batch.rows) {
      for (const column of columns) {
        if (!(column in row)) throw new Error(`Warehouse row for ${batch.table} is missing ${column}`);
      }
    }
    if (!batch.rows.length) {
      await this.#query(
        `DELETE FROM ${table} WHERE DATE(\`${partitionColumn}\`) BETWEEN @from AND @to`,
        { from: window.from, to: window.to },
        { from: "DATE", to: "DATE" },
      );
      return 0;
    }
    const structTypes = Object.fromEntries(batch.columns.map((column) => [column.name, column.type]));
    const selectColumns = columns.map((column) => `row.\`${column}\``).join(", ");
    await this.#query(
      `BEGIN TRANSACTION;
       DELETE FROM ${table} WHERE DATE(\`${partitionColumn}\`) BETWEEN @from AND @to;
       INSERT INTO ${table} (${columns.map((column) => `\`${column}\``).join(", ")})
       SELECT ${selectColumns} FROM UNNEST(@rows) AS row;
       COMMIT TRANSACTION;`,
      { from: window.from, to: window.to, rows: [...batch.rows] },
      { from: "DATE", to: "DATE", rows: [structTypes] },
    );
    return batch.rows.length;
  }

  async finishRun(run: SyncRun, result: Omit<SyncRunResult, "syncId" | "provider" | "window">): Promise<void> {
    await this.#query(
      `UPDATE ${this.#table("sync_log")}
          SET finished_at = CURRENT_TIMESTAMP(), status = @status,
              rows_read = @rows_read, rows_written = @rows_written,
              error_code = @error_code, error_message_redacted = @error_message
        WHERE sync_id = @sync_id`,
      {
        sync_id: run.syncId,
        status: result.status,
        rows_read: result.rowsRead,
        rows_written: result.rowsWritten,
        error_code: result.error ? "SyncError" : null,
        error_message: result.error ? redact(result.error) : null,
      },
      { sync_id: "STRING", status: "STRING", rows_read: "INT64", rows_written: "INT64", error_code: "STRING", error_message: "STRING" },
    );
  }
}
