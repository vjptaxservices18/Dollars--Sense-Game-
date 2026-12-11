CREATE TABLE `player_powerups` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`player_key` text NOT NULL,
	`powerup_key` text NOT NULL,
	`quantity` integer NOT NULL DEFAULT 0,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `player_powerups_player_powerup_unique` ON `player_powerups` (`player_key`, `powerup_key`);
