/** Live Google Ads read + validate-only probe. Never submits a creation. */
import "dotenv/config";
import { readFile } from "node:fs/promises";
import { loadConfig } from "../src/config/env.js";
import { createConnectorRegistry } from "../src/connectors/configured-connectors.js";
import { GoogleAdsConnector } from "../src/connectors/google-ads/google-ads-connector.js";
import { campaignOperations, campaignPlanSchema } from "../src/tools/ads/campaign-drafts.js";

async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--help")) {
    console.log("Usage: npm run ads:preflight -- --plan=/path/to/campaign.json [--campaign-id=ID]");
    return;
  }
  const planPath = args.find((arg) => arg.startsWith("--plan="))?.slice("--plan=".length);
  const campaignId = args.find((arg) => arg.startsWith("--campaign-id="))?.slice("--campaign-id=".length);
  if (!planPath || args.some((arg) => !arg.startsWith("--plan=") && !arg.startsWith("--campaign-id="))) {
    throw new Error("Supply --plan=/path/to/campaign.json and optionally --campaign-id=ID. Use --help for usage.");
  }
  if (campaignId !== undefined && !/^\d+$/.test(campaignId)) throw new Error("--campaign-id must be numeric");
  const plan = campaignPlanSchema.parse(JSON.parse(await readFile(planPath, "utf8")));
  const config = loadConfig();
  const ads = createConnectorRegistry(config).get<GoogleAdsConnector>("google_ads");
  if (!ads || !config.GOOGLE_ADS_CUSTOMER_ID) throw new Error("Google Ads is not configured");
  const account = await ads.accountInfo();
  const customer = account[0]?.customer as { currencyCode?: string } | undefined;
  if (customer?.currencyCode !== plan.currency) throw new Error("Plan currency must match the configured Google Ads account");
  console.log(JSON.stringify({ step: "account_read", ok: true, currency: customer?.currencyCode }));
  if (campaignId) {
    const source = await ads.campaignConfig(campaignId);
    console.log(JSON.stringify({ step: "campaign_config", ok: true, partial: source.partial,
      counts: { campaign: source.campaign?.length, criteria: source.criteria.length, groups: source.ad_groups.length, keywords: source.keywords.length, ads: source.ads.length } }));
  }
  await ads.mutateCampaignResources(campaignOperations(config.GOOGLE_ADS_CUSTOMER_ID, plan), true);
  console.log(JSON.stringify({ step: "validate_only", ok: true, resources_created: 0 }));
}
main().catch(error => { console.error(error instanceof Error ? error.message : "Preflight failed"); process.exitCode = 1; });
