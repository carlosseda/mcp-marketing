import { GoogleCloudConnector, GoogleServiceUsageAdapter } from "./google-cloud/google-cloud-connector.js";
import { GoogleSheetsConnector, GoogleSheetsReadAdapter } from "./google-sheets/google-sheets-connector.js";
import { EmailImapConnector, ImapReadAdapter } from "./email/imap-connector.js";
import { FetchLinkedInMemberAdapter, LinkedInMemberConnector } from "./linkedin/linkedin-member-connector.js";
import { FetchLinkedInAdapter, LinkedInConnector } from "./linkedin/linkedin-connector.js";
import type { AppConfig } from "../config/env.js";
import { BigQueryConnector, GoogleBigQueryAdapter } from "./bigquery/bigquery-connector.js";
import { Ga4Connector, GoogleAnalyticsDataAdapter } from "./ga4/ga4-connector.js";
import { GoogleGa4AudienceAdapter } from "./ga4/ga4-audiences.js";
import { GoogleSearchConsoleAdapter, SearchConsoleConnector } from "./search-console/search-console-connector.js";
import { BookingsConnector, MySqlBookingsAdapter } from "./bookings/bookings-connector.js";
import { FetchMetaAdapter, MetaConnector } from "./meta/meta-connector.js";
import { MetaAdsConnector } from "./meta/meta-ads-connector.js";
import { google } from "googleapis";
import { GoogleBusinessConnector, GoogleBusinessFetchAdapter } from "./google-business/google-business-connector.js";
import { GoogleAdsConnector, GoogleAdsFetchAdapter } from "./google-ads/google-ads-connector.js";
import { FetchStripeAdapter, StripeConnector } from "./stripe/stripe-connector.js";
import { ConnectorRegistry } from "./registry.js";

export function createConnectorRegistry(config: AppConfig): ConnectorRegistry {
  const registry = new ConnectorRegistry();
  registry.register(new EmailImapConnector({ config,
    ...(config.EMAIL_IMAP_HOST && config.EMAIL_IMAP_USER && config.EMAIL_IMAP_PASSWORD ? { adapter: new ImapReadAdapter({ host: config.EMAIL_IMAP_HOST, user: config.EMAIL_IMAP_USER, pass: config.EMAIL_IMAP_PASSWORD }) } : {}),
  }));
  const sheetsKey = config.GOOGLE_SHEETS_CREDENTIALS ?? config.WAREHOUSE_GOOGLE_APPLICATION_CREDENTIALS;
  registry.register(new GoogleSheetsConnector({ config,
    ...(config.GOOGLE_SHEETS_SPREADSHEET_ID && sheetsKey ? { adapter: new GoogleSheetsReadAdapter(sheetsKey) } : {}),
  }));
  registry.register(new GoogleCloudConnector({ config,
    ...(config.GOOGLE_CLOUD_PROJECT && config.GOOGLE_CLOUD_PROJECT_NUMBER ? { adapter: new GoogleServiceUsageAdapter(config.GOOGLE_APPLICATION_CREDENTIALS ? { keyFilename: config.GOOGLE_APPLICATION_CREDENTIALS } : {}) } : {}),
  }));
  registry.register(new LinkedInMemberConnector({ config,
    ...(config.LINKEDIN_MEMBER_ACCESS_TOKEN ? { adapter: new FetchLinkedInMemberAdapter() } : {}) }));
  registry.register(new LinkedInConnector({ config, ...(config.LINKEDIN_ACCESS_TOKEN ? { adapter: new FetchLinkedInAdapter() } : {}) }));
  registry.register(new MetaAdsConnector({ config,
    ...(config.META_ADS_ACCESS_TOKEN && config.META_ADS_ACCOUNT_ID ? { adapter: new FetchMetaAdapter() } : {}),
  }));
  registry.register(
    new Ga4Connector({
      config,
      ...(config.GA4_PROPERTY_ID
        ? {
            adapter: new GoogleAnalyticsDataAdapter(
              config.GOOGLE_APPLICATION_CREDENTIALS
                ? { keyFilename: config.GOOGLE_APPLICATION_CREDENTIALS }
                : {},
            ),
            audienceAdapter: new GoogleGa4AudienceAdapter({
              ...(config.GOOGLE_APPLICATION_CREDENTIALS ? { keyFilename: config.GOOGLE_APPLICATION_CREDENTIALS } : {}),
              writeEnabled: config.GA4_WRITE_ENABLED,
              timeoutMs: config.GA4_TIMEOUT_MS,
            }),
          }
        : {}),
    }),
  );
  registry.register(
    new SearchConsoleConnector({
      config,
      ...(config.SEARCH_CONSOLE_SITE_URL
        ? {
            adapter: new GoogleSearchConsoleAdapter(
              config.GOOGLE_APPLICATION_CREDENTIALS
                ? { keyFilename: config.GOOGLE_APPLICATION_CREDENTIALS }
                : {},
            ),
          }
        : {}),
    }),
  );
  const googleAdsOAuthConfigured = Boolean(
    config.GOOGLE_ADS_ACCESS_TOKEN ||
    (config.GOOGLE_ADS_OAUTH_CLIENT_ID && config.GOOGLE_ADS_OAUTH_CLIENT_SECRET && config.GOOGLE_ADS_REFRESH_TOKEN),
  );
  let googleAdsAdapter: GoogleAdsFetchAdapter | undefined;
  if (googleAdsOAuthConfigured && config.GOOGLE_ADS_CUSTOMER_ID) {
    const oauth = new google.auth.OAuth2(config.GOOGLE_ADS_OAUTH_CLIENT_ID, config.GOOGLE_ADS_OAUTH_CLIENT_SECRET);
    oauth.setCredentials({
      ...(config.GOOGLE_ADS_ACCESS_TOKEN ? { access_token: config.GOOGLE_ADS_ACCESS_TOKEN } : {}),
      ...(config.GOOGLE_ADS_REFRESH_TOKEN ? { refresh_token: config.GOOGLE_ADS_REFRESH_TOKEN } : {}),
    });
    googleAdsAdapter = new GoogleAdsFetchAdapter(async () => {
      const token = await oauth.getAccessToken();
      if (!token.token) throw new Error("Google Ads OAuth did not return an access token");
      return token.token;
    });
  }
  registry.register(new GoogleAdsConnector({ config, ...(googleAdsAdapter ? { adapter: googleAdsAdapter } : {}) }));
  const googleBusinessOAuthConfigured = Boolean(
    config.GOOGLE_BUSINESS_ACCESS_TOKEN ||
    (config.GOOGLE_BUSINESS_OAUTH_CLIENT_ID && config.GOOGLE_BUSINESS_OAUTH_CLIENT_SECRET && config.GOOGLE_BUSINESS_REFRESH_TOKEN),
  );
  let googleBusinessAdapter: GoogleBusinessFetchAdapter | undefined;
  if (googleBusinessOAuthConfigured && config.GOOGLE_BUSINESS_ACCOUNT_ID && config.GOOGLE_BUSINESS_LOCATION_ID) {
    const oauth = new google.auth.OAuth2(
      config.GOOGLE_BUSINESS_OAUTH_CLIENT_ID,
      config.GOOGLE_BUSINESS_OAUTH_CLIENT_SECRET,
    );
    oauth.setCredentials({
      ...(config.GOOGLE_BUSINESS_ACCESS_TOKEN ? { access_token: config.GOOGLE_BUSINESS_ACCESS_TOKEN } : {}),
      ...(config.GOOGLE_BUSINESS_REFRESH_TOKEN ? { refresh_token: config.GOOGLE_BUSINESS_REFRESH_TOKEN } : {}),
    });
    googleBusinessAdapter = new GoogleBusinessFetchAdapter(async () => {
      const token = await oauth.getAccessToken();
      if (!token.token) throw new Error("Google Business Profile OAuth did not return an access token");
      return token.token;
    });
  }
  registry.register(new GoogleBusinessConnector({ config, ...(googleBusinessAdapter ? { adapter: googleBusinessAdapter } : {}) }));
  registry.register(
    new MetaConnector({
      config,
      ...(config.META_ACCESS_TOKEN && (config.META_INSTAGRAM_ACCOUNT_ID || config.META_FACEBOOK_PAGE_ID)
        ? { adapter: new FetchMetaAdapter() }
        : {}),
    }),
  );
  registry.register(
    new BigQueryConnector({
      config,
      ...(config.GOOGLE_CLOUD_PROJECT
        ? {
            adapter: new GoogleBigQueryAdapter({
              projectId: config.GOOGLE_CLOUD_PROJECT,
              ...(config.GOOGLE_APPLICATION_CREDENTIALS
                ? { keyFilename: config.GOOGLE_APPLICATION_CREDENTIALS }
                : {}),
            }),
          }
        : {}),
    }),
  );
  registry.register(
    new BookingsConnector({
      config,
      ...(config.BOOKINGS_DATABASE_URL
        ? { adapter: new MySqlBookingsAdapter(config.BOOKINGS_DATABASE_URL) }
        : {}),
    }),
  );
  registry.register(new StripeConnector({
    config,
    ...(config.STRIPE_RESTRICTED_KEY ? { adapter: new FetchStripeAdapter() } : {}),
  }));

  return registry;
}
