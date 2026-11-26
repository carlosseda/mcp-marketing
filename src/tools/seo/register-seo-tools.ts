import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod/v4";
import type { AuditSink } from "../../audit/audit-logger.js";
import { audited } from "../../audit/audit-logger.js";
import type { AppConfig } from "../../config/env.js";
import {
  SearchConsoleConnector,
  type SearchConsoleRow,
  type SeoDimension,
  type SeoFilter,
} from "../../connectors/search-console/search-console-connector.js";
import type { ConnectorRegistry } from "../../connectors/registry.js";
import { defineToolPolicy } from "../../server/permissions.js";

const dateSchema = z.iso.date();
const searchTypeSchema = z.enum(["web", "image", "video", "news", "discover", "googleNews"]);
const commonShape = {
  country: z.string().min(1).optional(),
  device: z.enum(["desktop", "mobile", "tablet"]).optional(),
  search_type: searchTypeSchema.default("web"),
  include_fresh_data: z.boolean().default(false),
} as const;

type CommonArgs = {
  country?: string | undefined;
  device?: "desktop" | "mobile" | "tablet" | undefined;
};

function filters(args: CommonArgs): SeoFilter[] {
  return [
    ...(args.country ? [{ dimension: "country" as const, expression: args.country }] : []),
    ...(args.device ? [{ dimension: "device" as const, expression: args.device }] : []),
  ];
}

function outputRow(row: SearchConsoleRow): Record<string, string | number> {
  return {
    ...row.dimensions,
    clicks: row.clicks,
    impressions: row.impressions,
    ctr: row.ctr,
    position: row.position,
  } as Record<string, string | number>;
}

function previousPeriod(startDate: string, endDate: string) {
  const start = new Date(`${startDate}T00:00:00Z`);
  const end = new Date(`${endDate}T00:00:00Z`);
  const days = Math.round((end.getTime() - start.getTime()) / 86_400_000) + 1;
  const previousEnd = new Date(start.getTime() - 86_400_000);
  const previousStart = new Date(previousEnd.getTime() - (days - 1) * 86_400_000);
  return {
    startDate: previousStart.toISOString().slice(0, 10),
    endDate: previousEnd.toISOString().slice(0, 10),
  };
}

function validateDates(startDate: string, endDate: string): void {
  if (startDate > endDate) throw new Error("start_date must be on or before end_date");
}

function errorResult(error: unknown) {
  return {
    isError: true as const,
    content: [{ type: "text" as const, text: error instanceof Error ? error.message : "Search Console request failed" }],
  };
}

const rowsOutputSchema = z.object({
  rows: z.array(z.record(z.string(), z.union([z.string(), z.number()]))),
  limited_to_top_rows: z.literal(true),
});

export function registerSeoTools(options: {
  server: McpServer;
  config: AppConfig;
  connectors: ConnectorRegistry;
  audit: AuditSink;
}): void {
  const connector = () => {
    const value = options.connectors.get<SearchConsoleConnector>("search_console");
    if (!value) throw new Error("Search Console connector is unavailable");
    return value;
  };
  const policy = (name: string) => defineToolPolicy(name, { level: "READ", provider: "search_console", requiresExplicitApproval: false });
  const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true } as const;

  policy("seo_performance");
  options.server.registerTool(
    "seo_performance",
    {
      title: "Search performance",
      description: "Returns Search Console clicks, impressions, CTR and average position, optionally grouped by date, country or device.",
      inputSchema: z.object({
        start_date: dateSchema, end_date: dateSchema,
        group_by: z.array(z.enum(["date", "country", "device"])).max(3).default(["date"]),
        ...commonShape,
      }),
      outputSchema: rowsOutputSchema,
      annotations,
    },
    async (args) => {
      try {
        const result = await audited({
          sink: options.audit, tool: "seo_performance", args, provider: "search_console",
          rowsReturned: (value) => value.rows.length,
          execute: async () => {
            validateDates(args.start_date, args.end_date);
            const report = await connector().report({
              startDate: args.start_date, endDate: args.end_date,
              dimensions: args.group_by, filters: filters(args), type: args.search_type,
              dataState: args.include_fresh_data ? "all" : "final",
            });
            return { rows: report.rows.map(outputRow), limited_to_top_rows: true as const };
          },
        });
        return { content: [{ type: "text" as const, text: JSON.stringify(result) }], structuredContent: result };
      } catch (error) { return errorResult(error); }
    },
  );

  const registerBreakdown = (name: "seo_queries" | "seo_pages", dimension: "query" | "page") => {
    policy(name);
    options.server.registerTool(
      name,
      {
        title: dimension === "query" ? "Search queries" : "Search landing pages",
        description: `Returns objective Search Console performance grouped by ${dimension}. Search Console may omit low-volume rows.`,
        inputSchema: z.object({ start_date: dateSchema, end_date: dateSchema, max_rows: z.number().int().min(1).max(options.config.SEARCH_CONSOLE_MAX_ROWS).optional(), ...commonShape }),
        outputSchema: rowsOutputSchema,
        annotations,
      },
      async (args) => {
        try {
          const result = await audited({
            sink: options.audit, tool: name, args, provider: "search_console",
            rowsReturned: (value) => value.rows.length,
            execute: async () => {
              validateDates(args.start_date, args.end_date);
              const report = await connector().report({
                startDate: args.start_date, endDate: args.end_date, dimensions: [dimension],
                filters: filters(args), ...(args.max_rows ? { rowLimit: args.max_rows } : {}), type: args.search_type,
                dataState: args.include_fresh_data ? "all" : "final",
              });
              return { rows: report.rows.map(outputRow), limited_to_top_rows: true as const };
            },
          });
          return { content: [{ type: "text" as const, text: JSON.stringify(result) }], structuredContent: result };
        } catch (error) { return errorResult(error); }
      },
    );
  };
  registerBreakdown("seo_queries", "query");
  registerBreakdown("seo_pages", "page");

  policy("seo_opportunities");
  options.server.registerTool(
    "seo_opportunities",
    {
      title: "Objective SEO opportunity data",
      description: "Returns query/page rows meeting explicit impression, CTR and position thresholds. It does not judge keyword quality.",
      inputSchema: z.object({
        start_date: dateSchema, end_date: dateSchema,
        minimum_impressions: z.number().nonnegative().default(100),
        minimum_position: z.number().min(1).default(5),
        maximum_position: z.number().min(1).default(20),
        maximum_ctr: z.number().min(0).max(1).default(0.03),
        max_rows: z.number().int().min(1).max(options.config.SEARCH_CONSOLE_MAX_ROWS).default(100),
        ...commonShape,
      }),
      outputSchema: z.object({ criteria: z.record(z.string(), z.number()), rows: rowsOutputSchema.shape.rows, limited_to_top_rows: z.literal(true) }),
      annotations,
    },
    async (args) => {
      try {
        const result = await audited({
          sink: options.audit, tool: "seo_opportunities", args, provider: "search_console",
          rowsReturned: (value) => value.rows.length,
          execute: async () => {
            validateDates(args.start_date, args.end_date);
            if (args.minimum_position > args.maximum_position) throw new Error("minimum_position must not exceed maximum_position");
            const report = await connector().report({
              startDate: args.start_date, endDate: args.end_date, dimensions: ["query", "page"],
              filters: filters(args), rowLimit: options.config.SEARCH_CONSOLE_MAX_ROWS, type: args.search_type,
              dataState: args.include_fresh_data ? "all" : "final",
            });
            const rows = report.rows
              .filter((row) => row.impressions >= args.minimum_impressions && row.position >= args.minimum_position && row.position <= args.maximum_position && row.ctr <= args.maximum_ctr)
              .sort((left, right) => right.impressions - left.impressions)
              .slice(0, args.max_rows)
              .map(outputRow);
            return {
              criteria: { minimum_impressions: args.minimum_impressions, minimum_position: args.minimum_position, maximum_position: args.maximum_position, maximum_ctr: args.maximum_ctr },
              rows, limited_to_top_rows: true as const,
            };
          },
        });
        return { content: [{ type: "text" as const, text: JSON.stringify(result) }], structuredContent: result };
      } catch (error) { return errorResult(error); }
    },
  );

  policy("seo_compare_periods");
  options.server.registerTool(
    "seo_compare_periods",
    {
      title: "Compare Search Console periods",
      description: "Compares a date range with the immediately preceding range of equal length, grouped by one dimension.",
      inputSchema: z.object({ start_date: dateSchema, end_date: dateSchema, dimension: z.enum(["query", "page", "country", "device"]).default("query"), max_rows: z.number().int().min(1).max(options.config.SEARCH_CONSOLE_MAX_ROWS).default(100), ...commonShape }),
      outputSchema: z.object({ rows: z.array(z.record(z.string(), z.union([z.string(), z.number()]))), limited_to_top_rows: z.literal(true) }),
      annotations,
    },
    async (args) => {
      try {
        const result = await audited({
          sink: options.audit, tool: "seo_compare_periods", args, provider: "search_console",
          rowsReturned: (value) => value.rows.length,
          execute: async () => {
            validateDates(args.start_date, args.end_date);
            const previous = previousPeriod(args.start_date, args.end_date);
            const base = { dimensions: [args.dimension] as SeoDimension[], filters: filters(args), rowLimit: options.config.SEARCH_CONSOLE_MAX_ROWS, type: args.search_type, dataState: args.include_fresh_data ? "all" as const : "final" as const };
            const [currentReport, previousReport] = await Promise.all([
              connector().report({ ...base, startDate: args.start_date, endDate: args.end_date }),
              connector().report({ ...base, ...previous }),
            ]);
            const prior = new Map(previousReport.rows.map((row) => [row.dimensions[args.dimension] ?? "", row]));
            const rows = currentReport.rows.slice(0, args.max_rows).map((row) => {
              const key = row.dimensions[args.dimension] ?? "";
              const old = prior.get(key);
              return {
                [args.dimension]: key,
                clicks: row.clicks, previous_clicks: old?.clicks ?? 0, clicks_change: row.clicks - (old?.clicks ?? 0),
                impressions: row.impressions, previous_impressions: old?.impressions ?? 0, impressions_change: row.impressions - (old?.impressions ?? 0),
                ctr: row.ctr, previous_ctr: old?.ctr ?? 0, ctr_change: row.ctr - (old?.ctr ?? 0),
                position: row.position, previous_position: old?.position ?? 0, position_change: row.position - (old?.position ?? 0),
              };
            });
            return { rows, limited_to_top_rows: true as const };
          },
        });
        return { content: [{ type: "text" as const, text: JSON.stringify(result) }], structuredContent: result };
      } catch (error) { return errorResult(error); }
    },
  );
}
