CREATE TABLE IF NOT EXISTS release651_snapshot (source_table TEXT NOT NULL, owner TEXT NOT NULL, record TEXT NOT NULL);
--> statement-breakpoint
INSERT INTO release651_snapshot SELECT 'adjudications',owner,json_object('owner', owner, 'world_id', world_id, 'action_id', action_id, 'base_turn', base_turn, 'base_revision', base_revision, 'action', action, 'rules_version', rules_version, 'inputs', inputs, 'probability', probability, 'roll', roll, 'outcome', outcome, 'at', at) FROM adjudications WHERE NOT EXISTS (SELECT 1 FROM release651_snapshot WHERE source_table='adjudications');
--> statement-breakpoint
INSERT INTO release651_snapshot SELECT 'continuity_drafts',owner,json_object('owner', owner, 'world_id', world_id, 'turn_id', turn_id, 'revision', revision, 'expires_at', expires_at, 'code', code, 'reason', reason, 'action_id', action_id, 'request', request) FROM continuity_drafts WHERE NOT EXISTS (SELECT 1 FROM release651_snapshot WHERE source_table='continuity_drafts');
--> statement-breakpoint
INSERT INTO release651_snapshot SELECT 'continuity_events',owner,json_object('owner', owner, 'world_id', world_id, 'event_id', event_id, 'at_seconds', at_seconds, 'kind', kind, 'body', body) FROM continuity_events WHERE NOT EXISTS (SELECT 1 FROM release651_snapshot WHERE source_table='continuity_events');
--> statement-breakpoint
INSERT INTO release651_snapshot SELECT 'continuity_forecasts',owner,json_object('owner', owner, 'world_id', world_id, 'revision', revision, 'resolution_key', resolution_key, 'plan', plan) FROM continuity_forecasts WHERE NOT EXISTS (SELECT 1 FROM release651_snapshot WHERE source_table='continuity_forecasts');
--> statement-breakpoint
INSERT INTO release651_snapshot SELECT 'continuity_state',owner,json_object('owner', owner, 'world_id', world_id, 'state', state) FROM continuity_state WHERE NOT EXISTS (SELECT 1 FROM release651_snapshot WHERE source_table='continuity_state');
--> statement-breakpoint
INSERT INTO release651_snapshot SELECT 'game_turns',owner,json_object('owner', owner, 'world_id', world_id, 'turn_id', turn_id, 'turn_number', turn_number, 'revision', revision, 'fingerprint', fingerprint, 'player_text', player_text, 'narration', narration, 'saved_at', saved_at, 'life_events', life_events, 'version_changes', version_changes, 'audit', audit) FROM game_turns WHERE NOT EXISTS (SELECT 1 FROM release651_snapshot WHERE source_table='game_turns');
--> statement-breakpoint
INSERT INTO release651_snapshot SELECT 'npc_memory_events',owner,json_object('owner', owner, 'world_id', world_id, 'turn_id', turn_id, 'revision', revision, 'turn_number', turn_number, 'event_index', event_index, 'npc_id', npc_id, 'kind', kind, 'body', body, 'source', source, 'recall', recall) FROM npc_memory_events WHERE NOT EXISTS (SELECT 1 FROM release651_snapshot WHERE source_table='npc_memory_events');
--> statement-breakpoint
INSERT INTO release651_snapshot SELECT 'player_templates',owner,json_object('owner', owner, 'id', id, 'revision', revision, 'payload', payload) FROM player_templates WHERE NOT EXISTS (SELECT 1 FROM release651_snapshot WHERE source_table='player_templates');
--> statement-breakpoint
INSERT INTO release651_snapshot SELECT 'private_world_events',owner,json_object('owner', owner, 'world_id', world_id, 'event_id', event_id, 'turn_id', turn_id, 'occurred_at', occurred_at, 'body', body) FROM private_world_events WHERE NOT EXISTS (SELECT 1 FROM release651_snapshot WHERE source_table='private_world_events');
--> statement-breakpoint
INSERT INTO release651_snapshot SELECT 'rejected_turns',owner,json_object('owner', owner, 'world_id', world_id, 'revision', revision, 'failures', failures) FROM rejected_turns WHERE NOT EXISTS (SELECT 1 FROM release651_snapshot WHERE source_table='rejected_turns');
--> statement-breakpoint
INSERT INTO release651_snapshot SELECT 'risk_episodes',owner,json_object('owner', owner, 'world_id', world_id, 'id', id, 'actor', actor, 'starts_at', starts_at, 'check_at', check_at, 'severity', severity, 'seed', seed, 'status', status, 'result_turn', result_turn, 'source', source) FROM risk_episodes WHERE NOT EXISTS (SELECT 1 FROM release651_snapshot WHERE source_table='risk_episodes');
--> statement-breakpoint
INSERT INTO release651_snapshot SELECT 'universes',owner,json_object('owner', owner, 'id', id, 'title', title, 'revision', revision, 'payload', payload, 'updated_at', updated_at) FROM universes WHERE NOT EXISTS (SELECT 1 FROM release651_snapshot WHERE source_table='universes');
--> statement-breakpoint
INSERT INTO release651_snapshot SELECT 'v5_backup_rows',owner,json_object('source_table', source_table, 'owner', owner, 'record', record) FROM v5_backup_rows WHERE NOT EXISTS (SELECT 1 FROM release651_snapshot WHERE source_table='v5_backup_rows');
--> statement-breakpoint
INSERT INTO release651_snapshot SELECT 'v621_snapshot',owner,json_object('source_table', source_table, 'owner', owner, 'record', record) FROM v621_snapshot WHERE NOT EXISTS (SELECT 1 FROM release651_snapshot WHERE source_table='v621_snapshot');
--> statement-breakpoint
INSERT INTO release651_snapshot SELECT 'v6_snapshot',owner,json_object('source_table', source_table, 'owner', owner, 'record', record) FROM v6_snapshot WHERE NOT EXISTS (SELECT 1 FROM release651_snapshot WHERE source_table='v6_snapshot');
--> statement-breakpoint
INSERT INTO release651_snapshot SELECT 'world_control_log',owner,json_object('owner', owner, 'world_id', world_id, 'revision', revision, 'action', action, 'reason', reason, 'changes', changes, 'at', at) FROM world_control_log WHERE NOT EXISTS (SELECT 1 FROM release651_snapshot WHERE source_table='world_control_log');
--> statement-breakpoint
INSERT INTO release651_snapshot SELECT 'world_controls',owner,json_object('owner', owner, 'world_id', world_id, 'mode', mode, 'locked', locked, 'density', density, 'romance', romance) FROM world_controls WHERE NOT EXISTS (SELECT 1 FROM release651_snapshot WHERE source_table='world_controls');
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS release651_replay AS
WITH RECURSIVE fragments(record_id,characters,part,fragment) AS (
 SELECT rowid,length(record),0,substr(record,1,760) FROM release651_snapshot WHERE source_table NOT LIKE '%snapshot%' AND source_table NOT LIKE '%backup%'
 UNION ALL SELECT f.record_id,f.characters,f.part+1,substr(s.record,761+f.part*760,760)
 FROM fragments f JOIN release651_snapshot s ON s.rowid=f.record_id WHERE (f.part+1)*760<f.characters
)
SELECT f.record_id,f.part,s.source_table,f.fragment FROM fragments f JOIN release651_snapshot s ON s.rowid=f.record_id ORDER BY f.record_id,f.part;
