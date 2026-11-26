import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod/v4";
import type { AuditSink } from "../../audit/audit-logger.js";
import { audited } from "../../audit/audit-logger.js";
import type { AppConfig } from "../../config/env.js";
import type { ConnectorRegistry } from "../../connectors/registry.js";
import { defineToolPolicy } from "../../server/permissions.js";

const inputSchema = z.object({
  include_components: z.boolean().default(true).describe("Include each configured connector in the response"),
});

const componentSchema = z.object({
  provider: z.string(),
  status: z.enum(["configured", "not_configured", "unavailable"]),
  ok: z.boolean(),
  message: z.string().optional(),
});

const outputSchema = z.object({
  status: z.enum(["ok", "degraded"]),
  service: z.literal("mcp-marketing"),
  version: z.string(),
  tenant: z.string(),
  timestamp: z.string(),
  components: z.array(componentSchema),
});

export function registerSystemTools(options: {
  server: McpServer;
  config: AppConfig;
  connectors: ConnectorRegistry;
  audit: AuditSink;
}): void {
  defineToolPolicy("marketing_data_health", {
    level: "READ",
    provider: "system",
    requiresExplicitApproval: false,
  });

  options.server.registerTool(
    "marketing_data_health",
    {
      title: "Marketing data health",
      description:
        "Checks whether the marketing data hub is running and reports which provider connectors are configured. It never returns credentials.",
      inputSchema,
      outputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ include_components }) =>
      audited({
        sink: options.audit,
        tool: "marketing_data_health",
        args: { include_components },
        provider: "system",
        execute: async () => {
          const health = include_components ? await options.connectors.health() : [];
          const components = health.map(({ provider, status, ok, message }) => ({
            provider,
            status,
            ok,
            ...(message ? { message } : {}),
          }));
          const output = {
            status: components.some((component) => !component.ok) ? ("degraded" as const) : ("ok" as const),
            service: "mcp-marketing" as const,
            version: "0.1.0",
            tenant: options.config.TENANT_ID,
            timestamp: new Date().toISOString(),
            components,
          };
          return {
            content: [{ type: "text" as const, text: JSON.stringify(output) }],
            structuredContent: output,
          };
        },
      }),
  );
}

