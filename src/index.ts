import "dotenv/config";
import { JsonConsoleAuditSink } from "./audit/audit-logger.js";
import { loadConfig } from "./config/env.js";
import { createConnectorRegistry } from "./connectors/configured-connectors.js";
import { createApp } from "./server/app.js";

const config = loadConfig();
const connectors = createConnectorRegistry(config);
const audit = new JsonConsoleAuditSink();
const app = createApp({ config, connectors, audit });

const httpServer = app.listen(config.PORT, config.HOST, () => {
  process.stdout.write(
    `${JSON.stringify({
      type: "startup",
      service: "mcp-marketing",
      address: `http://${config.HOST}:${config.PORT}${config.MCP_PATH}`,
      authMode: config.AUTH_MODE,
    })}\n`,
  );
});

function shutdown(signal: string): void {
  process.stdout.write(`${JSON.stringify({ type: "shutdown", signal })}\n`);
  httpServer.close((error) => {
    if (error) {
      process.stderr.write(`${JSON.stringify({ type: "shutdown_error", message: error.message })}\n`);
      process.exitCode = 1;
    }
  });
}

process.once("SIGINT", () => shutdown("SIGINT"));
process.once("SIGTERM", () => shutdown("SIGTERM"));
