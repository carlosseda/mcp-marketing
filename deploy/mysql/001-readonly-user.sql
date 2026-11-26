-- Read-only MySQL account for the Marketing MCP.
--
-- Run once per environment (local copy and production server alike), replacing
-- the placeholder with a password generated for THAT environment only:
--
--   mysql -u root -p < deploy/mysql/001-readonly-user.sql
--
-- Never reuse the application account. The MCP must not be able to modify a
-- reservation even through a bug: SELECT is the only privilege granted here,
-- and the connector adds START TRANSACTION READ ONLY as a second barrier.
--
-- Replace YOUR_DATABASE with this project's database before running.
-- Use a separate account for each deployment and replace the password below.

CREATE USER IF NOT EXISTS 'marketing_mcp_ro'@'localhost'
  IDENTIFIED BY 'REPLACE_WITH_A_PER_ENVIRONMENT_PASSWORD';

ALTER USER 'marketing_mcp_ro'@'localhost'
  IDENTIFIED BY 'REPLACE_WITH_A_PER_ENVIRONMENT_PASSWORD';

GRANT SELECT ON `YOUR_DATABASE`.* TO 'marketing_mcp_ro'@'localhost';

FLUSH PRIVILEGES;

SELECT 'read-only MCP account ready' AS result;
