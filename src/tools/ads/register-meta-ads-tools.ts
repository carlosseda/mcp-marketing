import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod/v4";
import { audited, type AuditSink } from "../../audit/audit-logger.js";
import type { AppConfig } from "../../config/env.js";
import { MetaAdsConnector } from "../../connectors/meta/meta-ads-connector.js";
import type { ConnectorRegistry } from "../../connectors/registry.js";
import { defineToolPolicy } from "../../server/permissions.js";

export function registerMetaAdsTools(options: { server: McpServer; config: AppConfig; connectors: ConnectorRegistry; audit: AuditSink }): void {
  const record = z.record(z.string(), z.unknown());
  const maxRows = z.number().int().min(1).max(options.config.META_MAX_ROWS).optional();
  const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true } as const;
  const connector = () => {
    const value = options.connectors.get<MetaAdsConnector>("meta_ads");
    if (!value) throw new Error("Meta Ads connector is unavailable");
    return value;
  };
  const policy = (name: string) => defineToolPolicy(name, { level: "READ", provider: "meta_ads", requiresExplicitApproval: false });
  const errorResult = (error: unknown) => ({ isError: true as const,
    content: [{ type: "text" as const, text: error instanceof Error ? error.message : "Meta Ads request failed" }] });

  policy("meta_ads_account");
  options.server.registerTool("meta_ads_account", {
    title: "Meta advertising account", description: "Verifies access to the configured advertising account and returns its status, currency and timezone.",
    inputSchema: z.object({}), outputSchema: z.object({ account: record }), annotations,
  }, async (args) => {
    try {
      const result = await audited({ sink: options.audit, tool: "meta_ads_account", args, provider: "meta_ads",
        rowsReturned: () => 1, execute: async () => ({ account: await connector().account() }) });
      return { content: [{ type: "text" as const, text: JSON.stringify(result) }], structuredContent: result };
    } catch (error) { return errorResult(error); }
  });

  for (const kind of ["campaigns", "adsets", "ads"] as const) {
    const name = `meta_ads_${kind}`;
    policy(name);
    options.server.registerTool(name, {
      title: `Meta Ads ${kind}`,
      description: `Lists current ${kind} and effective delivery status. Active-only defaults to true. Budgets are in account currency minor units. Active status does not prove impressions or spend; use meta_ads_insights. Truncation is explicit.`,
      inputSchema: z.object({ active_only: z.boolean().default(true), max_rows: maxRows }),
      outputSchema: z.object({ rows: z.array(record), truncated: z.boolean() }), annotations,
    }, async (args) => {
      try {
        const result = await audited({ sink: options.audit, tool: name, args, provider: "meta_ads",
          rowsReturned: (value) => value.rows.length,
          execute: () => connector().entities(kind, args.active_only, args.max_rows) });
        return { content: [{ type: "text" as const, text: JSON.stringify(result) }], structuredContent: result };
      } catch (error) { return errorResult(error); }
    });
  }

  policy("meta_ads_insights");
  options.server.registerTool("meta_ads_insights", {
    title: "Meta Ads performance by platform",
    description: "Returns spend, impressions, clicks and Meta-attributed actions by publisher platform. Filter Instagram or Facebook. Dates follow the ad account timezone. Spend is in major currency units. Action values are provider attribution, not real booking revenue. Reach cannot be summed across rows. Includes historical activity regardless of current campaign status.",
    inputSchema: z.object({ from: z.iso.date(), to: z.iso.date(),
      level: z.enum(["account", "campaign", "adset", "ad"]).default("campaign"),
      platform: z.enum(["all", "instagram", "facebook"]).default("all"),
      daily: z.boolean().default(false), max_rows: maxRows }),
    outputSchema: z.object({ rows: z.array(record), truncated: z.boolean() }), annotations,
  }, async (args) => {
    try {
      const result = await audited({ sink: options.audit, tool: "meta_ads_insights", args, provider: "meta_ads",
        rowsReturned: (value) => value.rows.length,
        execute: () => connector().insights({ from: args.from, to: args.to, level: args.level, platform: args.platform, daily: args.daily,
          ...(args.max_rows === undefined ? {} : { maxRows: args.max_rows }) }) });
      return { content: [{ type: "text" as const, text: JSON.stringify(result) }], structuredContent: result };
    } catch (error) { return errorResult(error); }
  });
}
