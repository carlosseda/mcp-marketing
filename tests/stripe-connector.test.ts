import { afterEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/config/env.js";
import { ConnectorRegistry } from "../src/connectors/registry.js";
import {
  FetchStripeAdapter, StripeConnector, type StripeAdapter,
} from "../src/connectors/stripe/stripe-connector.js";
import { registerStripeTools } from "../src/tools/payments/register-stripe-tools.js";
import { toolHarness } from "./helpers/tool-harness.js";

const restrictedKey = "rk_test_secretForUnitTests";

function config(extra: NodeJS.ProcessEnv = {}) {
  return loadConfig({
    NODE_ENV: "test", AUTH_MODE: "none", STRIPE_RESTRICTED_KEY: restrictedKey,
    STRIPE_MAX_ROWS: "3", STRIPE_TIMEOUT_MS: "5000", ...extra,
  });
}

function intent(id: string, amountReceived: number, status = "succeeded", currency = "eur") {
  return {
    id, object: "payment_intent", status, currency,
    amount: 3000, amount_received: amountReceived, created: 1_789_257_600,
    livemode: false, client_secret: "pi_secret_do_not_expose",
    customer: { email: "private@example.com" },
  };
}

class FakeStripeAdapter implements StripeAdapter {
  readonly calls: Array<Parameters<StripeAdapter["get"]>[0]> = [];
  responses: Record<string, unknown>[] = [];

  async get(options: Parameters<StripeAdapter["get"]>[0]) {
    this.calls.push(options);
    return this.responses.shift() ?? {};
  }
}

afterEach(() => vi.unstubAllGlobals());

describe("Stripe connector", () => {
  it("requires a restricted key and never exposes it in health or descriptors", async () => {
    expect(() => config({ STRIPE_RESTRICTED_KEY: "sk_live_overprivileged" })).toThrow();
    const missing = new StripeConnector({ config: config({ STRIPE_RESTRICTED_KEY: "" }) });
    expect(missing.descriptor.status).toBe("not_configured");
    await expect(missing.retrievePaymentIntent("pi_123")).rejects.toThrow(/not configured/);

    const connector = new StripeConnector({ config: config(), adapter: new FakeStripeAdapter() });
    expect(connector.descriptor.status).toBe("configured");
    expect(JSON.stringify(connector.descriptor)).not.toContain(restrictedKey);
    expect(JSON.stringify(await connector.healthCheck())).not.toContain(restrictedKey);
  });

  it("retrieves a PaymentIntent with a strict non-sensitive output shape", async () => {
    const adapter = new FakeStripeAdapter();
    adapter.responses = [intent("pi_abc123", 2500)];
    const connector = new StripeConnector({ config: config(), adapter });

    const result = await connector.retrievePaymentIntent("pi_abc123");

    expect(result).toMatchObject({ id: "pi_abc123", status: "succeeded", currency: "EUR", amount_received_minor: 2500 });
    expect(JSON.stringify(result)).not.toContain("client_secret");
    expect(JSON.stringify(result)).not.toContain("private@example.com");
    expect(adapter.calls[0]).toMatchObject({ path: "/v1/payment_intents/pi_abc123", restrictedKey, timeoutMs: 5000 });
    await expect(connector.retrievePaymentIntent("pi_abc/other")).rejects.toThrow(/Invalid/);
  });

  it("paginates, filters by UTC creation date and sums only complete results", async () => {
    const adapter = new FakeStripeAdapter();
    adapter.responses = [
      { data: [intent("pi_1", 1000), intent("pi_2", 0, "canceled")], has_more: true },
      { data: [intent("pi_3", 500, "succeeded", "usd")], has_more: false },
    ];
    const connector = new StripeConnector({ config: config(), adapter });

    const result = await connector.paymentsOverview("2026-09-13", "2026-09-20");

    expect(result.payment_intents).toBe(3);
    expect(result.by_status).toEqual({ succeeded: 2, canceled: 1 });
    expect(result.amount_received_by_currency_minor).toEqual({ EUR: 1000, USD: 500 });
    expect(result.livemode).toBe(false);
    expect(adapter.calls[0]?.parameters).toMatchObject({
      "created[gte]": 1_789_257_600,
      "created[lt]": 1_789_948_800,
      limit: 3,
    });
    expect(adapter.calls[1]?.parameters).toMatchObject({ starting_after: "pi_2", limit: 1 });
  });

  it("refuses to present a truncated financial total", async () => {
    const adapter = new FakeStripeAdapter();
    adapter.responses = [{ data: [intent("pi_1", 1000)], has_more: true }];
    const connector = new StripeConnector({ config: config({ STRIPE_MAX_ROWS: "1" }), adapter });

    await expect(connector.paymentsOverview("2026-09-13", "2026-09-20"))
      .rejects.toThrow(/narrow the date range/);
  });

  it("registers read-only overview and detail tools", async () => {
    const adapter = new FakeStripeAdapter();
    adapter.responses = [intent("pi_abc123", 2500), { data: [], has_more: false }];
    const connectors = new ConnectorRegistry();
    connectors.register(new StripeConnector({ config: config(), adapter }));
    const call = toolHarness(registerStripeTools, config(), connectors);

    const detail = await call<Record<string, unknown>>("stripe_payment_intent", { payment_intent_id: "pi_abc123" });
    const overview = await call<Record<string, unknown>>("stripe_payments_overview", { from: "2026-09-13", to: "2026-09-20" });

    expect(detail.amount_received_minor).toBe(2500);
    expect(overview.payment_intents).toBe(0);
    expect(JSON.stringify({ detail, overview })).not.toContain(restrictedKey);
  });
});

describe("Stripe HTTP adapter", () => {
  it("uses only GET on fixed paths and sends restricted credentials without echoing errors", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ error: { message: "private@example.com" } }), { status: 403 }));
    vi.stubGlobal("fetch", fetchMock);
    const adapter = new FetchStripeAdapter();

    await expect(adapter.get({ path: "/v1/payment_intents", restrictedKey, timeoutMs: 5000 }))
      .rejects.toThrow("Stripe API returned HTTP 403");
    const [url, init] = fetchMock.mock.calls[0] as unknown as [URL, RequestInit];
    expect(url.origin).toBe("https://api.stripe.com");
    expect(init.method).toBe("GET");
    expect(new Headers(init.headers).get("Authorization"))
      .toBe(`Basic ${Buffer.from(`${restrictedKey}:`).toString("base64")}`);
    await expect(adapter.get({ path: "/v1/refunds", restrictedKey, timeoutMs: 5000 }))
      .rejects.toThrow(/Invalid Stripe API path/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
