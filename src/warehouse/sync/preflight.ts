import type { AppConfig } from "../../config/env.js";
import { BookingsConnector } from "../../connectors/bookings/bookings-connector.js";
import type { ConnectorRegistry } from "../../connectors/registry.js";
import type { WarehouseSyncSource } from "./types.js";

/** The operator must explicitly attest to the production source before a write. */
export async function assertBookingSyncSource(
  config: AppConfig,
  connectors: ConnectorRegistry,
  selected: readonly WarehouseSyncSource[],
): Promise<void> {
  if (!selected.some((source) => source.provider === "bookings")) return;
  if (config.NODE_ENV !== "production" || !config.BOOKINGS_SYNC_PRODUCTION_SOURCE) {
    throw new Error("Booking sync requires NODE_ENV=production and BOOKINGS_SYNC_PRODUCTION_SOURCE=true");
  }
  if (!config.BOOKINGS_EXPECTED_DATABASE) {
    throw new Error("Booking sync requires an explicit BOOKINGS_EXPECTED_DATABASE for this project");
  }
  const bookings = connectors.get<BookingsConnector>("bookings");
  if (!bookings) throw new Error("Bookings connector is missing");
  const actual = await bookings.connectedDatabase();
  if (actual !== config.BOOKINGS_EXPECTED_DATABASE) {
    throw new Error(
      `Booking sync stopped: connected MySQL database is ${actual}, expected ${config.BOOKINGS_EXPECTED_DATABASE}`,
    );
  }
}
