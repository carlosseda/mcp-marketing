import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod/v4";
import type { AuditSink } from "../../audit/audit-logger.js";
import { audited } from "../../audit/audit-logger.js";
import type { AppConfig } from "../../config/env.js";
import {
  GoogleBusinessConnector,
  googleBusinessDailyMetrics,
} from "../../connectors/google-business/google-business-connector.js";
import type { ConnectorRegistry } from "../../connectors/registry.js";
import { defineToolPolicy } from "../../server/permissions.js";

const recordSchema = z.record(z.string(), z.unknown());
const dateSchema = z.iso.date();
const monthSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);

function validateRange(from: string, to: string, labels = ["from", "to"]): void {
  if (from > to) throw new Error(`${labels[0]} must be on or before ${labels[1]}`);
}

function errorResult(error: unknown) {
  return {
    isError: true as const,
    content: [{ type: "text" as const, text: error instanceof Error ? error.message : "Google Business Profile request failed" }],
  };
}

export function registerBusinessProfileTools(options: {
  server: McpServer;
  config: AppConfig;
  connectors: ConnectorRegistry;
  audit: AuditSink;
}): void {
  const connector = () => {
    const value = options.connectors.get<GoogleBusinessConnector>("google_business");
    if (!value) throw new Error("Google Business Profile connector is unavailable");
    return value;
  };
  const policy = (name: string) => defineToolPolicy(name, { level: "READ", provider: "google_business", requiresExplicitApproval: false });
  const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true } as const;

  policy("business_profile_overview");
  options.server.registerTool(
    "business_profile_overview",
    {
      title: "Google Business Profile overview",
      description: "Returns the configured location's public business information, categories, opening hours and Google metadata.",
      inputSchema: z.object({}),
      outputSchema: z.object({ profile: recordSchema }),
      annotations,
    },
    async (args) => {
      try {
        const result = await audited({
          sink: options.audit, tool: "business_profile_overview", args, provider: "google_business",
          rowsReturned: () => 1,
          execute: async () => ({ profile: await connector().profile() }),
        });
        return { content: [{ type: "text" as const, text: JSON.stringify(result) }], structuredContent: result };
      } catch (error) { return errorResult(error); }
    },
  );

  policy("business_profile_performance");
  options.server.registerTool(
    "business_profile_performance",
    {
      title: "Google Business Profile performance",
      description: "Returns Google Search/Maps impressions and customer actions as daily time series for selected official metrics.",
      inputSchema: z.object({
        from: dateSchema,
        to: dateSchema,
        metrics: z.array(z.enum(googleBusinessDailyMetrics)).min(1).max(googleBusinessDailyMetrics.length).default([...googleBusinessDailyMetrics]),
      }),
      outputSchema: z.object({ series: z.array(recordSchema) }),
      annotations,
    },
    async (args) => {
      try {
        const result = await audited({
          sink: options.audit, tool: "business_profile_performance", args, provider: "google_business",
          rowsReturned: (value) => value.series.length,
          execute: async () => {
            validateRange(args.from, args.to);
            return { series: await connector().performance({ from: args.from, to: args.to, metrics: args.metrics }) };
          },
        });
        return { content: [{ type: "text" as const, text: JSON.stringify(result) }], structuredContent: result };
      } catch (error) { return errorResult(error); }
    },
  );

  policy("business_profile_reviews");
  options.server.registerTool(
    "business_profile_reviews",
    {
      title: "Google Business Profile reviews",
      description: "Returns rating, review text, timestamps and existing business replies. Reviewer names and photos are omitted.",
      inputSchema: z.object({
        max_rows: z.number().int().min(1).max(options.config.GOOGLE_BUSINESS_MAX_ROWS).optional(),
        order_by: z.enum(["rating", "rating desc", "updateTime desc"]).default("updateTime desc"),
      }),
      outputSchema: z.object({
        average_rating: z.number(),
        total_review_count: z.number().int().nonnegative(),
        reviews: z.array(recordSchema),
        reviewer_data_omitted: z.literal(true),
      }),
      annotations,
    },
    async (args) => {
      try {
        const result = await audited({
          sink: options.audit, tool: "business_profile_reviews", args, provider: "google_business",
          rowsReturned: (value) => value.reviews.length,
          execute: async () => {
            const data = await connector().reviews({
              orderBy: args.order_by,
              ...(args.max_rows ? { maxRows: args.max_rows } : {}),
            });
            return {
              average_rating: data.averageRating,
              total_review_count: data.totalReviewCount,
              reviews: data.reviews,
              reviewer_data_omitted: true as const,
            };
          },
        });
        return { content: [{ type: "text" as const, text: JSON.stringify(result) }], structuredContent: result };
      } catch (error) { return errorResult(error); }
    },
  );

  policy("business_profile_searches");
  options.server.registerTool(
    "business_profile_searches",
    {
      title: "Google Business Profile search keywords",
      description: "Returns monthly search keywords and their impression value or provider privacy threshold.",
      inputSchema: z.object({
        start_month: monthSchema,
        end_month: monthSchema,
        max_rows: z.number().int().min(1).max(options.config.GOOGLE_BUSINESS_MAX_ROWS).optional(),
      }),
      outputSchema: z.object({
        rows: z.array(recordSchema),
        monthly_aggregation: z.literal(true),
        values_may_be_thresholds: z.literal(true),
      }),
      annotations,
    },
    async (args) => {
      try {
        const result = await audited({
          sink: options.audit, tool: "business_profile_searches", args, provider: "google_business",
          rowsReturned: (value) => value.rows.length,
          execute: async () => {
            validateRange(args.start_month, args.end_month, ["start_month", "end_month"]);
            const rows = await connector().searches({
              startMonth: args.start_month,
              endMonth: args.end_month,
              ...(args.max_rows ? { maxRows: args.max_rows } : {}),
            });
            return { rows, monthly_aggregation: true as const, values_may_be_thresholds: true as const };
          },
        });
        return { content: [{ type: "text" as const, text: JSON.stringify(result) }], structuredContent: result };
      } catch (error) { return errorResult(error); }
    },
  );
}
