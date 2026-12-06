// Пользовательское управление играми через обычный чат (настоящий MCP по HTTP, токен рассказчика как у шлюза):
// «Хочу создать новое РП» → согласование → import_universe → игра с сохранением ходов → новый чат → та же игра.
// Две независимые вселенные, защита от перезаписи, повтор operation_id, перезапуск сервера на той же базе,
// новый NPC по ходу игры, права рассказчика без скрытого слоя.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHttpServer} from '../src/mcp/server.js';
import {SocialEngine} from '../src/engine.js';
import {SECRET, op, tempDb} from './helpers.mjs';
import {adopt, liteScenario} from './lite-helpers.mjs';

// Значение по умолчанию для новых вселенных проверяется без переопределения (npm test задаёт v3.3 для прежнего набора).
delete process.env.SOCIAL_LITE_RULES;

const sc = liteScenario();
const keep = ids => c => ({...c,
  relations: Object.fromEntries(Object.entries(c.relations ?? {}).filter(([k]) => ids.includes(k))),
  ...(c.personality ? {personality: {...c.personality, attachments: c.personality.attachments.filter(a => ids.includes(a.to)),
    goals: c.personality.goals.filter(g => !g.aim)}} : {})});

/** «Согласованная» игра A: персонажи, отношения, канон, дата, жанр, сцена и кто что знает. */
const WAREHOUSE = {subject: 'sklad', predicate: 'status', value: 'closed', place: 'port'};
function gameA(universe_id = 'harbor-rp') {
  return {universe: {universe_id, title: 'Тихая гавань', calendar: {start: '2026-11-28T19:40'}, genre: 'современная драма'},
    characters: sc.characters, canon: sc.canon, scene: sc.scenes.evening,
    knowledge: [{npc: 'lera', proposition: WAREHOUSE, circumstances: 'сама видела замок на складе утром'}]};
}
/** Другая игра B с теми же id персонажей, но другими людьми, датой и местом: ничего из A сюда не переходит. */
function gameB() {
  const ids = ['player', 'gleb', 'lera'];
  const names = {player: 'Илья Северов', gleb: 'Глеб Рыбин', lera: 'Лера Седова'};
  return {universe: {universe_id: 'north-rp', title: 'Северный рейс', calendar: {start: '1987-02-03T07:15'}, genre: 'производственная драма'},
    characters: sc.characters.filter(c => ids.includes(c.id)).map(keep(ids)).map(c => ({...c, name: names[c.id]})),
    canon: [{id: 'b-ship', kind: 'fact', text: 'Траулер «Север» стоит у причала третьи сутки.', about: []}],
    scene: {id: 'b-deck', title: 'Палуба', publicness: 'public', noise: 0.5, location: 'Мурманск, траулер «Север»', place: 'deck',
      present: [{id: 'player', distance: 'near'}, {id: 'gleb', distance: 'near'}, {id: 'lera', distance: 'near'}]}};
}

async function serve(engine) {
  const server = createHttpServer(engine);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const rpc = async (token, method, params) => {
    const res = await fetch(base + '/mcp', {method: 'POST', headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + token},
      body: JSON.stringify({jsonrpc: '2.0', id: 1, method, params})});
    return (await res.json()).result;
  };
  const call = async (token, name, args) => {
    const r = await rpc(token, 'tools/call', {name, arguments: args});
    if (r.isError) { const e = new Error(r.structuredContent.error.message); e.code = r.structuredContent.error.code; e.details = r.structuredContent.error.details; throw e; }
    return r.structuredContent;
  };
  return {rpc, call, close: () => new Promise(r => { server.close(r); server.closeAllConnections(); })};
}
const rejects = async (p, code) => { try { await p; } catch (e) { assert.equal(e.code, code, e.message); return e; } assert.fail(`ожидался отказ ${code}`); };

/** Один игровой ход так, как его делает рассказчик: контекст → действие → повествование с commit. */
async function playTurn(h, N, u, turn_id, text, acts, duration = 30) {
  const ctx = await h.call(N, 'get_turn_context', {universe_id: u});
  const res = await h.call(N, 'submit_action', {operation_id: op(), universe_id: u, expected_revision: ctx.revision, turn_id, actor_id: 'player',
    player_text: text, acts, duration_seconds: duration});
  const lines = [ctx.presentation.heading, ctx.presentation.stamp, ...res.narration_requirements.verbatim_speech.map(s => `**Ты:**\n\n— ${s}`)];
  const spans = {};
  for (const r of res.consequences.reactions) { spans[r.id] = `${r.npc_name} ${r.label}.`; lines.push(`*${spans[r.id]}*`); }
  const out = await h.call(N, 'submit_narration', {operation_id: op(), universe_id: u, expected_revision: res.revision, turn_id, narration: lines.join('\n\n'), reaction_spans: spans, commit: true});
  assert.equal(out.committed, true, JSON.stringify(out.violations));
  return out;
}

const npcSpec = (id, name) => ({...keep(['player'])(sc.characters.find(c => c.id === 'timur')), id, name, public_description: 'Новый в посёлке механик.', relations: {}});

test('чат: новое РП → игра с сохранением ходов → новый чат после перезапуска сервера; две независимые вселенные', async () => {
  const path = tempDb();
  let engine = SocialEngine.open(path, {secret: SECRET}), h = null;
  try {
  const O = engine.createPrincipal({id: 'owner', role: 'owner', universes: '*'});
  const author = engine.createPrincipal({id: 'author', role: 'author', universes: '*'});
  adopt({author: (t, i) => engine.call(engine.authenticate(author), t, i)});
  // Токен шлюза Lite Cloud — как в CHATGPT_SETUP: рассказчик без доступа к чужим вселенным; другой пользователь — свой токен.
  const N = engine.createPrincipal({id: 'gateway-narrator', role: 'narrator', universes: []});
  const N2 = engine.createPrincipal({id: 'other-narrator', role: 'narrator', universes: []});
  const ownerOnly = {...gameA('owner-private'), universe: {...gameA().universe, universe_id: 'owner-private', title: 'Личная игра владельца'}};
  engine.call(engine.authenticate(O), 'import_universe', {operation_id: op(), ...ownerOnly});
  h = await serve(engine);

  // Чат 1. «Хочу создать новое РП»: рассказчик видит инструменты создания и правила их использования.
  const init = await h.rpc(N, 'initialize', {protocolVersion: '2025-06-18'});
  assert.match(init.instructions, /Новое РП/);
  const tools = (await h.rpc(N, 'tools/list')).tools.map(t => t.name);
  for (const t of ['import_universe', 'create_universe', 'introduce_character', 'list_universes', 'get_game_brief']) assert.ok(tools.includes(t), t);
  for (const t of ['get_cognition', 'get_history', 'upsert_character', 'world_observation', 'upgrade_rules', 'amend_canon']) assert.ok(!tools.includes(t), t);
  assert.deepEqual((await h.call(N, 'list_universes', {})).universes, [], 'чужих игр рассказчик не видит');

  // Согласовано — создаём одним вызовом. Повтор с тем же operation_id (обрыв связи) не создаёт второй мир.
  const createA = {operation_id: 'chat1-create-harbor', ...gameA()};
  const a = await h.call(N, 'import_universe', createA);
  assert.equal(a.universe_id, 'harbor-rp');
  assert.equal(a.rules, 'lite-3.4', 'новые вселенные — по правилам lite-3.4');
  assert.equal(a.knowledge, 1);
  const again = await h.call(N, 'import_universe', createA);
  assert.equal(again.replayed, true);
  assert.equal(again.revision, a.revision);
  await rejects(h.call(N, 'import_universe', {...createA, universe: {...createA.universe, genre: 'другое'}}), 'IDEMPOTENCY_CONFLICT');
  assert.equal((await h.call(N, 'list_universes', {})).universes.length, 1, 'дубликата нет');

  // Защита сохранений: тот же universe_id или то же название — отказ, прежняя игра цела.
  const before = await h.call(N, 'get_turn_context', {universe_id: 'harbor-rp'});
  await rejects(h.call(N, 'import_universe', {operation_id: op(), ...gameA(), universe: {...gameA().universe, title: 'Совсем другая игра'}}), 'UNIVERSE_EXISTS');
  const sameTitle = await rejects(h.call(N, 'import_universe', {operation_id: op(), ...gameA('harbor-2'), universe: {...gameA('harbor-2').universe, title: '  тихая  ГАВАНЬ '}}), 'TITLE_EXISTS');
  assert.deepEqual(sameTitle.details.existing, [{id: 'harbor-rp', title: 'Тихая гавань'}]);
  await rejects(h.call(N, 'create_universe', {operation_id: op(), universe_id: 'owner-private', title: 'Захват', mode: 'standard', calendar: {start: '2026-01-01T10:00'}}), 'UNIVERSE_EXISTS');
  await rejects(h.call(N, 'create_universe', {operation_id: op(), universe_id: 'eng', title: 'Движок', mode: 'standard', profile: 'engine'}), 'FORBIDDEN');
  assert.equal((await h.call(N, 'get_turn_context', {universe_id: 'harbor-rp'})).revision, before.revision);
  await rejects(h.call(N, 'get_turn_context', {universe_id: 'owner-private'}), 'FORBIDDEN');
  assert.equal(engine.call(engine.authenticate(O), 'get_turn_context', {universe_id: 'owner-private'}).scene.id, 's-evening', 'игра владельца не тронута');

  // Начальная сцена, дата, жанр — как согласовано; знание — у того, кто знает, и только у него.
  const brief = await h.call(N, 'get_game_brief', {universe_id: 'harbor-rp'});
  assert.match(JSON.stringify(brief), /28 ноября 2026/);
  assert.equal(before.scene.location, sc.scenes.evening.location);
  const cog = engine.call(engine.authenticate(O), 'get_cognition', {universe_id: 'harbor-rp'});
  const sklad = cog.memories.filter(m => m.claim.subject === 'sklad');
  assert.deepEqual([...new Set(sklad.map(m => m.npc))], ['lera']);
  assert.ok(!JSON.stringify(before).includes('сама видела замок'), 'обстоятельства знания рассказчику в контексте не раскрываются');

  // Первая игра: два хода сохранены.
  await playTurn(h, N, 'harbor-rp', 'a1', 'Я сажусь у стойки. «Глеб, налей чаю»', [{kind: 'request', target: 'gleb', quote: 'Глеб, налей чаю'}]);
  await playTurn(h, N, 'harbor-rp', 'a2', '«Лера, ты жалкая и глупая»', [{kind: 'insult', target: 'lera', quote: 'ты жалкая и глупая'}], 5);

  // Новый NPC по ходу игры: индивидуальность сохраняется, знаний о прошлом мира нет; существующих так не изменить.
  let ctxA = await h.call(N, 'get_turn_context', {universe_id: 'harbor-rp'});
  const misha = npcSpec('misha', 'Миша Кольцов');
  const intro = await h.call(N, 'introduce_character', {operation_id: op(), universe_id: 'harbor-rp', expected_revision: ctxA.revision, character: misha});
  assert.equal(intro.introduced, true);
  await rejects(h.call(N, 'introduce_character', {operation_id: op(), universe_id: 'harbor-rp', expected_revision: intro.revision,
    character: {...sc.characters.find(c => c.id === 'gleb'), personality: {...sc.characters.find(c => c.id === 'gleb').personality, stranger_baseline: {...sc.characters.find(c => c.id === 'gleb').personality.stranger_baseline, trust: 100}}}}), 'FORBIDDEN');
  await rejects(h.call(N, 'introduce_character', {operation_id: op(), universe_id: 'harbor-rp', expected_revision: intro.revision, character: {id: 'player2', name: 'Второй', kind: 'player'}}), 'INVALID_INPUT');
  await rejects(h.call(N, 'introduce_character', {operation_id: op(), universe_id: 'harbor-rp', expected_revision: intro.revision, character: {id: 'ghost', name: 'Безликий', kind: 'npc'}}), 'PERSONALITY_REQUIRED');
  await rejects(h.call(N, 'introduce_character', {operation_id: op(), universe_id: 'harbor-rp', expected_revision: intro.revision, character: {...npcSpec('fedya', 'Федя'), relations: {nobody: {trust: 10}}}}), 'INVALID_INPUT');
  await rejects(h.call(N, 'upsert_character', {operation_id: op(), universe_id: 'harbor-rp', expected_revision: intro.revision, character: misha}), 'FORBIDDEN');
  const sAfter = engine.store.universe('harbor-rp').state;
  assert.deepEqual(sAfter.characters.gleb.personality, sc.characters.find(c => c.id === 'gleb').personality, 'существующий персонаж не изменён');
  assert.equal(sAfter.characters.misha.personality.temperament.volatility, misha.personality.temperament.volatility);
  assert.ok(!engine.call(engine.authenticate(O), 'get_cognition', {universe_id: 'harbor-rp', character_id: 'misha'}).memories.length, 'новый NPC ничего не знает');
  ctxA = await h.call(N, 'get_turn_context', {universe_id: 'harbor-rp'});
  await h.call(N, 'set_scene', {operation_id: op(), universe_id: 'harbor-rp', expected_revision: ctxA.revision,
    scene: {...sc.scenes.evening, present: [...sc.scenes.evening.present, {id: 'misha', distance: 'near'}]}});
  await playTurn(h, N, 'harbor-rp', 'a3', '«Миша, ты здесь недавно?»', [{kind: 'small_talk', target: 'misha', quote: 'Миша, ты здесь недавно?'}]);

  // Скрытый слой рассказчику по-прежнему закрыт — и в новой вселенной, которую он сам создал.
  for (const t of ['get_cognition', 'get_history']) await rejects(h.call(N, t, {universe_id: 'harbor-rp'}), 'FORBIDDEN');

  // Вторая независимая игра в том же чате.
  const b = await h.call(N, 'import_universe', {operation_id: 'chat1-create-north', ...gameB()});
  assert.equal(b.rules, 'lite-3.4');
  await playTurn(h, N, 'north-rp', 'b1', '«Глеб, когда выходим?»', [{kind: 'request', target: 'gleb', quote: 'Глеб, когда выходим?'}]);
  const ownerView = u => engine.call(engine.authenticate(O), 'get_turn_context', {universe_id: u, detail: 'full'});
  const bBefore = JSON.stringify(ownerView('north-rp'));
  // Игра в A после создания B: B от этого не меняется вовсе.
  await playTurn(h, N, 'harbor-rp', 'a4', '«Лера, прости, я сорвался»', [{kind: 'apology', target: 'lera', quote: 'Лера, прости, я сорвался'}]);
  assert.equal(JSON.stringify(ownerView('north-rp')), bBefore, 'ход в одной вселенной не меняет другую');
  const sB = engine.store.universe('north-rp').state;
  assert.ok(!sB.characters.misha, 'NPC, введённый в A, в B не появляется');
  assert.ok(!sB.cognition.memories.some(m => m.claim.subject === 'sklad'), 'знание из A в B не переходит');
  assert.ok(!sB.cognition.memories.some(m => m.claim.value === 'harbor-rp'), 'и место A тоже');
  assert.equal(sB.characters.lera.name, 'Лера Седова');
  assert.equal(engine.store.universe('harbor-rp').state.characters.lera.name, 'Лера Орехова');
  assert.ok(!sB.social_log.some(e => e.turn_id && ['a1', 'a2', 'a3', 'a4'].includes(e.turn_id)));
  const aRel = engine.store.universe('harbor-rp').state.relations, bRel = sB.relations;
  assert.notDeepEqual(aRel, bRel);

  // Другой пользователь (другой токен) чужих игр не видит и не открывает.
  assert.deepEqual((await h.call(N2, 'list_universes', {})).universes, []);
  await rejects(h.call(N2, 'get_game_brief', {universe_id: 'harbor-rp'}), 'FORBIDDEN');

  // Перезапуск сервера на той же базе.
  const snap = u => { const x = engine.store.universe(u); return {revision: x.revision, hash: x.state_hash}; };
  const was = {a: snap('harbor-rp'), b: snap('north-rp')};
  await h.close(); h = null; engine.close();
  engine = SocialEngine.open(path, {secret: SECRET});
  h = await serve(engine);
  assert.deepEqual({a: snap('harbor-rp'), b: snap('north-rp')}, was, 'после перезапуска — то же состояние');

  // Чат 2: выбор игры из списка и продолжение без потери состояния.
  const list = (await h.call(N, 'list_universes', {})).universes;
  assert.deepEqual(list.map(x => x.id).sort(), ['harbor-rp', 'north-rp']);
  const la = list.find(x => x.id === 'harbor-rp');
  assert.equal(la.title, 'Тихая гавань'); assert.equal(la.rules, 'lite-3.4'); assert.equal(la.turns, 4); assert.equal(la.genre, 'современная драма');
  assert.match(la.game_time, /28 ноября 2026/);
  assert.equal(list.find(x => x.id === 'north-rp').turns, 1);
  const brief2 = await h.call(N, 'get_game_brief', {universe_id: 'harbor-rp'});
  assert.match(JSON.stringify(brief2), /Лера, прости/, 'последние ходы на месте');
  const ctx2 = await h.call(N, 'get_turn_context', {universe_id: 'harbor-rp'});
  assert.equal(ctx2.revision, was.a.revision);
  assert.ok(ctx2.present.some(p => p.id === 'misha'), 'введённый NPC остался в сцене');
  const out = await playTurn(h, N, 'harbor-rp', 'a5', '«Глеб, ещё чаю, пожалуйста»', [{kind: 'request', target: 'gleb', quote: 'Глеб, ещё чаю, пожалуйста'}]);
  assert.ok(out.revision > was.a.revision);
  // Журнал ходов — без потерь и дублей до и после перезапуска.
  const ops = engine.store.universe('harbor-rp').state.turn_order;
  assert.deepEqual(ops, ['a1', 'a2', 'a3', 'a4', 'a5']);
  for (const u of ['harbor-rp', 'north-rp', 'owner-private']) assert.equal(engine.call(engine.authenticate(O), 'verify_integrity', {universe_id: u}).ok, true, u);
  } finally { await h?.close(); engine.close(); }
});

test('чат: повтор создания с тем же operation_id после перезапуска сервера возвращает тот же мир', async t => {
  const path = tempDb();
  let engine = SocialEngine.open(path, {secret: SECRET}), h = null;
  t.after(async () => { await h?.close(); engine.close(); });
  const author = engine.createPrincipal({id: 'author', role: 'author', universes: '*'});
  adopt({author: (t, i) => engine.call(engine.authenticate(author), t, i)});
  const N = engine.createPrincipal({id: 'gateway-narrator', role: 'narrator', universes: []});
  h = await serve(engine);
  const req = {operation_id: 'chat-create-1', ...gameA('retry-rp')};
  const first = await h.call(N, 'import_universe', req);
  await h.close(); h = null; engine.close();
  engine = SocialEngine.open(path, {secret: SECRET});
  h = await serve(engine);
  const second = await h.call(N, 'import_universe', req);
  assert.equal(second.replayed, true);
  assert.equal(second.universe_id, first.universe_id);
  assert.deepEqual((await h.call(N, 'list_universes', {})).universes.map(x => x.id), ['retry-rp']);
});

test('чат: create_universe рассказчиком — Lite по умолчанию и lite-3.4; тестовый токен создаёт только изолированные', async t => {
  const path = tempDb();
  const engine = SocialEngine.open(path, {secret: SECRET});
  let h = null;
  t.after(async () => { await h?.close(); engine.close(); });
  const author = engine.createPrincipal({id: 'author', role: 'author', universes: '*'});
  adopt({author: (t, i) => engine.call(engine.authenticate(author), t, i)});
  const N = engine.createPrincipal({id: 'n', role: 'narrator', universes: []});
  const S = engine.createPrincipal({id: 's', role: 'narrator', universes: 'sandbox'});
  h = await serve(engine);
  await h.call(N, 'create_universe', {operation_id: op(), universe_id: 'bare', title: 'Пустая', mode: 'standard', calendar: {start: '2030-05-01T09:00'}, genre: 'фантастика'});
  const st = engine.store.universe('bare').state;
  assert.equal(st.profile, 'lite'); assert.equal(st.rules, 'lite-3.4'); assert.ok(!st.sandbox);
  await rejects(h.call(N, 'create_universe', {operation_id: op(), universe_id: 'bare-2', title: 'ПУСТАЯ', mode: 'standard', calendar: {start: '2030-05-01T09:00'}}), 'TITLE_EXISTS');
  await h.call(S, 'import_universe', {operation_id: op(), ...gameA('sbx')});
  assert.equal(engine.store.universe('sbx').state.sandbox, true);
  await rejects(h.call(S, 'import_universe', {operation_id: op(), ...gameA('sbx-2'), universe: {...gameA('sbx-2').universe, title: 'Другая', sandbox: false}}), 'FORBIDDEN');
  // Неполный импорт отклоняется целиком: ничего не создаётся.
  const bad = await rejects(h.call(N, 'import_universe', {operation_id: op(), ...gameA('broken'), universe: {...gameA('broken').universe, title: 'Неполная'},
    knowledge: [{npc: 'nobody', proposition: WAREHOUSE}, {npc: 'player', proposition: WAREHOUSE}]}), 'IMPORT_INCOMPLETE');
  assert.equal(bad.details.problems.length, 2);
  assert.ok(!engine.store.universe('broken'));
});
