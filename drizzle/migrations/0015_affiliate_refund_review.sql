-- A proposal describes a refund made outside NLB, never an instruction to send money.
CREATE TABLE affiliate_bank_refunds (
 id TEXT PRIMARY KEY,
 conversion_id TEXT NOT NULL REFERENCES affiliate_conversions(id),
 ref TEXT NOT NULL,
 previous_vnd INTEGER NOT NULL,
 amount_vnd INTEGER NOT NULL CHECK(amount_vnd>0),
 reversed_usd INTEGER NOT NULL,
 refunded_usd INTEGER NOT NULL,
 requested_by TEXT NOT NULL,
 reason TEXT NOT NULL,
 expires_at INTEGER NOT NULL,
 decided_by TEXT,
 decided_at INTEGER,
 CHECK(decided_by IS NULL OR decided_by <> requested_by)
);
--> statement-breakpoint
CREATE UNIQUE INDEX affiliate_bank_refunds_reference ON affiliate_bank_refunds(ref) WHERE decided_at IS NOT NULL;
--> statement-breakpoint
CREATE INDEX affiliate_bank_refunds_conversion ON affiliate_bank_refunds(conversion_id,decided_at);
--> statement-breakpoint
CREATE TRIGGER affiliate_bank_refund_final BEFORE UPDATE ON affiliate_bank_refunds WHEN OLD.decided_at IS NOT NULL BEGIN
 SELECT RAISE(ABORT,'refund decision is final');
END;
--> statement-breakpoint
CREATE TRIGGER affiliate_bank_refund_review BEFORE UPDATE OF decided_at ON affiliate_bank_refunds BEGIN
 SELECT CASE WHEN NEW.decided_at IS NULL OR NEW.decided_by IS NULL OR NEW.decided_at>=OLD.expires_at
 OR OLD.previous_vnd<>(SELECT coalesce(sum(amount_vnd),0) FROM affiliate_bank_refunds WHERE conversion_id=OLD.conversion_id AND decided_at IS NOT NULL)
 OR EXISTS(SELECT 1 FROM affiliate_conversions c JOIN affiliates a ON a.id=c.affiliate_id
 WHERE c.id=NEW.conversion_id AND (c.buyer_user_id IN (NEW.requested_by,NEW.decided_by) OR a.user_id IN (NEW.requested_by,NEW.decided_by)))
 THEN RAISE(ABORT,'refund review conflict') END;
END;
--> statement-breakpoint
CREATE TRIGGER affiliate_late_refund_review AFTER UPDATE OF refunded_net_minor ON affiliate_conversions
WHEN OLD.status='available' AND NEW.refunded_net_minor>OLD.refunded_net_minor BEGIN
 UPDATE affiliate_quotes SET review='late_refund' WHERE id=NEW.attribution_id AND review IS NULL;
END;
--> statement-breakpoint
CREATE INDEX affiliate_quotes_owner ON affiliate_quotes(affiliate_id,created_at);
