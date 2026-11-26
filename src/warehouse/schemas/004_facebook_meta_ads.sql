-- Additive migration for Facebook snapshots and daily Meta advertising reports.
CREATE TABLE IF NOT EXISTS `YOUR_PROJECT_ID.marketing.facebook_page_snapshots` (
 snapshot_date DATE NOT NULL, page_id STRING NOT NULL, name STRING, followers_count INT64, fan_count INT64,
 payload_json STRING NOT NULL, ingested_at TIMESTAMP NOT NULL
) PARTITION BY snapshot_date CLUSTER BY page_id;
CREATE TABLE IF NOT EXISTS `YOUR_PROJECT_ID.marketing.facebook_posts_snapshots` (
 snapshot_date DATE NOT NULL, page_id STRING NOT NULL, post_id STRING NOT NULL, published_at TIMESTAMP NOT NULL,
 message STRING, permalink STRING, payload_json STRING NOT NULL, ingested_at TIMESTAMP NOT NULL
) PARTITION BY snapshot_date CLUSTER BY page_id;
CREATE TABLE IF NOT EXISTS `YOUR_PROJECT_ID.marketing.meta_ads_account_snapshots` (
 snapshot_date DATE NOT NULL, account_id STRING NOT NULL, currency STRING NOT NULL, account_timezone STRING NOT NULL,
 account_status INT64, campaigns_returned INT64 NOT NULL, insight_rows_returned INT64 NOT NULL,
 report_from DATE NOT NULL, report_to DATE NOT NULL, payload_json STRING NOT NULL, ingested_at TIMESTAMP NOT NULL
) PARTITION BY snapshot_date CLUSTER BY account_id;
CREATE TABLE IF NOT EXISTS `YOUR_PROJECT_ID.marketing.meta_ads_campaign_snapshots` (
 snapshot_date DATE NOT NULL, account_id STRING NOT NULL, campaign_id STRING NOT NULL,
 payload_json STRING NOT NULL, ingested_at TIMESTAMP NOT NULL
) PARTITION BY snapshot_date CLUSTER BY account_id;
CREATE TABLE IF NOT EXISTS `YOUR_PROJECT_ID.marketing.meta_ads_daily` (
 date DATE NOT NULL, account_id STRING NOT NULL, campaign_id STRING NOT NULL, platform STRING NOT NULL,
 account_timezone STRING NOT NULL, currency STRING NOT NULL, spend NUMERIC, impressions INT64, reach INT64, clicks INT64, link_clicks INT64,
 payload_json STRING NOT NULL, ingested_at TIMESTAMP NOT NULL
) PARTITION BY date CLUSTER BY account_id, campaign_id, platform;
