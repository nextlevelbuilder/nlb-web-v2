import { afterEach, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
vi.mock("@/lib/auth-api-key", async () => (await import("../live-api/live-api-fixtures")).authApiKeyMock);
import { getDb } from "@/lib/db";
import { policy } from "@/lib/referrals/sharing";
import { GET as getSettings, POST, PATCH } from "@/app/api/v1/affiliate-admin/sharing/route";
import { POST as enroll } from "@/app/api/v1/affiliates/me/route";
import { GET, PATCH as split } from "@/app/api/v1/affiliates/sharing/route";
import { GET as preview } from "@/app/api/v1/affiliates/sharing/preview/route";
import { asCaller, getRequest, jsonRequest, seedOperator, seedUser, setCaller } from "./referral-api-fixtures";

afterEach(() => {
  vi.unstubAllEnvs();
  setCaller(null);
});
it("requires two operators to publish, then enrolls an invited owner with a private split", async () => {
  vi.stubEnv("AFFILIATES_ENABLED", "true");
  vi.stubEnv("AFFILIATE_SHARING_ENABLED", "true");
  const db = getDb();
  const operator = await seedOperator(["affiliate:manage"]),
    second = await seedOperator(["affiliate:manage"]),
    member = await seedUser("sharing");
  const admin = "/api/v1/affiliate-admin/sharing",
    path = "/api/v1/affiliates/sharing";
  const { settings } = await policy(db);
  settings.invitations.push(member.id);
  settings.fx = { vndPerUsd: 25000, effectiveAt: 1, source: "test fixture" };
  const proposal = () => POST(jsonRequest(admin, "POST", { settings, version: 0, reason: "Test FX policy" }));
  const join = () => enroll(jsonRequest("/api/v1/affiliates/me", "POST", { termsVersion: "2026-11-02" }));
  setCaller(asCaller(member, "session"));
  expect((await proposal()).status).toBe(403);
  expect((await join()).status).toBe(403);
  setCaller(asCaller(operator, "session"));
  expect((await getSettings(getRequest(admin))).status).toBe(200);
  const proposed = await proposal();
  expect(proposed.status).toBe(200);
  const {
    data: { id },
  } = await proposed.json();
  const approve = () => PATCH(jsonRequest(admin, "PATCH", { id }));
  expect((await approve()).status).toBe(409);
  setCaller(asCaller(second, "session"));
  expect((await approve()).status).toBe(200);
  expect((await approve()).status).toBe(409);
  expect(await db.all(sql`select * from affiliate_fx`)).toHaveLength(1);
  setCaller(asCaller(member, "session"));
  expect((await join()).status).toBe(201);
  const info = (await (await GET(getRequest(path))).json()).data;
  expect(info.links).toHaveLength(1);
  expect(info.listed).toBe(false);
  expect((await split(jsonRequest(path,"PATCH",{listed:true}))).status).toBe(200);
  expect((await (await GET(getRequest(path))).json()).data.listed).toBe(true);
  expect((await GET(getRequest(path+"?format=csv"))).headers.get("content-type")).toMatch(/csv/);
  const write = (linkId: string) => split(jsonRequest(path, "PATCH", { linkId, s: 3500, version: 0 }));
  expect((await write("foreign")).status).toBe(404);
  expect((await write(info.links[0].linkId)).status).toBe(200);
  expect((await write(info.links[0].linkId)).status).toBe(409);
  const quote = await preview(getRequest(path + "/preview?priceMinor=10000&s=5000"));
  expect((await quote.json()).data).toMatchObject({ discount: 2800, commission: 800, buyerPays: 7200 });
});
