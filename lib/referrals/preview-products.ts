import { eq } from "drizzle-orm";
import { MEMBERSHIP_PRICES, MEMBERSHIP_PLAN_NAMES, MEMBERSHIP_PLANS } from "@/lib/constants/launch";
import type { AppDb } from "@/lib/db";
import { courseVideos } from "@/lib/db/schema";
import { resolveCourseVideo, resolveStaticSku, isSepayEnabled } from "@/lib/payments/sepay-catalog";

export type PreviewProduct = { title: string; period?: "annual" | "quarterly"; currency: "usd" | "vnd"; priceMinor: number };
/** Display-only examples from the published catalog. Checkout always resolves the actual price again. */
export async function previewProducts(db: AppDb) {
  const products: PreviewProduct[] = [];
  const bank = isSepayEnabled();
  for (const plan of MEMBERSHIP_PLANS)
    for (const period of ["quarterly", "annual"] as const) {
      const title = MEMBERSHIP_PLAN_NAMES[plan];
      products.push({ title, period, currency: "usd", priceMinor: MEMBERSHIP_PRICES[plan][period].amount * 100 });
      const prepaid = bank && resolveStaticSku(`${plan}_${period}`);
      if (prepaid) products.push({ title, period, currency: "vnd", priceMinor: prepaid.amountVnd });
    }
  const toolkit = bank && resolveStaticSku("publishing_toolkit");
  if (toolkit) products.push({ title: toolkit.productName, currency: "vnd", priceMinor: toolkit.amountVnd });
  const videos = await db
    .select({ id: courseVideos.id, title: courseVideos.title, currency: courseVideos.currency, priceCents: courseVideos.priceCents })
    .from(courseVideos)
    .where(eq(courseVideos.status, "published"))
    .orderBy(courseVideos.title);
  for (const video of videos) {
    if (video.currency.toLowerCase() !== "usd" || video.priceCents <= 0) continue;
    products.push({ title: video.title, currency: "usd", priceMinor: video.priceCents });
    const prepaid = bank && resolveCourseVideo(video);
    if (prepaid) products.push({ title: video.title, currency: "vnd", priceMinor: prepaid.amountVnd });
  }
  return products;
}
