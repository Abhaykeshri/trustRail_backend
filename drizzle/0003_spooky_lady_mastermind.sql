ALTER TABLE "fee_proposals" ADD COLUMN "timelock_salt" varchar(66);--> statement-breakpoint
ALTER TABLE "tx_intents" ADD COLUMN "signed_transaction" text;--> statement-breakpoint
ALTER TABLE "tx_intents" ADD COLUMN "nonce" bigint;--> statement-breakpoint
CREATE UNIQUE INDEX "tx_intent_signer_nonce_uq" ON "tx_intents" USING btree ("signer_ref","nonce") WHERE "tx_intents"."nonce" IS NOT NULL AND "tx_intents"."status" IN ('PROCESSING','SIGNED','SUBMITTED');--> statement-breakpoint
ALTER TABLE "fee_proposals" ADD CONSTRAINT "fee_proposals_timelock_operation_unique" UNIQUE("timelock_operation");