ALTER TABLE players ADD COLUMN vault_coins INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE players ADD COLUMN vault_last_accrual INTEGER;
--> statement-breakpoint
ALTER TABLE players ADD COLUMN vault_reached_250 INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE players ADD COLUMN vault_reached_500 INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE players ADD COLUMN vault_reached_1000 INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE players ADD COLUMN has_legacy_badge INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
CREATE TABLE player_accessories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  player_key TEXT NOT NULL,
  accessory_key TEXT NOT NULL,
  equipped INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX player_accessories_player_key ON player_accessories (player_key, accessory_key);
