import { z } from "zod";

const emptyToUndefined = (value: unknown): unknown =>
  typeof value === "string" && value.trim() === "" ? undefined : value;

const commaSeparated = z
  .string()
  .transform((value) => value.split(",").map((part) => part.trim()).filter(Boolean));

const booleanString = z.preprocess(
  (value) => value === undefined ? "false" : String(value).toLowerCase(),
  z.enum(["true", "false"]).transform((value) => value === "true"),
);

const environmentSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    HOST: z.string().min(1).default("127.0.0.1"),
    PORT: z.coerce.number().int().min(1).max(65_535).default(3000),
    MCP_PATH: z.string().regex(/^\/[a-zA-Z0-9/_-]*$/).default("/mcp"),
    AUTH_MODE: z.enum(["bearer", "oauth", "none"]).default("bearer"),
    MCP_BEARER_TOKEN: z.preprocess(emptyToUndefined, z.string().min(32).optional()),
    MCP_OAUTH_ISSUER: z.preprocess(
      emptyToUndefined,
      z.url().startsWith("https://").endsWith("/").optional(),
    ),
    MCP_OAUTH_AUDIENCE: z.preprocess(
      emptyToUndefined,
      z.url().startsWith("https://").refine((value) => {
        const url = new URL(value);
        return value === url.origin;
      }, "MCP_OAUTH_AUDIENCE must be an HTTPS origin without a trailing slash").optional(),
    ),
    MCP_OAUTH_REQUIRED_SCOPE: z.string().regex(/^[A-Za-z0-9:_-]+$/).default("marketing:read"),
    MCP_OAUTH_ALLOWED_SUBJECTS: z.preprocess(emptyToUndefined, commaSeparated.optional()),
    ALLOWED_HOSTS: commaSeparated.default(["localhost", "127.0.0.1"]),
    ALLOWED_ORIGINS: commaSeparated.default(["https://chatgpt.com", "https://chat.openai.com"]),
    TENANT_ID: z.string().min(1).default("my-project"),
    TENANT_NAME: z.string().min(1).default("My Project"),
    TENANT_WEBSITE_URL: z.preprocess(emptyToUndefined, z.url().optional()),
    GA4_PROPERTY_ID: z.preprocess(emptyToUndefined, z.string().regex(/^\d+$/).optional()),
    GA4_MEASUREMENT_ID: z.preprocess(emptyToUndefined, z.string().regex(/^G-[A-Z0-9]+$/).optional()),
    GA4_BOOKING_TOTAL_METRIC: z.string().min(1).default("purchaseRevenue"),
    GA4_CUSTOM_EVENTS: z.preprocess(emptyToUndefined, commaSeparated.pipe(
      z.array(z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/)).min(1).max(100),
    ).default(["page_view", "view_item", "add_to_cart", "begin_checkout", "add_payment_info", "purchase", "generate_lead"])),
    GA4_FUNNEL_EVENTS: z.preprocess(emptyToUndefined, commaSeparated.pipe(
      z.array(z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/)).min(2).max(30),
    ).default(["session_start", "view_item", "begin_checkout", "add_payment_info", "purchase"])),
    GA4_SECTION_PATHS: z.preprocess(emptyToUndefined, commaSeparated.pipe(
      z.array(z.string().startsWith("/")).min(1),
    ).default(["/"])),
    GA4_SECTION_LABELS: z.preprocess(emptyToUndefined, commaSeparated.default([])),
    GA4_MAX_ROWS: z.coerce.number().int().min(1).max(10_000).default(1_000),
    GA4_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(300_000).default(30_000),
    GA4_WRITE_ENABLED: booleanString,
    SEARCH_CONSOLE_SITE_URL: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
    SEARCH_CONSOLE_MAX_ROWS: z.coerce.number().int().min(1).max(25_000).default(5_000),
    SEARCH_CONSOLE_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(300_000).default(30_000),
    GOOGLE_CLOUD_PROJECT: z.preprocess(
      emptyToUndefined,
      z.string().regex(/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/).optional(),
    ),
    GOOGLE_CLOUD_PROJECT_NUMBER: z.preprocess(emptyToUndefined, z.string().regex(/^[1-9][0-9]*$/).optional()),
    GOOGLE_CLOUD_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120000).default(30000),
    GOOGLE_SHEETS_SPREADSHEET_ID: z.preprocess(emptyToUndefined, z.string().regex(/^[A-Za-z0-9_-]{20,200}$/).optional()),
    GOOGLE_SHEETS_CREDENTIALS: z.preprocess(emptyToUndefined, z.string().optional()),
    GOOGLE_SHEETS_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120000).default(30000),
    GOOGLE_SHEETS_EXPORT_ENABLED: booleanString,
    EMAIL_IMAP_HOST: z.preprocess(emptyToUndefined, z.string().regex(/^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?$/).optional()),
    EMAIL_IMAP_PORT: z.coerce.number().int().refine(value => value === 993, "IMAP requires implicit TLS on port 993").default(993),
    EMAIL_IMAP_USER: z.preprocess(emptyToUndefined, z.email().optional()),
    EMAIL_IMAP_PASSWORD: z.preprocess(emptyToUndefined, z.string().optional()),
    BIGQUERY_DATASET: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,1023}$/).default("marketing"),
    BIGQUERY_LOCATION: z.string().min(1).default("EU"),
    BIGQUERY_ALLOWED_DATASETS: z.preprocess(
      emptyToUndefined,
      commaSeparated.refine(
        (datasets) => datasets.every((dataset) => /^[A-Za-z_][A-Za-z0-9_]{0,1023}$/.test(dataset)),
        "Every allowed BigQuery dataset must be a valid dataset ID",
      ).optional(),
    ),
    BIGQUERY_MAX_BYTES_BILLED: z.coerce.number().int().positive().default(1_000_000_000),
    BIGQUERY_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(300_000).default(30_000),
    BIGQUERY_MAX_ROWS: z.coerce.number().int().min(1).max(10_000).default(1_000),
    GOOGLE_APPLICATION_CREDENTIALS: z.preprocess(emptyToUndefined, z.string().optional()),
    REDIS_URL: z.preprocess(emptyToUndefined, z.string().url().optional()),
    BOOKINGS_DATABASE_URL: z.preprocess(emptyToUndefined, z.string().url().optional()),
    BOOKINGS_TABLE: z.string().regex(/^[A-Za-z0-9_]+$/).default("bookings"),
    BOOKINGS_EXPECTED_DATABASE: z.preprocess(emptyToUndefined, z.string().regex(/^[A-Za-z0-9_]+$/).optional()),
    BOOKINGS_SYNC_PRODUCTION_SOURCE: booleanString,
    BOOKINGS_MAX_ROWS: z.coerce.number().int().min(1).max(10_000).default(1_000),
    BOOKINGS_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(120_000).default(10_000),
    META_GRAPH_API_VERSION: z.string().regex(/^v\d+\.\d+$/).default("v26.0"),
    META_ACCESS_TOKEN: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
    META_ADS_ACCESS_TOKEN: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
    META_ADS_ACCOUNT_ID: z.preprocess(emptyToUndefined, z.string().regex(/^(?:act_)?\d+$/).optional()),
    META_INSTAGRAM_ACCOUNT_ID: z.preprocess(emptyToUndefined, z.string().regex(/^\d+$/).optional()),
    META_FACEBOOK_PAGE_ID: z.preprocess(emptyToUndefined, z.string().regex(/^\d+$/).optional()),
    META_MAX_ROWS: z.coerce.number().int().min(1).max(1_000).default(100),
    META_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(120_000).default(30_000),
    LINKEDIN_CLIENT_ID: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
    LINKEDIN_CLIENT_SECRET: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
    LINKEDIN_APP_ID: z.preprocess(emptyToUndefined, z.string().regex(/^\d+$/).optional()),
    LINKEDIN_ORGANIZATION_ID: z.preprocess(emptyToUndefined, z.string().regex(/^\d+$/).optional()),
    LINKEDIN_ACCESS_TOKEN: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
    LINKEDIN_TOKEN_EXPIRES_AT: z.preprocess(emptyToUndefined, z.iso.datetime().optional()),
    LINKEDIN_MEMBER_ACCESS_TOKEN: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
    LINKEDIN_MEMBER_TOKEN_EXPIRES_AT: z.preprocess(emptyToUndefined, z.iso.datetime().optional()),
    LINKEDIN_MEMBER_ID: z.preprocess(emptyToUndefined, z.string().regex(/^[A-Za-z0-9_-]+$/).optional()),
    LINKEDIN_MEMBER_EXPECTED_VANITY: z.preprocess(emptyToUndefined, z.string().regex(/^[A-Za-z0-9_-]+$/).optional()),
    LINKEDIN_API_VERSION: z.string().regex(/^20\d{2}(0[1-9]|1[0-2])$/).default("202610"),
    LINKEDIN_MAX_ROWS: z.coerce.number().int().min(1).max(1000).default(100),
    LINKEDIN_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120000).default(30000),
    STRIPE_RESTRICTED_KEY: z.preprocess(emptyToUndefined, z.string().regex(/^rk_(?:test|live)_[A-Za-z0-9]+$/).optional()),
    STRIPE_MAX_ROWS: z.coerce.number().int().min(1).max(5_000).default(1_000),
    STRIPE_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(120_000).default(30_000),
    GOOGLE_BUSINESS_ACCOUNT_ID: z.preprocess(emptyToUndefined, z.string().regex(/^\d+$/).optional()),
    GOOGLE_BUSINESS_LOCATION_ID: z.preprocess(emptyToUndefined, z.string().regex(/^\d+$/).optional()),
    GOOGLE_BUSINESS_OAUTH_CLIENT_ID: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
    GOOGLE_BUSINESS_OAUTH_CLIENT_SECRET: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
    GOOGLE_BUSINESS_REFRESH_TOKEN: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
    GOOGLE_BUSINESS_ACCESS_TOKEN: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
    GOOGLE_BUSINESS_MAX_ROWS: z.coerce.number().int().min(1).max(1_000).default(100),
    GOOGLE_BUSINESS_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(120_000).default(30_000),
    GOOGLE_ADS_API_VERSION: z.string().regex(/^v\d+$/).default("v25"),
    GOOGLE_ADS_CUSTOMER_ID: z.preprocess(emptyToUndefined, z.string().regex(/^\d{10}$/).optional()),
    GOOGLE_ADS_LOGIN_CUSTOMER_ID: z.preprocess(emptyToUndefined, z.string().regex(/^\d{10}$/).optional()),
    GOOGLE_ADS_OAUTH_CLIENT_ID: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
    GOOGLE_ADS_OAUTH_CLIENT_SECRET: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
    GOOGLE_ADS_REFRESH_TOKEN: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
    GOOGLE_ADS_ACCESS_TOKEN: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
    GOOGLE_ADS_DEVELOPER_TOKEN: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
    GOOGLE_ADS_MAX_ROWS: z.coerce.number().int().min(1).max(10_000).default(1_000),
    GOOGLE_ADS_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(120_000).default(30_000),
    GOOGLE_ADS_WRITE_ENABLED: booleanString,
    GOOGLE_ADS_MAX_DAILY_BUDGET: z.coerce.number().positive().max(1000).default(10),
    GOOGLE_ADS_MAX_TOTAL_BUDGET: z.coerce.number().positive().max(1000).default(80),
    GOOGLE_ADS_DRAFT_DIR: z.string().min(1).default("data/ads-drafts"),
    WAREHOUSE_SYNC_ENABLED: booleanString,
    WAREHOUSE_WRITE_MODE: z.enum(["dml", "load"]).default("dml"),
    WAREHOUSE_GOOGLE_APPLICATION_CREDENTIALS: z.preprocess(emptyToUndefined, z.string().optional()),
    WAREHOUSE_SYNC_OVERLAP_DAYS: z.coerce.number().int().min(0).max(30).default(2),
    WAREHOUSE_SYNC_INITIAL_LOOKBACK_DAYS: z.coerce.number().int().min(1).max(365).default(7),
  })
  .superRefine((value, ctx) => {
    if (value.GOOGLE_ADS_WRITE_ENABLED && (value.AUTH_MODE === "none" ||
      (value.AUTH_MODE === "oauth" && value.MCP_OAUTH_REQUIRED_SCOPE !== "marketing:write"))) {
      ctx.addIssue({ code: "custom", path: ["GOOGLE_ADS_WRITE_ENABLED"], message: "Ads writes require bearer authentication or OAuth marketing:write scope" });
    }
    if (value.NODE_ENV === "production" && value.AUTH_MODE === "none") {
      ctx.addIssue({
        code: "custom",
        path: ["AUTH_MODE"],
        message: "AUTH_MODE must be bearer or oauth in production",
      });
    }

    if (value.AUTH_MODE === "bearer" && !value.MCP_BEARER_TOKEN) {
      ctx.addIssue({
        code: "custom",
        path: ["MCP_BEARER_TOKEN"],
        message: "MCP_BEARER_TOKEN is required when AUTH_MODE=bearer",
      });
    }
    if (value.AUTH_MODE === "oauth") {
      for (const key of ["MCP_OAUTH_ISSUER", "MCP_OAUTH_AUDIENCE"] as const) {
        if (!value[key]) {
          ctx.addIssue({ code: "custom", path: [key], message: `${key} is required when AUTH_MODE=oauth` });
        }
      }
      if (!value.MCP_OAUTH_ALLOWED_SUBJECTS?.length) {
        ctx.addIssue({
          code: "custom",
          path: ["MCP_OAUTH_ALLOWED_SUBJECTS"],
          message: "An explicit subject allowlist is required when AUTH_MODE=oauth",
        });
      }
    }
  });

export type AppConfig = z.infer<typeof environmentSchema>;

export function loadConfig(source: NodeJS.ProcessEnv = process.env): AppConfig {
  return environmentSchema.parse(source);
}
