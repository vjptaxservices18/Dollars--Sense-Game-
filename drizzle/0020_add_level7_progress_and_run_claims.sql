ALTER TABLE `players` ADD COLUMN `level7_best` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `players` ADD COLUMN `level7_wins` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `players` ADD COLUMN `road_bonus_level7` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
CREATE TABLE `level7_run_claims` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`player_key` text NOT NULL,
	`run_id` text NOT NULL,
	`win_paid` integer DEFAULT 0 NOT NULL,
	`final_paid` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `level7_run_claims_run_id_unique` ON `level7_run_claims` (`run_id`);
