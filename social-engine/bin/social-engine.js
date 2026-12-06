#!/usr/bin/env node
// Командная строка Social Engine: инициализация, токены, запуск MCP (HTTP/stdio), загрузка правил и сценариев.
import {copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync} from 'node:fs';
import {basename, dirname, extname, join, resolve} from 'node:path';
import {BUNDLED_TEXT_PATH} from '../src/constitution/store.js';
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
    // Автор конституции — отдельная роль; владельцу право поправок не выдаётся.
    const a = engine.createPrincipal({id: args.author ?? 'author', role: 'author', universes: '*', label: 'автор конституции'});
    let constitution = null;
    if (!args['no-constitution']) {
      const ap = engine.authenticate(a);
      const p = engine.call(ap, 'propose_constitution', {operation_id: opId(), text: readFileSync(args.constitution ?? BUNDLED_TEXT_PATH, 'utf8'), note: 'исходная редакция'});
      constitution = engine.call(ap, 'approve_constitution', {operation_id: opId(), version: p.version, hash: p.hash});
    }
    out({db: dbPath, owner_token: t, author_token: a, constitution,
      note: 'Сохраните токены: они показываются один раз. Токен автора храните отдельно (он меняет конституцию). Ключ подписи журнала — social-engine.key рядом с базой.'});
    break;
  }
  case 'adopt-constitution': {
    const p = engine.authenticate(token());
    const prop = engine.call(p, 'propose_constitution', {operation_id: opId(), text: readFileSync(args.file ?? die('--file'), 'utf8'), note: args.note ?? ''});
    if (args.approve) out({...prop, ...engine.call(p, 'approve_constitution', {operation_id: opId(), version: prop.version, hash: prop.hash})});
    else out({...prop, next: `проверьте changed_articles и утвердите: adopt-constitution --file ... --approve, либо approve_constitution с hash ${prop.hash}`});
    break;
  }
  case 'import': {
    const p = engine.authenticate(token());
    const sc = JSON.parse(readFileSync(args.file ?? die('--file'), 'utf8'));
    const universe = {...sc.universe, ...(args.universe ? {universe_id: args.universe} : {}), ...(args.sandbox ? {sandbox: true} : {})};
    out(engine.call(p, 'import_universe', {operation_id: opId(), universe, characters: sc.characters, ...(sc.canon ? {canon: sc.canon} : {}), ...(sc.scene ? {scene: sc.scene} : {})}));
    break;
  }
  case 'backup': {
    // Согласованная копия работающей базы (VACUUM INTO) и ключ подписи; хранится N последних копий.
    const dir = resolve(args.dir ?? join(dirname(dbPath), 'backups'));
    mkdirSync(dir, {recursive: true});
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const file = join(dir, `${basename(dbPath, '.db')}-${stamp}.db`);
    engine.store.db.prepare('VACUUM INTO ?').run(file);
    const key = join(dirname(dbPath), 'social-engine.key');
    const keyDir = args['key-dir'] ? resolve(args['key-dir']) : null;
    if (keyDir && existsSync(key)) { mkdirSync(keyDir, {recursive: true}); copyFileSync(key, join(keyDir, 'social-engine.key')); }
    const keep = Number(args.keep ?? 14);
    const all = readdirSync(dir).filter(f => f.startsWith(basename(dbPath, '.db') + '-') && f.endsWith('.db')).sort();
    for (const old of all.slice(0, Math.max(0, all.length - keep))) rmSync(join(dir, old));
    out({backup: file, kept: Math.min(all.length, keep), key_copied_to: keyDir, note: keyDir ? undefined : 'Ключ подписи не копируется в каталог копий: храните его отдельно (--key-dir).'});
    break;
  }
  case 'token': {
    if (!ROLES.includes(args.role)) die(`--role: ${ROLES.join(', ')}`);
    // --sandbox: токен только для изолированных тестовых вселенных (основные ему недоступны).
    // --universes none: пустой список — токен видит только вселенные, которые создаст сам (рассказчик из чата).
    const universes = args.sandbox ? 'sandbox' : args.universes === 'none' ? [] : args.universes && args.universes !== '*' ? String(args.universes).split(',') : '*';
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
  social-engine init [--db путь] [--constitution файл]   база, токены владельца и автора, принятие конституции
  social-engine token --role narrator|controller|player|server|owner|author [--universes a,b | --sandbox] [--character id]
  social-engine adopt-constitution --file текст.txt [--approve]   (токен автора)
  social-engine import --file scenarios/lite-acceptance.json [--universe id] [--sandbox]   (токен владельца)
  social-engine backup [--dir data/backups] [--keep 14] [--key-dir путь]
  social-engine serve [--port 8787] [--host 127.0.0.1]    MCP по HTTP: POST /mcp (Bearer) или /mcp/t/<токен>
  social-engine stdio                                     MCP по stdio (токен в SOCIAL_ENGINE_TOKEN)
  social-engine rules-load --file rules.md [--scope global|universe:<id>]
  social-engine load-scenario --file scenarios/fighter.json
  social-engine verify --universe <id>`);
}
