ALTER TABLE "case_approvals" ADD COLUMN "release_to_buyer" boolean NOT NULL DEFAULT false;--> statement-breakpoint
ALTER TABLE "tx_intents" ADD COLUMN "payload" jsonb DEFAULT '{}'::jsonb NOT NULL;
