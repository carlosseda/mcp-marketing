import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod/v4";
import type { AuditSink } from "../../audit/audit-logger.js";
import { audited } from "../../audit/audit-logger.js";
import type { AppConfig } from "../../config/env.js";
import { BookingsConnector } from "../../connectors/bookings/bookings-connector.js";
import type { ConnectorRegistry } from "../../connectors/registry.js";
import { defineToolPolicy } from "../../server/permissions.js";

const dateSchema = z.iso.date();
// No country filter: the reservation schema records no customer country, and a
// permanently empty field reads like "no country" rather than "not measured".
// Country remains available through the GA4 tools, where it is a real dimension.
const filtersShape = {
  from: dateSchema,
  to: dateSchema,
  pack: z.string().min(1).optional(),
  source: z.string().min(1).optional().describe("UTM source recorded on the booking"),
  campaign: z.string().min(1).optional().describe("UTM campaign recorded on the booking"),
  channel: z.string().min(1).optional().describe("Channel the business records: instagram, telephone, web"),
} as const;

function validateDates(from: string, to: string): void {
  if (from > to) throw new Error("from must be on or before to");
}

function errorResult(error: unknown) {
  return {
    isError: true as const,
    content: [{ type: "text" as const, text: error instanceof Error ? error.message : "Bookings request failed" }],
  };
}

export function registerBookingTools(options: {
  server: McpServer;
  config: AppConfig;
  connectors: ConnectorRegistry;
  audit: AuditSink;
}): void {
  const connector = () => {
    const value = options.connectors.get<BookingsConnector>("bookings");
    if (!value) throw new Error("Bookings connector is unavailable");
    return value;
  };
  const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
  const policy = (name: string) => defineToolPolicy(name, { level: "READ", provider: "bookings", requiresExplicitApproval: false });

  policy("bookings_overview");
  options.server.registerTool(
    "bookings_overview",
    {
      title: "Bookings overview",
      description: "Returns booking count, commercial booking_total, average booking and participants from the booking system of record. Cancelled and deleted reservations are excluded from every total.",
      inputSchema: z.object(filtersShape),
      outputSchema: z.object({
        bookings: z.number(),
        booking_total: z.number(),
        average_booking: z.number(),
        participants: z.number(),
        cancelled_bookings: z.number().describe("Cancelled in the period and excluded from every total above"),
      }),
      annotations,
    },
    async (args) => {
      try {
        const result = await audited({
          sink: options.audit, tool: "bookings_overview", args, provider: "bookings",
          execute: async () => { validateDates(args.from, args.to); return connector().overview(args); },
        });
        return { content: [{ type: "text" as const, text: JSON.stringify(result) }], structuredContent: result };
      } catch (error) { return errorResult(error); }
    },
  );

  policy("booking_detail");
  options.server.registerTool(
    "booking_detail",
    {
      title: "Booking commercial detail",
      description: "Returns one booking's commercial and attribution fields. It excludes customer name, email, phone and payment secrets.",
      inputSchema: z.object({
        booking_identifier: z.string().min(1).max(128)
          .describe("Transaction id, business reference or uuid. Telephone bookings have no transaction id."),
      }),
      outputSchema: z.object({ found: z.boolean(), booking: z.record(z.string(), z.unknown()).nullable() }),
      annotations,
    },
    async (args) => {
      try {
        const result = await audited({
          sink: options.audit, tool: "booking_detail", args, provider: "bookings",
          rowsReturned: (value) => value.booking ? 1 : 0,
          execute: async () => {
            const booking = await connector().detail(args.booking_identifier);
            return { found: booking !== null, booking };
          },
        });
        return { content: [{ type: "text" as const, text: JSON.stringify(result) }], structuredContent: result };
      } catch (error) { return errorResult(error); }
    },
  );

  policy("booking_attribution");
  options.server.registerTool(
    "booking_attribution",
    {
      title: "Booking attribution",
      description: "Groups real bookings and booking_total by acquisition and business dimensions.",
      inputSchema: z.object({ ...filtersShape, max_rows: z.number().int().min(1).max(options.config.BOOKINGS_MAX_ROWS).optional() }),
      outputSchema: z.object({ rows: z.array(z.record(z.string(), z.unknown())) }),
      annotations,
    },
    async (args) => {
      try {
        const result = await audited({
          sink: options.audit, tool: "booking_attribution", args, provider: "bookings",
          rowsReturned: (value) => value.rows.length,
          execute: async () => {
            validateDates(args.from, args.to);
            const rows = await connector().attribution(args, args.max_rows);
            return { rows };
          },
        });
        return { content: [{ type: "text" as const, text: JSON.stringify(result) }], structuredContent: result };
      } catch (error) { return errorResult(error); }
    },
  );
}

