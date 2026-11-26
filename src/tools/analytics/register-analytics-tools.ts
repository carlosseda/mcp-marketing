import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod/v4";
import type { AuditSink } from "../../audit/audit-logger.js";
import { audited } from "../../audit/audit-logger.js";
import type { AppConfig } from "../../config/env.js";
import {
  Ga4Connector,
  type Ga4DateRange,
  type Ga4Filter,
  type Ga4Report,
} from "../../connectors/ga4/ga4-connector.js";
import type { ConnectorRegistry } from "../../connectors/registry.js";
import { defineToolPolicy } from "../../server/permissions.js";

const dateSchema = z.iso.date();
const filterFields = {
  country: "country",
  language: "language",
  source: "sessionSource",
  medium: "sessionMedium",
  campaign: "sessionCampaignName",
  device: "deviceCategory",
  landing_page: "landingPagePlusQueryString",
} as const;
type FilterInput = Partial<Record<keyof typeof filterFields, string | undefined>>;

const commonFilterShape = {
  country: z.string().min(1).optional(),
  language: z.string().min(1).optional(),
  source: z.string().min(1).optional(),
  medium: z.string().min(1).optional(),
  campaign: z.string().min(1).optional(),
} as const;

function filtersFrom(input: FilterInput): Ga4Filter[] {
  return Object.entries(filterFields).flatMap(([inputName, field]) => {
    const value = input[inputName as keyof FilterInput];
    return value ? [{ field, values: [value] }] : [];
  });
}

/** Rounds to the cent, so binary float noise such as 6.1000000000000005 never
 * reaches the model as if it were a measured amount. */
function toCurrency(amount: number): number {
  return Math.round(amount * 100) / 100;
}

function value(report: Ga4Report, metric: string): number {
  const parsed = Number(report.rows[0]?.metrics[metric] ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function comparisonRange(startDate: string, endDate: string, mode: "previous_period" | "previous_year"): Ga4DateRange {
  const start = new Date(`${startDate}T00:00:00Z`);
  const end = new Date(`${endDate}T00:00:00Z`);
  if (mode === "previous_year") {
    start.setUTCFullYear(start.getUTCFullYear() - 1);
    end.setUTCFullYear(end.getUTCFullYear() - 1);
    return { startDate: isoDate(start), endDate: isoDate(end) };
  }
  const durationDays = Math.round((end.getTime() - start.getTime()) / 86_400_000) + 1;
  const priorEnd = new Date(start.getTime() - 86_400_000);
  const priorStart = new Date(priorEnd.getTime() - (durationDays - 1) * 86_400_000);
  return { startDate: isoDate(priorStart), endDate: isoDate(priorEnd) };
}

function assertDateOrder(startDate: string, endDate: string): void {
  if (startDate > endDate) throw new Error("start_date must be on or before end_date");
}

type Overview = {
  users: number;
  sessions: number;
  engaged_sessions: number;
  open_booking: number;
  begin_checkout: number;
  purchase: number;
  booking_total: number;
  conversion_rate: number;
};

async function overviewFor(
  connector: Ga4Connector,
  range: Ga4DateRange,
  filters: readonly Ga4Filter[],
): Promise<Overview> {
  const [summary, events, revenue] = await Promise.all([
    connector.report({
      dimensions: [],
      metrics: ["activeUsers", "sessions", "engagedSessions"],
      dateRanges: [range],
      filters,
      limit: 1,
    }),
    connector.report({
      dimensions: ["eventName"],
      metrics: ["eventCount"],
      dateRanges: [range],
      filters: [...filters, { field: "eventName", values: ["open_booking", "begin_checkout", "purchase"] }],
      limit: 10,
    }),
    // Revenue is asked for separately and restricted to the purchase event.
    // Reading it from the unfiltered summary sums the same basket once per
    // funnel step and overstates revenue by an order of magnitude.
    connector.report({
      dimensions: [],
      metrics: [connector.bookingTotalMetric],
      dateRanges: [range],
      filters: [...filters, { field: "eventName", values: [connector.bookingTotalEvent] }],
      limit: 1,
    }),
  ]);
  const eventCounts = Object.fromEntries(
    events.rows.map((row) => [row.dimensions.eventName ?? "", Number(row.metrics.eventCount ?? 0)]),
  );
  const sessions = value(summary, "sessions");
  const purchase = eventCounts.purchase ?? 0;
  return {
    users: value(summary, "activeUsers"),
    sessions,
    engaged_sessions: value(summary, "engagedSessions"),
    open_booking: eventCounts.open_booking ?? 0,
    begin_checkout: eventCounts.begin_checkout ?? 0,
    purchase,
    booking_total: toCurrency(value(revenue, connector.bookingTotalMetric)),
    conversion_rate: sessions === 0 ? 0 : purchase / sessions,
  };
}

function percentChange(current: number, previous: number): number | null {
  return previous === 0 ? null : (current - previous) / previous;
}

function errorResult(error: unknown) {
  return {
    isError: true as const,
    content: [{ type: "text" as const, text: error instanceof Error ? error.message : "GA4 request failed" }],
  };
}

export function registerAnalyticsTools(options: {
  server: McpServer;
  config: AppConfig;
  connectors: ConnectorRegistry;
  audit: AuditSink;
}): void {
  const customEvents = options.config.GA4_CUSTOM_EVENTS;
  const funnelEvents = options.config.GA4_FUNNEL_EVENTS;
  const connector = () => {
    const value = options.connectors.get<Ga4Connector>("ga4");
    if (!value) throw new Error("GA4 connector is unavailable");
    return value;
  };
  const policy = (name: string) => defineToolPolicy(name, { level: "READ", provider: "ga4", requiresExplicitApproval: false });

  policy("analytics_overview");
  options.server.registerTool(
    "analytics_overview",
    {
      title: "Website analytics overview",
      description: "Returns GA4 users, sessions, booking funnel events and the configured revenue metric for a date range.",
      inputSchema: z.object({
        start_date: dateSchema,
        end_date: dateSchema,
        comparison_period: z.enum(["previous_period", "previous_year"]).optional(),
        ...commonFilterShape,
      }),
      outputSchema: z.object({
        current: z.record(z.string(), z.number()),
        comparison: z.record(z.string(), z.number()).optional(),
        change: z.record(z.string(), z.number().nullable()).optional(),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async (args) => {
      try {
        const result = await audited({
          sink: options.audit, tool: "analytics_overview", args, provider: "ga4",
          execute: async () => {
            assertDateOrder(args.start_date, args.end_date);
            const ga4 = connector();
            const filters = filtersFrom(args);
            const current = await overviewFor(ga4, { startDate: args.start_date, endDate: args.end_date }, filters);
            if (!args.comparison_period) return { current };
            const comparison = await overviewFor(ga4, comparisonRange(args.start_date, args.end_date, args.comparison_period), filters);
            const change = Object.fromEntries(
              Object.keys(current).map((key) => [key, percentChange(current[key as keyof Overview], comparison[key as keyof Overview])]),
            );
            return { current, comparison, change };
          },
        });
        return { content: [{ type: "text" as const, text: JSON.stringify(result) }], structuredContent: result };
      } catch (error) { return errorResult(error); }
    },
  );

  policy("analytics_events");
  options.server.registerTool(
    "analytics_events",
    {
      title: "GA4 event performance",
      description: "Counts configured GA4 events and optionally groups them by a business-relevant dimension.",
      inputSchema: z.object({
        start_date: dateSchema,
        end_date: dateSchema,
        events: z.array(z.enum(customEvents)).min(1).max(customEvents.length),
        group_by: z.enum(["date", "country", "language", "device", "source", "medium", "campaign", "landing_page"]).optional(),
        ...commonFilterShape,
      }),
      outputSchema: z.object({ rows: z.array(z.record(z.string(), z.union([z.string(), z.number()]))) }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async (args) => {
      try {
        const result = await audited({
          sink: options.audit, tool: "analytics_events", args, provider: "ga4",
          rowsReturned: (output) => output.rows.length,
          execute: async () => {
            assertDateOrder(args.start_date, args.end_date);
            const groupDimension = args.group_by === "date" ? "date" : args.group_by ? filterFields[args.group_by] : undefined;
            const report = await connector().report({
              dimensions: [...(groupDimension ? [groupDimension] : []), "eventName"],
              metrics: ["eventCount"],
              dateRanges: [{ startDate: args.start_date, endDate: args.end_date }],
              filters: [...filtersFrom(args), { field: "eventName", values: args.events }],
            });
            return { rows: report.rows.map((row) => ({ ...row.dimensions, event_count: Number(row.metrics.eventCount ?? 0) })) };
          },
        });
        return { content: [{ type: "text" as const, text: JSON.stringify(result) }], structuredContent: result };
      } catch (error) { return errorResult(error); }
    },
  );

  // Home sections use a registered event dimension for their ordered index.
  // Section paths and ordered labels come from the project configuration.
  policy("analytics_sections");
  options.server.registerTool(
    "analytics_sections",
    {
      title: "Homepage section reach and time to view",
      description: "Counts section_view events for the homepage per language and section. Returns average milliseconds from page load until each section was viewed (not dwell time).",
      inputSchema: z.object({
        start_date: dateSchema,
        end_date: dateSchema,
        page_path: z.string().startsWith("/").optional(),
      }),
      outputSchema: z.object({
        rows: z.array(z.object({
          page_path: z.string(),
          section_index: z.number(),
          section_label: z.string(),
          event_count: z.number(),
          average_time_to_view_ms: z.number().nullable(),
          average_time_to_view_seconds: z.number().nullable(),
        })),
        time_measurement: z.string(),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async (args) => {
      try {
        const result = await audited({
          sink: options.audit, tool: "analytics_sections", args, provider: "ga4",
          rowsReturned: (output) => output.rows.length,
          execute: async () => {
            assertDateOrder(args.start_date, args.end_date);
            const homePaths = args.page_path ? [args.page_path] : options.config.GA4_SECTION_PATHS;
            const indexLabels = options.config.GA4_SECTION_LABELS;
            const timeMetric = "customEvent:time_to_view";
            const indexDimension = "customEvent:section_index";
            const report = await connector().report({
              dimensions: ["pagePath", indexDimension],
              metrics: ["eventCount", timeMetric],
              dateRanges: [{ startDate: args.start_date, endDate: args.end_date }],
              filters: [
                { field: "eventName", values: ["section_view"] },
                { field: "pagePath", values: homePaths },
              ],
            });
            if (report.rowCount > report.rows.length) {
              throw new Error("GA4 section report was truncated; reduce the date range");
            }
            return {
              rows: report.rows.map((row) => {
                const sectionIndex = Number(row.dimensions[indexDimension]);
                const count = Number(row.metrics.eventCount ?? 0);
                const totalMs = Number(row.metrics[timeMetric]);
                const averageMs = count > 0 && Number.isFinite(totalMs) ? Math.round(totalMs / count) : null;
                return {
                  page_path: row.dimensions.pagePath ?? "(not set)",
                  section_index: sectionIndex,
                  section_label: indexLabels[sectionIndex - 1] ?? `Section ${sectionIndex}`,
                  event_count: count,
                  average_time_to_view_ms: averageMs,
                  average_time_to_view_seconds: averageMs === null ? null : Math.round(averageMs / 100) / 10,
                };
              }).sort((a, b) => a.page_path.localeCompare(b.page_path) || a.section_index - b.section_index),
              time_measurement: "Average elapsed time since page load to section_view, not time spent reading. Event counts are not unique users.",
            };
          },
        });
        return { content: [{ type: "text" as const, text: JSON.stringify(result) }], structuredContent: result };
      } catch (error) { return errorResult(error); }
    },
  );

  policy("analytics_funnel");
  options.server.registerTool(
    "analytics_funnel",
    {
      title: "Configured conversion funnel",
      description: "Counts the configured GA4_FUNNEL_EVENTS steps in order. Counts are event totals and are not a user-sequenced funnel.",
      inputSchema: z.object({
        start_date: dateSchema,
        end_date: dateSchema,
        segment_by: z.enum(["country", "language", "device", "source", "medium", "campaign", "landing_page"]).optional(),
        ...commonFilterShape,
      }),
      outputSchema: z.object({ segments: z.array(z.object({ segment: z.string(), steps: z.array(z.object({ event: z.string(), count: z.number(), rate_from_previous: z.number().nullable() })) })) }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async (args) => {
      try {
        const result = await audited({
          sink: options.audit, tool: "analytics_funnel", args, provider: "ga4",
          rowsReturned: (output) => output.segments.length,
          execute: async () => {
            assertDateOrder(args.start_date, args.end_date);
            const segmentDimension = args.segment_by ? filterFields[args.segment_by] : undefined;
            const report = await connector().report({
              dimensions: [...(segmentDimension ? [segmentDimension] : []), "eventName"],
              metrics: ["eventCount"],
              dateRanges: [{ startDate: args.start_date, endDate: args.end_date }],
              filters: [...filtersFrom(args), { field: "eventName", values: funnelEvents }],
            });
            const buckets = new Map<string, Map<string, number>>();
            for (const row of report.rows) {
              const segment = segmentDimension ? row.dimensions[segmentDimension] ?? "(not set)" : "all";
              const counts = buckets.get(segment) ?? new Map<string, number>();
              counts.set(row.dimensions.eventName ?? "", Number(row.metrics.eventCount ?? 0));
              buckets.set(segment, counts);
            }
            return {
              segments: [...buckets.entries()].map(([segment, counts]) => {
                let previous: number | null = null;
                const steps = funnelEvents.map((event) => {
                  const count = counts.get(event) ?? 0;
                  const rate = previous === null || previous === 0 ? null : count / previous;
                  previous = count;
                  return { event, count, rate_from_previous: rate };
                });
                return { segment, steps };
              }),
            };
          },
        });
        return { content: [{ type: "text" as const, text: JSON.stringify(result) }], structuredContent: result };
      } catch (error) { return errorResult(error); }
    },
  );

  policy("analytics_acquisition");
  options.server.registerTool(
    "analytics_acquisition",
    {
      title: "Traffic acquisition",
      description: "Groups GA4 sessions, users, purchases and booking_total by source, medium and campaign.",
      inputSchema: z.object({ start_date: dateSchema, end_date: dateSchema, ...commonFilterShape }),
      outputSchema: z.object({ rows: z.array(z.record(z.string(), z.union([z.string(), z.number()]))) }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async (args) => {
      try {
        const result = await audited({
          sink: options.audit, tool: "analytics_acquisition", args, provider: "ga4",
          rowsReturned: (output) => output.rows.length,
          execute: async () => {
            assertDateOrder(args.start_date, args.end_date);
            const ga4 = connector();
            const dimensions = ["sessionSource", "sessionMedium", "sessionCampaignName"] as const;
            const dateRanges = [{ startDate: args.start_date, endDate: args.end_date }];
            const key = (row: { dimensions: Record<string, string | undefined> }) =>
              dimensions.map((name) => row.dimensions[name] ?? "").join("\0");

            // Two reports rather than one: an eventName filter would restrict
            // sessions and users to sessions containing a purchase, while an
            // unfiltered booking_total counts the same basket at every funnel
            // step. Traffic and revenue are therefore measured separately and
            // matched on the acquisition dimensions.
            const [traffic, revenue] = await Promise.all([
              ga4.report({
                dimensions: [...dimensions],
                metrics: ["activeUsers", "sessions", "engagedSessions", "ecommercePurchases"],
                dateRanges,
                filters: filtersFrom(args),
              }),
              ga4.report({
                dimensions: [...dimensions],
                metrics: [ga4.bookingTotalMetric],
                dateRanges,
                filters: [...filtersFrom(args), { field: "eventName", values: [ga4.bookingTotalEvent] }],
              }),
            ]);
            const revenueByKey = new Map(
              revenue.rows.map((row) => [key(row), Number(row.metrics[ga4.bookingTotalMetric] ?? 0)]),
            );
            return { rows: traffic.rows.map((row) => ({
              source: row.dimensions.sessionSource ?? "(not set)",
              medium: row.dimensions.sessionMedium ?? "(not set)",
              campaign: row.dimensions.sessionCampaignName ?? "(not set)",
              users: Number(row.metrics.activeUsers ?? 0),
              sessions: Number(row.metrics.sessions ?? 0),
              engaged_sessions: Number(row.metrics.engagedSessions ?? 0),
              purchases: Number(row.metrics.ecommercePurchases ?? 0),
              booking_total: toCurrency(revenueByKey.get(key(row)) ?? 0),
            })) };
          },
        });
        return { content: [{ type: "text" as const, text: JSON.stringify(result) }], structuredContent: result };
      } catch (error) { return errorResult(error); }
    },
  );
}
