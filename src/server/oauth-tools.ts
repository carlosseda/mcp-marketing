import type { McpServer } from "@modelcontextprotocol/server";
import type { AppConfig } from "../config/env.js";

/**
 * The pinned MCP SDK exposes tool `_meta` but not the top-level
 * `securitySchemes` field yet. Include the mirror in the SDK descriptor and
 * add the required top-level field to tools/list responses below.
 */
export function addOAuthToolMetadata(server: McpServer, config: AppConfig): void {
  if (config.AUTH_MODE !== "oauth") return;
  const registerTool = server.registerTool.bind(server);
  const schemes = [{ type: "oauth2", scopes: [config.MCP_OAUTH_REQUIRED_SCOPE] }];

  const decoratedRegisterTool = (
    name: string,
    descriptor: { _meta?: Record<string, unknown> },
    callback: unknown,
  ) => Reflect.apply(registerTool, server, [
    name,
    { ...descriptor, _meta: { ...descriptor._meta, securitySchemes: schemes } },
    callback,
  ]);

  server.registerTool = decoratedRegisterTool as typeof server.registerTool;
}

/** Add OAuth schemes to the wire response until the pinned SDK supports them. */
export async function addOAuthToolDiscovery(response: Response, config: AppConfig): Promise<Response> {
  if (config.AUTH_MODE !== "oauth" || !response.ok ||
      !response.headers.get("content-type")?.includes("application/json")) {
    return response;
  }

  const body: unknown = await response.clone().json();
  if (!body || typeof body !== "object" || !("result" in body) ||
      !body.result || typeof body.result !== "object" || !("tools" in body.result) ||
      !Array.isArray(body.result.tools)) {
    return response;
  }

  const tools = body.result.tools.map((tool: unknown) => {
    if (!tool || typeof tool !== "object") return tool;
    return { ...tool, securitySchemes: [{ type: "oauth2", scopes: [config.MCP_OAUTH_REQUIRED_SCOPE] }] };
  });
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  return new Response(JSON.stringify({ ...body, result: { ...body.result, tools } }), {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
