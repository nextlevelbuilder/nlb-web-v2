-- Legacy conversions remain unique per buyer. Only server-generated v2: bindings allow repeat purchases.
DROP INDEX affiliate_conversions_buyer_user_id_unique;
--> statement-breakpoint
CREATE UNIQUE INDEX affiliate_conversions_buyer_user_id_unique ON affiliate_conversions(buyer_user_id) WHERE substr(attribution_id,1,3)<>'v2:';
--> statement-breakpoint
CREATE INDEX affiliate_conversions_buyer_idx ON affiliate_conversions(buyer_user_id);
--> statement-breakpoint
CREATE TABLE affiliate_shares (
 affiliate_id TEXT NOT NULL REFERENCES affiliates(id), link_id TEXT NOT NULL DEFAULT '',
 s INTEGER CHECK(s BETWEEN 0 AND 10000), version INTEGER NOT NULL, updated_at INTEGER NOT NULL,
 PRIMARY KEY(affiliate_id,link_id)
);
--> statement-breakpoint
CREATE TABLE affiliate_touches (
 id TEXT PRIMARY KEY, code TEXT NOT NULL, buyer_id TEXT, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX affiliate_touches_buyer ON affiliate_touches(buyer_id,expires_at);
--> statement-breakpoint
CREATE INDEX affiliate_touches_expiry ON affiliate_touches(expires_at);
--> statement-breakpoint
CREATE INDEX affiliate_click_window ON affiliate_link_clicks(link_id,visitor_hash,created_at);
--> statement-breakpoint
CREATE TABLE affiliate_fx (
 id TEXT PRIMARY KEY, vnd_per_usd INTEGER NOT NULL CHECK(vnd_per_usd>0), effective_at INTEGER UNIQUE NOT NULL,
 source TEXT NOT NULL, created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE affiliate_quotes (
 id TEXT PRIMARY KEY, affiliate_id TEXT NOT NULL REFERENCES affiliates(id), buyer_id TEXT NOT NULL, provider TEXT NOT NULL,
 snapshot TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, confirmed_at INTEGER,
 discount_id TEXT, order_id TEXT UNIQUE, settled_at INTEGER, fx_id TEXT REFERENCES affiliate_fx(id), review TEXT
);
--> statement-breakpoint
CREATE INDEX affiliate_quotes_pending ON affiliate_quotes(review,settled_at);
--> statement-breakpoint
CREATE TRIGGER affiliate_quote_immutable BEFORE UPDATE OF snapshot,buyer_id,provider,affiliate_id,expires_at,created_at ON affiliate_quotes BEGIN SELECT RAISE(ABORT,'immutable quote'); END;
--> statement-breakpoint
CREATE TABLE affiliate_tier_history (
 id TEXT PRIMARY KEY, affiliate_id TEXT NOT NULL REFERENCES affiliates(id), level TEXT NOT NULL,
 threshold_minor INTEGER NOT NULL, created_at INTEGER NOT NULL, UNIQUE(affiliate_id,threshold_minor)
);
--> statement-breakpoint
CREATE TABLE affiliate_sharing_policy (
 version INTEGER PRIMARY KEY, settings TEXT NOT NULL, actor TEXT NOT NULL, reason TEXT NOT NULL, created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE affiliate_sharing_proposals (
 id TEXT PRIMARY KEY, settings TEXT NOT NULL, actor TEXT NOT NULL, reason TEXT NOT NULL, version INTEGER NOT NULL, expires_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE affiliate_invitations(user_id TEXT PRIMARY KEY, actor TEXT NOT NULL, reason TEXT NOT NULL, created_at INTEGER NOT NULL);
--> statement-breakpoint
CREATE TRIGGER affiliate_v2_accrue AFTER INSERT ON affiliate_conversions WHEN substr(NEW.attribution_id,1,3)='v2:' BEGIN
 INSERT INTO commission_ledger(id,affiliate_id,conversion_id,kind,to_bucket,amount_minor,currency,idempotency_key,reason,created_at)
 SELECT lower(hex(randomblob(16))),NEW.affiliate_id,NEW.id,'accrual',NEW.status,NEW.commission_minor,'usd','accrual:'||NEW.polar_order_id,NEW.hold_reason,NEW.created_at WHERE NEW.commission_minor>0;
 UPDATE affiliate_quotes SET order_id=NEW.polar_order_id,settled_at=NEW.paid_at WHERE id=NEW.attribution_id;
END;
--> statement-breakpoint
CREATE TRIGGER affiliate_v2_tier AFTER UPDATE OF status ON affiliate_conversions
WHEN NEW.status='available' AND OLD.status<>'available' AND substr(NEW.attribution_id,1,3)='v2:' BEGIN
 INSERT OR IGNORE INTO affiliate_tier_history(id,affiliate_id,level,threshold_minor,created_at)
 SELECT lower(hex(randomblob(16))),NEW.affiliate_id,json_extract(value,'$.level'),json_extract(value,'$.thresholdMinor'),NEW.updated_at
 FROM json_each(coalesce((SELECT json_extract(settings,'$.tiers') FROM affiliate_sharing_policy ORDER BY version DESC LIMIT 1),
 '[{"level":"Rookie","thresholdMinor":0},{"level":"Pro","thresholdMinor":100000},{"level":"Elite","thresholdMinor":300000},{"level":"Champion","thresholdMinor":700000},{"level":"Legendary","thresholdMinor":1500000}]'))
 WHERE json_extract(value,'$.thresholdMinor')>coalesce((SELECT max(threshold_minor) FROM affiliate_tier_history WHERE affiliate_id=NEW.affiliate_id),0)
 AND json_extract(value,'$.thresholdMinor')<=(SELECT sum(net_minor-refunded_net_minor) FROM affiliate_conversions WHERE affiliate_id=NEW.affiliate_id AND status='available' AND substr(attribution_id,1,3)='v2:')
 ORDER BY json_extract(value,'$.thresholdMinor') DESC LIMIT 1;
END;
--> statement-breakpoint
CREATE TRIGGER affiliate_v2_primary AFTER INSERT ON affiliates WHEN NEW.terms_version='2026-11-02' BEGIN
 INSERT INTO affiliate_links(id,affiliate_id,code,created_at,updated_at) VALUES(lower(hex(randomblob(16))),NEW.id,lower(hex(randomblob(10))),NEW.created_at,NEW.created_at);
END;
--> statement-breakpoint
CREATE TRIGGER affiliate_policy_fx AFTER INSERT ON affiliate_sharing_policy
WHEN json_extract(NEW.settings,'$.fx') IS NOT NULL BEGIN
 INSERT INTO affiliate_fx(id,vnd_per_usd,effective_at,source,created_at)
 SELECT lower(hex(randomblob(16))),json_extract(NEW.settings,'$.fx.vndPerUsd'),json_extract(NEW.settings,'$.fx.effectiveAt'),json_extract(NEW.settings,'$.fx.source'),NEW.created_at
 WHERE NOT EXISTS(SELECT 1 FROM affiliate_fx WHERE effective_at=json_extract(NEW.settings,'$.fx.effectiveAt') AND vnd_per_usd=json_extract(NEW.settings,'$.fx.vndPerUsd'));
END;
--> statement-breakpoint
CREATE TABLE affiliate_leaderboard_consent(affiliate_id TEXT PRIMARY KEY REFERENCES affiliates(id), consent_at INTEGER NOT NULL);
