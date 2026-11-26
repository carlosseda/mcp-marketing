import type { McpServer } from "@modelcontextprotocol/server";
import type { AppConfig } from "../../src/config/env.js";
import type { ConnectorRegistry } from "../../src/connectors/registry.js";
import type { AuditSink } from "../../src/audit/audit-logger.js";

type ToolResult = { isError?: boolean; structuredContent?: unknown; content?: unknown };
type Handler = (args: Record<string, unknown>) => Promise<ToolResult>;

export function toolHarness(
  register: (options: { server: McpServer; config: AppConfig; connectors: ConnectorRegistry; audit: AuditSink }) => void,
  config: AppConfig,
  connectors: ConnectorRegistry,
) {
  const handlers = new Map<string, Handler>();
  const server = { registerTool(name: string, _schema: unknown, handler: Handler) { handlers.set(name, handler); } };
  register({ server: server as unknown as McpServer, config, connectors, audit: { write() {} } });
  return async <T>(name: string, args: Record<string, unknown>): Promise<T> => {
    const handler = handlers.get(name);
    if (!handler) throw new Error(`No handler: ${name}`);
    const result = await handler(args);
    if (result.isError) throw new Error(JSON.stringify(result.content));
    return result.structuredContent as T;
  };
}
