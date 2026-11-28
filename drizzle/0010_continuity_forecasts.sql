CREATE TABLE IF NOT EXISTS continuity_forecasts (
  owner TEXT NOT NULL,
  world_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  resolution_key TEXT NOT NULL,
  plan TEXT NOT NULL,
  PRIMARY KEY (owner,world_id,revision,resolution_key)
);
