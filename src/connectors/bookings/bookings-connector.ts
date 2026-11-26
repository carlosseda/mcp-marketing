import mysql, { type Pool, type RowDataPacket } from "mysql2/promise";
import type { AppConfig } from "../../config/env.js";
import { ConnectorNotConfiguredError } from "../errors.js";
import type { Connector, ConnectorDescriptor } from "../types.js";

export type BookingFilters = {
  from: string;
  to: string;
  pack?: string | undefined;
  source?: string | undefined;
  campaign?: string | undefined;
  channel?: string | undefined;
};

export type AdsBookingAttributionRow = {
  booking_date: unknown;
  campaign: string;
  gclid: string;
  bookings: number;
  booking_total: number;
};

export type BookingWarehouseRow = Record<string, unknown>;

type SqlParameter = string | number | boolean | Date | null;

export interface BookingsAdapter {
  select(sql: string, parameters: readonly SqlParameter[], timeoutMs: number): Promise<readonly Record<string, unknown>[]>;
  /** Releases the connection pool. A one-shot process never exits without it. */
  close?(): Promise<void>;
}

export class MySqlBookingsAdapter implements BookingsAdapter {
  readonly #pool: Pool;

  constructor(databaseUrl: string) {
    this.#pool = mysql.createPool({
      uri: databaseUrl,
      connectionLimit: 5,
      maxIdle: 5,
      idleTimeout: 60_000,
      waitForConnections: true,
      queueLimit: 20,
      multipleStatements: false,
      decimalNumbers: true,
      timezone: "Z",
    });
  }

  async select(sql: string, parameters: readonly SqlParameter[], timeoutMs: number) {
    const connection = await this.#pool.getConnection();
    let transactionStarted = false;
    try {
      await connection.query("START TRANSACTION READ ONLY");
      transactionStarted = true;
      const [rows] = await connection.execute<RowDataPacket[]>({ sql, timeout: timeoutMs }, [...parameters]);
      await connection.commit();
      transactionStarted = false;
      return rows as Record<string, unknown>[];
    } finally {
      if (transactionStarted) await connection.rollback().catch(() => undefined);
      connection.release();
    }
  }

  async close(): Promise<void> {
    await this.#pool.end();
  }
}

/**
 * Optional booking adapter contract, documented in docs/ADAPTING.md.
 * Map a project's schema to this contract before configuring the connector.
 * Attribution fields live on the booking row and counts use the primary key
 * because transaction IDs can be absent on offline or historical bookings.
 *
 * `source` is the channel the business records (instagram, telephone, web). It
 * is NOT the UTM source. Both are exposed separately and never merged.
 */
const BOOKING_COLUMNS = `
  b.id AS booking_id,
  b.reference,
  b.transactionId AS transaction_id,
  b.bookingDateTime AS booking_date,
  b.startDateTime AS reservation_date,
  b.language,
  COALESCE(b.pack, o.reference) AS pack,
  b.bookingTotal AS booking_total,
  b.numberOfParticipants AS participants,
  b.source AS channel,
  b.utmSource AS utm_source,
  b.utmMedium AS utm_medium,
  b.utmCampaign AS utm_campaign,
  b.utmContent AS utm_content,
  b.utmTerm AS utm_term,
  b.gclid,
  b.fbclid,
  b.landingPage AS landing_page,
  b.referrer,
  b.cancelled`;

/**
 * Soft-deleted rows are never business records, and cancelled ones are never
 * revenue: both stay out of every total, and cancellations are reported as a
 * separate count so they remain visible rather than silently dropped.
 */
const LIVE_ROWS = "b.deletedAt IS NULL";

function where(filters: BookingFilters) {
  const clauses = [
    LIVE_ROWS,
    "b.cancelled = 0",
    "b.bookingDateTime >= ?",
    "b.bookingDateTime < DATE_ADD(?, INTERVAL 1 DAY)",
  ];
  const parameters: SqlParameter[] = [filters.from, filters.to];
  const add = (condition: string, value: string | undefined) => {
    if (value) {
      clauses.push(condition);
      parameters.push(value);
    }
  };
  add("COALESCE(b.pack, o.reference) = ?", filters.pack);
  add("b.utmSource = ?", filters.source);
  add("b.utmCampaign = ?", filters.campaign);
  add("b.source = ?", filters.channel);
  return { clause: clauses.join(" AND "), parameters };
}

function number(value: unknown): number {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** Money is reported to the cent. MySQL AVG returns values such as 41.666667,
 *  which read as false precision once they reach a report. */
function money(value: unknown): number {
  return Math.round(number(value) * 100) / 100;
}

export class BookingsConnector implements Connector {
  readonly descriptor: ConnectorDescriptor;
  readonly #adapter: BookingsAdapter | undefined;
  readonly #bookingsTable: string;
  readonly #timeoutMs: number;
  readonly maxRows: number;

  constructor(options: { config: AppConfig; adapter?: BookingsAdapter }) {
    this.#adapter = options.adapter;
    this.#bookingsTable = options.config.BOOKINGS_TABLE;
    this.#timeoutMs = options.config.BOOKINGS_TIMEOUT_MS;
    this.maxRows = options.config.BOOKINGS_MAX_ROWS;
    this.descriptor = {
      provider: "bookings",
      status: options.config.BOOKINGS_DATABASE_URL && options.adapter ? "configured" : "not_configured",
      permissions: ["read"],
      accountName: options.config.TENANT_NAME,
    };
  }

  async healthCheck(): Promise<{ ok: boolean; message?: string }> {
    return this.descriptor.status === "configured"
      ? { ok: true }
      : { ok: false, message: "BOOKINGS_DATABASE_URL not configured" };
  }

  async close(): Promise<void> {
    await this.#adapter?.close?.();
  }

  /** Confirm the schema selected by MySQL before a warehouse write can begin. */
  async connectedDatabase(): Promise<string> {
    const rows = await this.#requireAdapter().select("SELECT DATABASE() AS database_name", [], this.#timeoutMs);
    const name = rows[0]?.database_name;
    if (typeof name !== "string" || !name) throw new Error("MySQL did not report a selected database");
    return name;
  }

  #requireAdapter(): BookingsAdapter {
    if (!this.#adapter) throw new ConnectorNotConfiguredError("bookings");
    return this.#adapter;
  }

  #source(): string {
    return `\`${this.#bookingsTable}\` b
         LEFT JOIN \`booking_options\` o ON o.id = b.bookingOptionId`;
  }

  async overview(filters: BookingFilters) {
    const condition = where(filters);
    const adapter = this.#requireAdapter();
    const [totals, cancelled] = await Promise.all([
      adapter.select(
        `SELECT COUNT(*) AS bookings,
                COALESCE(SUM(b.bookingTotal), 0) AS booking_total,
                COALESCE(AVG(b.bookingTotal), 0) AS average_booking,
                COALESCE(SUM(b.numberOfParticipants), 0) AS participants
           FROM ${this.#source()}
          WHERE ${condition.clause}`,
        condition.parameters,
        this.#timeoutMs,
      ),
      adapter.select(
        `SELECT COUNT(*) AS cancelled_bookings
           FROM \`${this.#bookingsTable}\` b
          WHERE ${LIVE_ROWS} AND b.cancelled = 1
            AND b.bookingDateTime >= ? AND b.bookingDateTime < DATE_ADD(?, INTERVAL 1 DAY)`,
        [filters.from, filters.to],
        this.#timeoutMs,
      ),
    ]);
    const row = totals[0] ?? {};
    return {
      bookings: number(row.bookings),
      booking_total: money(row.booking_total),
      average_booking: money(row.average_booking),
      participants: number(row.participants),
      cancelled_bookings: number(cancelled[0]?.cancelled_bookings),
    };
  }

  /**
   * Accepts a Stripe transaction id, the business reference or the uuid, because
   * telephone and historical bookings carry no transaction id at all.
   */
  async detail(identifier: string) {
    const rows = await this.#requireAdapter().select(
      `SELECT ${BOOKING_COLUMNS},
              b.cancelledReason AS cancelled_reason,
              p.paymentIntentId AS payment_intent,
              p.currency,
              p.paymentStatus AS payment_status
         FROM ${this.#source()}
         LEFT JOIN \`booking_deposit_payments\` p ON p.bookingId = b.id AND p.deletedAt IS NULL
        WHERE ${LIVE_ROWS}
          AND (b.transactionId = ? OR b.reference = ? OR b.uuid = ?)
        LIMIT 1`,
      [identifier, identifier, identifier],
      this.#timeoutMs,
    );
    return rows[0] ?? null;
  }

  async attribution(filters: BookingFilters, maxRows?: number) {
    const condition = where(filters);
    const limit = Math.min(maxRows ?? this.maxRows, this.maxRows);
    const rows = await this.#requireAdapter().select(
      `SELECT COALESCE(NULLIF(b.utmSource, ''), '(unattributed)') AS utm_source,
              COALESCE(NULLIF(b.utmMedium, ''), '(not set)') AS utm_medium,
              COALESCE(NULLIF(b.utmCampaign, ''), '(not set)') AS utm_campaign,
              COALESCE(b.source, '(not recorded)') AS channel,
              b.language,
              COALESCE(b.pack, o.reference) AS pack,
              COUNT(*) AS bookings,
              COALESCE(SUM(b.bookingTotal), 0) AS booking_total,
              COALESCE(AVG(b.bookingTotal), 0) AS average_booking
         FROM ${this.#source()}
        WHERE ${condition.clause}
        GROUP BY utm_source, utm_medium, utm_campaign, channel, b.language, COALESCE(b.pack, o.reference)
        ORDER BY booking_total DESC
        LIMIT ?`,
      [...condition.parameters, limit],
      this.#timeoutMs,
    );
    return rows.map((row) => ({
      ...row,
      bookings: number(row.bookings),
      booking_total: money(row.booking_total),
      average_booking: money(row.average_booking),
    }));
  }

  async adsAttribution(from: string, to: string, maxRows?: number): Promise<AdsBookingAttributionRow[]> {
    const limit = Math.min(maxRows ?? this.maxRows, this.maxRows);
    const rows = await this.#requireAdapter().select(
      `SELECT DATE(b.bookingDateTime) AS booking_date,
              COALESCE(b.utmCampaign, '') AS campaign,
              COALESCE(b.gclid, '') AS gclid,
              COUNT(*) AS bookings,
              COALESCE(SUM(b.bookingTotal), 0) AS booking_total
         FROM \`${this.#bookingsTable}\` b
        WHERE ${LIVE_ROWS} AND b.cancelled = 0
          AND b.bookingDateTime >= ? AND b.bookingDateTime < DATE_ADD(?, INTERVAL 1 DAY)
          AND (NULLIF(b.gclid, '') IS NOT NULL OR NULLIF(b.utmCampaign, '') IS NOT NULL)
        GROUP BY DATE(b.bookingDateTime), campaign, gclid
        ORDER BY booking_total DESC
        LIMIT ?`,
      [from, to, limit],
      this.#timeoutMs,
    );
    return rows.map((row) => ({
      booking_date: row.booking_date,
      campaign: String(row.campaign ?? ""),
      gclid: String(row.gclid ?? ""),
      bookings: number(row.bookings),
      booking_total: money(row.booking_total),
    }));
  }

  async earliestWarehouseDate(): Promise<string | undefined> {
    const rows = await this.#requireAdapter().select(
      `SELECT DATE_FORMAT(MIN(b.bookingDateTime), '%Y-%m-%d') AS earliest_date
         FROM \`${this.#bookingsTable}\` b WHERE ${LIVE_ROWS}`,
      [], this.#timeoutMs,
    );
    return typeof rows[0]?.earliest_date === "string" ? rows[0].earliest_date : undefined;
  }

  async warehouseRows(from: string, to: string): Promise<{ rows: readonly BookingWarehouseRow[]; truncated: boolean }> {
    const rows = await this.#requireAdapter().select(
      `SELECT ${BOOKING_COLUMNS}
         FROM ${this.#source()}
        WHERE ${LIVE_ROWS}
          AND b.bookingDateTime >= ? AND b.bookingDateTime < DATE_ADD(?, INTERVAL 1 DAY)
        ORDER BY b.bookingDateTime, b.id
        LIMIT ?`,
      [from, to, this.maxRows + 1],
      this.#timeoutMs,
    );
    return { rows: rows.slice(0, this.maxRows), truncated: rows.length > this.maxRows };
  }
}
