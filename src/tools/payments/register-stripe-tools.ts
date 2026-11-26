import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod/v4";
import type { AuditSink } from "../../audit/audit-logger.js";
import { audited } from "../../audit/audit-logger.js";
import type { AppConfig } from "../../config/env.js";
import type { ConnectorRegistry } from "../../connectors/registry.js";
import { StripeConnector } from "../../connectors/stripe/stripe-connector.js";
import { defineToolPolicy } from "../../server/permissions.js";

const dateSchema = z.iso.date();
const intentSchema = z.object({
  id: z.string(), status: z.string(), currency: z.string(),
  amount_minor: z.number().int().nonnegative(),
  amount_received_minor: z.number().int().nonnegative(),
  created_at: z.iso.datetime(), livemode: z.boolean(),
});

function errorResult(error: unknown) {
  return {
    isError: true as const,
    content: [{ type: "text" as const, text: error instanceof Error ? error.message : "Stripe request failed" }],
  };
}

export function registerStripeTools(options: {
  server: McpServer;
  config: AppConfig;
  connectors: ConnectorRegistry;
  audit: AuditSink;
}): void {
  const connector = () => {
    const value = options.connectors.get<StripeConnector>("stripe");
    if (!value) throw new Error("Stripe connector is unavailable");
    return value;
  };
  const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true } as const;
  const policy = (name: string) => defineToolPolicy(name, { level: "READ", provider: "stripe", requiresExplicitApproval: false });

  policy("stripe_payment_intent");
  options.server.registerTool(
    "stripe_payment_intent",
    {
      title: "Stripe payment status",
      description: "Returns one PaymentIntent's non-sensitive payment status and amounts in minor currency units. Never returns customer or card data.",
      inputSchema: z.object({ payment_intent_id: z.string().regex(/^pi_[A-Za-z0-9]+$/) }),
      outputSchema: intentSchema,
      annotations,
    },
    async ({ payment_intent_id }) => {
      try {
        const result = await audited({
          sink: options.audit, tool: "stripe_payment_intent", args: { payment_intent_id }, provider: "stripe",
          execute: () => connector().retrievePaymentIntent(payment_intent_id),
        });
        return { content: [{ type: "text" as const, text: JSON.stringify(result) }], structuredContent: result };
      } catch (error) { return errorResult(error); }
    },
  );

  policy("stripe_payments_overview");
  options.server.registerTool(
    "stripe_payments_overview",
    {
      title: "Stripe PaymentIntent overview",
      description: "Counts PaymentIntents created in a UTC date range and sums gross amount_received by currency in minor units. Not net revenue, refunds, payouts or booking_total; errors instead of silently truncating.",
      inputSchema: z.object({
        from: dateSchema, to: dateSchema,
        max_rows: z.number().int().min(1).max(options.config.STRIPE_MAX_ROWS).optional(),
      }),
      outputSchema: z.object({
        from: dateSchema, to: dateSchema,
        period_basis: z.literal("payment_intent_created_utc"), livemode: z.boolean(),
        payment_intents: z.number().int().nonnegative(),
        by_status: z.record(z.string(), z.number().int().nonnegative()),
        amount_received_by_currency_minor: z.record(z.string(), z.number().int().nonnegative()),
        amount_note: z.string(),
      }),
      annotations,
    },
    async ({ from, to, max_rows }) => {
      try {
        if (from > to) throw new Error("from must be on or before to");
        const result = await audited({
          sink: options.audit, tool: "stripe_payments_overview", args: { from, to, max_rows }, provider: "stripe",
          execute: () => connector().paymentsOverview(from, to, max_rows),
        });
        return { content: [{ type: "text" as const, text: JSON.stringify(result) }], structuredContent: result };
      } catch (error) { return errorResult(error); }
    },
  );
}
