#!/usr/bin/env node
// Командная строка Social Engine: инициализация, токены, запуск MCP (HTTP/stdio), загрузка правил и сценариев.
import {readFileSync} from 'node:fs';
import {extname, resolve} from 'node:path';
import {SocialEngine, ROLES} from '../src/engine.js';
import {createHttpServer, runStdio} from '../src/mcp/server.js';

const [cmd, ...rest] = process.argv.slice(2);
const args = {};
for (let i = 0; i < rest.length; i++) if (rest[i].startsWith('--')) args[rest[i].slice(2)] = rest[i + 1]?.startsWith('--') || rest[i + 1] === undefined ? true : rest[++i];
const dbPath = resolve(args.db ?? process.env.SOCIAL_ENGINE_DB ?? 'data/social-engine.db');
const token = () => args.token ?? process.env.SOCIAL_ENGINE_TOKEN ?? die('Нужен токен: --token или SOCIAL_ENGINE_TOKEN.');
function die(msg) { console.error(msg); process.exit(1); }
const out = x => console.log(JSON.stringify(x, null, 2));
let n = 0;
const opId = () => `cli-${Date.now().toString(36)}-${++n}`;

const engine = cmd && cmd !== 'help' ? SocialEngine.open(dbPath) : null;
switch (cmd) {
  case 'init': {
    const t = engine.createPrincipal({id: args.id ?? 'owner', role: 'owner', universes: '*', label: 'владелец'});
    out({db: dbPath, principal: args.id ?? 'owner', role: 'owner', token: t, note: 'Сохраните токен: он показывается один раз. Ключ подписи журнала лежит рядом с базой (social-engine.key).'});
    break;
  }
  case 'token': {
    if (!ROLES.includes(args.role)) die(`--role: ${ROLES.join(', ')}`);
    const universes = args.universes && args.universes !== '*' ? String(args.universes).split(',') : '*';
    const t = engine.createPrincipal({id: args.id ?? `${args.role}-${Date.now().toString(36)}`, role: args.role, universes, character_id: args.character ?? null});
    out({role: args.role, universes, character_id: args.character ?? null, token: t});
    break;
  }
  case 'serve': {
    const port = Number(args.port ?? process.env.PORT ?? 8787);
    const host = args.host ?? '127.0.0.1';
    createHttpServer(engine).listen(port, host, () => console.error(`Social Engine MCP: http://${host}:${port}/mcp (база ${dbPath})`));
    break;
  }
  case 'stdio':
    runStdio(engine, token());
    break;
  case 'rules-load': {
    const p = engine.authenticate(token());
    const file = args.file ?? die('--file');
    const format = extname(file).toLowerCase() === '.md' ? 'md' : 'txt';
    out(engine.call(p, 'load_rules_document', {operation_id: opId(), scope: args.scope ?? 'global', content: readFileSync(file, 'utf8'), format, source_name: file}));
    break;
  }
  case 'load-scenario': {
    const p = engine.authenticate(token());
    const sc = JSON.parse(readFileSync(args.file ?? die('--file'), 'utf8'));
    const u = sc.universe.universe_id;
    engine.call(p, 'create_universe', {operation_id: opId(), ...sc.universe});
    const rev = () => engine.call(p, 'get_turn_context', {universe_id: u}).revision;
    for (const c of sc.characters) engine.call(p, 'upsert_character', {operation_id: opId(), universe_id: u, expected_revision: rev(), character: c});
    // Объективный слой мира (скрытые факты и улики), если сценарий его задаёт. Наблюдения NPC не загружаются:
    // это игровые события, их вводят по ходу игры (world_observation).
    for (const f of sc.world?.facts ?? []) engine.call(p, 'add_world_fact', {operation_id: opId(), universe_id: u, expected_revision: rev(), ...f});
    for (const e of sc.world?.evidence ?? []) engine.call(p, 'add_evidence', {operation_id: opId(), universe_id: u, expected_revision: rev(), ...e});
    const first = Array.isArray(sc.scenes) ? sc.scenes[0] : Object.values(sc.scenes ?? {})[0];
    if (first) engine.call(p, 'set_scene', {operation_id: opId(), universe_id: u, expected_revision: rev(), scene: first});
    out({universe_id: u, revision: rev(), characters: sc.characters.length});
    break;
  }
  case 'verify': {
    const p = engine.authenticate(token());
    out(engine.call(p, 'verify_integrity', {universe_id: args.universe ?? die('--universe')}));
    break;
  }
  default:
    console.log(`Использование:
  social-engine init [--db путь]                         создать базу и токен владельца
  social-engine token --role narrator|controller|player|server|owner [--universes a,b] [--character id]
  social-engine serve [--port 8787] [--host 127.0.0.1]    MCP по HTTP: POST /mcp (Bearer) или /mcp/t/<токен>
  social-engine stdio                                     MCP по stdio (токен в SOCIAL_ENGINE_TOKEN)
  social-engine rules-load --file rules.md [--scope global|universe:<id>]
  social-engine load-scenario --file scenarios/fighter.json
  social-engine verify --universe <id>`);
}
