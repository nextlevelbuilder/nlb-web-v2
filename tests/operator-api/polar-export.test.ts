import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { getDb } from "@/lib/db";
import { users } from "@/lib/db/schema";
import { GET as orders } from "@/app/api/v1/operator/commerce/polar/orders/route";
import { GET as invoices } from "@/app/api/v1/operator/commerce/polar/invoices/route";
import { asCaller, getRequest, seedOperator, seedUser, setCaller } from "../live-api/live-api-fixtures";

vi.mock("@/lib/auth-api-key", async () => (await import("../live-api/live-api-fixtures")).authApiKeyMock);

describe("Polar exports", () => {
  it.each([orders, invoices])("requires a current admin role and an active commerce grant before validation", async get => {
    const request = () => get(getRequest("/api/v1/operator/commerce/polar/orders?format=zip"));
    setCaller(null);
    expect((await request()).status).toBe(401);
    const admin = await seedUser("admin");
    await getDb().update(users).set({ role: "admin" }).where(eq(users.id, admin.id));
    setCaller(asCaller(admin, "session"));
    expect((await request()).status).toBe(403);
    const actor = await seedOperator(["commerce:manage"]);
    setCaller(asCaller(actor, "session"));
    expect((await request()).status).toBe(403);
    await getDb().update(users).set({ role: "admin" }).where(eq(users.id, actor.id));
    expect((await request()).status).toBe(400);
    setCaller(asCaller(actor, "api_key"));
    expect((await request()).status).toBe(403);
    setCaller(asCaller(actor, "delegation"), "mcp:operator");
    for (const q of ["from=2026-02-29&to=2026-03-01", "from=2026-12-01&to=2026-11-30", "from=2026-01-01&to=2026-03-01&limit=21"]) {
      expect((await get(getRequest("/?" + q))).status).toBe(400);
    }
    await getDb().update(users).set({ role: "user" }).where(eq(users.id, actor.id));
    expect((await request()).status).toBe(403);
  });
});
