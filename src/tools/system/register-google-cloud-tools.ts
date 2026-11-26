import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod/v4";
import { audited, type AuditSink } from "../../audit/audit-logger.js";
import type { AppConfig } from "../../config/env.js";
import type { ConnectorRegistry } from "../../connectors/registry.js";
import { GoogleCloudConnector } from "../../connectors/google-cloud/google-cloud-connector.js";
import { defineToolPolicy } from "../../server/permissions.js";

export function registerGoogleCloudTools(options: { server: McpServer; config: AppConfig; connectors: ConnectorRegistry; audit: AuditSink }): void {
  const service = z.object({ name: z.string(), service_name: z.string(), title: z.string().nullable(), state: z.string() });
  const identity = { project_id: z.string(), project_number: z.string(), checked_at: z.string(), access_note: z.string() };
  const connector = () => {
    const connector = options.connectors.get<GoogleCloudConnector>("google_cloud");
    if (!connector) throw new Error("Google Cloud connector unavailable");
    return connector;
  };
  function register(name: string, description: string, inputSchema: z.ZodObject, outputSchema: z.ZodObject, execute: (args: Record<string, unknown>) => Promise<Record<string, unknown>>) {
    defineToolPolicy(name, { provider: "google_cloud", level: "READ", requiresExplicitApproval: false });
    options.server.registerTool(name, { title: name.replaceAll("_", " "), description, inputSchema, outputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true } }, async args => {
      try {
        const result = await audited({ sink: options.audit, tool: name, args, provider: "google_cloud", execute: () => execute(args) });
        return { structuredContent: result, content: [{ type: "text" as const, text: JSON.stringify(result) }] };
      } catch (error) { return { isError: true, content: [{ type: "text" as const, text: error instanceof Error ? error.message : "Google Cloud query failed" }] }; }
    });
  }
  register("google_cloud_apis", "Lists service names and enabled/disabled states in the configured Google Cloud project. Never enables services, changes quotas or grants access. Enabled APIs do not prove access to marketing accounts or website data. Inspect truncated.",
    z.object({ enabled_only: z.boolean().default(true), max_rows: z.number().int().min(1).max(500).default(100) }),
    z.object({ ...identity, services: z.array(service), truncated: z.boolean() }),
    args => connector().services(typeof args.max_rows === "number" ? args.max_rows : 100, args.enabled_only !== false));
  register("google_cloud_api", "Reads the enabled/disabled state of one googleapis.com service in the configured project. Does not enable services or return credentials.",
    z.object({ service_name: z.string().regex(/^[a-z0-9][a-z0-9.-]*\.googleapis\.com$/) }), z.object({ ...identity, service }),
    args => connector().service(String(args.service_name)));
}
