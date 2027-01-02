# Withdrawal processing and reconciliation

Sharing V2 uses the existing affiliate USD ledger. With the sharing flag on, members request partial withdrawals in **Account → Referrals**. Operators open `/account/referrals/finance` (Vietnamese prefix `/vi`). Creating monthly batches is paused. Each request is represented by one batch and one item sharing its `wd_` ID, so it appears in reconciliation and tax reporting. Continue processing legacy batches through their original routes.

1. A member signs in again within ten minutes of adding, replacing or disabling a payout profile. Bank transfers require Vietnamese residency, approved withholding, verified identity and an effective VND/USD rate. A missing requirement blocks the quote. USD PayPal and VND bank transfers use the existing program fee and tax rules. Review fees, tax and net on the ten-minute preview before confirming. Never paste bank information or documents in chat.
2. The server reserves the gross (minimum USD 50) from available funds and records FIFO allocations, oldest maturity first. A profile remains locked while a withdrawal is pending, processing or under review. A member may cancel their own pending request. An operator may reject an unapproved request with a reason.
3. An affiliate operator requests review. A different affiliate operator approves it. The original requester then starts processing. Neither may be the payee. Approval is single-use and expires. Confirm the payout method, eligibility, status and allotted amount immediately before transferring.
4. Only an authorized finance operator with **both** affiliate and commerce management rights may record transfer results. The confirmer must differ from the approving reviewer and the payee. Never transfer money during testing. Recording settlement requires the separate payout flag. There is no automated bank or PayPal transfer.
5. Use one provider reference per transfer. If the outcome is unknown, place the request under review with that reference. Reconcile with the provider first. Only release the lock as failed after confirming non-payment. If successful, match the original reference and exact net in minor units (USD cents or VND), date and currency and upload a **redacted** PDF/PNG receipt of at most 380 KB. It is sealed in D1 and downloadable by the owner or authorized operator via session. Never upload raw bank details.
6. Refunds affecting locked commissions stop settlement. If money has already left the provider but a refund or another mismatch has frozen the request, keep the lock, escalate to finance, reconcile the evidence and use the existing two-person adjustment process where applicable. Never record a false failure, resend or edit the ledger. If a refund arrives after completion the negative available balance offsets future earnings.

## REST and MCP

All paths use `/api/v1/`. JSON responses use the normal `data` envelope. Required `Idempotency-Key` values must be reused for retries of identical writes. Never reuse them with different bodies. Member reads require ownership and `mcp:read`; writes require ownership and `mcp:write`. Operator reads require `mcp:operator` and the affiliate capability. Signed-in browser actions include protected details, approval and receipt handling.

| UI | REST | operationId | MCP | Input → output |
|---|---|---|---|---|
| History | GET affiliates/withdrawals | affiliateListWithdrawals | affiliate_list_withdrawals | id, status, month, cursor → page or allocations and history |
| Preview | POST affiliates/withdrawals/preview | affiliatePreviewWithdrawal | affiliate_preview_withdrawal | grossMinor → fees, FX, net, expiring token |
| Confirm | POST affiliates/withdrawals | affiliateCreateWithdrawal | affiliate_create_withdrawal | token + key → reserved id |
| Cancel | POST affiliates/withdrawals/cancel | affiliateCancelWithdrawal | affiliate_cancel_withdrawal | id + key → cancelled id |
| Finance | GET affiliate-admin/withdrawals | affiliateAdminListWithdrawals | affiliate_admin_list_withdrawals | same filters → operator queue |
| Transfer result | POST affiliate-admin/withdrawals | affiliateAdminTransitionWithdrawal | browser only | id, reason, action, key and transfer evidence where required → id |
| Disable profile | DELETE affiliates/payout-method | affiliateDisablePayoutMethod | browser only | fresh session → null |

Filter the queue by request month (UTC). CSV exports are limited to 1,000 lines, with `X-Next-Cursor` for further pages. Compare each request's gross with allocations and the locked or paid item. Verify net, rate and reference against the redacted evidence and external statement. Investigate review items, missing FX, negative balances and discrepancies before enabling payments. For rollback stop new quotes using the quote switch and leave servicing and refund processing enabled.

Focused checks live in `tests/referrals/withdrawals.test.ts`, `tests/referrals-api/withdrawal-routes.test.ts` and the affiliate OpenAPI and MCP registry tests.

## External refunds

The reviewer must first hold affected commissions and stop any pending transfer. This procedure records a previously completed refund and adjusts referral accounting only. The inbound SePay webhook does not verify outgoing transfers. Check the bank receipt and original transaction independently. Never use this to initiate a refund, alter access or record a new sale.

1. In the finance queue, enter the conversion ID, this refund amount in whole VND, unique bank reference and a short reason with no personal data. Do not paste account information into notes. Use the separate private finance record for evidence.
2. A different operator verifies the bank evidence and checks previous VND, refunded VND, cumulative USD refund and commission reversal. Both operators need affiliate and commerce management grants via a signed-in session. Neither can be the buyer or referrer. The proposal expires after 15 minutes. Use the approved FX record from the original payment, even if the rate changed since.
3. Confirmation writes the review, conversion update and append-only reversal in one D1 batch. Stale totals, racing approvals and repeated confirmed references abort the batch. Review frozen allocations, late_refund exceptions and debt before resuming withdrawals. A partial return does not clear existing holds.
4. The finance-only endpoints are GET, POST and PATCH under `/api/v1/affiliate-admin/bank-refunds`. POST takes `conversionId, amountVnd, ref, reason`, PATCH takes the proposal ID. Reuse the Idempotency-Key for retries. MCP has no authority to declare bank settlements.

## Scheduled work

The management console exposes GET `/api/v1/affiliate-admin/jobs` (affiliate_admin_get_jobs). It reports due commissions, unresolved FX and up to 100 failed notification keys without addresses. POST with Idempotency-Key accepts these named actions for an authenticated affiliate operator.

| Action | MCP | Effect |
|---|---|---|
| mature | affiliate_admin_mature_due | Apply normal time and hold checks, up to 1,000 due conversions |
| fx | affiliate_admin_retry_fx | Retry up to 25 verified bank orders with effective rates, report attempted and resolved counts |
| email + eventKey | affiliate_admin_requeue_email | Reset one unsent dead-letter job after independently checking non-delivery |

Requeueing does not bypass the production-only sender gate. Never resend a notification with unknown delivery status before checking the provider.
