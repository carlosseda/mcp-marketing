export const providerNames = [
  "email_imap",
  "google_sheets",
  "google_cloud",
  "ga4",
  "search_console",
  "google_ads",
  "google_business",
  "meta",
  "meta_ads",
  "linkedin",
  "linkedin_member",
  "bigquery",
  "bookings",
  "stripe",
] as const;

export type ProviderName = (typeof providerNames)[number];
export type ConnectorStatus = "configured" | "not_configured" | "unavailable";

export type ConnectorDescriptor = {
  provider: ProviderName;
  accountId?: string;
  accountName?: string;
  status: ConnectorStatus;
  permissions: readonly string[];
};

export interface Connector {
  readonly descriptor: ConnectorDescriptor;
  healthCheck(): Promise<{ ok: boolean; message?: string }>;
  /**
   * Releases provider resources. Only connectors holding a pool or a socket
   * implement it; the long-lived API server never calls it, and the one-shot
   * sync process cannot exit without it.
   */
  close?(): Promise<void>;
}

