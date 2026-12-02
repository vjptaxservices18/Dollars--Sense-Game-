ALTER TABLE `players` ADD COLUMN `level6_best` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `players` ADD COLUMN `level6_wins` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `players` ADD COLUMN `road_bonus_level6` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
CREATE TABLE `level6_run_claims` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`player_key` text NOT NULL,
	`run_id` text NOT NULL,
	`win_paid` integer DEFAULT 0 NOT NULL,
	`final_paid` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `level6_run_claims_run_id_unique` ON `level6_run_claims` (`run_id`);
--> statement-breakpoint
CREATE TABLE `level6_vault_covers` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`player_key` text NOT NULL,
	`cover_id` text NOT NULL,
	`coins` integer NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `level6_vault_covers_cover_id_unique` ON `level6_vault_covers` (`cover_id`);
--> statement-breakpoint
CREATE TABLE `player_houses` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`player_key` text NOT NULL,
	`run_key` text NOT NULL,
	`house_key` text NOT NULL,
	`house_name` text NOT NULL,
	`list_price` integer NOT NULL,
	`price` integer NOT NULL,
	`down_payment` integer NOT NULL,
	`closing_costs` integer NOT NULL,
	`monthly_payment` integer NOT NULL,
	`addons_total` integer DEFAULT 0 NOT NULL,
	`vault_coins_paid` integer DEFAULT 0 NOT NULL,
	`true_cost` integer NOT NULL,
	`points` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `player_houses_run_key_unique` ON `player_houses` (`run_key`);
