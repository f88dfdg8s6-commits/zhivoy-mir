CREATE TABLE game_turns (
  owner TEXT NOT NULL,
  world_id TEXT NOT NULL,
  turn_id TEXT NOT NULL,
  turn_number INTEGER NOT NULL,
  revision INTEGER NOT NULL,
  fingerprint TEXT NOT NULL,
  player_text TEXT NOT NULL,
  narration TEXT NOT NULL,
  saved_at TEXT NOT NULL,
  PRIMARY KEY (owner, world_id, turn_id),
  UNIQUE (owner, world_id, revision)
);
