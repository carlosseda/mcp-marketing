import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod/v4";
import type { AuditSink } from "../../audit/audit-logger.js";
import { audited } from "../../audit/audit-logger.js";
import type { AppConfig } from "../../config/env.js";
import { BigQueryConnector, type BigQueryParameters } from "../../connectors/bigquery/bigquery-connector.js";
import type { ConnectorRegistry } from "../../connectors/registry.js";
import { defineToolPolicy } from "../../server/permissions.js";

// Mirrors the marketing_attribution view. There is no country or device column:
// the reservation system records neither, and those dimensions stay with GA4.
const availableColumns = [
  "date", "booking_id", "reference", "transaction_id", "channel",
  "utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term",
  "gclid", "fbclid", "landing_page", "referrer", "language",
  "pack", "participants", "booking_total",
] as const;

export function registerMarketingDatasetTool(options: {
  server: McpServer;
  config: AppConfig;
  connectors: ConnectorRegistry;
  audit: AuditSink;
}): void {
  defineToolPolicy("marketing_analysis_dataset", {
    level: "READ",
    provider: "bigquery",
    requiresExplicitApproval: false,
  });

  options.server.registerTool(
    "marketing_analysis_dataset",
    {
      title: "Combined marketing and booking dataset",
      description: "Returns analysis-ready booking attribution rows from the controlled marketing_attribution view.",
      inputSchema: z.object({
        from: z.iso.date(),
        to: z.iso.date(),
        columns: z.array(z.enum(availableColumns)).min(1).max(availableColumns.length).default([...availableColumns]),

        language: z.string().min(1).optional(),
        source: z.string().min(1).optional(),
        medium: z.string().min(1).optional(),
        campaign: z.string().min(1).optional(),

        pack: z.string().min(1).optional(),
        max_rows: z.number().int().min(1).max(options.config.BIGQUERY_MAX_ROWS).optional(),
      }),
      outputSchema: z.object({
        rows: z.array(z.record(z.string(), z.unknown())),
        row_count: z.number().int().nonnegative(),
        truncated: z.boolean(),
        estimated_bytes_processed: z.string(),
        sources: z.array(z.string()),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (args) => {
      try {
        const result = await audited({
          sink: options.audit,
          tool: "marketing_analysis_dataset",
          args,
          provider: "bigquery",
          rowsReturned: (value) => value.rowCount,
          execute: async () => {
            if (args.from > args.to) throw new Error("from must be on or before to");
            const connector = options.connectors.get<BigQueryConnector>("bigquery");
            const projectId = options.config.GOOGLE_CLOUD_PROJECT;
            if (!connector || !projectId) throw new Error("BigQuery connector is not configured");

            const parameters: BigQueryParameters = { from: args.from, to: args.to };
            const clauses = ["date BETWEEN @from AND @to"];
            for (const field of ["language", "source", "medium", "campaign", "pack"] as const) {
              const value = args[field];
              // source/medium/campaign are the UTM columns in the view.
              const column = field === "language" || field === "pack" ? field : `utm_${field}`;
              if (value) { clauses.push(`${column} = @${field}`); parameters[field] = value; }
            }
            const selected = [...new Set(args.columns)].join(", ");
            const query = `SELECT ${selected}
              FROM \`${projectId}.${options.config.BIGQUERY_DATASET}.marketing_attribution\`
             WHERE ${clauses.join(" AND ")}
             ORDER BY date DESC, booking_id
             LIMIT @result_limit`;
            parameters.result_limit = (args.max_rows ?? options.config.BIGQUERY_MAX_ROWS) + 1;
            return connector.queryReadOnly({
              query,
              parameters,
              ...(args.max_rows === undefined ? {} : { maxRows: args.max_rows }),
            });
          },
        });
        const output = {
          rows: [...result.rows],
          row_count: result.rowCount,
          truncated: result.truncated,
          estimated_bytes_processed: result.estimatedBytesProcessed,
          sources: ["bookings"],
        };
        return { content: [{ type: "text" as const, text: JSON.stringify(output) }], structuredContent: output };
      } catch (error) {
        return {
          isError: true,
          content: [{ type: "text" as const, text: error instanceof Error ? error.message : "Marketing dataset request failed" }],
        };
      }
    },
  );
}
