ALTER TABLE players ADD COLUMN daily_streak INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE players ADD COLUMN daily_last_claim TEXT;
