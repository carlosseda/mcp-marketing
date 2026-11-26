import { createMcpExpressApp } from "@modelcontextprotocol/express";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { createMcpHandler } from "@modelcontextprotocol/server";
import type { AuditSink } from "../audit/audit-logger.js";
import type { AppConfig } from "../config/env.js";
import type { ConnectorRegistry } from "../connectors/registry.js";
import { createAuthMiddleware, oauthProtectedResourceMetadata, type OAuthTokenVerifier } from "../security/auth.js";
import { buildMcpServer } from "./mcp.js";
import { addOAuthToolDiscovery } from "./oauth-tools.js";

export function createApp(dependencies: {
  config: AppConfig;
  connectors: ConnectorRegistry;
  audit: AuditSink;
  oauthVerifier?: OAuthTokenVerifier;
}) {
  const { config } = dependencies;
  const app = createMcpExpressApp({
    host: config.HOST,
    allowedHosts: config.ALLOWED_HOSTS,
    allowedOrigins: config.ALLOWED_ORIGINS,
  });

  app.disable("x-powered-by");

  app.get("/healthz", (_request, response) => {
    response.status(200).json({ status: "ok", service: "mcp-marketing" });
  });

  app.get("/readyz", async (_request, response) => {
    const connectors = await dependencies.connectors.health();
    response.status(200).json({
      status: "ready",
      configuredConnectors: connectors.filter((connector) => connector.status === "configured").length,
    });
  });

  app.get("/.well-known/oauth-protected-resource", (_request, response) => {
    const metadata = oauthProtectedResourceMetadata(config);
    if (!metadata) {
      response.status(404).end();
      return;
    }
    response.set("Cache-Control", "public, max-age=300").json(metadata);
  });

  const handler = createMcpHandler(() => buildMcpServer(dependencies), { legacy: "reject" });
  if (config.AUTH_MODE === "oauth") {
    const originalFetch = handler.fetch;
    handler.fetch = async (request, options) => {
      const response = await originalFetch(request, options);
      return request.headers.get("Mcp-Method") === "tools/list"
        ? addOAuthToolDiscovery(response, config)
        : response;
    };
  }
  const nodeHandler = toNodeHandler(handler);
  const authenticate = createAuthMiddleware(config, dependencies.oauthVerifier);

  app.all(config.MCP_PATH, authenticate, (request, response) => {
    void nodeHandler(request, response, request.body).catch((error: unknown) => {
      process.stderr.write(
        `${JSON.stringify({
          type: "mcp_request_error",
          message: error instanceof Error ? error.message : "Unknown MCP request failure",
        })}\n`,
      );
      if (!response.headersSent) {
        response.status(500).json({ error: "internal_server_error" });
      }
    });
  });

  return app;
}

