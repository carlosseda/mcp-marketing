import { describe, expect, it } from "vitest";
import { campaignOperations, campaignPlanSchema } from "./campaign-drafts.js";

const germanyPlan = {
  name: "DE | Groups | Spring 2027",
  currency: "EUR",
  total_budget: 80,
  start_date: "2026-10-19",
  end_date: "2026-11-07",
  geo_target_ids: ["2276"],
  language_ids: ["1001"],
  bidding: "MAXIMIZE_CLICKS" as const,
  cpc_bid: 0.6,
  ad_groups: [
    {
      name: "Group Services",
      keywords: [
        { text: "gruppenangebote buchen", match_type: "PHRASE" as const },
      ],
      ads: [{
        final_url: "https://example.com/de/",
        headlines: ["Angebote für Gruppen", "Erlebnis für eure Gruppe", "Jetzt Termin sichern"],
        descriptions: [
          "Entdeckt unsere Angebote und reserviert euren Termin online.",
          "Plant ein Erlebnis mit Freunden. Wählt euren Wunschtermin.",
        ],
      }],
    },
  ],
};

describe("fixed-budget German Search campaign", () => {
  it("validates a finite lifetime budget without a daily budget or proximity", () => {
    const plan = campaignPlanSchema.parse(germanyPlan);
    expect(plan.total_budget).toBe(80);
    expect(plan.geo_target_ids).toEqual(["2276"]);
  });

  it("builds exact Germany presence targeting and total-budget fields", () => {
    const plan = campaignPlanSchema.parse(germanyPlan);
    const ops = campaignOperations("1234567890", plan);
    const budget = (ops[0]!.campaignBudgetOperation as Record<string, any>).create;
    const campaign = (ops[1]!.campaignOperation as Record<string, any>).create;
    expect(budget.period).toBe("CUSTOM_PERIOD");
    expect(budget.totalAmountMicros).toBe("80000000");
    expect(budget.amountMicros).toBeUndefined();
    expect(campaign.status).toBe("PAUSED");
    expect(campaign.startDateTime).toBe("2026-10-19 00:00:00");
    expect(campaign.endDateTime).toBe("2026-11-07 23:59:59");
    expect(campaign.geoTargetTypeSetting.positiveGeoTargetType).toBe("PRESENCE");
    expect(ops.some(op => ((op.campaignCriterionOperation as Record<string, any> | undefined)?.create?.location?.geoTargetConstant) === "geoTargetConstants/2276")).toBe(true);
    expect(ops.some(op => Boolean((op.campaignCriterionOperation as Record<string, any> | undefined)?.create?.proximity))).toBe(false);
  });

  it("rejects combined daily + total spending controls", () => {
    expect(() => campaignPlanSchema.parse({ ...germanyPlan, daily_budget: 4 })).toThrow();
  });

  it("uses every requested location instead of a fixed country", () => {
    const plan = campaignPlanSchema.parse({ ...germanyPlan, geo_target_ids: ["2124", "2840"] });
    const ops = campaignOperations("1234567890", plan);
    const locations = ops.flatMap(op => {
      const criterion = (op.campaignCriterionOperation as Record<string, any> | undefined)?.create;
      return criterion?.location ? [criterion.location.geoTargetConstant] : [];
    });
    expect(locations).toEqual(["geoTargetConstants/2124", "geoTargetConstants/2840"]);
  });

  it("rejects missing end date and ambiguous geo targets", () => {
    expect(() => campaignPlanSchema.parse({ ...germanyPlan, end_date: undefined })).toThrow();
    expect(() => campaignPlanSchema.parse({ ...germanyPlan, proximity: { latitude: 39.54, longitude: 2.7, radius_km: 30 } })).toThrow();
  });
});
