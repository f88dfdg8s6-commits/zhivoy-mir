CREATE TABLE npc_memory_events (
  owner TEXT NOT NULL,
  world_id TEXT NOT NULL,
  turn_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  turn_number INTEGER NOT NULL,
  event_index INTEGER NOT NULL,
  npc_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  body TEXT NOT NULL,
  source TEXT NOT NULL,
  PRIMARY KEY (owner, world_id, turn_id, event_index)
);
--> statement-breakpoint
CREATE INDEX npc_memory_recent ON npc_memory_events (owner, world_id, npc_id, revision DESC, event_index);
