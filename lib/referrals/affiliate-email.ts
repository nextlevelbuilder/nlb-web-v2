import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db";

const messages = {
  approved: ["Referral commission approved", "Hoa hồng giới thiệu đã được duyệt"],
  method: [
    "Payout details changed. If this wasn't you, contact support immediately.",
    "Thông tin nhận tiền đã đổi. Hãy liên hệ hỗ trợ ngay nếu bạn không thực hiện thay đổi này.",
  ],
  tier: ["You reached a new affiliate level", "Bạn đã lên hạng giới thiệu mới"],
  withdrawal_pending: ["Payout request received", "Đã nhận yêu cầu rút tiền"],
  withdrawal_processing: ["Payout in progress", "Đang xử lý yêu cầu rút tiền"],
  withdrawal_cancelled: ["Payout cancelled", "Đã hủy yêu cầu rút tiền"],
  withdrawal_rejected: ["Payout request declined", "Yêu cầu rút tiền bị từ chối"],
  withdrawal_failed: ["Payout failed", "Chi trả không thành công"],
  withdrawal_review: ["Payout under review", "Khoản chi đang được đối soát"],
  withdrawal_completed: ["Payout completed", "Đã hoàn tất chi trả"],
};

interface Message {
  email: string;
  subject: string;
  text: string;
  key: string;
}
interface Job {
  event_key: string;
  kind: keyof typeof messages;
  affiliate_id: string;
  attempts: number;
}

/** Users have no persisted locale, so every message includes both languages and localized links.
 * Short leases recover worker exits. A stable provider key handles retries after an ambiguous send.
 * Financial transactions never wait for email, and delivery never invokes a financial handler.
 */
export async function drainAffiliateEmail(db: AppDb, origin: string, send: (message: Message) => Promise<void>, now = Date.now()) {
  const lease = crypto.randomUUID();
  const jobs = await db.all<Job>(sql`UPDATE affiliate_email_outbox
    SET lease=${lease}, due_at=${now + 600_000}, attempts=attempts+1
    WHERE event_key IN (SELECT event_key FROM affiliate_email_outbox
      WHERE sent_at IS NULL AND dead_at IS NULL AND due_at <= ${now}
      ORDER BY due_at,created_at,event_key LIMIT 20)
    RETURNING event_key,kind,affiliate_id,attempts`);
  let sent = 0;
  for (const job of jobs) {
    const owns = sql`event_key=${job.event_key} AND lease=${lease}`;
    const [recipient] = await db.all<{ email: string }>(sql`SELECT u.email FROM affiliates a
      JOIN users u ON a.user_id=u.id WHERE a.id=${job.affiliate_id} AND u.email_verified=1`);
    try {
      if (!recipient || !Object.hasOwn(messages, job.kind)) throw new Error("recipient or event unavailable");
      const [en, vi] = messages[job.kind];
      await send({
        email: recipient.email,
        key: "affiliate:" + job.event_key,
        subject: "NLB · " + en,
        text: [
          vi,
          origin + "/vi/account/referrals",
          "",
          en,
          origin + "/account/referrals",
          "",
          "Next Level Builders · hi@nextlevelbuilder.io",
        ].join("\n"),
      });
    } catch {
      await db.run(sql`UPDATE affiliate_email_outbox SET lease=NULL,
        due_at=${now + 3_600_000 * 2 ** Math.min(3, job.attempts - 1)},
        dead_at=${job.attempts >= 5 ? now : null} WHERE ${owns}`);
      continue;
    }
    await db.run(sql`UPDATE affiliate_email_outbox SET sent_at=${now},lease=NULL WHERE ${owns}`);
    sent++;
  }
  return { claimed: jobs.length, sent };
}

export interface AffiliateEmailEnv {
  AFFILIATE_EMAIL_ENABLED?: string;
  NEXT_PUBLIC_APP_URL?: string;
  RESEND_API_KEY?: string;
  RESEND_FROM_EMAIL?: string;
}

export async function deliverAffiliateEmail(db: AppDb, env: AffiliateEmailEnv) {
  // An explicit opt-in is required on production. Preview, staging and tests never send mail.
  if (
    env.AFFILIATE_EMAIL_ENABLED !== "true" ||
    env.NEXT_PUBLIC_APP_URL !== "https://nextlevelbuilder.io" ||
    !env.RESEND_API_KEY ||
    !env.RESEND_FROM_EMAIL
  )
    return;
  const { Resend } = await import("resend");
  const client = new Resend(env.RESEND_API_KEY);
  const from = "Next Level Builders <" + env.RESEND_FROM_EMAIL + ">";
  return drainAffiliateEmail(db, env.NEXT_PUBLIC_APP_URL, async ({ email, subject, text, key }) => {
    const result = await client.emails.send({ from, to: [email], subject, text }, { idempotencyKey: key });
    if (result.error || !result.data?.id) throw new Error("Affiliate notification delivery failed");
  });
}
