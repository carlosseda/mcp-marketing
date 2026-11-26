import { registerGoogleCloudTools } from "../tools/system/register-google-cloud-tools.js";
import { registerGoogleSheetsTools } from "../tools/business/register-google-sheets-tools.js";
import { registerEmailTools } from "../tools/business/register-email-tools.js";
import { McpServer } from "@modelcontextprotocol/server";
import type { AuditSink } from "../audit/audit-logger.js";
import type { AppConfig } from "../config/env.js";
import type { ConnectorRegistry } from "../connectors/registry.js";
import { listToolPolicies } from "./permissions.js";
import { addOAuthToolMetadata } from "./oauth-tools.js";
import { registerSystemTools } from "../tools/system/register-system-tools.js";
import { registerBigQueryTools } from "../tools/business/register-bigquery-tools.js";
import { registerAnalyticsTools } from "../tools/analytics/register-analytics-tools.js";
import { registerSegmentationTools } from "../tools/analytics/register-segmentation-tools.js";
import { registerSeoTools } from "../tools/seo/register-seo-tools.js";
import { registerBookingTools } from "../tools/bookings/register-booking-tools.js";
import { registerMarketingDatasetTool } from "../tools/business/register-marketing-dataset.js";
import { registerLinkedInMemberTools } from "../tools/social/register-linkedin-member-tools.js";
import { registerLinkedInTools } from "../tools/social/register-linkedin-tools.js";
import { registerMetaTools } from "../tools/social/register-meta-tools.js";
import { registerBusinessProfileTools } from "../tools/business-profile/register-business-profile-tools.js";
import { registerAdsTools } from "../tools/ads/register-ads-tools.js";
import { registerMetaAdsTools } from "../tools/ads/register-meta-ads-tools.js";
import { registerStripeTools } from "../tools/payments/register-stripe-tools.js";

export type McpDependencies = {
  config: AppConfig;
  connectors: ConnectorRegistry;
  audit: AuditSink;
};

export function buildMcpServer(dependencies: McpDependencies): McpServer {
  const server = new McpServer(
    {
      name: "mcp-marketing",
      version: "0.1.0",
      ...(dependencies.config.TENANT_WEBSITE_URL ? { websiteUrl: dependencies.config.TENANT_WEBSITE_URL } : {}),
    },
    {
      instructions:
        "Use semantic marketing tools instead of raw provider APIs. Read tools never modify external systems. Never infer that an unconfigured connector returned zero data. Revenue uses the configured GA4 metric and the booking adapter's commercial totals; payment amounts may represent deposits and must not be assumed to equal total revenue.",
    },
  );

  addOAuthToolMetadata(server, dependencies.config);

  registerSystemTools({ server, ...dependencies });
  registerGoogleCloudTools({ server, ...dependencies });
  registerGoogleSheetsTools({ server, ...dependencies });
  registerEmailTools({ server, ...dependencies });
  registerBigQueryTools({ server, ...dependencies });
  registerAnalyticsTools({ server, ...dependencies });
  registerSegmentationTools({ server, ...dependencies });
  registerSeoTools({ server, ...dependencies });
  registerBookingTools({ server, ...dependencies });
  registerMarketingDatasetTool({ server, ...dependencies });
  registerMetaTools({ server, ...dependencies });
  registerLinkedInTools({ server, ...dependencies });
  registerLinkedInMemberTools({ server, ...dependencies });
  registerBusinessProfileTools({ server, ...dependencies });
  registerAdsTools({ server, ...dependencies });
  registerMetaAdsTools({ server, ...dependencies });
  registerStripeTools({ server, ...dependencies });

  server.registerResource(
    "marketing-accounts",
    "marketing://marketing/accounts",
    {
      title: "Connected marketing accounts",
      description: "Non-secret account identifiers and connector status",
      mimeType: "application/json",
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "application/json",
          text: JSON.stringify({
            tenant: {
              id: dependencies.config.TENANT_ID,
              name: dependencies.config.TENANT_NAME,
            },
            connections: dependencies.connectors.list(),
          }),
        },
      ],
    }),
  );

  server.registerResource(
    "tool-permissions",
    "marketing://security/tool-permissions",
    {
      title: "MCP tool permission policy",
      description: "Permission and approval class for every registered tool",
      mimeType: "application/json",
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "application/json",
          text: JSON.stringify(listToolPolicies()),
        },
      ],
    }),
  );

  server.registerResource(
    "analytics-config",
    "marketing://analytics/config",
    {
      title: "Analytics configuration",
      description: "Public analytics identifiers; no tokens or credentials",
      mimeType: "application/json",
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "application/json",
          text: JSON.stringify({
            propertyId: dependencies.config.GA4_PROPERTY_ID ?? null,
            measurementId: dependencies.config.GA4_MEASUREMENT_ID ?? null,
            bookingTotalMetric: dependencies.config.GA4_BOOKING_TOTAL_METRIC,
            maximumRows: dependencies.config.GA4_MAX_ROWS,
            timeoutMs: dependencies.config.GA4_TIMEOUT_MS,
            audienceWritesEnabled: dependencies.config.GA4_WRITE_ENABLED,
            audienceApi: "analyticsadmin.v1alpha",
            reportFiltersAreUserSegments: false,
            customEvents: dependencies.config.GA4_CUSTOM_EVENTS,
            funnelEvents: dependencies.config.GA4_FUNNEL_EVENTS,
            sectionPaths: dependencies.config.GA4_SECTION_PATHS,
            sectionLabels: dependencies.config.GA4_SECTION_LABELS,
          }),
        },
      ],
    }),
  );

  server.registerResource(
    "warehouse-config",
    "marketing://warehouse/config",
    {
      title: "Data warehouse query policy",
      description: "Non-secret BigQuery target and enforced query limits",
      mimeType: "application/json",
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "application/json",
          text: JSON.stringify({
            projectId: dependencies.config.GOOGLE_CLOUD_PROJECT ?? null,
            defaultDataset: dependencies.config.BIGQUERY_DATASET,
            allowedDatasets:
              dependencies.config.BIGQUERY_ALLOWED_DATASETS ?? [dependencies.config.BIGQUERY_DATASET],
            location: dependencies.config.BIGQUERY_LOCATION,
            maximumBytesBilled: dependencies.config.BIGQUERY_MAX_BYTES_BILLED,
            timeoutMs: dependencies.config.BIGQUERY_TIMEOUT_MS,
            maximumRows: dependencies.config.BIGQUERY_MAX_ROWS,
            access: "read_only",
            synchronization: {
              enabled: dependencies.config.WAREHOUSE_SYNC_ENABLED,
              separateProcess: true,
              overlapDays: dependencies.config.WAREHOUSE_SYNC_OVERLAP_DAYS,
              initialLookbackDays: dependencies.config.WAREHOUSE_SYNC_INITIAL_LOOKBACK_DAYS,
              writerCredentialsExposed: false,
            },
          }),
        },
      ],
    }),
  );

  server.registerResource(
    "seo-properties",
    "marketing://seo/properties",
    {
      title: "Search Console properties",
      description: "Configured Search Console property and safe query limits",
      mimeType: "application/json",
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "application/json",
          text: JSON.stringify({
            siteUrl: dependencies.config.SEARCH_CONSOLE_SITE_URL ?? null,
            maximumRows: dependencies.config.SEARCH_CONSOLE_MAX_ROWS,
            timeoutMs: dependencies.config.SEARCH_CONSOLE_TIMEOUT_MS,
            scope: "webmasters.readonly",
            exhaustive: false,
          }),
        },
      ],
    }),
  );

  server.registerResource(
    "bookings-config",
    "marketing://bookings/config",
    {
      title: "Bookings connector policy",
      description: "Non-secret booking schema mapping and read limits",
      mimeType: "application/json",
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "application/json",
          text: JSON.stringify({
            configured: Boolean(dependencies.config.BOOKINGS_DATABASE_URL),
            bookingsTable: dependencies.config.BOOKINGS_TABLE,
            attributionSource: "denormalised on the booking row",
            maximumRows: dependencies.config.BOOKINGS_MAX_ROWS,
            timeoutMs: dependencies.config.BOOKINGS_TIMEOUT_MS,
            access: "read_only",
            piiReturned: false,
          }),
        },
      ],
    }),
  );

  server.registerResource("linkedin-organization", "marketing://linkedin/organization", {
    title: "LinkedIn company Page configuration",
    description: "Non-secret organization, app reference and read limits; credentials are never exposed",
    mimeType: "application/json",
  }, async uri => ({ contents: [{
    uri: uri.href, mimeType: "application/json",
    text: JSON.stringify({
      appId: dependencies.config.LINKEDIN_APP_ID ?? null,
      organizationId: dependencies.config.LINKEDIN_ORGANIZATION_ID ?? null,
      status: dependencies.connectors.get("linkedin")?.descriptor.status ?? "not_configured",
      apiVersion: dependencies.config.LINKEDIN_API_VERSION,
      maximumRows: dependencies.config.LINKEDIN_MAX_ROWS,
      access: "read_only",
    }),
  }] }));

  server.registerResource(
    "meta-accounts",
    "marketing://meta/accounts",
    {
      title: "Meta account configuration",
      description: "Non-secret Meta account identifiers, API version, permissions and safe limits",
      mimeType: "application/json",
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "application/json",
          text: JSON.stringify({
            configured: Boolean(dependencies.config.META_ACCESS_TOKEN && (dependencies.config.META_INSTAGRAM_ACCOUNT_ID || dependencies.config.META_FACEBOOK_PAGE_ID)),
            instagramAccountId: dependencies.config.META_INSTAGRAM_ACCOUNT_ID ?? null,
            facebookPageId: dependencies.config.META_FACEBOOK_PAGE_ID ?? null,
            graphApiVersion: dependencies.config.META_GRAPH_API_VERSION,
            maximumRows: dependencies.config.META_MAX_ROWS,
            timeoutMs: dependencies.config.META_TIMEOUT_MS,
            access: "read_only",
            tokenExposed: false,
          }),
        },
      ],
    }),
  );

  server.registerResource(
    "business-profiles",
    "marketing://business/profiles",
    {
      title: "Google Business Profile configuration",
      description: "Non-secret profile identifiers, scope and enforced query limits",
      mimeType: "application/json",
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "application/json",
          text: JSON.stringify({
            configured: Boolean(
              dependencies.config.GOOGLE_BUSINESS_ACCOUNT_ID &&
              dependencies.config.GOOGLE_BUSINESS_LOCATION_ID &&
              (dependencies.config.GOOGLE_BUSINESS_ACCESS_TOKEN ||
                (dependencies.config.GOOGLE_BUSINESS_OAUTH_CLIENT_ID &&
                  dependencies.config.GOOGLE_BUSINESS_OAUTH_CLIENT_SECRET &&
                  dependencies.config.GOOGLE_BUSINESS_REFRESH_TOKEN)),
            ),
            accountId: dependencies.config.GOOGLE_BUSINESS_ACCOUNT_ID ?? null,
            locationId: dependencies.config.GOOGLE_BUSINESS_LOCATION_ID ?? null,
            maximumRows: dependencies.config.GOOGLE_BUSINESS_MAX_ROWS,
            timeoutMs: dependencies.config.GOOGLE_BUSINESS_TIMEOUT_MS,
            oauthScope: "https://www.googleapis.com/auth/business.manage",
            toolAccess: "read_only",
            credentialsExposed: false,
          }),
        },
      ],
    }),
  );

  server.registerResource(
    "ads-accounts",
    "marketing://ads/accounts",
    {
      title: "Google Ads account configuration",
      description: "Non-secret Ads account, API version, access mode and enforced query limits",
      mimeType: "application/json",
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "application/json",
          text: JSON.stringify({
            configured: Boolean(
              dependencies.config.GOOGLE_ADS_CUSTOMER_ID &&
              (dependencies.config.GOOGLE_ADS_ACCESS_TOKEN ||
                (dependencies.config.GOOGLE_ADS_OAUTH_CLIENT_ID &&
                  dependencies.config.GOOGLE_ADS_OAUTH_CLIENT_SECRET &&
                  dependencies.config.GOOGLE_ADS_REFRESH_TOKEN)),
            ),
            customerId: dependencies.config.GOOGLE_ADS_CUSTOMER_ID ?? null,
            loginCustomerId: dependencies.config.GOOGLE_ADS_LOGIN_CUSTOMER_ID ?? null,
            apiVersion: dependencies.config.GOOGLE_ADS_API_VERSION,
            maximumRows: dependencies.config.GOOGLE_ADS_MAX_ROWS,
            timeoutMs: dependencies.config.GOOGLE_ADS_TIMEOUT_MS,
            oauthScope: "https://www.googleapis.com/auth/adwords",
            apiAccessSource: "google_cloud_project",
            legacyDeveloperTokenConfigured: Boolean(dependencies.config.GOOGLE_ADS_DEVELOPER_TOKEN),
            toolAccess: dependencies.config.GOOGLE_ADS_WRITE_ENABLED ? "full_api_access" : "read_only",
            writesEnabled: dependencies.config.GOOGLE_ADS_WRITE_ENABLED,
            maximumDailyBudget: dependencies.config.GOOGLE_ADS_MAX_DAILY_BUDGET,
            maximumTotalBudget: dependencies.config.GOOGLE_ADS_MAX_TOTAL_BUDGET,
            budgetCapsApplyTo: "ads_prepare_campaign only; ads_api_request uses Google Ads limits",
            credentialsExposed: false,
          }),
        },
      ],
    }),
  );

  return server;
}
