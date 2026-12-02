ALTER TABLE `players` ADD COLUMN `level4_best` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `players` ADD COLUMN `level4_wins` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `players` ADD COLUMN `road_bonus_level4` integer DEFAULT 0 NOT NULL;
