CREATE TABLE continuity_state (
  owner TEXT NOT NULL, world_id TEXT NOT NULL, state TEXT NOT NULL DEFAULT '{}',
  PRIMARY KEY(owner,world_id)
);
--> statement-breakpoint
CREATE TABLE continuity_drafts (
  owner TEXT NOT NULL, world_id TEXT NOT NULL, turn_id TEXT NOT NULL,
  revision INTEGER NOT NULL, expires_at INTEGER NOT NULL, code TEXT NOT NULL,
  reason TEXT NOT NULL, action_id TEXT, request TEXT NOT NULL,
  PRIMARY KEY(owner,world_id)
);
--> statement-breakpoint
CREATE TABLE continuity_events (
  owner TEXT NOT NULL, world_id TEXT NOT NULL, event_id TEXT NOT NULL,
  at_seconds INTEGER NOT NULL, kind TEXT NOT NULL, body TEXT NOT NULL,
  PRIMARY KEY(owner,world_id,event_id)
);
--> statement-breakpoint
CREATE INDEX continuity_events_recent ON continuity_events(owner,world_id,kind,at_seconds DESC);
