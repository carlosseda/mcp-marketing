import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config/env.js";
import { BookingsConnector, type BookingsAdapter } from "../src/connectors/bookings/bookings-connector.js";
import { ConnectorRegistry } from "../src/connectors/registry.js";
import { assertBookingSyncSource } from "../src/warehouse/sync/preflight.js";
import type { WarehouseSyncSource } from "../src/warehouse/sync/types.js";

function setup(databaseName: string) {
  const config = loadConfig({
    NODE_ENV: "production",
    AUTH_MODE: "bearer",
    MCP_BEARER_TOKEN: "x".repeat(32),
    BOOKINGS_DATABASE_URL: "mysql://readonly:secret@localhost/local_database",
    BOOKINGS_EXPECTED_DATABASE: "app_database",
    BOOKINGS_SYNC_PRODUCTION_SOURCE: "true",
  });
  const adapter: BookingsAdapter = {
    async select() { return [{ database_name: databaseName }]; },
  };
  const connectors = new ConnectorRegistry();
  connectors.register(new BookingsConnector({ config, adapter }));
  const selected = [{ provider: "bookings" }] as WarehouseSyncSource[];
  return { config, connectors, selected };
}

describe("booking warehouse preflight", () => {
  it("blocks a local sync even when the clone has the production database name", async () => {
    const options = setup("app_database");
    const localConfig = loadConfig({
      NODE_ENV: "development",
      AUTH_MODE: "none",
      BOOKINGS_SYNC_PRODUCTION_SOURCE: "false",
    });
    await expect(assertBookingSyncSource(localConfig, options.connectors, options.selected))
      .rejects.toThrow(/BOOKINGS_SYNC_PRODUCTION_SOURCE=true/);
  });

  it("blocks a local clone before warehouse writes", async () => {
    const options = setup("local_database");
    await expect(assertBookingSyncSource(options.config, options.connectors, options.selected))
      .rejects.toThrow(/connected MySQL database is local_database, expected app_database/);
  });

  it("allows the configured production schema", async () => {
    const options = setup("app_database");
    await expect(assertBookingSyncSource(options.config, options.connectors, options.selected)).resolves.toBeUndefined();
  });

  it("requires a project-specific expected database before accessing MySQL", async () => {
    const options = setup("app_database");
    const config = loadConfig({
      NODE_ENV: "production", AUTH_MODE: "bearer", MCP_BEARER_TOKEN: "x".repeat(32),
      BOOKINGS_SYNC_PRODUCTION_SOURCE: "true", BOOKINGS_EXPECTED_DATABASE: "",
    });
    await expect(assertBookingSyncSource(config, options.connectors, options.selected))
      .rejects.toThrow(/explicit BOOKINGS_EXPECTED_DATABASE/);
  });
});
