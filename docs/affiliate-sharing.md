# Affiliate sharing

This supplements the [legacy decision](affiliate-program-adr.md). When enabled, the effective terms are version 2026-11-02. Members with a verified account in good standing need a qualifying paid order or a published invitation. Existing participants explicitly accept the new agreement in Account → Referrals. Historic ledger entries remain payable. Existing links use the account split unless individually set after acceptance. Legacy discount percentages are never interpreted as shares.

## Operating surfaces

- `/affiliates` explains the program. Ranked participants opt in and can withdraw consent. Only the profile name and rank are public.
- `/account` shows click, conversion, earnings and level progress. Use `/account/referrals` to manage links, QR codes, sharing, CSV, payout profiles and requests.
- `/account/referrals/manage` is the affiliate operator console. Review exceptions and the latest 100 members and conversions, put pending orders on hold, suspend accounts and propose policy versions. A second operator signs in to compare and approve the exact stored proposal within 15 minutes. Restore an older version by proposing its settings as a new version. Never copy customer or bank information into reasons.
- `/account/referrals/finance` handles [withdrawals and reconciliation](affiliate-withdrawals.md). Transfers are manual. No system action sends money.
- The Vietnamese locale adds `/vi` before these paths.

## Policy

The editor uses integer basis points and minor units. The five defaults use 0, 100000, 300000, 700000 and 1500000 USD cents. Commission pools are 2000, 2500, 3000, 3500 and 4000 basis points on merchandise after the base reduction. Use current affiliate and SKU IDs in the following examples. Time ranges include the start and exclude the end, in Unix milliseconds.

```json
{
 "members":[{"affiliateId":"example","c":null,"d":2000,"manual":"Pro","start":1793491200000,"end":1825027200000}],
 "mappings":[{"campaign":"autumn","affiliateId":"example","replace":false,"priority":10,"c":null,"start":1793491200000,"end":1825027200000}],
 "products":[{"productId":"example","currency":"usd","excluded":false,"priceMinor":10000,"minimum":100,"costMinor":2000,"cap":5500}],
 "invitations":["example-user"],
 "fx":null
}
```

The FX object requires a positive integer `vndPerUsd`, a documented `source` and `effectiveAt`. No exchange rate or Vietnam tax rate is assumed. Eligible paid SePay orders wait in missing_fx until an approved rate covers their payment time. The hourly job retries up to 25 and pins the original rate. Inspect the review queue before every transfer. Do not substitute the catalog's indicative VND price conversion for approved accounting FX.

The current price check enforces configured SKU limits at publication and checkout. Unconfigured products only enforce a positive retained amount in the shared calculation, plus checkout provider constraints. Supply all margin, provider minimum and fee assumptions before enabling real traffic. Typical one-item checkouts use a 15-minute single-use quote and a first-charge discount. Renewal and subscription change events are excluded. A signed-in buyer can return with an eligible link for another purchase. Referrals and incompatible discounts are alternative checkout choices. First-party attribution expires after 24 hours. Unique click statistics use a rolling hour. GPC and DNT suppress passive tracking.

A V2 conversion commits the accrual through a D1 trigger. The 30-day clock starts on verified payment. Held orders stay excluded until released. Revenue includes matured, unreversed net sales even for a zero commission. Tier history is monotonic. If a refund crosses a former threshold, review rather than downgrade. Existing V1 snapshots retain their policy and unique buyer constraint.

## Contract additions

The full route inventory is at `/openapi.json`. The public stable API remains gated until launch. Use the existing MCP endpoint with OAuth delegation. Responses use the data envelope. An owner can never select another affiliate by passing an account ID.

| Operation | HTTP under /api/v1 | MCP | Scope and behavior |
|---|---|---|---|
| affiliateGetSharing | GET affiliates/sharing | affiliate_get_sharing | mcp:read, rates, split versions, level history |
| affiliatePreviewSharing | GET affiliates/sharing/preview | affiliate_preview_sharing | mcp:read, priceMinor and s → amounts |
| affiliateUpdateSharing | PATCH affiliates/sharing | affiliate_update_sharing | mcp:write, optional linkId, version and s → current state. Stale versions return 409. null restores inheritance. |
| affiliateUpdateSharing | PATCH affiliates/sharing | affiliate_set_ranking_consent | mcp:write, listed boolean after explicit consent |
| affiliateAdminGetSharing | GET affiliate-admin/sharing | affiliate_admin_get_sharing | mcp:operator + affiliate management, settings and reviews |
| affiliateAdminProposeSharing | POST affiliate-admin/sharing | signed-in web only | operator, version + settings + reason → proposal |
| affiliateAdminConfirmSharing | PATCH affiliate-admin/sharing | signed-in web only | second operator, proposal ID → published version |

Quote creation and revalidation are integrated in checkout. On 409 quote_confirmation_required, show buyer-safe values, then resubmit with quoteId only after confirmation or explicitly choose withoutReferral. Sensitive payout details, documents, approvals and recording transfers require web sessions. Only trusted provider handlers settle orders.

## Rollout and recovery

1. Verify the pinned Cloudflare account and staging database per [deployment guide](deployment-guide.md). Export D1 before migration. Record conversion counts, ledger bucket sums, pending payout totals and legacy unique indexes. Rehearse on an isolated copy. Apply 0011–0015 in sequence. No monetary backfill is needed. Recheck totals, prior snapshots and foreign keys. Never replay a migration outside the migration tracker.
2. AFFILIATES_ENABLED and AFFILIATE_SHARING_ENABLED enable the new UI and checkout. Keep AFFILIATE_PAYOUTS_ENABLED, AFFILIATE_EKYC_ENABLED and AFFILIATE_EMAIL_ENABLED off in staging. Use test identities, fake sender, sandbox checkout and signed test webhooks. Check TRAFFIC_HASH_SECRET, ONBOARDING_ENCRYPTION_KEY, approved FX, withholding and legal terms. Validate checkout, refunds, new purchase by the same buyer, day 30, FIFO, post-payment debt, and all locales using isolated fixtures.
3. Turn on AFFILIATE_NEW_QUOTES_DISABLED to pause issuance without losing the dashboard, webhook processing or scheduled maturation. Disable payout recording separately, preserve the migration and old quote handlers. Investigate mismatches with the original provider receipt and reconcile before resuming. Never overwrite a ledger row.
4. The dashboard counts clicks and orders over a trailing 30-day interval. Revenue equals net minus cumulative refunds. Commission subtracts reversals. Shared discount is measured at sale. Tracked conversion uses distinct attributed click IDs with an unreversed order divided by clicks. Orders and clicks use their own event dates, so this is a period indicator. Hold rate is currently held orders divided by orders, refund rate is refunded value divided by original net. Payout time is the mean hours for completed requests. Debt and open exceptions are current. Amount remaining excludes provider fees and costs. CSV is limited to 5000 most recent rows.
5. Outbox entries are generated by approval, promotion, profile change and payout state transitions. The hourly Resend worker runs only with explicit AFFILIATE_EMAIL_ENABLED on the production origin, configured sender and verified recipient. Review old queued entries before enabling. Each provider key is stable. Five failed attempts set dead_at. Investigate delivery with the event key before requeueing. Never rerun a payment to retry mail.

## Release limits

Live sandbox confirmation, production tax/legal approval, approved rates and costs, verified bank identity and an isolated end-to-end payout drill remain required before real payments. SePay incoming webhooks do not prove external refunds. Hold affected payouts and follow the [two-person bank refund review](affiliate-withdrawals.md#external-refunds). Mixed-line allocation has pure-function coverage. The current checkout catalog sells one product at a time. Campaign mappings identify a source, they do not authorize stacking arbitrary provider coupons. Some administrative actions remain web-only. Full tool parity, a replay console and cost-based reporting are outside this release.
