ALTER TABLE "orders" ADD COLUMN "quote_nonce" bigint;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "buyer_permit_nonce" bigint;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "seller_permit_nonce" bigint;--> statement-breakpoint
ALTER TABLE "wallets" ADD COLUMN "next_quote_nonce" bigint DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "wallets" ADD COLUMN "next_permit_nonce" bigint DEFAULT '0' NOT NULL;