import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod/v4";
import type { AuditSink } from "../../audit/audit-logger.js";
import { audited } from "../../audit/audit-logger.js";
import type { AppConfig } from "../../config/env.js";
import { BigQueryConnector } from "../../connectors/bigquery/bigquery-connector.js";
import type { ConnectorRegistry } from "../../connectors/registry.js";
import { defineToolPolicy } from "../../server/permissions.js";

const parameterScalar = z.union([z.string(), z.number().finite(), z.boolean()]);

export function registerBigQueryTools(options: {
  server: McpServer;
  config: AppConfig;
  connectors: ConnectorRegistry;
  audit: AuditSink;
}): void {
  const inputSchema = z.object({
    query: z
      .string()
      .min(1)
      .max(50_000)
      .describe("One GoogleSQL SELECT or WITH query. Multiple statements and mutations are rejected."),
    parameters: z
      .record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), z.union([parameterScalar, z.array(parameterScalar)]))
      .optional()
      .describe("Named @parameters. Values are sent separately from SQL."),
    max_rows: z
      .number()
      .int()
      .min(1)
      .max(options.config.BIGQUERY_MAX_ROWS)
      .optional()
      .describe(`Maximum returned rows, capped at ${options.config.BIGQUERY_MAX_ROWS}`),
  });

  const outputSchema = z.object({
    rows: z.array(z.record(z.string(), z.unknown())),
    row_count: z.number().int().nonnegative(),
    truncated: z.boolean(),
    estimated_bytes_processed: z.string(),
    actual_bytes_processed: z.string().optional(),
    job_id: z.string().optional(),
  });

  defineToolPolicy("bigquery_query", {
    level: "READ",
    provider: "bigquery",
    requiresExplicitApproval: false,
  });

  options.server.registerTool(
    "bigquery_query",
    {
      title: "Read marketing data from BigQuery",
      description:
        "Runs one read-only GoogleSQL query against the approved marketing dataset. A dry run checks referenced tables and estimated bytes before execution. Use semantic marketing tools when one is available.",
      inputSchema,
      outputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ query, parameters, max_rows }) => {
      const connector = options.connectors.get<BigQueryConnector>("bigquery");
      try {
        const result = await audited({
          sink: options.audit,
          tool: "bigquery_query",
          args: { query, parameters, max_rows },
          provider: "bigquery",
          rowsReturned: (value) => value.rowCount,
          execute: async () => {
            if (!connector) throw new Error("BigQuery connector is unavailable");
            return connector.queryReadOnly({
              query,
              ...(parameters ? { parameters } : {}),
              ...(max_rows ? { maxRows: max_rows } : {}),
            });
          },
        });
        const output = {
          rows: [...result.rows],
          row_count: result.rowCount,
          truncated: result.truncated,
          estimated_bytes_processed: result.estimatedBytesProcessed,
          ...(result.actualBytesProcessed
            ? { actual_bytes_processed: result.actualBytesProcessed }
            : {}),
          ...(result.jobId ? { job_id: result.jobId } : {}),
        };
        return {
          content: [{ type: "text" as const, text: JSON.stringify(output) }],
          structuredContent: output,
        };
      } catch (error) {
        return {
          isError: true,
          content: [
            {
              type: "text" as const,
              text: error instanceof Error ? error.message : "BigQuery query failed",
            },
          ],
        };
      }
    },
  );
}

