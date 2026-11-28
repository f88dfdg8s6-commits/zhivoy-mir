CREATE TABLE v5_backup_rows AS
SELECT 'universes' AS source_table, owner, json_object('owner', owner, 'id', id, 'title', title, 'revision', revision, 'payload', payload, 'updated_at', updated_at) AS record FROM universes
UNION ALL
SELECT 'turns' AS source_table, owner, json_object('owner', owner, 'world_id', world_id, 'turn_id', turn_id, 'turn_number', turn_number, 'revision', revision, 'fingerprint', fingerprint, 'player_text', player_text, 'narration', narration, 'saved_at', saved_at, 'life_events', life_events, 'version_changes', version_changes) AS record FROM game_turns
UNION ALL
SELECT 'memories' AS source_table, owner, json_object('owner', owner, 'world_id', world_id, 'turn_id', turn_id, 'revision', revision, 'turn_number', turn_number, 'event_index', event_index, 'npc_id', npc_id, 'kind', kind, 'body', body, 'source', source, 'recall', recall) AS record FROM npc_memory_events
UNION ALL
SELECT 'templates' AS source_table, owner, json_object('owner', owner, 'id', id, 'revision', revision, 'payload', payload) AS record FROM player_templates;
--> statement-breakpoint
CREATE VIEW v5_backup_universes AS SELECT json_extract(record, '$.owner') AS owner, json_extract(record, '$.id') AS id, json_extract(record, '$.title') AS title, json_extract(record, '$.revision') AS revision, json_extract(record, '$.payload') AS payload, json_extract(record, '$.updated_at') AS updated_at FROM v5_backup_rows WHERE source_table='universes';
--> statement-breakpoint
CREATE VIEW v5_backup_turns AS SELECT json_extract(record, '$.owner') AS owner, json_extract(record, '$.world_id') AS world_id, json_extract(record, '$.turn_id') AS turn_id, json_extract(record, '$.turn_number') AS turn_number, json_extract(record, '$.revision') AS revision, json_extract(record, '$.fingerprint') AS fingerprint, json_extract(record, '$.player_text') AS player_text, json_extract(record, '$.narration') AS narration, json_extract(record, '$.saved_at') AS saved_at, json_extract(record, '$.life_events') AS life_events, json_extract(record, '$.version_changes') AS version_changes FROM v5_backup_rows WHERE source_table='turns';
--> statement-breakpoint
CREATE VIEW v5_backup_memories AS SELECT json_extract(record, '$.owner') AS owner, json_extract(record, '$.world_id') AS world_id, json_extract(record, '$.turn_id') AS turn_id, json_extract(record, '$.revision') AS revision, json_extract(record, '$.turn_number') AS turn_number, json_extract(record, '$.event_index') AS event_index, json_extract(record, '$.npc_id') AS npc_id, json_extract(record, '$.kind') AS kind, json_extract(record, '$.body') AS body, json_extract(record, '$.source') AS source, json_extract(record, '$.recall') AS recall FROM v5_backup_rows WHERE source_table='memories';
--> statement-breakpoint
CREATE VIEW v5_backup_templates AS SELECT json_extract(record, '$.owner') AS owner, json_extract(record, '$.id') AS id, json_extract(record, '$.revision') AS revision, json_extract(record, '$.payload') AS payload FROM v5_backup_rows WHERE source_table='templates';
