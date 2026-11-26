import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { z } from "zod/v4";
import type { AppConfig } from "../../config/env.js";
import type { GoogleAdsConnector, GoogleAdsRecord } from "../../connectors/google-ads/google-ads-connector.js";

const text = (max: number) => z.string().trim().min(1).max(max);
export const campaignPlanSchema = z.object({
  name: text(100),
  currency: z.string().regex(/^[A-Z]{3}$/),
  daily_budget: z.number().positive().multipleOf(0.01).optional(),
  total_budget: z.number().positive().multipleOf(0.01).optional(),
  start_date: z.iso.date().optional(),
  end_date: z.iso.date().optional(),
  language_ids: z.array(z.string().regex(/^\d+$/)).min(1).max(5),
  bidding: z.enum(["MANUAL_CPC", "MAXIMIZE_CONVERSIONS", "MAXIMIZE_CLICKS"]),
  cpc_bid: z.number().positive().multipleOf(0.01).max(100),
  search_partners: z.boolean().default(false),
  proximity: z.object({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180), radius_km: z.number().min(1).max(100) }).optional(),
  geo_target_ids: z.array(z.string().regex(/^\d+$/)).min(1).max(50).optional(),
  schedules: z.array(z.object({ day: z.enum(["MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY", "SUNDAY"]),
    start_hour: z.number().int().min(0).max(23), end_hour: z.number().int().min(1).max(24) }).refine(v => v.start_hour < v.end_hour)).max(42).default([]),
  ad_groups: z.array(z.object({ name: text(100),
    keywords: z.array(z.object({ text: text(80), match_type: z.enum(["EXACT", "PHRASE", "BROAD"]), negative: z.boolean().default(false) })).min(1).max(100),
    ads: z.array(z.object({ final_url: z.url().refine(v => new URL(v).protocol === "https:"),
      headlines: z.array(text(30)).min(3).max(15), descriptions: z.array(text(90)).min(2).max(4) })).min(1).max(3),
  })).min(1).max(10),
}).strict().superRefine((plan, ctx) => {
  const reject = (path: string, message: string) => ctx.addIssue({ code: "custom", path: [path], message });
  if ((plan.total_budget === undefined) === (plan.daily_budget === undefined)) {
    reject("total_budget", "Specify exactly one of total_budget or daily_budget");
  }
  if (plan.total_budget !== undefined && (!plan.start_date || !plan.end_date)) {
    reject("start_date", "Total budgets require both start_date and end_date");
  }
  if ((plan.start_date && !plan.end_date) || (!plan.start_date && plan.end_date)) {
    reject("end_date", "Specify both dates or neither");
  }
  if (plan.start_date && plan.end_date && plan.start_date > plan.end_date) {
    reject("end_date", "End date must not precede start date");
  }
  if ((plan.geo_target_ids === undefined) === (plan.proximity === undefined)) {
    reject("geo_target_ids", "Specify exactly one of geo_target_ids or proximity");
  }
});
export type CampaignPlan = z.infer<typeof campaignPlanSchema>;

export function campaignOperations(customerId: string, plan: CampaignPlan): GoogleAdsRecord[] {
  const prefix = `customers/${customerId}`;
  const campaign = `${prefix}/campaigns/-2`;
  const budget = `${prefix}/campaignBudgets/-1`;
  const micros = (amount: number) => String(Math.round(amount * 1_000_000));
  const budgetAmount = plan.total_budget !== undefined
    ? { period: "CUSTOM_PERIOD", totalAmountMicros: micros(plan.total_budget) }
    : { period: "DAILY", amountMicros: micros(plan.daily_budget!) };
  const bidding = plan.bidding === "MANUAL_CPC" ? { manualCpc: {} } : plan.bidding === "MAXIMIZE_CLICKS"
    ? { targetSpend: { cpcBidCeilingMicros: micros(plan.cpc_bid) } } : { maximizeConversions: {} };
  const operations: GoogleAdsRecord[] = [
    { campaignBudgetOperation: { create: { resourceName: budget, name: `${plan.name} budget`, ...budgetAmount, deliveryMethod: "STANDARD", explicitlyShared: false } } },
    { campaignOperation: { create: { resourceName: campaign, name: plan.name, status: "PAUSED", advertisingChannelType: "SEARCH", campaignBudget: budget,
      containsEuPoliticalAdvertising: "DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING", ...bidding,
      ...(plan.start_date && plan.end_date ? { startDateTime: `${plan.start_date} 00:00:00`, endDateTime: `${plan.end_date} 23:59:59` } : {}),
      networkSettings: { targetGoogleSearch: true, targetSearchNetwork: plan.search_partners, targetContentNetwork: false },
      geoTargetTypeSetting: { positiveGeoTargetType: "PRESENCE", negativeGeoTargetType: "PRESENCE" } } } },
    ...(plan.geo_target_ids
      ? plan.geo_target_ids.map(id => ({ campaignCriterionOperation: { create: {
        campaign, location: { geoTargetConstant: `geoTargetConstants/${id}` },
      } } }))
      : [{ campaignCriterionOperation: { create: { campaign, proximity: {
        radius: plan.proximity!.radius_km, radiusUnits: "KILOMETERS",
        geoPoint: {
          latitudeInMicroDegrees: Math.round(plan.proximity!.latitude * 1_000_000),
          longitudeInMicroDegrees: Math.round(plan.proximity!.longitude * 1_000_000),
        },
      } } } }]),
    ...plan.language_ids.map(id => ({ campaignCriterionOperation: { create: { campaign, language: { languageConstant: `languageConstants/${id}` } } } })),
    ...plan.schedules.map(s => ({ campaignCriterionOperation: { create: { campaign, adSchedule: { dayOfWeek: s.day, startHour: s.start_hour, endHour: s.end_hour, startMinute: "ZERO", endMinute: "ZERO" } } } })),
  ];
  plan.ad_groups.forEach((group, index) => {
    const adGroup = `${prefix}/adGroups/${-3 - index}`;
    operations.push({ adGroupOperation: { create: { resourceName: adGroup, campaign, name: group.name, status: "ENABLED", type: "SEARCH_STANDARD", cpcBidMicros: micros(plan.cpc_bid) } } });
    operations.push(...group.keywords.map(k => ({ adGroupCriterionOperation: { create: { adGroup, status: "ENABLED", negative: k.negative, keyword: { text: k.text, matchType: k.match_type } } } })));
    operations.push(...group.ads.map(ad => ({ adGroupAdOperation: { create: { adGroup, status: "ENABLED", ad: { finalUrls: [ad.final_url], responsiveSearchAd: {
      headlines: ad.headlines.map(value => ({ text: value })), descriptions: ad.descriptions.map(value => ({ text: value })) } } } } })));
  });
  return operations;
}

type Draft = { customer: string; expires: number; plan: CampaignPlan; digest: string };
export class CampaignDrafts {
  constructor(private config: AppConfig, private ads: () => GoogleAdsConnector) {}
  private directory() { return resolve(this.config.GOOGLE_ADS_DRAFT_DIR); }
  private check() {
    if (!this.config.GOOGLE_ADS_WRITE_ENABLED) throw new Error("Google Ads writes are disabled; enable GOOGLE_ADS_WRITE_ENABLED after deployment review");
    if (!this.config.GOOGLE_ADS_CUSTOMER_ID) throw new Error("Google Ads customer is not configured");
  }
  async prepare(input: CampaignPlan) {
    this.check();
    const plan = campaignPlanSchema.parse(input);
    if (plan.daily_budget !== undefined && plan.daily_budget > this.config.GOOGLE_ADS_MAX_DAILY_BUDGET) throw new Error("Daily budget exceeds configured cap");
    if (plan.total_budget !== undefined && plan.total_budget > this.config.GOOGLE_ADS_MAX_TOTAL_BUDGET) throw new Error("Total budget exceeds configured cap");
    const account = await this.ads().accountInfo();
    if ((account[0]?.customer as GoogleAdsRecord | undefined)?.currencyCode !== plan.currency) throw new Error("Currency must match the configured Google Ads account");
    const customer = this.config.GOOGLE_ADS_CUSTOMER_ID!;
    const operations = campaignOperations(customer, plan);
    await this.ads().mutateCampaignResources(operations, true);
    const id = randomUUID();
    const digest = createHash("sha256").update(JSON.stringify({ customer, plan })).digest("hex");
    const draft: Draft = { customer, plan, digest, expires: Date.now() + 30 * 60_000 };
    await mkdir(this.directory(), { recursive: true, mode: 0o700 });
    await writeFile(resolve(this.directory(), `${id}.json`), JSON.stringify(draft), { flag: "wx", mode: 0o600 });
    return { draft_id: id, confirmation: `CREATE PAUSED ${id} ${digest}`, expires_at: new Date(draft.expires).toISOString(),
      customer_id: customer, plan, status: "PAUSED", validated: true,
      warning: plan.total_budget !== undefined ? "Total budget limits campaign lifetime spend; campaign starts PAUSED. Review the complete plan before creation." : "Daily budget is an average, not a hard daily spending limit. Review all settings and give explicit approval before calling ads_create_campaign." };
  }
  async create(id: string, confirmation: string) {
    this.check();
    if (!z.uuid().safeParse(id).success) throw new Error("Invalid draft ID");
    const file = resolve(this.directory(), `${id}.json`);
    const draft = JSON.parse(await readFile(file, "utf8")) as Draft;
    const plan = campaignPlanSchema.parse(draft.plan);
    const digest = createHash("sha256").update(JSON.stringify({ customer: draft.customer, plan })).digest("hex");
    if (digest !== draft.digest || confirmation !== `CREATE PAUSED ${id} ${digest}`) throw new Error("Explicit confirmation must match the prepared draft");
    if (draft.customer !== this.config.GOOGLE_ADS_CUSTOMER_ID || !Number.isFinite(draft.expires) || Date.now() >= draft.expires) throw new Error("Draft expired or account changed; prepare again");
    if (plan.daily_budget !== undefined && plan.daily_budget > this.config.GOOGLE_ADS_MAX_DAILY_BUDGET) throw new Error("Daily budget exceeds configured cap");
    if (plan.total_budget !== undefined && plan.total_budget > this.config.GOOGLE_ADS_MAX_TOTAL_BUDGET) throw new Error("Total budget exceeds configured cap");
    // Claim the submission with exclusive creation before any network request.
    // A rename can replace its destination and is not an exclusive claim across
    // concurrent readers. Retain both the prepared plan and permanent claim for
    // reconciliation; never remove a claim after timeouts or ambiguous outcomes.
    try {
      await writeFile(resolve(this.directory(), id + ".submitted.json"), JSON.stringify(draft), { flag: "wx", mode: 0o600 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") {
        throw new Error("Draft already submitted. Reconcile Google Ads before any new creation; do not retry.");
      }
      throw error;
    }
    try {
      const result = await this.ads().mutateCampaignResources(campaignOperations(draft.customer, plan), false);
      await writeFile(resolve(this.directory(), `${id}.result.json`), JSON.stringify(result), { flag: "wx", mode: 0o600 });
      const responses = result.mutateOperationResponses as GoogleAdsRecord[] | undefined;
      const resource = responses?.find(r => r.campaignResult)?.campaignResult as GoogleAdsRecord | undefined;
      if (typeof resource?.resourceName !== "string") throw new Error("Provider response lacks campaign resource");
      const campaignId = resource.resourceName.split("/").at(-1)!;
      const verified = await this.ads().campaignConfig(campaignId);
      const rows = verified.campaign as GoogleAdsRecord[];
      if ((rows[0]?.campaign as GoogleAdsRecord | undefined)?.status !== "PAUSED") throw new Error("Created campaign status could not be verified as PAUSED");
      if (plan.total_budget !== undefined) {
        const actualBudget = rows[0]?.campaignBudget as GoogleAdsRecord | undefined;
        const actualCampaign = rows[0]?.campaign as GoogleAdsRecord | undefined;
        if (actualBudget?.period !== "CUSTOM_PERIOD" ||
          Number(actualBudget?.totalAmountMicros) !== Math.round(plan.total_budget * 1_000_000) ||
          actualCampaign?.startDateTime !== `${plan.start_date} 00:00:00` ||
          actualCampaign?.endDateTime !== `${plan.end_date} 23:59:59`) {
          throw new Error("Created campaign total budget or schedule does not match the approved plan");
        }
      }
      if (plan.geo_target_ids) {
        const found = new Set((verified.criteria as GoogleAdsRecord[]).flatMap(row => {
          const location = (row.campaignCriterion as GoogleAdsRecord | undefined)?.location as GoogleAdsRecord | undefined;
          return typeof location?.geoTargetConstant === "string" ? [location.geoTargetConstant] : [];
        }));
        if (!plan.geo_target_ids.every(id => found.has(`geoTargetConstants/${id}`))) {
          throw new Error("Created campaign locations could not be verified against the approved plan");
        }
      }
      return { campaign_resource: resource.resourceName, status: "PAUSED", verified: true, result };
    } catch (error) {
      throw new Error(`Draft consumed. Reconcile Google Ads and draft ${id} before any new creation; do not retry. ${error instanceof Error ? error.message : "Request failed"}`);
    }
  }
}
