ALTER TABLE `players` ADD COLUMN `invite_code` text;
--> statement-breakpoint
ALTER TABLE `players` ADD COLUMN `created_via_invite` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX `players_invite_code_unique` ON `players` (`invite_code`);
--> statement-breakpoint
CREATE TABLE `friend_gifts` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`sender_key` text NOT NULL,
	`gift_coins` integer NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`friend_key` text,
	`created_at` integer NOT NULL,
	`accepted_at` integer
);
--> statement-breakpoint
CREATE TABLE `friendships` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`player_a` text NOT NULL,
	`player_b` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `friendships_pair_unique` ON `friendships` (`player_a`, `player_b`);
--> statement-breakpoint
CREATE TABLE `friend_cheers` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`from_key` text NOT NULL,
	`to_key` text NOT NULL,
	`cheer_key` text NOT NULL,
	`created_at` integer NOT NULL
);
