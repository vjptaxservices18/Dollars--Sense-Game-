CREATE TABLE `player_gifts` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`player_key` text NOT NULL,
	`gift_key` text NOT NULL,
	`created_at` integer NOT NULL
);
