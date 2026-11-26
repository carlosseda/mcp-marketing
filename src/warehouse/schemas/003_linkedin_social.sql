-- Apply using the warehouse writer identity. Existing datasets and tables are preserved.
CREATE TABLE IF NOT EXISTS `YOUR_PROJECT_ID.marketing.linkedin_company_daily` (
  date DATE NOT NULL, organization_id STRING NOT NULL, statistic STRING NOT NULL, scope STRING NOT NULL,
  period_start TIMESTAMP NOT NULL, period_end TIMESTAMP NOT NULL, payload_json STRING NOT NULL, ingested_at TIMESTAMP NOT NULL
) PARTITION BY date CLUSTER BY organization_id, statistic;
CREATE TABLE IF NOT EXISTS `YOUR_PROJECT_ID.marketing.linkedin_company_posts` (
  snapshot_date DATE NOT NULL, organization_id STRING NOT NULL, post_urn STRING NOT NULL,
  published_at TIMESTAMP, modified_at TIMESTAMP, payload_json STRING NOT NULL, ingested_at TIMESTAMP NOT NULL
) PARTITION BY snapshot_date CLUSTER BY organization_id;
CREATE TABLE IF NOT EXISTS `YOUR_PROJECT_ID.marketing.linkedin_member_daily` (
  date DATE NOT NULL, member_id STRING NOT NULL, metric STRING NOT NULL, value INT64, scope STRING NOT NULL,
  period_start TIMESTAMP NOT NULL, period_end TIMESTAMP NOT NULL, payload_json STRING NOT NULL, ingested_at TIMESTAMP NOT NULL
) PARTITION BY date CLUSTER BY member_id, metric;
CREATE TABLE IF NOT EXISTS `YOUR_PROJECT_ID.marketing.linkedin_member_snapshots` (
  snapshot_date DATE NOT NULL, member_id STRING NOT NULL, followers_count INT64, payload_json STRING NOT NULL, ingested_at TIMESTAMP NOT NULL
) PARTITION BY snapshot_date CLUSTER BY member_id;
