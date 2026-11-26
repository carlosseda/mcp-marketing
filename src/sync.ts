import "dotenv/config";
import { loadConfig } from "./config/env.js";
import { createConnectorRegistry } from "./connectors/configured-connectors.js";
import { GoogleBigQueryLoadWarehouseWriter } from "./warehouse/sync/bigquery-load-writer.js";
import { GoogleBigQueryWarehouseWriter } from "./warehouse/sync/bigquery-writer.js";
import { WarehouseSyncRunner } from "./warehouse/sync/runner.js";
import { createWarehouseSources } from "./warehouse/sync/sources.js";
import { assertBookingSyncSource } from "./warehouse/sync/preflight.js";

function argumentsFrom(commandLine: readonly string[]) {
  const values: { provider: string; from?: string; to?: string } = { provider: "all" };
  for (let index = 0; index < commandLine.length; index += 1) {
    const argument = commandLine[index]!;
    const separator = argument.indexOf("=");
    const rawName = separator >= 0 ? argument.slice(0, separator) : argument;
    const inlineValue = separator >= 0 ? argument.slice(separator + 1) : undefined;
    if (!rawName.startsWith("--")) throw new Error(`Unknown sync argument: ${argument}`);
    const name = rawName.slice(2);
    const value = inlineValue ?? commandLine[++index];
    if (!value) throw new Error(`Missing value for --${name}`);
    if (name === "provider") values.provider = value;
    else if (name === "from") values.from = value;
    else if (name === "to") values.to = value;
    else throw new Error(`Unknown sync option: --${name}`);
  }
  return values;
}

async function main(): Promise<void> {
  const config = loadConfig();
  if (!config.WAREHOUSE_SYNC_ENABLED) throw new Error("WAREHOUSE_SYNC_ENABLED must be true to run warehouse writes");
  if (!config.GOOGLE_CLOUD_PROJECT) throw new Error("GOOGLE_CLOUD_PROJECT is required for warehouse synchronization");
  const args = argumentsFrom(process.argv.slice(2));
  const connectors = createConnectorRegistry(config);
  const available = createWarehouseSources(connectors);
  const selected = args.provider === "all" ? available : available.filter((source) => source.provider === args.provider);
  if (!selected.length) throw new Error(`No configured sync source matched provider ${args.provider}`);
  const Writer = config.WAREHOUSE_WRITE_MODE === "load" ? GoogleBigQueryLoadWarehouseWriter : GoogleBigQueryWarehouseWriter;
  const writer = new Writer({
    projectId: config.GOOGLE_CLOUD_PROJECT,
    datasetId: config.BIGQUERY_DATASET,
    location: config.BIGQUERY_LOCATION,
    maximumBytesBilled: config.BIGQUERY_MAX_BYTES_BILLED,
    timeoutMs: config.BIGQUERY_TIMEOUT_MS,
    ...(config.WAREHOUSE_GOOGLE_APPLICATION_CREDENTIALS
      ? { keyFilename: config.WAREHOUSE_GOOGLE_APPLICATION_CREDENTIALS }
      : {}),
  });
  const runner = new WarehouseSyncRunner({
    writer,
    overlapDays: config.WAREHOUSE_SYNC_OVERLAP_DAYS,
    initialLookbackDays: config.WAREHOUSE_SYNC_INITIAL_LOOKBACK_DAYS,
  });
  const explicit = {
    ...(args.from ? { from: args.from } : {}),
    ...(args.to ? { to: args.to } : {}),
  };
  const results = [];
  try {
    await assertBookingSyncSource(config, connectors, selected);
    for (const source of selected) {
      const result = await runner.run(source, explicit);
      results.push(result);
      process.stdout.write(`${JSON.stringify({ type: "warehouse_sync", ...result })}\n`);
    }
  } finally {
    // The bookings pool keeps the event loop alive: without this the one-shot
    // unit never exits and the timer's next run finds the job still active.
    await connectors.close();
  }
  if (results.some((result) => result.status === "error")) process.exitCode = 1;
}

main().catch((error) => {
  process.stderr.write(`${JSON.stringify({
    type: "warehouse_sync_startup_error",
    message: error instanceof Error ? error.message : "Unknown sync startup error",
  })}\n`);
  process.exitCode = 1;
});
