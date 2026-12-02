DROP TABLE entries;
--> statement-breakpoint
CREATE TABLE players (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  player_key TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL DEFAULT 'Player',
  coins INTEGER NOT NULL DEFAULT 0,
  level1_best INTEGER NOT NULL DEFAULT 0,
  level1_wins INTEGER NOT NULL DEFAULT 0,
  memory_best_moves INTEGER,
  coin_drill_best INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE unlocks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  player_key TEXT NOT NULL,
  pack_key TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX unlocks_player_pack ON unlocks (player_key, pack_key);
--> statement-breakpoint
CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
