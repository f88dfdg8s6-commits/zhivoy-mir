CREATE TABLE world_controls (
  owner TEXT NOT NULL, world_id TEXT NOT NULL, mode TEXT NOT NULL CHECK(mode IN ('survival','creative','editor')),
  locked INTEGER NOT NULL DEFAULT 0, density TEXT NOT NULL DEFAULT 'normal', romance TEXT NOT NULL DEFAULT 'opposite_sex',
  PRIMARY KEY (owner,world_id)
);
--> statement-breakpoint
CREATE TABLE world_control_log (
  owner TEXT NOT NULL, world_id TEXT NOT NULL, revision INTEGER NOT NULL, action TEXT NOT NULL,
  reason TEXT NOT NULL, changes TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY(owner,world_id,revision)
);
--> statement-breakpoint
CREATE TABLE adjudications (
  owner TEXT NOT NULL, world_id TEXT NOT NULL, action_id TEXT NOT NULL,
  base_turn INTEGER NOT NULL, base_revision INTEGER NOT NULL, action TEXT NOT NULL,
  rules_version TEXT NOT NULL, inputs TEXT NOT NULL, probability INTEGER,
  roll INTEGER, outcome TEXT NOT NULL, at TEXT NOT NULL,
  PRIMARY KEY(owner,world_id,action_id), UNIQUE(owner,world_id,base_turn)
);
--> statement-breakpoint
CREATE TABLE rejected_turns (
  owner TEXT NOT NULL, world_id TEXT NOT NULL, revision INTEGER NOT NULL, failures INTEGER NOT NULL,
  PRIMARY KEY(owner,world_id,revision)
);
--> statement-breakpoint
ALTER TABLE game_turns ADD COLUMN audit TEXT NOT NULL DEFAULT '{}';
--> statement-breakpoint
CREATE TABLE private_world_events (
  owner TEXT NOT NULL, world_id TEXT NOT NULL, event_id TEXT NOT NULL, turn_id TEXT NOT NULL,
  occurred_at INTEGER NOT NULL, body TEXT NOT NULL,
  PRIMARY KEY(owner,world_id,event_id)
);
--> statement-breakpoint
CREATE TABLE risk_episodes (
 owner TEXT NOT NULL, world_id TEXT NOT NULL, id TEXT NOT NULL, actor TEXT NOT NULL,
 starts_at INTEGER NOT NULL, check_at INTEGER NOT NULL, severity INTEGER NOT NULL,
 seed INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pending', result_turn TEXT, source TEXT NOT NULL,
 PRIMARY KEY(owner,world_id,id)
);
--> statement-breakpoint
CREATE INDEX risk_due ON risk_episodes(owner,world_id,status,check_at);
