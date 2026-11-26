import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod/v4";
import type { AuditSink } from "../../audit/audit-logger.js";
import { audited } from "../../audit/audit-logger.js";
import type { AppConfig } from "../../config/env.js";
import { BookingsConnector } from "../../connectors/bookings/bookings-connector.js";
import {
  GoogleAdsConnector,
  flattenGoogleAdsRow,
  type GoogleAdsRecord,
  type GoogleAdsRequest,
} from "../../connectors/google-ads/google-ads-connector.js";
import type { ConnectorRegistry } from "../../connectors/registry.js";
import { defineToolPolicy } from "../../server/permissions.js";
import { CampaignDrafts, campaignPlanSchema } from "./campaign-drafts.js";

const dateSchema = z.iso.date();
const outputRowSchema = z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]));
export const adsApiRequestSchema = z.object({
  path: z.string().regex(/^[A-Za-z][A-Za-z0-9]*(?:\/[A-Za-z0-9_~-]+)*(?::[A-Za-z][A-Za-z0-9]*)?$/),
  method: z.enum(["GET", "POST", "PATCH", "DELETE"]).default("POST"),
  body: z.record(z.string(), z.json()).optional(),
  query: z.record(z.string(), z.string()).optional(),
}).strict().refine(v => v.method !== "GET" || v.body === undefined, "GET requests cannot have a body");
const adsQuerySchema = z.object({ query: z.string().trim().min(1), page_token: z.string().min(1).optional() }).strict();

function validateDates(from: string, to: string): void {
  if (from > to) throw new Error("from must be on or before to");
}

function errorResult(error: unknown) {
  return {
    isError: true as const,
    content: [{ type: "text" as const, text: error instanceof Error ? error.message : "Google Ads request failed" }],
  };
}

function value(row: GoogleAdsRecord, group: string, field: string): unknown {
  const nested = row[group];
  return nested !== null && typeof nested === "object" && !Array.isArray(nested)
    ? (nested as GoogleAdsRecord)[field]
    : undefined;
}

function textValue(value: unknown): string {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return value === null || value === undefined ? "" : String(value);
}

function numeric(value: unknown): number {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function availableClickDates(latestBookingDate: string): string[] {
  const today = new Date();
  const midnight = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  // A reservation may happen days after the click, including before `from`.
  // Search the provider's available history, newest first, stopping once every
  // requested GCLID is resolved. Never query dates outside the last 90 days.
  return Array.from({ length: 90 }, (_, index) => new Date(midnight - index * 86_400_000).toISOString().slice(0, 10))
    .filter(date => date <= latestBookingDate);
}

export function registerAdsTools(options: {
  server: McpServer;
  config: AppConfig;
  connectors: ConnectorRegistry;
  audit: AuditSink;
}): void {
  const connector = () => {
    const result = options.connectors.get<GoogleAdsConnector>("google_ads");
    if (!result) throw new Error("Google Ads connector is unavailable");
    return result;
  };
  const policy = (name: string) => defineToolPolicy(name, { level: "READ", provider: "google_ads", requiresExplicitApproval: false });
  const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true } as const;
  const drafts = new CampaignDrafts(options.config, connector);
  const campaignTools: Array<{ name: string; title: string; schema: z.ZodType; description: string; execute: (args: unknown) => Promise<Record<string, unknown>>; write: boolean }> = [
    { name: "ads_query", title: "Run Google Ads GAQL", schema: adsQuerySchema,
      description: "Run any Google Ads Query Language SELECT against the configured customer. Returns raw provider fields, micros and nextPageToken without the reporting tools' row cap. Pass page_token to retrieve subsequent pages. Includes resource names required for edits. Google permissions, quotas and GAQL rules apply.",
      execute: args => { const a = adsQuerySchema.parse(args); return connector().query(a.query, a.page_token); }, write: false },
    { name: "ads_api_request", title: "Google Ads full REST API access", schema: adsApiRequestSchema,
      description: "Call any endpoint in the configured Google Ads REST API version using existing credentials. Path is version-relative, e.g. customers/1234567890/googleAds:mutate or customers/1234567890/campaignCriteria:mutate. Supports all provider-exposed operations: create, edit, enable, pause, remove, budgets, bidding, negative keywords, assets, conversions, audiences, experiments, planning, batch jobs and account management. Supply the exact Google REST JSON body (updateMask for updates); query holds URL parameters. No draft, confirmation string, paused-only rule or local budget cap is imposed by this tool. GOOGLE_ADS_WRITE_ENABLED and authenticated MCP access are required for non-GET calls. Use validateOnly where supported to check a request first. Responses are raw, including partialFailureError: inspect them before reporting success. Do not automatically retry ambiguous writes; reconcile using ads_query. Only Google-supported API features and authorized accounts are available; UI-only features cannot be called.",
      execute: args => connector().apiRequest(adsApiRequestSchema.parse(args) as GoogleAdsRequest), write: true },
    { name: "ads_get_campaign_config", title: "Google Ads campaign configuration", schema: z.object({ campaign_id: z.string().regex(/^[1-9]\d*$/) }),
      description: "Read campaign settings, bidding, budget, geographic criteria, schedules, ad groups, keywords and ads. Check partial and scope before preparing a translated campaign.",
      execute: (args: unknown) => connector().campaignConfig((args as { campaign_id: string }).campaign_id), write: false },
    { name: "ads_prepare_campaign", title: "Prepare a paused search campaign", schema: campaignPlanSchema,
      description: "Provide explicitly reviewed settings and localized ads and keywords. Validate with Google Ads validateOnly, persist an immutable draft for 30 minutes and return the exact confirmation. Does not create live resources. Budget uses account currency.",
      execute: (args: unknown) => drafts.prepare(campaignPlanSchema.parse(args)), write: false },
    { name: "ads_create_campaign", title: "Create a confirmed paused campaign", schema: z.object({ draft_id: z.uuid(), confirmation: z.string().min(1) }),
      description: "Only call after the user explicitly approves the displayed draft and budget. Pass the exact confirmation from preparation. Creates atomically with campaign PAUSED. Draft is single use; ambiguous outcomes require account reconciliation. Cannot activate or modify existing campaigns.",
      execute: (args: unknown) => { const a = args as { draft_id: string; confirmation: string }; return drafts.create(a.draft_id, a.confirmation); }, write: true },
  ];
  for (const tool of campaignTools) {
    defineToolPolicy(tool.name, { level: tool.write ? "WRITE_HIGH_RISK" : "READ", provider: "google_ads", requiresExplicitApproval: tool.write });
    options.server.registerTool(tool.name, { title: tool.title, description: tool.description, inputSchema: tool.schema,
      annotations: { readOnlyHint: !tool.write, destructiveHint: tool.name === "ads_api_request", idempotentHint: ["ads_get_campaign_config", "ads_query"].includes(tool.name), openWorldHint: true } }, async (args: unknown) => {
      try {
        const result = await audited({ sink: options.audit, tool: tool.name, args, provider: "google_ads", execute: () => tool.execute(args) });
        return { content: [{ type: "text" as const, text: JSON.stringify(result) }], structuredContent: result };
      } catch (error) { return errorResult(error); }
    });
  }
  const commonInput = {
    from: dateSchema,
    to: dateSchema,
    max_rows: z.number().int().min(1).max(options.config.GOOGLE_ADS_MAX_ROWS).optional(),
  } as const;
  const rowsOutput = z.object({ rows: z.array(outputRowSchema) });

  const registerRowsTool = (
    name: "ads_campaigns" | "ads_keywords" | "ads_search_terms" | "ads_locations",
    title: string,
    description: string,
    execute: (ads: GoogleAdsConnector, args: { from: string; to: string; max_rows?: number | undefined }) => Promise<GoogleAdsRecord[]>,
  ) => {
    policy(name);
    options.server.registerTool(
      name,
      { title, description, inputSchema: z.object(commonInput), outputSchema: rowsOutput, annotations },
      async (args) => {
        try {
          const result = await audited({
            sink: options.audit, tool: name, args, provider: "google_ads",
            rowsReturned: (response) => response.rows.length,
            execute: async () => {
              validateDates(args.from, args.to);
              return { rows: (await execute(connector(), args)).map(flattenGoogleAdsRow) };
            },
          });
          return { content: [{ type: "text" as const, text: JSON.stringify(result) }], structuredContent: result };
        } catch (error) { return errorResult(error); }
      },
    );
  };

  policy("ads_overview");
  options.server.registerTool(
    "ads_overview",
    {
      title: "Google Ads overview",
      description: "Returns account-level impressions, clicks, CTR, cost and Google Ads conversion metrics. Google conversion value is not treated as real booking revenue.",
      inputSchema: z.object({ from: dateSchema, to: dateSchema }),
      outputSchema: z.object({ rows: z.array(outputRowSchema), commercial_revenue_source: z.literal("bookings") }),
      annotations,
    },
    async (args) => {
      try {
        const result = await audited({
          sink: options.audit, tool: "ads_overview", args, provider: "google_ads",
          rowsReturned: (response) => response.rows.length,
          execute: async () => {
            validateDates(args.from, args.to);
            return { rows: (await connector().overview(args.from, args.to)).map(flattenGoogleAdsRow), commercial_revenue_source: "bookings" as const };
          },
        });
        return { content: [{ type: "text" as const, text: JSON.stringify(result) }], structuredContent: result };
      } catch (error) { return errorResult(error); }
    },
  );

  registerRowsTool("ads_campaigns", "Google Ads campaigns", "Returns campaign status, channel, bidding strategy, cost, clicks and conversion metrics.",
    (ads, args) => ads.campaigns(args.from, args.to, args.max_rows));
  registerRowsTool("ads_keywords", "Google Ads keywords", "Returns keyword and match-type performance grouped by campaign and ad group.",
    (ads, args) => ads.keywords(args.from, args.to, args.max_rows));
  registerRowsTool("ads_search_terms", "Google Ads search terms", "Returns campaign search terms and objective cost, click and conversion measurements.",
    (ads, args) => ads.searchTerms(args.from, args.to, args.max_rows));
  registerRowsTool("ads_locations", "Google Ads user locations", "Returns Google Ads performance by the user's physical country location and targeting status.",
    (ads, args) => ads.locations(args.from, args.to, args.max_rows));

  policy("ads_conversion_performance");
  options.server.registerTool(
    "ads_conversion_performance",
    {
      title: "Google Ads commercial conversion performance",
      description: "Combines Ads cost with real bookings and booking_total. Uses exact GCLID mapping where Google permits it and campaign-name fallback otherwise.",
      inputSchema: z.object(commonInput),
      outputSchema: z.object({
        rows: z.array(outputRowSchema),
        partial: z.boolean(),
        warnings: z.array(z.string()),
        booking_total_is_source_of_truth: z.literal(true),
      }),
      annotations,
    },
    async (args) => {
      try {
        const result = await audited({
          sink: options.audit, tool: "ads_conversion_performance", args, provider: "google_ads+bookings",
          rowsReturned: (response) => response.rows.length,
          execute: async () => {
            validateDates(args.from, args.to);
            const ads = connector();
            const bookings = options.connectors.get<BookingsConnector>("bookings");
            const [campaignResult, bookingResult] = await Promise.allSettled([
              ads.campaigns(args.from, args.to, args.max_rows),
              bookings
                ? bookings.adsAttribution(args.from, args.to, args.max_rows)
                : Promise.reject(new Error("Bookings connector is unavailable")),
            ]);
            if (campaignResult.status === "rejected") throw campaignResult.reason;
            const warnings: string[] = [];
            if (bookingResult.status === "rejected") warnings.push(`Bookings: ${bookingResult.reason instanceof Error ? bookingResult.reason.message : "request failed"}`);
            const bookingRows = bookingResult.status === "fulfilled" ? bookingResult.value : [];
            const bookingsTruncated = Boolean(bookings && bookingRows.length >= Math.min(args.max_rows ?? bookings.maxRows, bookings.maxRows));
            if (bookingsTruncated) warnings.push("Booking attribution may be truncated; commercial totals are unavailable. Reduce the range or increase BOOKINGS_MAX_ROWS.");
            const campaignsTruncated = campaignResult.value.length >= Math.min(args.max_rows ?? ads.maxRows, ads.maxRows);
            if (campaignsTruncated) warnings.push("Campaign rows may be truncated; reduce the range or increase GOOGLE_ADS_MAX_ROWS.");
            const dates = [...new Set(bookingRows
              .filter((row) => textValue(row.gclid).length > 0)
              .map((row) => textValue(row.booking_date))
              .filter((date) => /^\d{4}-\d{2}-\d{2}$/.test(date)))];
            const pendingGclids = new Set(bookingRows.map(row => row.gclid).filter(Boolean));
            const clickMap = new Map<string, { id: string; name: string }>();
            const deadline = performance.now() + options.config.GOOGLE_ADS_TIMEOUT_MS;
            for (const date of availableClickDates(dates.sort().at(-1) ?? "")) {
              if (!pendingGclids.size) break;
              if (performance.now() >= deadline) {
                warnings.push("GCLID lookup reached its time budget; unresolved attribution remains partial.");
                break;
              }
              try {
                const clickRows = await ads.clicksForDate(date, options.config.GOOGLE_ADS_MAX_ROWS);
                if (clickRows.length >= ads.maxRows) warnings.push(`GCLID mapping ${date} may be truncated.`);
                for (const row of clickRows) {
                  const gclid = textValue(value(row, "clickView", "gclid"));
                  const id = textValue(value(row, "campaign", "id"));
                  if (pendingGclids.has(gclid) && id) {
                    clickMap.set(gclid, { id, name: textValue(value(row, "campaign", "name")) });
                    pendingGclids.delete(gclid);
                  }
                }
              } catch (error) {
                warnings.push(`GCLID mapping ${date}: ${error instanceof Error ? error.message : "request failed"}`);
                break;
              }
            }
            if (pendingGclids.size) warnings.push(`${pendingGclids.size} GCLID(s) could not be resolved within the available click history; any campaign-name attribution is a fallback.`);
            const campaignRows = campaignResult.value.map(flattenGoogleAdsRow);
            const campaignByName = new Map<string, string>();
            for (const row of campaignRows) {
              const name = textValue(row.campaign_name).toLowerCase();
              // Duplicate campaign names cannot identify a campaign safely.
              campaignByName.set(name, campaignByName.has(name) ? "" : textValue(row.campaign_id));
            }
            let attributionUnresolved = false;
            const commercial = new Map<string, { campaignId: string; campaignName: string; bookings: number; bookingTotal: number; exact: number; fallback: number }>();
            for (const row of bookingRows) {
              const gclid = textValue(row.gclid);
              const mapped = gclid ? clickMap.get(gclid) : undefined;
              const bookingCampaign = textValue(row.campaign);
              const fallbackId = campaignByName.get(bookingCampaign.toLowerCase()) ?? "";
              const campaignId = mapped?.id || fallbackId;
              if (!campaignId) attributionUnresolved = true;
              const campaignName = mapped?.name || bookingCampaign || "(unattributed)";
              const key = campaignId ? `id:${campaignId}` : `name:${campaignName.toLowerCase()}`;
              const aggregate = commercial.get(key) ?? { campaignId, campaignName, bookings: 0, bookingTotal: 0, exact: 0, fallback: 0 };
              aggregate.bookings += numeric(row.bookings);
              aggregate.bookingTotal += numeric(row.booking_total);
              if (mapped) aggregate.exact += numeric(row.bookings); else aggregate.fallback += numeric(row.bookings);
              commercial.set(key, aggregate);
            }

            if (attributionUnresolved) warnings.push("Some bookings have no unambiguous Ads campaign; campaign commercial totals are unavailable.");
            const commercialAvailable = bookingResult.status === "fulfilled" && !bookingsTruncated && !attributionUnresolved;

            const consumed = new Set<string>();
            const rows: Array<Record<string, string | number | boolean | null>> = campaignRows.map((row) => {
              const id = textValue(row.campaign_id);
              const name = textValue(row.campaign_name);
              const key = id ? `id:${id}` : `name:${name.toLowerCase()}`;
              const totals = commercial.get(key) ?? { bookings: 0, bookingTotal: 0, exact: 0, fallback: 0 };
              consumed.add(key);
              const cost = numeric(row.metrics_cost);
              return {
                ...row,
                real_bookings: commercialAvailable ? totals.bookings : null,
                booking_total: commercialAvailable ? totals.bookingTotal : null,
                real_cpa: commercialAvailable && totals.bookings > 0 ? cost / totals.bookings : null,
                real_roas: commercialAvailable && cost > 0 ? totals.bookingTotal / cost : null,
                gclid_matched_bookings: commercialAvailable ? totals.exact : null,
                campaign_fallback_bookings: commercialAvailable ? totals.fallback : null,
              };
            });
            for (const [key, totals] of commercial) {
              if (consumed.has(key)) continue;
              rows.push({
                campaign_id: totals.campaignId,
                campaign_name: totals.campaignName,
                metrics_cost: null,
                real_bookings: bookingsTruncated ? null : totals.bookings,
                booking_total: bookingsTruncated ? null : totals.bookingTotal,
                real_cpa: null,
                real_roas: null,
                gclid_matched_bookings: bookingsTruncated ? null : totals.exact,
                campaign_fallback_bookings: bookingsTruncated ? null : totals.fallback,
                ads_campaign_row_missing: true,
              });
            }
            return {
              rows,
              partial: warnings.length > 0,
              warnings,
              booking_total_is_source_of_truth: true as const,
            };
          },
        });
        return { content: [{ type: "text" as const, text: JSON.stringify(result) }], structuredContent: result };
      } catch (error) { return errorResult(error); }
    },
  );
}
