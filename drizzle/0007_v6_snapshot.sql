CREATE TABLE IF NOT EXISTS v6_snapshot AS
SELECT 'adjudications' AS source_table, owner, json_object('owner', owner, 'world_id', world_id, 'action_id', action_id, 'base_turn', base_turn, 'base_revision', base_revision, 'action', action, 'rules_version', rules_version, 'inputs', inputs, 'probability', probability, 'roll', roll, 'outcome', outcome, 'at', at) AS record FROM adjudications;
--> statement-breakpoint
INSERT INTO v6_snapshot SELECT 'game_turns' AS source_table, owner, json_object('owner', owner, 'world_id', world_id, 'turn_id', turn_id, 'turn_number', turn_number, 'revision', revision, 'fingerprint', fingerprint, 'player_text', player_text, 'narration', narration, 'saved_at', saved_at, 'life_events', life_events, 'version_changes', version_changes, 'audit', audit) AS record FROM game_turns WHERE NOT EXISTS (SELECT 1 FROM v6_snapshot WHERE source_table='game_turns');
--> statement-breakpoint
INSERT INTO v6_snapshot SELECT 'npc_memory_events' AS source_table, owner, json_object('owner', owner, 'world_id', world_id, 'turn_id', turn_id, 'revision', revision, 'turn_number', turn_number, 'event_index', event_index, 'npc_id', npc_id, 'kind', kind, 'body', body, 'source', source, 'recall', recall) AS record FROM npc_memory_events WHERE NOT EXISTS (SELECT 1 FROM v6_snapshot WHERE source_table='npc_memory_events');
--> statement-breakpoint
INSERT INTO v6_snapshot SELECT 'player_templates' AS source_table, owner, json_object('owner', owner, 'id', id, 'revision', revision, 'payload', payload) AS record FROM player_templates WHERE NOT EXISTS (SELECT 1 FROM v6_snapshot WHERE source_table='player_templates');
--> statement-breakpoint
INSERT INTO v6_snapshot SELECT 'private_world_events' AS source_table, owner, json_object('owner', owner, 'world_id', world_id, 'event_id', event_id, 'turn_id', turn_id, 'occurred_at', occurred_at, 'body', body) AS record FROM private_world_events WHERE NOT EXISTS (SELECT 1 FROM v6_snapshot WHERE source_table='private_world_events');
--> statement-breakpoint
INSERT INTO v6_snapshot SELECT 'rejected_turns' AS source_table, owner, json_object('owner', owner, 'world_id', world_id, 'revision', revision, 'failures', failures) AS record FROM rejected_turns WHERE NOT EXISTS (SELECT 1 FROM v6_snapshot WHERE source_table='rejected_turns');
--> statement-breakpoint
INSERT INTO v6_snapshot SELECT 'risk_episodes' AS source_table, owner, json_object('owner', owner, 'world_id', world_id, 'id', id, 'actor', actor, 'starts_at', starts_at, 'check_at', check_at, 'severity', severity, 'seed', seed, 'status', status, 'result_turn', result_turn, 'source', source) AS record FROM risk_episodes WHERE NOT EXISTS (SELECT 1 FROM v6_snapshot WHERE source_table='risk_episodes');
--> statement-breakpoint
INSERT INTO v6_snapshot SELECT 'universes' AS source_table, owner, json_object('owner', owner, 'id', id, 'title', title, 'revision', revision, 'payload', payload, 'updated_at', updated_at) AS record FROM universes WHERE NOT EXISTS (SELECT 1 FROM v6_snapshot WHERE source_table='universes');
--> statement-breakpoint
INSERT INTO v6_snapshot SELECT 'v5_backup_rows' AS source_table, owner, json_object('source_table', source_table, 'owner', owner, 'record', record) AS record FROM v5_backup_rows WHERE NOT EXISTS (SELECT 1 FROM v6_snapshot WHERE source_table='v5_backup_rows');
--> statement-breakpoint
INSERT INTO v6_snapshot SELECT 'world_control_log' AS source_table, owner, json_object('owner', owner, 'world_id', world_id, 'revision', revision, 'action', action, 'reason', reason, 'changes', changes, 'at', at) AS record FROM world_control_log WHERE NOT EXISTS (SELECT 1 FROM v6_snapshot WHERE source_table='world_control_log');
--> statement-breakpoint
INSERT INTO v6_snapshot SELECT 'world_controls' AS source_table, owner, json_object('owner', owner, 'world_id', world_id, 'mode', mode, 'locked', locked, 'density', density, 'romance', romance) AS record FROM world_controls WHERE NOT EXISTS (SELECT 1 FROM v6_snapshot WHERE source_table='world_controls');
