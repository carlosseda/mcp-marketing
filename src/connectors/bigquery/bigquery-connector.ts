import { BigQuery, type JobMetadata, type Query, type RowMetadata } from "@google-cloud/bigquery";
import type { AppConfig } from "../../config/env.js";
import { validateReadOnlySql } from "../../warehouse/queries/readonly-sql.js";
import { ConnectorNotConfiguredError, ConnectorPolicyError } from "../errors.js";
import type { Connector, ConnectorDescriptor } from "../types.js";

export type BigQueryTableReference = {
  projectId: string;
  datasetId: string;
  tableId: string;
};

export type BigQueryParameters = Record<string, string | number | boolean | readonly (string | number | boolean)[]>;

export type BigQueryRequest = {
  query: string;
  parameters?: BigQueryParameters;
  maxRows?: number;
};

export type BigQueryResult = {
  rows: ReadonlyArray<Record<string, unknown>>;
  rowCount: number;
  truncated: boolean;
  estimatedBytesProcessed: string;
  actualBytesProcessed?: string;
  jobId?: string;
};

export type BigQueryExecutionOptions = {
  query: string;
  parameters?: BigQueryParameters;
  projectId: string;
  datasetId: string;
  location: string;
  maximumBytesBilled: number;
  timeoutMs: number;
  maxRows: number;
};

export interface BigQueryAdapter {
  dryRun(options: BigQueryExecutionOptions): Promise<{
    estimatedBytesProcessed: string;
    referencedTables: readonly BigQueryTableReference[];
  }>;
  run(options: BigQueryExecutionOptions): Promise<{
    rows: readonly Record<string, unknown>[];
    hasMore?: boolean;
    actualBytesProcessed?: string;
    jobId?: string;
  }>;
}

function queryStatistics(metadata: JobMetadata | undefined) {
  return metadata?.statistics?.query;
}

function tableReferences(metadata: JobMetadata | undefined): BigQueryTableReference[] {
  return (queryStatistics(metadata)?.referencedTables ?? []).flatMap((reference) => {
    const { projectId, datasetId, tableId } = reference;
    return projectId && datasetId && tableId ? [{ projectId, datasetId, tableId }] : [];
  });
}

/**
 * NUMERIC and BIGNUMERIC arrive as big.js instances, which carry no `value`
 * field and would otherwise be serialized structurally: a booking total left
 * the server as `{"s":1,"e":1,"c":[5],"constructor":"function Big(n) …"}`
 * instead of 1275.
 */
function isDecimal(value: object): value is { toString(): string } {
  const candidate = value as { s?: unknown; e?: unknown; c?: unknown };
  return typeof candidate.s === "number" && typeof candidate.e === "number" && Array.isArray(candidate.c);
}

export function jsonSafe(value: unknown): unknown {
  if (value === null || value === undefined || typeof value === "string" || typeof value === "boolean") {
    return value ?? null;
  }
  if (typeof value === "number") return Number.isFinite(value) ? value : String(value);
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (Buffer.isBuffer(value)) return value.toString("base64");
  if (Array.isArray(value)) return value.map(jsonSafe);
  if (typeof value === "object") {
    const candidate = value as { value?: unknown; constructor?: { name?: string } };
    if (candidate.constructor?.name?.startsWith("BigQuery") && candidate.value !== undefined) {
      return jsonSafe(candidate.value);
    }
    if (isDecimal(value)) {
      // A number when the decimal survives the round trip, and the exact
      // decimal string when it does not. NUMERIC holds 38 digits; a double
      // does not, and quietly rounding a figure is worse than returning text.
      const text = value.toString();
      const asNumber = Number(text);
      return Number.isFinite(asNumber) && String(asNumber) === text ? asNumber : text;
    }
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, entry]) => [key, jsonSafe(entry)]),
    );
  }
  return String(value);
}

function safeRows(rows: readonly RowMetadata[]): Record<string, unknown>[] {
  return rows.map((row) => jsonSafe(row) as Record<string, unknown>);
}

export class GoogleBigQueryAdapter implements BigQueryAdapter {
  readonly #client: BigQuery;

  constructor(options: { projectId: string; keyFilename?: string }) {
    this.#client = new BigQuery({
      projectId: options.projectId,
      ...(options.keyFilename ? { keyFilename: options.keyFilename } : {}),
    });
  }

  #queryOptions(options: BigQueryExecutionOptions): Query {
    return {
      query: options.query,
      ...(options.parameters ? { params: options.parameters } : {}),
      defaultDataset: {
        projectId: options.projectId,
        datasetId: options.datasetId,
      },
      location: options.location,
      useLegacySql: false,
      useQueryCache: true,
      maximumBytesBilled: String(options.maximumBytesBilled),
      labels: {
        application: "mcp_marketing",
        access: "read_only",
      },
    };
  }

  async dryRun(options: BigQueryExecutionOptions) {
    const [job] = await this.#client.createQueryJob({
      ...this.#queryOptions(options),
      dryRun: true,
    });
    return {
      estimatedBytesProcessed: queryStatistics(job.metadata)?.totalBytesProcessed ?? "0",
      referencedTables: tableReferences(job.metadata),
    };
  }

  async run(options: BigQueryExecutionOptions) {
    const [job] = await this.#client.createQueryJob({
      ...this.#queryOptions(options),
      jobTimeoutMs: options.timeoutMs,
    });
    const [rows, nextQuery] = await job.getQueryResults({
      autoPaginate: false,
      maxResults: options.maxRows + 1,
    });
    const [metadata] = await job.getMetadata();
    const actualBytesProcessed = queryStatistics(metadata)?.totalBytesProcessed;
    return {
      rows: safeRows(rows),
      hasMore: Boolean(nextQuery),
      ...(actualBytesProcessed ? { actualBytesProcessed } : {}),
      ...(job.id ? { jobId: job.id } : {}),
    };
  }
}

export class BigQueryConnector implements Connector {
  readonly descriptor: ConnectorDescriptor;
  readonly #adapter: BigQueryAdapter | undefined;
  readonly #projectId: string | undefined;
  readonly #datasetId: string;
  readonly #location: string;
  readonly #allowedDatasets: ReadonlySet<string>;
  readonly #maximumBytesBilled: number;
  readonly #timeoutMs: number;
  readonly #maximumRows: number;

  constructor(options: {
    config: AppConfig;
    adapter?: BigQueryAdapter;
  }) {
    const { config } = options;
    this.#projectId = config.GOOGLE_CLOUD_PROJECT;
    this.#datasetId = config.BIGQUERY_DATASET;
    this.#location = config.BIGQUERY_LOCATION;
    this.#allowedDatasets = new Set(config.BIGQUERY_ALLOWED_DATASETS ?? [config.BIGQUERY_DATASET]);
    this.#maximumBytesBilled = config.BIGQUERY_MAX_BYTES_BILLED;
    this.#timeoutMs = config.BIGQUERY_TIMEOUT_MS;
    this.#maximumRows = config.BIGQUERY_MAX_ROWS;
    this.#adapter = options.adapter;
    this.descriptor = {
      provider: "bigquery",
      status: this.#projectId && this.#adapter ? "configured" : "not_configured",
      permissions: ["read", "query_jobs"],
      ...(this.#projectId ? { accountId: this.#projectId } : {}),
    };
  }

  async healthCheck(): Promise<{ ok: boolean; message?: string }> {
    return this.descriptor.status === "configured"
      ? { ok: true }
      : { ok: false, message: "GOOGLE_CLOUD_PROJECT or application credentials not configured" };
  }

  async queryReadOnly(request: BigQueryRequest): Promise<BigQueryResult> {
    if (!this.#adapter || !this.#projectId) throw new ConnectorNotConfiguredError("bigquery");

    const validation = validateReadOnlySql(request.query);
    if (!validation.valid) throw new ConnectorPolicyError(validation.reason);

    const maxRows = Math.min(request.maxRows ?? this.#maximumRows, this.#maximumRows);
    const execution: BigQueryExecutionOptions = {
      query: validation.normalized,
      ...(request.parameters ? { parameters: request.parameters } : {}),
      projectId: this.#projectId,
      datasetId: this.#datasetId,
      location: this.#location,
      maximumBytesBilled: this.#maximumBytesBilled,
      timeoutMs: this.#timeoutMs,
      maxRows,
    };

    const plan = await this.#adapter.dryRun(execution);
    const estimatedBytes = BigInt(plan.estimatedBytesProcessed || "0");
    if (estimatedBytes > BigInt(this.#maximumBytesBilled)) {
      throw new ConnectorPolicyError(
        `Query estimate ${estimatedBytes} exceeds maximumBytesBilled ${this.#maximumBytesBilled}`,
      );
    }

    for (const table of plan.referencedTables) {
      if (table.projectId !== this.#projectId || !this.#allowedDatasets.has(table.datasetId)) {
        throw new ConnectorPolicyError(
          `Query references disallowed table ${table.projectId}.${table.datasetId}.${table.tableId}`,
        );
      }
    }

    const result = await this.#adapter.run(execution);
    const truncated = result.hasMore === true || result.rows.length > maxRows;
    const rows = result.rows.slice(0, maxRows);
    return {
      rows,
      rowCount: rows.length,
      truncated,
      estimatedBytesProcessed: plan.estimatedBytesProcessed,
      ...(result.actualBytesProcessed ? { actualBytesProcessed: result.actualBytesProcessed } : {}),
      ...(result.jobId ? { jobId: result.jobId } : {}),
    };
  }
}
