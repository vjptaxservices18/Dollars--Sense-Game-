ALTER TABLE players ADD COLUMN wisdom_index INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE players ADD COLUMN wisdom_pending INTEGER;
--> statement-breakpoint
ALTER TABLE players ADD COLUMN wisdom_shown INTEGER NOT NULL DEFAULT 0;
