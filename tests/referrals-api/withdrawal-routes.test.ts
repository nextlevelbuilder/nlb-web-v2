import { afterEach, expect, it, vi } from "vitest";
vi.mock("@/lib/auth-api-key", async () => (await import("../live-api/live-api-fixtures")).authApiKeyMock);
import { getDb } from "@/lib/db";
import { matureConversions } from "@/lib/referrals/affiliate-conversions";
import { GET as list, POST as create } from "@/app/api/v1/affiliates/withdrawals/route";
import { POST as preview } from "@/app/api/v1/affiliates/withdrawals/preview/route";
import { GET as queue, POST as decide } from "@/app/api/v1/affiliate-admin/withdrawals/route";
import { POST as approve } from "@/app/api/v1/affiliate-admin/payouts/batches/[id]/approve/route";
import { PUT as setMethod, DELETE as remove } from "@/app/api/v1/affiliates/payout-method/route";
import {
  approveAffiliateAction,
  seedOperator,
  asCaller,
  getRequest,
  jsonRequest,
  params,
  readJson,
  seedReferredSale,
  setCaller,
  TEST_ENCRYPTION_KEY,
} from "./referral-api-fixtures";

afterEach(() => {
  vi.unstubAllEnvs();
  setCaller(null);
});
it("checks recent sign-in, replay, ownership, two-person approval, delegation and commerce permissions", async () => {
  vi.stubEnv("ONBOARDING_ENCRYPTION_KEY", TEST_ENCRYPTION_KEY);
  vi.stubEnv("AFFILIATES_ENABLED", "true");
  vi.stubEnv("AFFILIATE_SHARING_ENABLED", "false");
  const { user } = await seedReferredSale();
  await matureConversions(getDb());
  const methodPath = "/api/v1/affiliates/payout-method";
  const path = "/api/v1/affiliates/withdrawals";
  const admin = "/api/v1/affiliate-admin/withdrawals";
  expect((await list(getRequest(path))).status).toBe(404);
  vi.stubEnv("AFFILIATE_SHARING_ENABLED", "true");
  const method = () =>
    jsonRequest(methodPath, "PUT", { type: "paypal", paypalEmail: "recipient@example.com", payeeType: "individual", residency: "other" });
  setCaller(asCaller(user, "session"));
  expect((await setMethod(method())).status).toBe(403);
  setCaller({ ...asCaller(user, "session"), session: { createdAt: new Date() } });
  expect((await setMethod(method())).status).toBe(200);
  expect((await remove(jsonRequest(methodPath, "DELETE", {}))).status).toBe(200);
  expect((await setMethod(method())).status).toBe(200);
  const quote = await readJson(await preview(jsonRequest(path + "/preview", "POST", { grossMinor: 5000 })));
  const key = { "Idempotency-Key": "wd-route-1" };
  const body = { token: quote.data.token };
  const request = () => jsonRequest(path, "POST", body, key);
  const result = await readJson(await create(request()));
  expect(result.data.id).toMatch(/^wd_/);
  expect((await readJson(await create(request()))).data).toEqual(result.data);
  expect((await readJson(await list(getRequest(path + "?id=" + result.data.id)))).data.allocations).toHaveLength(1);
  expect((await queue(getRequest(admin))).status).toBe(403);
  const requester = await seedOperator(["affiliate:manage"]);
  const reviewer = await seedOperator(["affiliate:manage"]);
  const id = result.data.id;
  const approvalId = await approveAffiliateAction(requester, reviewer, "affiliate.payout.approve", { batchId: id });
  expect(
    (await approve(jsonRequest("/api/v1/affiliate-admin/payouts/batches/" + id + "/approve", "POST", { approvalId }), params({ id })))
      .status,
  ).toBe(200);
  const command = () => jsonRequest(admin, "POST", { action: "timeout", id, reference: "test-only", reason: "Pending verification" }, key);
  expect((await decide(command())).status).toBe(403);
  setCaller(asCaller(requester, "delegation"), "mcp:operator");
  expect((await queue(getRequest(admin))).status).toBe(200);
  expect((await decide(command())).status).toBe(403);
  const processor = await seedOperator(["affiliate:manage", "commerce:manage"]);
  setCaller(asCaller(processor, "session"));
  expect((await decide(command())).status).toBe(200);
});
