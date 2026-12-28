CREATE TABLE `fundraiser_applications` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_name` text NOT NULL,
	`org_type` text NOT NULL,
	`ein` text,
	`contact_name` text NOT NULL,
	`email` text NOT NULL,
	`phone` text,
	`payout_method` text NOT NULL,
	`payout_detail` text,
	`agrees_terms` integer NOT NULL DEFAULT 0,
	`status` text NOT NULL DEFAULT 'pending',
	`slug` text,
	`dashboard_token` text,
	`activated_at` integer,
	`expires_at` integer,
	`applicant_player_key` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `fundraiser_applications_slug_unique` ON `fundraiser_applications` (`slug`);
--> statement-breakpoint
CREATE UNIQUE INDEX `fundraiser_applications_dashboard_token_unique` ON `fundraiser_applications` (`dashboard_token`);
--> statement-breakpoint
CREATE TABLE `fundraiser_visits` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer NOT NULL,
	`player_key` text NOT NULL,
	`share_count` integer NOT NULL DEFAULT 0,
	`first_seen_at` integer NOT NULL,
	`last_seen_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `fundraiser_visits_org_player_unique` ON `fundraiser_visits` (`org_id`, `player_key`);
--> statement-breakpoint
CREATE TABLE `fundraiser_checkouts` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`token` text NOT NULL,
	`org_id` integer NOT NULL,
	`player_key` text NOT NULL,
	`kind` text NOT NULL,
	`pack_key` text,
	`gift` integer NOT NULL DEFAULT 0,
	`gift_token` text,
	`supporter_name` text,
	`message` text,
	`status` text NOT NULL DEFAULT 'pending',
	`created_at` integer NOT NULL,
	`completed_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `fundraiser_checkouts_token_unique` ON `fundraiser_checkouts` (`token`);
--> statement-breakpoint
CREATE TABLE `fundraiser_purchases` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer NOT NULL,
	`player_key` text,
	`checkout_token` text,
	`stripe_event_id` text,
	`kind` text NOT NULL,
	`pack_key` text,
	`coins` integer NOT NULL DEFAULT 0,
	`amount_cents` integer NOT NULL,
	`org_earnings_cents` integer NOT NULL,
	`supporter_name` text,
	`message` text,
	`gift_token` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `fundraiser_purchases_stripe_event_unique` ON `fundraiser_purchases` (`stripe_event_id`);
--> statement-breakpoint
CREATE TABLE `fundraiser_gifts` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`token` text NOT NULL,
	`org_id` integer NOT NULL,
	`buyer_key` text NOT NULL,
	`pack_key` text NOT NULL,
	`coins` integer NOT NULL,
	`status` text NOT NULL DEFAULT 'awaiting-payment',
	`claimer_key` text,
	`checkout_token` text,
	`created_at` integer NOT NULL,
	`claimed_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `fundraiser_gifts_token_unique` ON `fundraiser_gifts` (`token`);
