ALTER TABLE `players` ADD COLUMN `level3_best` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `players` ADD COLUMN `level3_wins` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `players` ADD COLUMN `road_bonus_level3` integer DEFAULT 0 NOT NULL;
