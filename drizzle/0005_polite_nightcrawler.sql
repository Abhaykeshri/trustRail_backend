ALTER TABLE "wallets" ALTER COLUMN "next_quote_nonce" SET DEFAULT 0;--> statement-breakpoint
ALTER TABLE "wallets" ALTER COLUMN "next_permit_nonce" SET DEFAULT 0;--> statement-breakpoint
ALTER TABLE "tx_intents" ADD COLUMN "dedupe_key" varchar(128);--> statement-breakpoint
CREATE UNIQUE INDEX "tx_intent_dedupe_uq" ON "tx_intents" USING btree ("dedupe_key");