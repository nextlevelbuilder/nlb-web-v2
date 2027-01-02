-- Only opaque event keys and recipient references. Email addresses are resolved at delivery.
CREATE TABLE affiliate_email_outbox (
  event_key TEXT PRIMARY KEY NOT NULL,
  affiliate_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
  attempts INTEGER NOT NULL DEFAULT 0,
  due_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
  sent_at INTEGER,
  lease TEXT,
  dead_at INTEGER
);
--> statement-breakpoint
CREATE INDEX affiliate_email_due ON affiliate_email_outbox(due_at, created_at)
WHERE sent_at IS NULL AND dead_at IS NULL;
--> statement-breakpoint
CREATE TRIGGER affiliate_mature_email AFTER INSERT ON commission_ledger
WHEN NEW.kind='maturation' AND NEW.amount_minor>0
BEGIN
  INSERT OR IGNORE INTO affiliate_email_outbox(event_key, affiliate_id, kind)
  VALUES ('ledger:' || NEW.id, NEW.affiliate_id, 'approved');
END;
--> statement-breakpoint
CREATE TRIGGER affiliate_method_email AFTER INSERT ON affiliate_payout_methods
BEGIN
  INSERT OR IGNORE INTO affiliate_email_outbox(event_key, affiliate_id, kind)
  VALUES ('method:' || NEW.id, NEW.affiliate_id, 'method');
END;
--> statement-breakpoint
CREATE TRIGGER affiliate_tier_email AFTER INSERT ON affiliate_tier_history
BEGIN
  INSERT OR IGNORE INTO affiliate_email_outbox(event_key, affiliate_id, kind)
  VALUES ('tier:' || NEW.id, NEW.affiliate_id, 'tier');
END;
--> statement-breakpoint
CREATE TRIGGER affiliate_transfer_email AFTER UPDATE OF status ON affiliate_payout_items
WHEN NEW.status <> OLD.status AND NEW.status IN ('paid','cancelled') AND substr(NEW.id,1,3)<>'wd_'
BEGIN
  INSERT OR IGNORE INTO affiliate_email_outbox(event_key, affiliate_id, kind)
  VALUES ('batch:' || NEW.id || ':' || NEW.status, NEW.affiliate_id,
    CASE WHEN NEW.status='paid' THEN 'withdrawal_completed' ELSE 'withdrawal_cancelled' END);
END;
