import { prepareReferralOffer, referralFields } from "@/lib/referrals/provider-v2";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { polar } from "@/lib/polar";
import { createCourseVideoCheckout } from "@/lib/courses/course-checkout";
import { courseNotFound } from "@/lib/courses/course-errors";
import { courseCheckoutSchema } from "@/lib/courses/course-video-schemas";
import { getPublishedVideoBySlug } from "@/lib/courses/course-video-service";
import { readJsonBody, readSlug, requireCaller, toErrorResponse, type RouteContext } from "@/lib/courses/course-route-helpers";

export const dynamic = "force-dynamic";

/** Signed-in buyers only: the checkout is bound to the account email so the order maps back to them. */
export async function POST(request: Request, context: RouteContext) {
  try {
    const caller = await requireCaller(request, { mcpWrite: true });
    const slug = await readSlug(context);
    const input = courseCheckoutSchema.extend(referralFields).parse(await readJsonBody(request));
    const video = await getPublishedVideoBySlug(slug, getDb());
    if (!video?.polarProductId) throw courseNotFound();
    const decision = await prepareReferralOffer(getDb(), request, caller.user.id, video.polarProductId, input, { cartKey: video.id });
    if (decision.response) return decision.response;
    const checkout = await createCourseVideoCheckout(video, { id: caller.user.id, email: caller.user.email }, polar, input.locale, decision.offer);
    return NextResponse.json({ url: checkout.url });
  } catch (error) {
    return toErrorResponse(error, "Course video checkout");
  }
}
