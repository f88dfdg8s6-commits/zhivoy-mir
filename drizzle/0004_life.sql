CREATE TABLE player_templates (
  owner TEXT NOT NULL,
  id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  payload TEXT NOT NULL,
  PRIMARY KEY (owner,id)
);
--> statement-breakpoint
ALTER TABLE game_turns ADD COLUMN life_events TEXT NOT NULL DEFAULT '[]';
--> statement-breakpoint
ALTER TABLE game_turns ADD COLUMN version_changes TEXT NOT NULL DEFAULT '{}';
--> statement-breakpoint
CREATE INDEX npc_memory_significance ON npc_memory_events (
  owner,world_id,npc_id,coalesce(json_extract(recall,'$.significance'),2) DESC,revision DESC,event_index DESC
);
