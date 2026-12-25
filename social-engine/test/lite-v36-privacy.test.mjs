// v3.6: рассказчик не получает чисел отношений ни одним путём; диагностика владельца сохраняется.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {op, rev} from './helpers.mjs';
import {liteSetup} from './lite-helpers.mjs';
import {act, all, home, play, set, state, wait, world, yard} from './lite-v36-helpers.mjs';
import {createHttpServer} from '../src/mcp/server.js';
import {narratorSafe} from '../src/lite/stance.js';
import {CAPS} from '../src/engine.js';
import {TOOLS} from '../src/engine.js';

/** Числовые поля, которые рассказчику нужны и об отношениях не говорят. Всё новое числовое должно быть осознанно добавлено сюда. */
const ALLOWED = new Set(['attempt', 'canon_total', 'violations', 'warnings', 'last_turn_seq', 'created_turn_seq', 'memory_total', 'memory_faded', 'created_ms', 'revision', 'current_revision', 'seq', 'turn_seq', 'act_index', 'index', 'duration_seconds', 'duration_ms', 'travel_minutes', 'minutes', 'hours', 'day', 'noise', 'noise_base', 'busy', 'severity', 'times', 'count',
  'version', 'article', 'articles', 'number', 'turns', 'total', 'max', 'min', 'limit', 'due_in_minutes', 'level', 'chars', 'length', 'at_ms', 'social_hours', 'scene_seq', 'tick_seq', 'social_ms', 'elapsed_ms', 'started_ms', 'ends_ms', 'priority']);
function numbers(v, path = '', out = []) {
  if (Array.isArray(v)) v.forEach((x, i) => numbers(x, `${path}[]`, out));
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) numbers(x, `${path}.${k}`, out);
  else if (typeof v === 'number') out.push(path);
  return out;
}
const suspicious = v => [...new Set(numbers(v))].filter(p => !ALLOWED.has(p.split('.').at(-1).replace(/\[\]/g, '')));
const BAD = /"(relations|relation_deltas|diagnostics|appraisals|deed_appraisals|gratitude|willingness_score|stranger_baseline|initial_relations|reopen)":/;
const PROSE = /(доверие|симпатия|обида|готовность|неприязнь|страх|раздражение|уважение)[^«»"]{0,25}\d/i;

function story(ctx, u) {
  yard(ctx, u, ['nina', 'vera', 'gleb', 'timur']);
  const outs = [];
  const p = (...a) => { const r = play(ctx, u, ...a); outs.push(['submit_action', r.res], ['submit_narration', r.out]); return r; };
  p([act('rescue', 'nina', 'вытаскиваю Нину из машины', {outcome: 'succeeded'})]);
  p([act('insult', 'vera', 'Дура ты, Вера'), act('request', 'gleb', 'Помоги донести'), act('ask_personal', 'timur', 'Что скрываешь?')]);
  p([act('strike', 'gleb', 'бью Глеба в плечо')]);
  p([act('apology', 'gleb', 'Прости'), act('promise', 'nina', 'Нина, вернусь через полчаса', {promise: {kind: 'return', due_in_minutes: 30}})]);
  p([act('care', 'nina', 'накрываю Нину пледом')]);
  return outs;
}

test('36-80 ни один инструмент рассказчика не возвращает чисел отношений — ни в полях, ни в тексте причин, ни при повторе операции', () => {
  const ctx = liteSetup(), u = world(ctx, 'priv');
  const outs = story(ctx, u);
  outs.push(['set_scene', home(ctx, u)], ['advance_time', wait(ctx, u, 60)], ['set_scene', yard(ctx, u, ['nina', 'gleb', 'vera'], {id: 'z'})]);
  const N = (t, a = {}) => { const r = ctx.narrator(t, {universe_id: u, ...a}); outs.push([t, r]); return r; };
  N('get_turn_context'); N('get_game_brief'); N('get_violations'); N('get_canon'); N('list_places');
  for (const id of Object.keys(state(ctx, u).characters)) N('get_character', {character_id: id});
  for (const t of state(ctx, u).turn_order) N('get_turn', {turn_id: t});
  const again = {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 'again', actor_id: 'player', duration_seconds: 5, player_text: 'бью Глеба в плечо', acts: [act('strike', 'gleb', 'бью Глеба в плечо')]};
  const first = ctx.narrator('submit_action', again), second = ctx.narrator('submit_action', again);
  outs.push(['submit_action', first], ['submit_action (повтор)', second]);
  assert.deepEqual(second.consequences, first.consequences);
  assert.deepEqual([...new Set(outs.flatMap(([n, r]) => suspicious(r).map(p => `${n}${p}`)))], [], 'незнакомые числовые поля');
  for (const [name, r] of outs) {
    const s = JSON.stringify(r);
    assert.ok(!BAD.test(s), `${name}: ${s.match(BAD)?.[0]}`);
    assert.ok(!PROSE.test(s), `${name}: ${s.match(PROSE)?.[0]}`);
  }
  const names = new Set(outs.map(x => x[0]));
  for (const t of ['submit_action', 'submit_narration', 'get_turn', 'get_character', 'advance_time']) assert.ok(names.has(t));
});

test('36-81 диагностические инструменты рассказчику закрыты; у владельца числа на месте', () => {
  const ctx = liteSetup(), u = world(ctx, 'diag');
  story(ctx, u);
  for (const t of ['get_history', 'get_cognition', 'verify_integrity']) assert.throws(() => ctx.narrator(t, {universe_id: u}), e => e.code === 'FORBIDDEN', t);
  assert.ok(!CAPS.narrator.includes('read.hidden'));
  assert.ok(!TOOLS.some(t => t.cap === 'read.hidden' && CAPS.narrator.includes(t.cap)));
  const c = ctx.owner('get_character', {universe_id: u, character_id: 'nina'});
  assert.match(JSON.stringify(c), /"trust":\d/);
  assert.match(JSON.stringify(ctx.owner('get_history', {universe_id: u, limit: 500})), /"gratitude":/);
  assert.ok(state(ctx, u).deeds[0].appraisals.nina.gratitude > 0);
});

test('36-82 наблюдаемое поведение отвечает отношению и характеру: тёплый — тепло, обиженный — заметно, скрытный обиду прячет; стыкуется с NPC, а не с числом', () => {
  const ctx = liteSetup();
  const seen = (id, f) => { const u = world(ctx, id, {patch: {nina: f}}); yard(ctx, u, ['nina']); return JSON.stringify(ctx.narrator('get_character', {universe_id: u, character_id: 'nina'}).stance.player); };
  const open = [set('personality.temperament.volatility', 0.8), set('personality.cognition.discretion', 0.2)], hide = [set('personality.temperament.volatility', 0.2), set('personality.cognition.discretion', 0.9)];
  assert.match(seen('st1', set('relations.player', {sympathy: 80, trust: 80})), /тепло/);
  assert.match(seen('st2', all(set('relations.player', {resentment: 70, sympathy: 40}), ...open)), /обида/);
  const masked = seen('st3', all(set('relations.player', {resentment: 70, sympathy: 40}), ...hide));
  assert.doesNotMatch(masked, /обида/); assert.match(masked, /ровно/);
});

test('36-83 отношения в lite-3.5 рассказчик видит как раньше', () => {
  const ctx = liteSetup(), u = world(ctx, 'old', {rules: 'lite-3.5'});
  yard(ctx, u, ['nina']);
  const c = ctx.narrator('get_character', {universe_id: u, character_id: 'nina'});
  assert.ok(typeof c.relations.player.trust === 'number' && !('stance' in c));
});

test('36-84 тот же рубеж через настоящий HTTP MCP: content, structuredContent и ошибки без чисел отношений', async () => {
  const ctx = liteSetup(), u = world(ctx, 'http');
  const server = createHttpServer(ctx.engine);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  try {
    const call = async (name, args) => (await (await fetch(`http://127.0.0.1:${server.address().port}/mcp`, {method: 'POST', headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + ctx.tokens.narrator},
      body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name, arguments: args}})})).json()).result;
    yard(ctx, u, ['nina', 'gleb']);
    const base = () => ({operation_id: op(), universe_id: u, expected_revision: rev(ctx, u)});
    const T = {turn_id: 'h1', actor_id: 'player', duration_seconds: 5, player_text: 'вытаскиваю Нину из машины. Вернусь через полчаса'};
    const bad = await call('submit_action', {...base(), ...T, acts: [act('request', 'nina', 'Вернусь через полчаса')]});
    assert.ok(bad.isError); assert.equal(bad.structuredContent.error.code, 'COMMITMENT_MISMATCH');
    const ok = await call('submit_action', {...base(), ...T, acts: [act('rescue', 'nina', 'вытаскиваю Нину из машины', {outcome: 'attempted'}), act('promise', 'nina', 'Вернусь через полчаса', {promise: {kind: 'return', due_in_minutes: 30}})]});
    const done = await call('commit_turn', {...base(), turn_id: 'h1', fallback: true});
    const cx = await call('get_turn_context', {universe_id: u});
    for (const r of [bad, ok, done, cx]) { const s = JSON.stringify(r); assert.ok(!r.isError || r === bad, s.slice(0, 300)); assert.ok(!BAD.test(s.replaceAll('\\"', '"')) && !PROSE.test(s)); assert.deepEqual(suspicious(r.structuredContent), []); }
    const c = cx.structuredContent;
    assert.equal(c.obligations[0].status, 'open'); assert.equal(c.unconfirmed_deeds.length, 1);
  } finally { server.close(); server.closeAllConnections(); }
});

test('36-85 причины отказов и устойчивых решений: у владельца с числами, у рассказчика — словами', () => {
  const ctx = liteSetup(), u = world(ctx, 'why', {patch: {gleb: set('relations.player', {trust: 10, sympathy: 5, cooperation: 5, resentment: 55})}});
  yard(ctx, u, ['gleb']);
  const t = play(ctx, u, [act('request', 'gleb', 'Помоги донести')]);
  const num = /готовность помочь -?\d/, owner = JSON.stringify(ctx.owner('get_turn', {universe_id: u, turn_id: t.turn_id}));
  assert.match(owner, num, 'диагностика владельца потеряла причину');
  for (const r of [t.res, ctx.narrator('get_turn', {universe_id: u, turn_id: t.turn_id})]) assert.doesNotMatch(JSON.stringify(r), num);
  const src = 'обида 71.5 выше порога 40; доверие 12 ниже порога 45; нужны реальные возмещения в 2 разных сценах (есть 0)';
  assert.doesNotMatch(narratorSafe({reason: src}).reason, /\d/);
  assert.equal(narratorSafe({quote: src}).quote, src, 'дословный текст игры изменён');
});

test('36-P: рассказчик знает, что NPC показалось, но не знает, верно ли это; владелец знает', () => {
  const ctx = liteSetup(), u = world(ctx, 'guess', {keep: ['nina', 'vera'], patch: {vera: c => { c.relations = {player: {sympathy: 90}, nina: {sympathy: 20}}; }}});
  yard(ctx, u, ['nina', {id: 'vera', distance: 'far'}], {noise: 0.7}); const {turn_id} = play(ctx, u, [act('insult', 'nina', 'Нина, ты ничтожество')]);
  const owner = JSON.stringify(ctx.owner('get_character', {universe_id: u, character_id: 'vera'}));
  assert.match(owner, /"kind":"false_belief"/); assert.match(owner, /"accurate":false/);
  const narrator = ['get_turn_context', 'get_character', 'get_turn', 'get_game_brief'].map(t => JSON.stringify(ctx.narrator(t, {universe_id: u, ...(t === 'get_character' ? {character_id: 'vera'} : t === 'get_turn' ? {turn_id} : {})}))).join('\n');
  assert.match(narrator, /не расслышал слов; решил/, 'сам домысел для игры нужен'); assert.doesNotMatch(narrator, /false_belief|"accurate"/);
  assert.doesNotMatch(JSON.stringify(ctx.player('get_character', {universe_id: u, character_id: 'vera'})), /не расслышал|false_belief/);
});
