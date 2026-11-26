import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod/v4";
import type { AppConfig } from "../../config/env.js";
import type { ConnectorRegistry } from "../../connectors/registry.js";
import { Ga4Connector } from "../../connectors/ga4/ga4-connector.js";
import type { Audience } from "../../connectors/ga4/ga4-audiences.js";
import { audited, type AuditSink } from "../../audit/audit-logger.js";
import { defineToolPolicy } from "../../server/permissions.js";

const scope = z.enum(["AUDIENCE_FILTER_SCOPE_WITHIN_SAME_EVENT", "AUDIENCE_FILTER_SCOPE_WITHIN_SAME_SESSION", "AUDIENCE_FILTER_SCOPE_ACROSS_ALL_SESSIONS"]);
// Admin audiences require AND -> OR -> leaf, unlike Data API expressions.
// Metric-specific settings and event parameter compatibility are checked by Google.
const dimensionCondition = z.record(z.string(), z.json()).refine(
  (value) => typeof value.fieldName === "string" && value.fieldName.length > 0,
  "dimensionOrMetricFilter requires fieldName",
);
const leaf = z.union([
  z.strictObject({ dimensionOrMetricFilter: dimensionCondition }),
  z.strictObject({ eventFilter: z.strictObject({ eventName: z.string().min(1), eventParameterFilterExpression: z.record(z.string(), z.json()).optional() }) }),
  z.strictObject({ notExpression: z.strictObject({ dimensionOrMetricFilter: dimensionCondition }) }),
]);
const expression = z.strictObject({ andGroup: z.strictObject({ filterExpressions: z.array(
  z.strictObject({ orGroup: z.strictObject({ filterExpressions: z.array(leaf).min(1).max(50) }) }),
).min(1).max(50) }) }).describe("GA4 Admin expression: andGroup.filterExpressions contains orGroup expressions; each orGroup.filterExpressions contains eventFilter, dimensionOrMetricFilter, or notExpression of a dimensionOrMetricFilter. Google validates field compatibility and event parameter expressions.");
const duration = z.string().regex(/^\d+(?:\.\d{1,9})?s$/);
const clause = z.union([
  z.strictObject({ clauseType: z.enum(["INCLUDE", "EXCLUDE"]), simpleFilter: z.strictObject({ scope, filterExpression: expression }) }),
  z.strictObject({ clauseType: z.enum(["INCLUDE", "EXCLUDE"]), sequenceFilter: z.strictObject({
    scope, sequenceMaximumDuration: duration.optional(),
    sequenceSteps: z.array(z.strictObject({ scope, filterExpression: expression, immediatelyFollows: z.boolean().optional(), constraintDuration: duration.optional() })).min(1).max(10),
  }) }),
]);
export const audienceSchema = z.strictObject({
  displayName: z.string().min(1).max(255), description: z.string().min(1),
  membershipDurationDays: z.number().int().min(1).max(540),
  exclusionDurationMode: z.enum(["EXCLUDE_TEMPORARILY", "EXCLUDE_PERMANENTLY"]).optional(),
  filterClauses: z.array(clause).min(1).max(20),
}).superRefine((value, ctx) => {
  if (!value.filterClauses.some((filter) => filter.clauseType === "INCLUDE")) ctx.addIssue({ code: "custom", message: "At least one INCLUDE clause is required" });
  if (value.filterClauses.some((filter) => filter.clauseType === "EXCLUDE") && !value.exclusionDurationMode) ctx.addIssue({ code: "custom", message: "Specify exclusionDurationMode for exclusions" });
});

const reportFilter = z.strictObject({
  field: z.string().min(1),
  values: z.array(z.string()).min(1).max(100),
  match: z.enum(["EXACT", "BEGINS_WITH", "ENDS_WITH", "CONTAINS", "FULL_REGEXP", "PARTIAL_REGEXP"]).default("EXACT"),
  exclude: z.boolean().default(false),
  case_sensitive: z.boolean().default(false),
});

export function registerSegmentationTools(options: { server: McpServer; config: AppConfig; connectors: ConnectorRegistry; audit: AuditSink }) {
  const connector = () => {
    const ga4 = options.connectors.get<Ga4Connector>("ga4");
    if (!ga4) throw new Error("GA4 connector is unavailable");
    return ga4;
  };
  function register<S extends z.ZodRawShape>(name: string, description: string, schema: z.ZodObject<S>, execute: (args: z.output<z.ZodObject<S>>) => Promise<object>, write = false) {
    defineToolPolicy(name, { level: write ? "WRITE_HIGH_RISK" : "READ", provider: "ga4", requiresExplicitApproval: false });
    options.server.registerTool(name, {
      description, inputSchema: schema,
      annotations: { readOnlyHint: !write, destructiveHint: false, idempotentHint: !write, openWorldHint: true },
    }, async (args) => {
      try {
        // Also validate here for direct callers and dependency-injected tests.
        const input = schema.parse(args);
        const result = await audited({ sink: options.audit, tool: name, args: input, provider: "ga4", execute: () => execute(input) });
        return { content: [{ type: "text" as const, text: JSON.stringify(result) }], structuredContent: { ...result } };
      } catch (error) {
        return { isError: true, content: [{ type: "text" as const, text: error instanceof Error ? error.message : "GA4 segmentation request failed" }] };
      }
    });
  }
  register("analytics_audiences_list", "List saved GA4 audiences and their inclusion, exclusion and sequence conditions. Follow nextPageToken to retrieve all audiences.",
    z.object({ page_size: z.number().int().min(1).max(200).default(50), page_token: z.string().optional() }),
    (args) => connector().listAudiences(args.page_size, args.page_token));
  register("analytics_audience_get", "Read a saved audience in the configured GA4 property.",
    z.object({ audience_id: z.string().regex(/^\d+$/) }), (args) => connector().getAudience(args.audience_id));
  register("analytics_audience_create", "Create a persistent GA4 user audience with inclusion/exclusion clauses, scopes and ordered sequences. Requires GA4_WRITE_ENABLED, analytics.edit and Editor access. Membership duration is not a historical lookback window. Conditions are immutable after creation. On timeout or ambiguous errors, list audiences and reconcile before retrying. Google Ads use also requires an eligible Ads link and personalization settings.",
    z.object({ audience: audienceSchema }), (args) => connector().createAudience(args.audience as Audience), true);
  register("analytics_segment_report", "Query GA4 aggregate reports with multiple dimensions and AND/OR/exclusion filters, including audienceId, deviceCategory and custom dimensions. These are aggregate report filters, not user-sequenced or historical user/session segments. Metrics and dimensions must be compatible; custom fields must be registered. Returns row_count and pagination explicitly. For commercial revenue use analytics_overview/acquisition or purchase-filter customEvent:booking_total; purchaseRevenue measures the deposit.",
    z.object({
      start_date: z.iso.date(), end_date: z.iso.date(),
      dimensions: z.array(z.string().min(1)).max(9), metrics: z.array(z.string().min(1)).min(1).max(10),
      filters: z.array(reportFilter).max(30).default([]), filter_logic: z.enum(["AND", "OR"]).default("AND"),
      offset: z.number().int().min(0).default(0), limit: z.number().int().min(1).max(10000).optional(),
    }), async (args) => {
      if (args.start_date > args.end_date) throw new Error("start_date must be on or before end_date");
      const expressions = args.filters.map((item) => {
        const filters = item.values.map((value) => ({ filter: { fieldName: item.field, stringFilter: { value, matchType: item.match, caseSensitive: item.case_sensitive } } }));
        const expr = filters.length === 1 ? filters[0]! : { orGroup: { expressions: filters } };
        return item.exclude ? { notExpression: expr } : expr;
      });
      const ga4 = connector();
      const report = await ga4.report({ dimensions: args.dimensions, metrics: args.metrics,
        dateRanges: [{ startDate: args.start_date, endDate: args.end_date }], offset: args.offset,
        ...(args.limit ? { limit: args.limit } : {}),
        ...(expressions.length ? { dimensionFilter: args.filter_logic === "AND" ? { andGroup: { expressions } } : { orGroup: { expressions } } } : {}),
      });
      const next = args.offset + report.rows.length;
      return { rows: report.rows, row_count: report.rowCount, offset: args.offset,
        has_more: next < report.rowCount, next_offset: report.rows.length && next < report.rowCount ? next : null,
        currency_code: report.currencyCode, time_zone: report.timeZone };
    });
}
