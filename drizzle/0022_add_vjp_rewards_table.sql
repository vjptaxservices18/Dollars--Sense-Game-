CREATE TABLE `vjp_rewards` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`player_key` text NOT NULL,
	`reward_key` text NOT NULL,
	`code` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `vjp_rewards_player_key_unique` ON `vjp_rewards` (`player_key`);
--> statement-breakpoint
CREATE UNIQUE INDEX `vjp_rewards_code_unique` ON `vjp_rewards` (`code`);
