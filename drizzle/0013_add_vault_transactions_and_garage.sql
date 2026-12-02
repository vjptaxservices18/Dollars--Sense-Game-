CREATE TABLE `vault_transactions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`player_key` text NOT NULL,
	`label` text NOT NULL,
	`amount` integer NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `player_cars` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`player_key` text NOT NULL,
	`run_key` text NOT NULL,
	`car_key` text NOT NULL,
	`car_name` text NOT NULL,
	`sticker` integer NOT NULL,
	`tax_fees` integer NOT NULL,
	`insurance` integer NOT NULL,
	`upkeep` integer NOT NULL,
	`upkeep_label` text NOT NULL,
	`electric` integer NOT NULL DEFAULT 0,
	`addons_total` integer NOT NULL DEFAULT 0,
	`down_payment` integer NOT NULL DEFAULT 0,
	`loan_rate` real,
	`interest` integer NOT NULL DEFAULT 0,
	`vault_coins_paid` integer NOT NULL DEFAULT 0,
	`final_total` integer NOT NULL,
	`points` integer NOT NULL DEFAULT 0,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `player_cars_run_key_unique` ON `player_cars` (`run_key`);
