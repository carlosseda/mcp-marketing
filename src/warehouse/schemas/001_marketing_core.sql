-- Replace YOUR_PROJECT_ID before applying this migration.
-- Run with an administrative migration identity, never the MCP runtime identity.

CREATE SCHEMA IF NOT EXISTS `YOUR_PROJECT_ID.marketing`
OPTIONS (
  location = 'EU',
  description = 'Marketing, acquisition and booking warehouse'
);

CREATE TABLE IF NOT EXISTS `YOUR_PROJECT_ID.marketing.connections` (
  id STRING NOT NULL,
  provider STRING NOT NULL,
  account_id STRING NOT NULL,
  account_name STRING,
  status STRING NOT NULL,
  permissions ARRAY<STRING>,
  token_reference STRING,
  created_at TIMESTAMP NOT NULL,
  updated_at TIMESTAMP NOT NULL,
  last_sync TIMESTAMP
)
CLUSTER BY provider, status
OPTIONS (description = 'Provider connection metadata. token_reference points to a secret store and is never a token.');

CREATE TABLE IF NOT EXISTS `YOUR_PROJECT_ID.marketing.sync_log` (
  sync_id STRING NOT NULL,
  provider STRING NOT NULL,
  account_id STRING,
  started_at TIMESTAMP NOT NULL,
  finished_at TIMESTAMP,
  status STRING NOT NULL,
  rows_read INT64,
  rows_written INT64,
  cursor_start STRING,
  cursor_end STRING,
  error_code STRING,
  error_message_redacted STRING
)
PARTITION BY DATE(started_at)
CLUSTER BY provider, status;

-- Normalized reservations produced by the optional booking adapter.
-- Attribution is denormalised here rather than in a second table: the source
-- system records it on the booking row itself. transaction_id is nullable,
-- because telephone and historical bookings never carry one, and the earlier
-- NOT NULL definition would have rejected every real row.
CREATE TABLE IF NOT EXISTS `YOUR_PROJECT_ID.marketing.bookings` (
  booking_id INT64 NOT NULL,
  reference STRING,
  transaction_id STRING,
  booking_date TIMESTAMP NOT NULL,
  reservation_date DATE,
  language STRING,
  pack STRING,
  booking_total NUMERIC NOT NULL,
  participants INT64,
  channel STRING,
  utm_source STRING,
  utm_medium STRING,
  utm_campaign STRING,
  utm_content STRING,
  utm_term STRING,
  gclid STRING,
  fbclid STRING,
  landing_page STRING,
  referrer STRING,
  cancelled BOOL,
  ingested_at TIMESTAMP NOT NULL
)
PARTITION BY DATE(booking_date)
CLUSTER BY channel, utm_source, pack
OPTIONS (description = 'Commercial booking facts with denormalised acquisition data and no directly identifying customer fields.');


CREATE TABLE IF NOT EXISTS `YOUR_PROJECT_ID.marketing.ga4_events` (
  event_date DATE NOT NULL,
  event_timestamp TIMESTAMP NOT NULL,
  anonymous_user_id STRING,
  session_id STRING,
  event_name STRING NOT NULL,
  transaction_id STRING,
  source STRING,
  medium STRING,
  campaign STRING,
  landing_page STRING,
  page_location STRING,
  country STRING,
  language STRING,
  device STRING,
  booking_total NUMERIC,
  pack STRING,
  event_parameters JSON,
  ingested_at TIMESTAMP NOT NULL
)
PARTITION BY event_date
CLUSTER BY event_name, source, country;

CREATE TABLE IF NOT EXISTS `YOUR_PROJECT_ID.marketing.ga4_sessions` (
  session_date DATE NOT NULL,
  session_id STRING NOT NULL,
  anonymous_user_id STRING,
  source STRING,
  medium STRING,
  campaign STRING,
  landing_page STRING,
  referrer STRING,
  country STRING,
  language STRING,
  device STRING,
  engaged BOOL,
  open_booking INT64,
  begin_checkout INT64,
  purchases INT64,
  booking_total NUMERIC,
  ingested_at TIMESTAMP NOT NULL
)
PARTITION BY session_date
CLUSTER BY source, medium, country;

CREATE TABLE IF NOT EXISTS `YOUR_PROJECT_ID.marketing.ga4_daily` (
  date DATE NOT NULL,
  property_id STRING NOT NULL,
  country STRING,
  language STRING,
  device STRING,
  source STRING,
  medium STRING,
  campaign STRING,
  active_users INT64,
  new_users INT64,
  sessions INT64,
  engaged_sessions INT64,
  events INT64,
  key_events FLOAT64,
  booking_total NUMERIC,
  ingested_at TIMESTAMP NOT NULL
)
PARTITION BY date
CLUSTER BY source, country, device
OPTIONS (description = 'Aggregated daily GA4 Data API rows; not synthetic event- or session-level data.');

CREATE TABLE IF NOT EXISTS `YOUR_PROJECT_ID.marketing.search_console_daily` (
  date DATE NOT NULL,
  site_url STRING NOT NULL,
  query STRING,
  page STRING,
  country STRING,
  device STRING,
  clicks INT64,
  impressions INT64,
  ctr FLOAT64,
  position FLOAT64,
  ingested_at TIMESTAMP NOT NULL
)
PARTITION BY date
CLUSTER BY country, device;

CREATE TABLE IF NOT EXISTS `YOUR_PROJECT_ID.marketing.google_ads_campaigns` (
  date DATE NOT NULL,
  customer_id STRING NOT NULL,
  campaign_id STRING NOT NULL,
  campaign_name STRING,
  campaign_status STRING,
  impressions INT64,
  clicks INT64,
  cost NUMERIC,
  conversions FLOAT64,
  conversion_value NUMERIC,
  bookings INT64,
  booking_total NUMERIC,
  currency STRING,
  ingested_at TIMESTAMP NOT NULL
)
PARTITION BY date
CLUSTER BY customer_id, campaign_id;

CREATE TABLE IF NOT EXISTS `YOUR_PROJECT_ID.marketing.google_ads_keywords` (
  date DATE NOT NULL,
  customer_id STRING NOT NULL,
  campaign_id STRING,
  ad_group_id STRING,
  keyword STRING,
  match_type STRING,
  impressions INT64,
  clicks INT64,
  cost NUMERIC,
  conversions FLOAT64,
  booking_total NUMERIC,
  ingested_at TIMESTAMP NOT NULL
)
PARTITION BY date
CLUSTER BY campaign_id, ad_group_id;

CREATE TABLE IF NOT EXISTS `YOUR_PROJECT_ID.marketing.google_ads_search_terms` (
  date DATE NOT NULL,
  customer_id STRING NOT NULL,
  campaign_id STRING,
  ad_group_id STRING,
  search_term STRING,
  impressions INT64,
  clicks INT64,
  cost NUMERIC,
  conversions FLOAT64,
  booking_total NUMERIC,
  ingested_at TIMESTAMP NOT NULL
)
PARTITION BY date
CLUSTER BY campaign_id, ad_group_id;

CREATE TABLE IF NOT EXISTS `YOUR_PROJECT_ID.marketing.meta_account_daily` (
  date DATE NOT NULL,
  account_id STRING NOT NULL,
  platform STRING NOT NULL,
  followers INT64,
  reach INT64,
  impressions INT64,
  engagement INT64,
  clicks INT64,
  ingested_at TIMESTAMP NOT NULL
)
PARTITION BY date
CLUSTER BY platform, account_id;

CREATE TABLE IF NOT EXISTS `YOUR_PROJECT_ID.marketing.meta_content_daily` (
  date DATE NOT NULL,
  account_id STRING NOT NULL,
  content_id STRING NOT NULL,
  content_type STRING,
  permalink STRING,
  published_at TIMESTAMP,
  reach INT64,
  impressions INT64,
  engagement INT64,
  clicks INT64,
  video_plays INT64,
  ingested_at TIMESTAMP NOT NULL
)
PARTITION BY date
CLUSTER BY content_type, account_id;

CREATE TABLE IF NOT EXISTS `YOUR_PROJECT_ID.marketing.meta_audience_daily` (
  date DATE NOT NULL,
  account_id STRING NOT NULL,
  dimension STRING NOT NULL,
  dimension_value STRING NOT NULL,
  audience_size INT64,
  ingested_at TIMESTAMP NOT NULL
)
PARTITION BY date
CLUSTER BY dimension, account_id;

CREATE TABLE IF NOT EXISTS `YOUR_PROJECT_ID.marketing.google_business_daily` (
  date DATE NOT NULL,
  location_id STRING NOT NULL,
  metric STRING NOT NULL,
  value INT64,
  ingested_at TIMESTAMP NOT NULL
)
PARTITION BY date
CLUSTER BY location_id, metric;

-- The reservation row already carries its own acquisition data, so the view no
-- longer joins: `channel` is the channel the business records and `utm_source`
-- is what the visitor arrived with. They are different facts and stay apart.
CREATE OR REPLACE VIEW `YOUR_PROJECT_ID.marketing.marketing_attribution` AS
SELECT
  DATE(booking_date) AS date,
  booking_id,
  reference,
  transaction_id,
  channel,
  utm_source,
  utm_medium,
  utm_campaign,
  utm_content,
  utm_term,
  gclid,
  fbclid,
  landing_page,
  referrer,
  language,
  pack,
  participants,
  booking_total
FROM `YOUR_PROJECT_ID.marketing.bookings`
WHERE cancelled IS NOT TRUE;
