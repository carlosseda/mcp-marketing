import type { AppConfig } from "../../config/env.js";
import { ConnectorNotConfiguredError } from "../errors.js";
import type { Connector, ConnectorDescriptor } from "../types.js";

type StripeRecord = Record<string, unknown>;
type StripeParameters = Readonly<Record<string, string | number>>;

export interface StripeAdapter {
  get(options: {
    path: string;
    parameters?: StripeParameters;
    restrictedKey: string;
    timeoutMs: number;
  }): Promise<StripeRecord>;
}

function isRecord(value: unknown): value is StripeRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function nonnegativeInteger(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`Stripe returned an invalid ${field}`);
  }
  return value;
}

function paymentIntent(value: unknown): StripePaymentIntent {
  if (!isRecord(value) || typeof value.id !== "string" || !/^pi_[A-Za-z0-9]+$/.test(value.id)
    || typeof value.status !== "string" || typeof value.currency !== "string"
    || typeof value.livemode !== "boolean") {
    throw new Error("Stripe returned an invalid PaymentIntent");
  }
  return {
    id: value.id,
    status: value.status,
    currency: value.currency.toUpperCase(),
    amount_minor: nonnegativeInteger(value.amount, "amount"),
    amount_received_minor: nonnegativeInteger(value.amount_received, "amount_received"),
    created_at: new Date(nonnegativeInteger(value.created, "created") * 1_000).toISOString(),
    livemode: value.livemode,
  };
}

export type StripePaymentIntent = {
  id: string;
  status: string;
  currency: string;
  amount_minor: number;
  amount_received_minor: number;
  created_at: string;
  livemode: boolean;
};

export type StripePaymentsOverview = {
  from: string;
  to: string;
  period_basis: "payment_intent_created_utc";
  livemode: boolean;
  payment_intents: number;
  by_status: Record<string, number>;
  amount_received_by_currency_minor: Record<string, number>;
  amount_note: "Gross amount received by PaymentIntents created in this period; refunds, fees and payouts are not deducted. This is not booking_total.";
};

/** Only GET requests to fixed Stripe v1 paths are permitted. Never expose raw API objects. */
export class FetchStripeAdapter implements StripeAdapter {
  async get(options: {
    path: string;
    parameters?: StripeParameters;
    restrictedKey: string;
    timeoutMs: number;
  }): Promise<StripeRecord> {
    if (!/^\/v1\/payment_intents(?:\/pi_[A-Za-z0-9]+)?$/.test(options.path)) {
      throw new Error("Invalid Stripe API path");
    }
    const url = new URL(`https://api.stripe.com${options.path}`);
    for (const [key, value] of Object.entries(options.parameters ?? {})) url.searchParams.set(key, String(value));
    const response = await fetch(url, {
      method: "GET",
      headers: {
        Authorization: `Basic ${Buffer.from(`${options.restrictedKey}:`).toString("base64")}`,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(options.timeoutMs),
    });
    // Stripe errors may contain customer or request data; expose only the status.
    if (!response.ok) throw new Error(`Stripe API returned HTTP ${response.status}`);
    const payload: unknown = await response.json().catch(() => undefined);
    if (!isRecord(payload)) throw new Error("Stripe API returned an invalid response");
    return payload;
  }
}

export class StripeConnector implements Connector {
  readonly descriptor: ConnectorDescriptor;
  readonly #adapter: StripeAdapter | undefined;
  readonly #restrictedKey: string | undefined;
  readonly #timeoutMs: number;
  readonly maxRows: number;

  constructor(options: { config: AppConfig; adapter?: StripeAdapter }) {
    this.#adapter = options.adapter;
    this.#restrictedKey = options.config.STRIPE_RESTRICTED_KEY;
    this.#timeoutMs = options.config.STRIPE_TIMEOUT_MS;
    this.maxRows = options.config.STRIPE_MAX_ROWS;
    this.descriptor = {
      provider: "stripe",
      status: this.#restrictedKey && this.#adapter ? "configured" : "not_configured",
      permissions: ["read"],
    };
  }

  async healthCheck(): Promise<{ ok: boolean; message?: string }> {
    return this.descriptor.status === "configured"
      ? { ok: true }
      : { ok: false, message: "Stripe restricted read key not configured" };
  }

  #requireAdapter(): { adapter: StripeAdapter; key: string } {
    if (!this.#adapter || !this.#restrictedKey) throw new ConnectorNotConfiguredError("stripe");
    return { adapter: this.#adapter, key: this.#restrictedKey };
  }

  async retrievePaymentIntent(id: string): Promise<StripePaymentIntent> {
    if (!/^pi_[A-Za-z0-9]+$/.test(id)) throw new Error("Invalid Stripe PaymentIntent ID");
    const { adapter, key } = this.#requireAdapter();
    const raw = await adapter.get({ path: `/v1/payment_intents/${id}`, restrictedKey: key, timeoutMs: this.#timeoutMs });
    const result = paymentIntent(raw);
    if (result.id !== id) throw new Error("Stripe returned a different PaymentIntent ID");
    return result;
  }

  async paymentsOverview(from: string, to: string, requestedMaxRows?: number): Promise<StripePaymentsOverview> {
    const { adapter, key } = this.#requireAdapter();
    const start = Date.parse(`${from}T00:00:00Z`);
    const end = Date.parse(`${to}T00:00:00Z`);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start > end) throw new Error("Invalid Stripe date range");
    const upperExclusive = end + 86_400_000;
    const maxRows = Math.min(requestedMaxRows ?? this.maxRows, this.maxRows);
    if (!Number.isInteger(maxRows) || maxRows < 1) throw new Error("Invalid Stripe row limit");
    const intents: StripePaymentIntent[] = [];
    let cursor: string | undefined;
    for (;;) {
      const remaining = maxRows - intents.length;
      const raw = await adapter.get({
        path: "/v1/payment_intents",
        parameters: {
          "created[gte]": Math.floor(start / 1_000),
          "created[lt]": Math.floor(upperExclusive / 1_000),
          limit: Math.min(100, remaining),
          ...(cursor ? { starting_after: cursor } : {}),
        },
        restrictedKey: key,
        timeoutMs: this.#timeoutMs,
      });
      if (!Array.isArray(raw.data) || typeof raw.has_more !== "boolean") {
        throw new Error("Stripe returned an invalid PaymentIntent list");
      }
      const batch = raw.data.map(paymentIntent);
      if (batch.length > Math.min(100, remaining)) throw new Error("Stripe returned too many PaymentIntents");
      intents.push(...batch);
      if (!raw.has_more) break;
      if (intents.length >= maxRows) throw new Error("Stripe result exceeds STRIPE_MAX_ROWS; narrow the date range");
      const nextCursor = batch.at(-1)?.id;
      if (!nextCursor || nextCursor === cursor) throw new Error("Stripe returned an invalid pagination cursor");
      cursor = nextCursor;
    }
    const byStatus: Record<string, number> = {};
    const byCurrency: Record<string, number> = {};
    for (const intent of intents) {
      byStatus[intent.status] = (byStatus[intent.status] ?? 0) + 1;
      byCurrency[intent.currency] = (byCurrency[intent.currency] ?? 0) + intent.amount_received_minor;
    }
    return {
      from, to, period_basis: "payment_intent_created_utc",
      livemode: key.startsWith("rk_live_"),
      payment_intents: intents.length,
      by_status: byStatus,
      amount_received_by_currency_minor: byCurrency,
      amount_note: "Gross amount received by PaymentIntents created in this period; refunds, fees and payouts are not deducted. This is not booking_total.",
    };
  }
}
