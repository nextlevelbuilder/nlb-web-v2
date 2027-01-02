ALTER TABLE sepay_orders ADD COLUMN referral_quote_id TEXT REFERENCES affiliate_quotes(id);
--> statement-breakpoint
CREATE UNIQUE INDEX sepay_orders_referral_quote ON sepay_orders(referral_quote_id);
