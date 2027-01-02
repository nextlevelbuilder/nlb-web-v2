import { createHmac, timingSafeEqual } from "node:crypto";
import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db";
import { trafficConfig } from "@/lib/traffic/config";
import { optedOutOfTracking } from "./referral-env";
import type { AffiliateLinkRow } from "./affiliate-links";

export async function recordTouch(db: AppDb, request: Request, link: AffiliateLinkRow, visitor: string, now: number) {
  const key = trafficConfig().TRAFFIC_HASH_SECRET;
  if (!key || key.length < 32 || optedOutOfTracking(request)) return null;
  const id = crypto.randomUUID();
  const hash = createHmac("sha256", key)
    .update("click:" + link.id + ":" + (request.headers.get("cf-connecting-ip") || visitor))
    .digest("hex");
  const valid = await db.get(
    sql`insert into affiliate_touches(id,code,created_at,expires_at) select ${id},${link.code},${now},${now + 86400000} where exists(select 1 from affiliates where id=${link.affiliateId} and status='active') returning id`,
  );
  if (!valid) return null;
  await db
    .run(
      sql`insert or ignore into affiliate_link_clicks(id,link_id,day,visitor_hash,created_at)
 select ${id},${link.id},${String(now)},${hash},${now} where not exists(select 1 from affiliate_link_clicks where link_id=${link.id} and visitor_hash=${hash} and created_at>${now - 3600000})`,
    )
    .catch(() => console.error("Referral statistics unavailable"));
  return (
    id +
    "." +
    createHmac("sha256", key)
      .update("touch:" + id)
      .digest("hex")
  );
}

export async function touches(db: AppDb, request: Request, user: string, now: number) {
  if (optedOutOfTracking(request)) return [];
  const match = request.headers.get("cookie")?.match(/(?:^|;\s*)nlb_aff=([a-f0-9-]{36})\.([a-f0-9]{64})(?:;|$)/);
  const key = trafficConfig().TRAFFIC_HASH_SECRET;
  let id = "";
  if (
    match &&
    key &&
    key.length >= 32 &&
    timingSafeEqual(
      Buffer.from(match[2], "hex"),
      createHmac("sha256", key)
        .update("touch:" + match[1])
        .digest(),
    )
  ) {
    id = match[1];
    await db.run(sql`update affiliate_touches set buyer_id=${user} where id=${id} and buyer_id is null and expires_at>${now}`);
  }
  return db.all<{ code: string; expires: number;touchId?:string }>(
    sql`select code,expires_at as expires,(select id from affiliate_link_clicks where id=affiliate_touches.id) as touchId from affiliate_touches where buyer_id=${user} and expires_at>${now} order by expires_at desc limit 20`,
  );
}
