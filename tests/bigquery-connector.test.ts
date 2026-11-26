import Big from "big.js";
import { BigQuery } from "@google-cloud/bigquery";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config/env.js";
import {
  BigQueryConnector,
  jsonSafe,
  type BigQueryAdapter,
  type BigQueryExecutionOptions,
  type BigQueryTableReference,
} from "../src/connectors/bigquery/bigquery-connector.js";

class FakeBigQueryAdapter implements BigQueryAdapter {
  dryRunCalls: BigQueryExecutionOptions[] = [];
  runCalls: BigQueryExecutionOptions[] = [];
  estimatedBytesProcessed = "1000";
  referencedTables: BigQueryTableReference[] = [
    { projectId: "marketing-project", datasetId: "marketing", tableId: "bookings" },
  ];
  rows: Record<string, unknown>[] = [];

  async dryRun(options: BigQueryExecutionOptions) {
    this.dryRunCalls.push(options);
    return {
      estimatedBytesProcessed: this.estimatedBytesProcessed,
      referencedTables: this.referencedTables,
    };
  }

  async run(options: BigQueryExecutionOptions) {
    this.runCalls.push(options);
    return {
      rows: this.rows,
      actualBytesProcessed: this.estimatedBytesProcessed,
      jobId: "job-123",
    };
  }
}

function fixture(adapter = new FakeBigQueryAdapter()) {
  const config = loadConfig({
    NODE_ENV: "test",
    AUTH_MODE: "none",
    GOOGLE_CLOUD_PROJECT: "marketing-project",
    BIGQUERY_DATASET: "marketing",
    BIGQUERY_ALLOWED_DATASETS: "marketing",
    BIGQUERY_MAX_BYTES_BILLED: "10000",
    BIGQUERY_MAX_ROWS: "2",
    BIGQUERY_TIMEOUT_MS: "5000",
  });
  return { adapter, connector: new BigQueryConnector({ config, adapter }) };
}

describe("BigQueryConnector", () => {
  it("dry-runs and bounds a successful read-only query", async () => {
    const { adapter, connector } = fixture();
    adapter.rows = [{ id: 1 }, { id: 2 }, { id: 3 }];

    const result = await connector.queryReadOnly({
      query: "SELECT id FROM `marketing-project.marketing.bookings` WHERE country = @country",
      parameters: { country: "DE" },
      maxRows: 2,
    });

    expect(adapter.dryRunCalls).toHaveLength(1);
    expect(adapter.runCalls).toHaveLength(1);
    expect(adapter.runCalls[0]?.maximumBytesBilled).toBe(10_000);
    expect(adapter.runCalls[0]?.timeoutMs).toBe(5_000);
    expect(adapter.runCalls[0]?.parameters).toEqual({ country: "DE" });
    expect(result.rows).toEqual([{ id: 1 }, { id: 2 }]);
    expect(result.truncated).toBe(true);
    expect(result.jobId).toBe("job-123");
  });

  it("rejects mutations before contacting BigQuery", async () => {
    const { adapter, connector } = fixture();
    await expect(connector.queryReadOnly({ query: "DELETE FROM bookings WHERE true" })).rejects.toThrow(
      /Only SELECT or WITH/,
    );
    expect(adapter.dryRunCalls).toHaveLength(0);
    expect(adapter.runCalls).toHaveLength(0);
  });

  it("rejects tables outside the configured project and dataset", async () => {
    const { adapter, connector } = fixture();
    adapter.referencedTables = [
      { projectId: "other-project", datasetId: "private", tableId: "customers" },
    ];
    await expect(connector.queryReadOnly({ query: "SELECT * FROM `other-project.private.customers`" })).rejects.toThrow(
      /disallowed table/,
    );
    expect(adapter.runCalls).toHaveLength(0);
  });

  it("rejects a dry-run estimate above the billing cap", async () => {
    const { adapter, connector } = fixture();
    adapter.estimatedBytesProcessed = "10001";
    await expect(connector.queryReadOnly({ query: "SELECT * FROM bookings" })).rejects.toThrow(
      /exceeds maximumBytesBilled/,
    );
    expect(adapter.runCalls).toHaveLength(0);
  });
});


describe("BigQuery value serialization", () => {
  it("returns NUMERIC as a number instead of a big.js structure", () => {
    expect(jsonSafe(new Big("1275"))).toBe(1275);
    expect(jsonSafe(new Big("41.67"))).toBe(41.67);
    expect(jsonSafe(new Big("-0.05"))).toBe(-0.05);
  });

  it("keeps a decimal a double cannot hold as its exact text", () => {
    expect(jsonSafe(new Big("12345678901234567890.123456789"))).toBe("12345678901234567890.123456789");
  });

  it("still unwraps BigQuery date and timestamp values", () => {
    expect(jsonSafe(BigQuery.date("2026-09-19"))).toBe("2026-09-19");
    expect(jsonSafe(BigQuery.timestamp("2026-09-19T10:00:00.000Z"))).toBe("2026-09-19T10:00:00.000Z");
  });

  it("leaves an ordinary nested object alone", () => {
    expect(jsonSafe({ pack: "race10", participants: 2, tags: ["a", "b"], missing: null })).toEqual({
      pack: "race10", participants: 2, tags: ["a", "b"], missing: null,
    });
  });
});
