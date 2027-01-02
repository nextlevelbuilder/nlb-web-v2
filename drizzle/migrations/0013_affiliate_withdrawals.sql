-- A withdrawal owns a single payout batch + item (all three share the wd_ id).
-- Legacy monthly batches retain their own period constraint. Existing tax statements,
-- ledger reconciliation and masked member history read the same payout items.
CREATE TABLE affiliate_withdrawals (
  id TEXT PRIMARY KEY NOT NULL,
  affiliate_id TEXT NOT NULL REFERENCES affiliates(id),
  method_id TEXT NOT NULL REFERENCES affiliate_payout_methods(id),
  gross_minor INTEGER NOT NULL CHECK(gross_minor > 0),
  fee_minor INTEGER NOT NULL,
  tax_minor INTEGER NOT NULL,
  fee_bps INTEGER NOT NULL,
  tax_bps INTEGER NOT NULL,
  net_minor INTEGER NOT NULL CHECK(net_minor > 0 AND net_minor + fee_minor + tax_minor = gross_minor),
  payout_currency TEXT NOT NULL CHECK(payout_currency IN ('usd','vnd')),
  payout_minor INTEGER NOT NULL CHECK(payout_minor > 0),
  fx_rate INTEGER NOT NULL,
  fx_id TEXT,
  rules_version INTEGER NOT NULL,
  threshold_minor INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','processing','review','cancelled','rejected','failed','completed')),
  approved_by TEXT,
  actor_id TEXT NOT NULL,
  reason TEXT,
  transfer_ref TEXT,
  paid_at INTEGER,
  receipt TEXT,
  request_key TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(affiliate_id,request_key),
  CHECK(status != 'completed' OR (receipt IS NOT NULL AND transfer_ref IS NOT NULL AND paid_at IS NOT NULL AND approved_by IS NOT NULL AND actor_id != approved_by))
);
--> statement-breakpoint
CREATE INDEX affiliate_withdrawal_queue ON affiliate_withdrawals(status,created_at,id);
--> statement-breakpoint
CREATE INDEX affiliate_withdrawal_history ON affiliate_withdrawals(affiliate_id,created_at,id);
--> statement-breakpoint
CREATE TABLE affiliate_withdrawal_allocations (
  withdrawal_id TEXT NOT NULL REFERENCES affiliate_withdrawals(id),
  conversion_id TEXT NOT NULL REFERENCES affiliate_conversions(id),
  amount_minor INTEGER NOT NULL CHECK(amount_minor > 0),
  PRIMARY KEY(withdrawal_id,conversion_id)
);
--> statement-breakpoint
CREATE INDEX affiliate_allocations_conversion ON affiliate_withdrawal_allocations(conversion_id);
--> statement-breakpoint
CREATE TABLE affiliate_withdrawal_history_log (
  withdrawal_id TEXT NOT NULL REFERENCES affiliate_withdrawals(id),
  previous TEXT,
  status TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  reason TEXT,
  at INTEGER NOT NULL,
  PRIMARY KEY(withdrawal_id,status)
);
--> statement-breakpoint
-- Immutable FIFO reservations, only active while locked or paid. A legacy paid
-- balance with no conversion mapping is consumed first, oldest sales first.
CREATE TRIGGER affiliate_withdrawal_reserve AFTER INSERT ON affiliate_withdrawals BEGIN
  INSERT INTO affiliate_withdrawal_allocations(withdrawal_id,conversion_id,amount_minor)
  SELECT NEW.id,id,min(hi,legacy+NEW.gross_minor)-max(lo,legacy)
  FROM (
    SELECT id,
      sum(remaining) OVER (ORDER BY matures_at,id)-remaining AS lo,
      sum(remaining) OVER (ORDER BY matures_at,id) AS hi,
      (SELECT coalesce(sum(gross_minor),0) FROM affiliate_payout_items
       WHERE affiliate_id=NEW.affiliate_id AND status IN ('pending','paid') AND substr(id,1,3)!='wd_') AS legacy
    FROM (
      SELECT c.id,c.matures_at,max(0,c.commission_minor-
        (SELECT coalesce(sum(l.amount_minor),0) FROM commission_ledger l WHERE l.conversion_id=c.id AND l.kind='reversal')-
        (SELECT coalesce(sum(a.amount_minor),0) FROM affiliate_withdrawal_allocations a
          JOIN affiliate_withdrawals w ON a.withdrawal_id=w.id
          WHERE a.conversion_id=c.id AND w.status IN ('pending','processing','review','completed'))) AS remaining
      FROM affiliate_conversions c WHERE c.affiliate_id=NEW.affiliate_id AND c.status='available'
    )
  ) WHERE hi>legacy AND lo<legacy+NEW.gross_minor AND hi>lo;
  SELECT CASE WHEN (SELECT coalesce(sum(amount_minor),0) FROM affiliate_withdrawal_allocations WHERE withdrawal_id=NEW.id) != NEW.gross_minor
    THEN RAISE(ABORT,'unallocated withdrawal') END;
  INSERT INTO affiliate_payout_batches(id,period,currency,rules_version,threshold_minor,created_by,created_at,updated_at)
  VALUES(NEW.id,'request:'||NEW.id,'usd',NEW.rules_version,NEW.threshold_minor,NEW.actor_id,NEW.created_at,NEW.created_at);
  INSERT INTO affiliate_payout_items(id,batch_id,affiliate_id,payout_method_id,method_type,gross_minor,service_fee_minor,
    withholding_minor,net_minor,service_fee_bps,withholding_bps,created_at,updated_at)
  SELECT NEW.id,NEW.id,NEW.affiliate_id,NEW.method_id,type,NEW.gross_minor,NEW.fee_minor,
    NEW.tax_minor,NEW.net_minor,NEW.fee_bps,NEW.tax_bps,NEW.created_at,NEW.created_at FROM affiliate_payout_methods WHERE id=NEW.method_id;
  INSERT INTO commission_ledger(id,affiliate_id,payout_item_id,kind,from_bucket,to_bucket,amount_minor,currency,idempotency_key,actor_user_id,created_at)
    VALUES(lower(hex(randomblob(16))),NEW.affiliate_id,NEW.id,'payout_lock','available','payout_locked',NEW.gross_minor,'usd','payout_lock:'||NEW.id,NEW.actor_id,NEW.created_at);
  INSERT INTO affiliate_withdrawal_history_log VALUES(NEW.id,NULL,NEW.status,NEW.actor_id,NULL,NEW.created_at);
  INSERT INTO affiliate_email_outbox(event_key,affiliate_id,kind) VALUES('withdrawal:'||NEW.id||':'||NEW.status,NEW.affiliate_id,'withdrawal_'||NEW.status);
END;
--> statement-breakpoint
-- The existing two-operator approval consumes a signed-in reviewer's decision.
CREATE TRIGGER affiliate_withdrawal_approval AFTER UPDATE OF status ON affiliate_payout_batches
WHEN substr(NEW.id,1,3)='wd_' AND NEW.status='approved' BEGIN
  UPDATE affiliate_withdrawals SET status='processing',approved_by=(SELECT decided_by FROM operator_approvals WHERE id=NEW.approval_id),
    actor_id=NEW.approved_by,updated_at=NEW.updated_at
    WHERE id=NEW.id AND status='pending'
      AND EXISTS (SELECT 1 FROM operator_approvals o JOIN affiliates a ON a.id=affiliate_withdrawals.affiliate_id
        JOIN affiliate_payout_methods m ON m.id=affiliate_withdrawals.method_id
        WHERE o.id=NEW.approval_id AND o.status='consumed' AND o.action='affiliate.payout.approve'
          AND o.resource='affiliate:payout_batch:'||NEW.id AND o.requested_by=NEW.approved_by
          AND a.user_id NOT IN (o.requested_by,o.decided_by) AND o.requested_by!=o.decided_by
          AND a.status='active' AND m.status='active'
          AND (m.type='paypal' OR EXISTS(SELECT 1 FROM affiliate_verifications v WHERE v.affiliate_id=a.id AND v.status='verified')));
  SELECT CASE WHEN changes()!=1 THEN RAISE(ABORT,'withdrawal approval blocked') END;
END;
--> statement-breakpoint
CREATE TRIGGER affiliate_withdrawal_transition AFTER UPDATE OF status ON affiliate_withdrawals WHEN OLD.status!=NEW.status BEGIN
  INSERT INTO affiliate_withdrawal_history_log VALUES(NEW.id,OLD.status,NEW.status,NEW.actor_id,NEW.reason,NEW.updated_at);
  INSERT INTO affiliate_email_outbox(event_key,affiliate_id,kind) VALUES('withdrawal:'||NEW.id||':'||NEW.status,NEW.affiliate_id,'withdrawal_'||NEW.status);
  UPDATE affiliate_payout_items SET status='cancelled',updated_at=NEW.updated_at
    WHERE id=NEW.id AND status='pending' AND NEW.status IN ('cancelled','failed','rejected');
  UPDATE affiliate_payout_batches SET status='cancelled',cancelled_at=NEW.updated_at,updated_at=NEW.updated_at
    WHERE id=NEW.id AND NEW.status IN ('cancelled','failed','rejected');
  UPDATE affiliate_payout_items SET status='paid',external_reference=NEW.transfer_ref,paid_by=NEW.actor_id,
    paid_at=NEW.paid_at,updated_at=NEW.updated_at,payout_currency=NEW.payout_currency,
    payout_amount_minor=NEW.payout_minor,fx_rate=cast(NEW.fx_rate AS TEXT)
    WHERE id=NEW.id AND status='pending' AND NEW.status='completed';
  UPDATE affiliate_payout_batches SET status='paid',updated_at=NEW.updated_at WHERE id=NEW.id AND NEW.status='completed';
  INSERT INTO commission_ledger(id,affiliate_id,payout_item_id,kind,from_bucket,to_bucket,amount_minor,currency,idempotency_key,actor_user_id,created_at)
    SELECT lower(hex(randomblob(16))),NEW.affiliate_id,NEW.id,
      CASE WHEN NEW.status='completed' THEN 'payout_paid' ELSE 'payout_unlock' END,'payout_locked',
      CASE WHEN NEW.status='completed' THEN 'paid' ELSE 'available' END,NEW.gross_minor,'usd',
      'withdrawal_settled:'||NEW.id,NEW.actor_id,NEW.updated_at
    WHERE NEW.status IN ('cancelled','failed','rejected','completed');
END;
--> statement-breakpoint
CREATE TRIGGER affiliate_withdrawal_freeze AFTER INSERT ON commission_ledger
WHEN NEW.kind='reversal' AND NEW.from_bucket='available' BEGIN
  UPDATE affiliate_withdrawals SET status='review',reason='refund',actor_id='system',updated_at=NEW.created_at
    WHERE affiliate_id=NEW.affiliate_id AND status IN ('pending','processing')
    AND (id IN (SELECT withdrawal_id FROM affiliate_withdrawal_allocations WHERE conversion_id=NEW.conversion_id)
      OR (SELECT sum((CASE WHEN to_bucket='available' THEN amount_minor ELSE 0 END)-
        (CASE WHEN from_bucket='available' THEN amount_minor ELSE 0 END))
        FROM commission_ledger WHERE affiliate_id=NEW.affiliate_id)<0);
END;
--> statement-breakpoint
-- Snapshot must remain payable until its reserve is cancelled, failed or completed.
CREATE TRIGGER affiliate_withdrawal_method_lock BEFORE UPDATE OF status ON affiliate_payout_methods
WHEN NEW.status='archived' AND EXISTS (
  SELECT 1 FROM affiliate_withdrawals WHERE affiliate_id=OLD.affiliate_id AND method_id=OLD.id
    AND status IN ('pending','processing','review')
) BEGIN SELECT RAISE(ABORT,'reserved payout method'); END;
--> statement-breakpoint
CREATE TRIGGER affiliate_withdrawal_method_disabled AFTER UPDATE OF status ON affiliate_payout_methods
WHEN NEW.status='archived' AND OLD.status='active' AND NOT EXISTS (
  SELECT 1 FROM affiliate_payout_methods WHERE affiliate_id=NEW.affiliate_id AND status='active'
) BEGIN
  INSERT INTO affiliate_email_outbox(event_key,affiliate_id,kind) VALUES('method_archived:'||NEW.id,NEW.affiliate_id,'method');
END;
