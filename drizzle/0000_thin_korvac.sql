CREATE TABLE "audit_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"actor_id" uuid,
	"action" varchar(128) NOT NULL,
	"target" varchar(255),
	"reason" text,
	"request_id" varchar(128) NOT NULL,
	"metadata" jsonb,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "case_approvals" (
	"case_id" uuid NOT NULL,
	"decision_version" integer NOT NULL,
	"approver_id" uuid NOT NULL,
	"signer_wallet" varchar(42) NOT NULL,
	"decision_digest" varchar(66) NOT NULL,
	"signature_ref" text NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "case_approvals_case_id_decision_version_approver_id_pk" PRIMARY KEY("case_id","decision_version","approver_id")
);
--> statement-breakpoint
CREATE TABLE "cases" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"reporter_id" uuid NOT NULL,
	"subject_id" uuid NOT NULL,
	"order_id" uuid,
	"category" varchar(32) NOT NULL,
	"evidence_commitment" varchar(66),
	"assigned_reviewer_id" uuid,
	"decision_version" integer DEFAULT 0 NOT NULL,
	"status" varchar(32) DEFAULT 'OPEN' NOT NULL,
	"escalation_deadline" timestamp with time zone,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "chain_checkpoints" (
	"chain_id" integer NOT NULL,
	"profile" varchar(128) NOT NULL,
	"block_number" bigint NOT NULL,
	"block_hash" varchar(66) NOT NULL,
	"parent_hash" varchar(66) NOT NULL,
	"scan_cursor" bigint NOT NULL,
	"finalized" boolean DEFAULT false NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chain_checkpoints_chain_id_profile_block_number_pk" PRIMARY KEY("chain_id","profile","block_number")
);
--> statement-breakpoint
CREATE TABLE "chain_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"chain_id" integer NOT NULL,
	"profile" varchar(128) NOT NULL,
	"block_number" bigint NOT NULL,
	"block_hash" varchar(66) NOT NULL,
	"transaction_hash" varchar(66) NOT NULL,
	"log_index" integer NOT NULL,
	"event_name" varchar(64) NOT NULL,
	"order_id" varchar(66),
	"canonical" boolean DEFAULT true NOT NULL,
	"payload" jsonb NOT NULL,
	"finalized" boolean DEFAULT false NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "evidence_files" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"uploader_id" uuid NOT NULL,
	"kyc_revision_id" uuid,
	"support_case_id" uuid,
	"object_key" text NOT NULL,
	"mime_type" varchar(128) NOT NULL,
	"size_bytes" bigint NOT NULL,
	"sha256" varchar(64) NOT NULL,
	"quarantine_status" varchar(32) DEFAULT 'QUARANTINED' NOT NULL,
	"retention_deadline" timestamp with time zone,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "evidence_files_object_key_unique" UNIQUE("object_key")
);
--> statement-breakpoint
CREATE TABLE "fee_proposals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"proposer_id" uuid NOT NULL,
	"requested_rate_bps" integer NOT NULL,
	"requested_cap_raw" bigint,
	"approval_ref" text,
	"timelock_operation" varchar(66),
	"confirmed_event_id" uuid,
	"status" varchar(32) DEFAULT 'PROPOSED' NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "idempotency_keys" (
	"actor_id" uuid NOT NULL,
	"operation" varchar(128) NOT NULL,
	"key" varchar(128) NOT NULL,
	"body_hash" varchar(66) NOT NULL,
	"result_ref" jsonb,
	"expires_at" timestamp with time zone NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "idempotency_keys_actor_id_operation_key_pk" PRIMARY KEY("actor_id","operation","key")
);
--> statement-breakpoint
CREATE TABLE "inbox" (
	"consumer" varchar(128) NOT NULL,
	"event_id" uuid NOT NULL,
	"processedAt" timestamp with time zone DEFAULT now() NOT NULL,
	"result" jsonb,
	CONSTRAINT "inbox_consumer_event_id_pk" PRIMARY KEY("consumer","event_id")
);
--> statement-breakpoint
CREATE TABLE "kyc_cases" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"status" varchar(32) DEFAULT 'DRAFT' NOT NULL,
	"current_revision" integer DEFAULT 0 NOT NULL,
	"approved_revision" integer,
	"reviewer_id" uuid,
	"meeting_event_id" text,
	"meeting_request_id" text,
	"slot" timestamp with time zone,
	"decision_reason" text,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "kyc_revisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"case_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"encrypted_form" text NOT NULL,
	"selected_evidence_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" varchar(32) DEFAULT 'DRAFT' NOT NULL,
	"reviewer_id" uuid,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ledger_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"chain_event_id" uuid,
	"journal_id" varchar(128) NOT NULL,
	"line" integer NOT NULL,
	"account" varchar(128) NOT NULL,
	"asset" varchar(42) NOT NULL,
	"order_id" uuid,
	"signed_raw" bigint NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "listings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"seller_wallet_id" uuid NOT NULL,
	"asset" varchar(42) NOT NULL,
	"fiat_currency" varchar(3) NOT NULL,
	"price_numerator" bigint NOT NULL,
	"price_denominator" bigint NOT NULL,
	"min_raw" bigint NOT NULL,
	"max_raw" bigint NOT NULL,
	"remaining_raw" bigint NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"status" varchar(32) DEFAULT 'ACTIVE' NOT NULL,
	"encrypted_payment_instructions" text,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "listing_amounts_nonnegative" CHECK ("listings"."min_raw" >= 0 AND "listings"."max_raw" >= "listings"."min_raw" AND "listings"."remaining_raw" >= 0)
);
--> statement-breakpoint
CREATE TABLE "messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid,
	"negotiation_id" uuid,
	"sender_id" uuid NOT NULL,
	"sequence" bigint NOT NULL,
	"client_message_id" varchar(128) NOT NULL,
	"body" text NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "negotiations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"listing_id" uuid NOT NULL,
	"buyer_id" uuid NOT NULL,
	"seller_id" uuid NOT NULL,
	"status" varchar(32) DEFAULT 'OPEN' NOT NULL,
	"expiry" timestamp with time zone NOT NULL,
	"accepted_offer_id" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "notifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"recipient_id" uuid NOT NULL,
	"source_event_id" varchar(128) NOT NULL,
	"source_event_type" varchar(128) NOT NULL,
	"safe_body" text NOT NULL,
	"read_at" timestamp with time zone,
	"presented_at" timestamp with time zone,
	"claim_lease_until" timestamp with time zone,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "offers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"negotiation_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"proposer_id" uuid NOT NULL,
	"net_raw" bigint NOT NULL,
	"fee_bps" integer NOT NULL,
	"fiat_minor_units" bigint NOT NULL,
	"price_numerator" bigint NOT NULL,
	"price_denominator" bigint NOT NULL,
	"listing_revision" integer NOT NULL,
	"offer_id" varchar(66) NOT NULL,
	"expiry" timestamp with time zone NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" varchar(66) NOT NULL,
	"offer_id" uuid NOT NULL,
	"buyer_wallet_id" uuid NOT NULL,
	"seller_wallet_id" uuid NOT NULL,
	"asset" varchar(42) NOT NULL,
	"chain_id" integer NOT NULL,
	"chain_profile" varchar(128) NOT NULL,
	"net_raw" bigint NOT NULL,
	"fee_raw" bigint NOT NULL,
	"gross_raw" bigint NOT NULL,
	"chain_state" varchar(32) DEFAULT 'PENDING' NOT NULL,
	"deadline" timestamp with time zone,
	"state_version" integer DEFAULT 1 NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "orders_order_id_unique" UNIQUE("order_id"),
	CONSTRAINT "orders_offer_id_unique" UNIQUE("offer_id")
);
--> statement-breakpoint
CREATE TABLE "outbox" (
	"event_id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"aggregate_id" uuid,
	"aggregate_version" integer,
	"event_type" varchar(128) NOT NULL,
	"payload" jsonb NOT NULL,
	"state" varchar(32) DEFAULT 'PENDING' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_run_at" timestamp with time zone DEFAULT now() NOT NULL,
	"lease_until" timestamp with time zone,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tx_intents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"actor_id" uuid,
	"action" varchar(64) NOT NULL,
	"order_id" uuid,
	"payload_hash" varchar(66) NOT NULL,
	"signer_ref" varchar(255),
	"status" varchar(32) DEFAULT 'PENDING' NOT NULL,
	"tx_hashes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"lease_until" timestamp with time zone,
	"fence" integer DEFAULT 0 NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"privy_subject" varchar(255) NOT NULL,
	"encrypted_email" text,
	"role" varchar(32) DEFAULT 'USER' NOT NULL,
	"status" varchar(32) DEFAULT 'PENDING' NOT NULL,
	"auth_version" integer DEFAULT 1 NOT NULL,
	"risk_tier" varchar(32) DEFAULT 'STANDARD' NOT NULL,
	"identity_fingerprint" varchar(128),
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_privy_subject_unique" UNIQUE("privy_subject")
);
--> statement-breakpoint
CREATE TABLE "wallets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"chain_id" integer NOT NULL,
	"address" varchar(42) NOT NULL,
	"admission_status" varchar(32) DEFAULT 'PENDING' NOT NULL,
	"admission_epoch" bigint,
	"confirmed_block" bigint,
	"provider_wallet_ref" text,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_approvals" ADD CONSTRAINT "case_approvals_case_id_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."cases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_approvals" ADD CONSTRAINT "case_approvals_approver_id_users_id_fk" FOREIGN KEY ("approver_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cases" ADD CONSTRAINT "cases_reporter_id_users_id_fk" FOREIGN KEY ("reporter_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cases" ADD CONSTRAINT "cases_subject_id_users_id_fk" FOREIGN KEY ("subject_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cases" ADD CONSTRAINT "cases_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "evidence_files" ADD CONSTRAINT "evidence_files_uploader_id_users_id_fk" FOREIGN KEY ("uploader_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "evidence_files" ADD CONSTRAINT "evidence_files_kyc_revision_id_kyc_revisions_id_fk" FOREIGN KEY ("kyc_revision_id") REFERENCES "public"."kyc_revisions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fee_proposals" ADD CONSTRAINT "fee_proposals_proposer_id_users_id_fk" FOREIGN KEY ("proposer_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fee_proposals" ADD CONSTRAINT "fee_proposals_confirmed_event_id_chain_events_id_fk" FOREIGN KEY ("confirmed_event_id") REFERENCES "public"."chain_events"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kyc_cases" ADD CONSTRAINT "kyc_cases_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kyc_revisions" ADD CONSTRAINT "kyc_revisions_case_id_kyc_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."kyc_cases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_chain_event_id_chain_events_id_fk" FOREIGN KEY ("chain_event_id") REFERENCES "public"."chain_events"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "listings" ADD CONSTRAINT "listings_seller_wallet_id_wallets_id_fk" FOREIGN KEY ("seller_wallet_id") REFERENCES "public"."wallets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_negotiation_id_negotiations_id_fk" FOREIGN KEY ("negotiation_id") REFERENCES "public"."negotiations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_sender_id_users_id_fk" FOREIGN KEY ("sender_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "negotiations" ADD CONSTRAINT "negotiations_listing_id_listings_id_fk" FOREIGN KEY ("listing_id") REFERENCES "public"."listings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "negotiations" ADD CONSTRAINT "negotiations_buyer_id_users_id_fk" FOREIGN KEY ("buyer_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "negotiations" ADD CONSTRAINT "negotiations_seller_id_users_id_fk" FOREIGN KEY ("seller_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_recipient_id_users_id_fk" FOREIGN KEY ("recipient_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offers" ADD CONSTRAINT "offers_negotiation_id_negotiations_id_fk" FOREIGN KEY ("negotiation_id") REFERENCES "public"."negotiations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offers" ADD CONSTRAINT "offers_proposer_id_users_id_fk" FOREIGN KEY ("proposer_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_offer_id_offers_id_fk" FOREIGN KEY ("offer_id") REFERENCES "public"."offers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_buyer_wallet_id_wallets_id_fk" FOREIGN KEY ("buyer_wallet_id") REFERENCES "public"."wallets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_seller_wallet_id_wallets_id_fk" FOREIGN KEY ("seller_wallet_id") REFERENCES "public"."wallets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tx_intents" ADD CONSTRAINT "tx_intents_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tx_intents" ADD CONSTRAINT "tx_intents_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wallets" ADD CONSTRAINT "wallets_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "chain_log_uq" ON "chain_events" USING btree ("chain_id","transaction_hash","log_index");--> statement-breakpoint
CREATE INDEX "chain_order_idx" ON "chain_events" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "kyc_user_status_idx" ON "kyc_cases" USING btree ("user_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "kyc_case_version_uq" ON "kyc_revisions" USING btree ("case_id","version");--> statement-breakpoint
CREATE UNIQUE INDEX "ledger_journal_line_uq" ON "ledger_entries" USING btree ("journal_id","line");--> statement-breakpoint
CREATE INDEX "listing_market_idx" ON "listings" USING btree ("asset","fiat_currency","status");--> statement-breakpoint
CREATE UNIQUE INDEX "message_client_uq" ON "messages" USING btree ("sender_id","client_message_id");--> statement-breakpoint
CREATE UNIQUE INDEX "message_thread_seq_uq" ON "messages" USING btree ("order_id","negotiation_id","sequence");--> statement-breakpoint
CREATE INDEX "negotiation_participants_idx" ON "negotiations" USING btree ("buyer_id","seller_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "notification_source_uq" ON "notifications" USING btree ("recipient_id","source_event_id","source_event_type");--> statement-breakpoint
CREATE UNIQUE INDEX "offer_thread_version_uq" ON "offers" USING btree ("negotiation_id","version");--> statement-breakpoint
CREATE INDEX "orders_state_deadline_idx" ON "orders" USING btree ("chain_state","deadline");--> statement-breakpoint
CREATE INDEX "outbox_ready_idx" ON "outbox" USING btree ("state","next_run_at");--> statement-breakpoint
CREATE INDEX "tx_intent_status_idx" ON "tx_intents" USING btree ("status","lease_until");--> statement-breakpoint
CREATE UNIQUE INDEX "wallet_chain_address_uq" ON "wallets" USING btree ("chain_id","address");