import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod/v4";
import { audited, type AuditSink } from "../../audit/audit-logger.js";
import type { AppConfig } from "../../config/env.js";
import { LinkedInMemberConnector, memberPostMetrics, type MemberPostMetric } from "../../connectors/linkedin/linkedin-member-connector.js";
import type { ConnectorRegistry } from "../../connectors/registry.js";
import { defineToolPolicy } from "../../server/permissions.js";

export function registerLinkedInMemberTools(options: { server: McpServer; config: AppConfig; connectors: ConnectorRegistry; audit: AuditSink }): void {
  const connector = () => {
    const value = options.connectors.get<LinkedInMemberConnector>("linkedin_member");
    if (!value) throw new Error("Personal LinkedIn connector is unavailable");
    return value;
  };
  function register(name: string, description: string, schema: z.ZodObject,
    execute: (args: Record<string, unknown>) => Promise<Record<string, unknown>>) {
    defineToolPolicy(name, { level: "READ", provider: "linkedin_member", requiresExplicitApproval: false });
    options.server.registerTool(name, { title: name.replaceAll("_", " "), description, inputSchema: schema,
      outputSchema: z.record(z.string(), z.unknown()),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true } }, async args => {
      try {
        const result = await audited({ sink: options.audit, tool: name, provider: "linkedin_member", args, execute: () => execute(args),
          rowsReturned: value => Array.isArray(value.rows) ? value.rows.length : 1 });
        return { content: [{ type: "text" as const, text: JSON.stringify(result) }], structuredContent: result };
      } catch (error) {
        return { isError: true, content: [{ type: "text" as const, text: error instanceof Error ? error.message : "LinkedIn member request failed" }] };
      }
    });
  }
  const dates = { from: z.iso.date().optional(), to: z.iso.date().optional() };
  const range = (args: Record<string, unknown>) => ({
    ...(typeof args.from === "string" ? { from: args.from } : {}), ...(typeof args.to === "string" ? { to: args.to } : {}),
  });
  register("linkedin_member_profile", "Reads the authenticated personal profile and verifies the configured identity. Separate from the company Page.",
    z.object({}), async () => ({ profile: await connector().profile() }));
  register("linkedin_member_post_statistics", "Reads analytics for the authenticated member's posts. Does not list posts or expose another person's data. Dates are inclusive UTC. DAILY requires dates within the configured row cap; some metrics support TOTAL only. Provider lifetime retention is limited.",
    z.object({ ...dates, metric: z.enum(memberPostMetrics).default("IMPRESSION"), aggregation: z.enum(["TOTAL", "DAILY"]).default("TOTAL") }),
    args => connector().postStatistics({ ...range(args), metric: (args.metric ?? "IMPRESSION") as MemberPostMetric,
      aggregation: (args.aggregation ?? "TOTAL") as "TOTAL" | "DAILY" }));
  register("linkedin_member_followers_statistics", "Reads lifetime or daily follower counts for the authenticated personal profile. Supply both UTC dates or neither. Do not sum daily follower counts.",
    z.object(dates), args => connector().followers(range(args)));
}
