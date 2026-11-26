-- Replace YOUR_PROJECT_ID before applying this migration.
-- Run with an administrative migration identity, never the MCP runtime identity.

-- A dataset created while the project is in the BigQuery sandbox inherits the
-- sandbox defaults: 60 days of table expiration and 60 days of partition
-- expiration. The effect is not a warning but silent data loss. A booking from
-- May lands in an already-expired partition, the INSERT reports success and the
-- rows are gone, and every table would disappear sixty days after creation.

ALTER SCHEMA `YOUR_PROJECT_ID.marketing`
SET OPTIONS (default_partition_expiration_days = NULL, default_table_expiration_days = NULL);

ALTER TABLE `YOUR_PROJECT_ID.marketing.connections`
SET OPTIONS (expiration_timestamp = NULL);

ALTER TABLE `YOUR_PROJECT_ID.marketing.sync_log`
SET OPTIONS (expiration_timestamp = NULL, partition_expiration_days = NULL);

ALTER TABLE `YOUR_PROJECT_ID.marketing.bookings`
SET OPTIONS (expiration_timestamp = NULL, partition_expiration_days = NULL);

ALTER TABLE `YOUR_PROJECT_ID.marketing.ga4_events`
SET OPTIONS (expiration_timestamp = NULL, partition_expiration_days = NULL);

ALTER TABLE `YOUR_PROJECT_ID.marketing.ga4_sessions`
SET OPTIONS (expiration_timestamp = NULL, partition_expiration_days = NULL);

ALTER TABLE `YOUR_PROJECT_ID.marketing.ga4_daily`
SET OPTIONS (expiration_timestamp = NULL, partition_expiration_days = NULL);

ALTER TABLE `YOUR_PROJECT_ID.marketing.search_console_daily`
SET OPTIONS (expiration_timestamp = NULL, partition_expiration_days = NULL);

ALTER TABLE `YOUR_PROJECT_ID.marketing.google_ads_campaigns`
SET OPTIONS (expiration_timestamp = NULL, partition_expiration_days = NULL);

ALTER TABLE `YOUR_PROJECT_ID.marketing.google_ads_keywords`
SET OPTIONS (expiration_timestamp = NULL, partition_expiration_days = NULL);

ALTER TABLE `YOUR_PROJECT_ID.marketing.google_ads_search_terms`
SET OPTIONS (expiration_timestamp = NULL, partition_expiration_days = NULL);

ALTER TABLE `YOUR_PROJECT_ID.marketing.meta_account_daily`
SET OPTIONS (expiration_timestamp = NULL, partition_expiration_days = NULL);

ALTER TABLE `YOUR_PROJECT_ID.marketing.meta_content_daily`
SET OPTIONS (expiration_timestamp = NULL, partition_expiration_days = NULL);

ALTER TABLE `YOUR_PROJECT_ID.marketing.meta_audience_daily`
SET OPTIONS (expiration_timestamp = NULL, partition_expiration_days = NULL);

ALTER TABLE `YOUR_PROJECT_ID.marketing.google_business_daily`
SET OPTIONS (expiration_timestamp = NULL, partition_expiration_days = NULL);
