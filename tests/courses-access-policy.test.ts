import { describe, expect, it } from "vitest";
import { COURSE_ACCESS_PLANS, readCourseAccessPlans } from "@/lib/courses/course-access-policy";
import { tierForProductId } from "@/lib/membership/tiers";
import { isMembershipProduct, isOurProduct, PRODUCT_IDS, productIdsForPlans } from "@/lib/polar";

describe("course access policy", () => {
  it("defaults to every paid plan", () => {
    expect(COURSE_ACCESS_PLANS).toEqual(["premium", "vip"]);
    expect(readCourseAccessPlans(undefined)).toEqual(["premium", "vip"]);
    expect(readCourseAccessPlans("  ")).toEqual(["premium", "vip"]);
  });

  it("reads a comma-separated plan list from the env var", () => {
    expect(readCourseAccessPlans("vip")).toEqual(["vip"]);
    expect(readCourseAccessPlans("VIP, premium")).toEqual(["vip", "premium"]);
    expect(readCourseAccessPlans("none")).toEqual([]);
  });

  it("falls back to the constant when the var names no known plan", () => {
    expect(readCourseAccessPlans("platinum")).toEqual(["premium", "vip"]);
  });

  it("counts the legacy Early Birds product as Premium, for entitlement only", () => {
    const legacy = "34561659-7e9b-4c76-80a8-082a2b1cc95e";
    expect(tierForProductId(legacy)).toBe("premium");
    // Webhooks must record its events, but it is not sold and sends no new-purchase onboarding.
    expect(isOurProduct(legacy)).toBe(true);
    expect(isMembershipProduct(legacy)).toBe(false);
    expect(productIdsForPlans(["premium"])).not.toContain(legacy);
  });

  it("maps plans to every billing interval's Polar product", () => {
    expect(productIdsForPlans(["vip"]).sort()).toEqual([PRODUCT_IDS.VIP_QUARTERLY, PRODUCT_IDS.VIP_ANNUAL].sort());
    expect(productIdsForPlans(["vip"])).not.toContain(PRODUCT_IDS.PREMIUM_ANNUAL);
  });
});
