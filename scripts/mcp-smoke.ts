/**
 * Manual smoke test: drives the running MCP server with a real MCP client over
 * Streamable HTTP, so a connector is only ever reported as working when the
 * provider actually answered.
 *
 *   npm run smoke -- tools
 *   npm run smoke -- resources
 *   npm run smoke -- health
 *   npm run smoke -- call analytics_overview start_date=2026-09-01 end_date=2026-09-19
 *
 * Tool arguments are key=value pairs, or a single JSON object. Prefer the pairs
 * on Windows: PowerShell strips the inner quotes of a JSON argument on its way
 * through npm, which leaves the script with something that is no longer JSON.
 */
import "dotenv/config";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

const endpoint =
  process.env.MCP_SMOKE_URL ??
  `http://${process.env.HOST ?? "127.0.0.1"}:${process.env.PORT ?? "3000"}${process.env.MCP_PATH ?? "/mcp"}`;

function authHeaders(): Record<string, string> {
  const token = process.env.MCP_BEARER_TOKEN;
  if (process.env.AUTH_MODE === "none") return {};
  if (!token) {
    throw new Error("Set MCP_BEARER_TOKEN (or AUTH_MODE=none for a local unauthenticated run).");
  }
  return { Authorization: `Bearer ${token}` };
}

function print(label: string, value: unknown): void {
  process.stdout.write(`${label}\n${JSON.stringify(value, null, 2)}\n\n`);
}

/**
 * Accepts either one JSON object or a list of key=value pairs. A value is sent
 * as JSON when it parses as such (numbers, booleans, arrays), otherwise as the
 * literal string, so dates and campaign names need no quoting.
 */
function parseArguments(parts: string[]): Record<string, unknown> {
  if (parts.length === 0) return {};
  if (parts[0]!.startsWith("{")) return JSON.parse(parts.join(" ")) as Record<string, unknown>;

  return Object.fromEntries(
    parts.map((part) => {
      const separator = part.indexOf("=");
      if (separator < 1) {
        throw new Error(`Expected key=value, received "${part}".`);
      }
      const key = part.slice(0, separator);
      const raw = part.slice(separator + 1);
      try {
        return [key, JSON.parse(raw) as unknown];
      } catch {
        return [key, raw];
      }
    }),
  );
}

async function main(): Promise<number> {
  const [command = "health", toolName, ...rawArguments] = process.argv.slice(2);
  const client = new Client(
    { name: "mcp-marketing-smoke", version: "0.1.0" },
    // Pinned: the server implements MCP 2026-07-28 only, and a silent fallback
    // to the legacy handshake would hide exactly the drift this test looks for.
    { versionNegotiation: { mode: { pin: "2026-07-28" } } },
  );
  const transport = new StreamableHTTPClientTransport(new URL(endpoint), {
    requestInit: { headers: authHeaders() },
  });

  await client.connect(transport);
  process.stdout.write(`connected to ${endpoint}\n\n`);

  try {
    if (command === "tools") {
      const { tools } = await client.listTools();
      print(`tools (${tools.length})`, tools.map((tool) => ({ name: tool.name, title: tool.title })));
      return 0;
    }

    if (command === "resources") {
      const { resources } = await client.listResources();
      for (const resource of resources) {
        const contents = await client.readResource({ uri: resource.uri });
        print(resource.uri, contents.contents.map((entry) => ("text" in entry ? JSON.parse(String(entry.text)) : entry)));
      }
      return 0;
    }

    const name = command === "health" ? "marketing_data_health" : toolName;
    if (command !== "call" && command !== "health") {
      process.stderr.write(`Unknown command "${command}". Use tools, resources, health or call.\n`);
      return 2;
    }
    if (!name) {
      process.stderr.write("Usage: npm run smoke -- call <tool_name> [key=value ...]\n");
      return 2;
    }

    const args = command === "health" ? { include_components: true } : parseArguments(rawArguments);
    const result = await client.callTool({ name, arguments: args });
    print(`${name} ${result.isError ? "FAILED" : "ok"}`, result.structuredContent ?? result.content);
    return result.isError ? 1 : 0;
  } finally {
    await client.close();
  }
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
