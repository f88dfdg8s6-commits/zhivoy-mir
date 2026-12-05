// v3.3: забывание и значимость памяти NPC; компактный контекст хода и контекст следующего хода в ответе.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadScenario, op, rev, scenario, setScene, playTurn, setup} from './helpers.mjs';
import {importLite, liteScenario, liteSetup, liteTurn, scene} from './lite-helpers.mjs';
import {MEMORY, memoryView, recall} from '../src/social/memory.js';
import {advanceTime} from '../src/social/tick.js';
import {contentText} from '../src/mcp/server.js';

const stateOf = (ctx, u) => ctx.engine.store.universe(u).state;
const entry = (i, x = {}) => ({id: `k${i}`, npc: 'n', kind: 'observation', about: 'p', acts: ['joke'], targets: ['q'], content: `мелочь ${i}`,
  source: 'witness', confidence: 0.95, accurate: true, severity: 1, origin: `o${i}`, ...x});
const st = (list, extra = {}) => ({clock: {social_ms: 0}, turns: {}, knowledge: {n: list}, ...extra});

test('v3.3 память: мелочи, увиденные со стороны, вытесняются новыми; обида, нанесённая самому NPC, остаётся', () => {
  const insult = entry(0, {acts: ['insult'], targets: ['n'], source: 'direct', content: 'insult: «ты идиот»', severity: 3});
  const list = [insult, ...Array.from({length: 40}, (_, i) => entry(i + 1))];
  const r = recall(st(list), 'n');
  assert.equal(r[0].remembered, true, 'личное тяжёлое оскорбление помнится и через 40 записей');
  assert.equal(r[1].remembered, false, 'самая старая мелочь стёрлась');
  assert.ok(r.slice(-3).every(x => x.remembered), 'недавние мелочи ещё помнятся');
  const v = memoryView(st(list), 'n');
  assert.equal(v.memory_total, 41);
  assert.ok(v.memory_faded > 0 && v.memory.length <= MEMORY.SHOWN);
  assert.ok(v.memory.some(m => m.id === 'k0'), 'значимое показывается рассказчику');
  assert.ok(v.memory.every(m => m.npc === undefined), 'лишнее поле npc не повторяется');
});

test('v3.3 память: повторённое держится дольше единичного; давность в игровом времени тоже стирает мелочи', () => {
  // Один и тот же поступок, повторённый много раз, сильнее одного случая той же тяжести.
  const once = [entry(0, {acts: ['tease']}), ...Array.from({length: 20}, (_, i) => entry(i + 1, {about: 'z', acts: ['wave']}))];
  const many = [...Array.from({length: 5}, (_, i) => entry(100 + i, {acts: ['tease']})), ...once.slice(1)];
  assert.equal(recall(st(once), 'n')[0].remembered, false);
  assert.ok(recall(st(many), 'n').slice(0, 5).some(x => x.remembered), 'повторяющееся поведение не забывается так же быстро');
  // Давность: свежая по счёту запись, но спустя трое игровых суток мелочь стерлась; через час — нет.
  const turns = {o0: {started_ms: 0, duration_ms: 0}};
  const old = [entry(0), ...[1, 2, 3].map(i => entry(i, {about: 'z' + i, acts: ['wave']}))]; // разные лица и поступки: повторов нет
  assert.equal(recall(st(old, {turns, clock: {social_ms: 3600_000}}), 'n')[0].remembered, true);
  assert.equal(recall(st(old, {turns, clock: {social_ms: 72 * 3600_000}}), 'n')[0].remembered, false);
});

test('v3.3 память: одинаковые записи схлопываются с числом повторов', () => {
  const list = Array.from({length: 6}, (_, i) => entry(i, {acts: ['request'], targets: ['n'], source: 'direct', content: 'request: «налей пива»', severity: 0}));
  const v = memoryView(st(list), 'n');
  assert.equal(v.memory.length, 1);
  assert.equal(v.memory[0].times, 6);
  assert.equal(v.memory[0].first_origin, 'o0');
  assert.equal(v.memory[0].origin, 'o5');
});

test('v3.3 память в поведении: забытое NPC не пересказывает другим', () => {
  const ctx = setup();
  const sc = scenario('romance');
  const u = loadScenario(ctx, sc);
  setScene(ctx, u, sc.scenes.kitchen);
  playTurn(ctx, u, sc.steps[0]);
  const base = stateOf(ctx, u);
  const seed = ctx.engine.store.seed(u);
  const told = s => advanceTime({state: s, hours: 12, seed}).social_events.filter(e => e.from === 'lena' && e.about === 'player');
  assert.ok(told(structuredClone(base)).length > 0, 'контроль: свежую обиду Лена пересказывает');
  // То же состояние, но после обиды у Лены накопилось очень много новых впечатлений о другом: обида стёрлась из памяти.
  const crowded = structuredClone(base);
  const own = crowded.knowledge.lena;
  assert.ok(own.length && own.every(k => k.about === 'player'));
  for (let i = 0; i < 400; i++) own.push(entry(1000 + i, {npc: 'lena', about: 'pavel', acts: ['wave'], targets: ['pavel'], source: 'witness'}));
  assert.ok(recall(crowded, 'lena').filter(x => x.entry.about === 'player').every(x => !x.remembered), 'предпосылка: обида стёрлась');
  assert.deepEqual(told(crowded), [], 'стёршееся дальше не идёт');
});

test('v3.3 компактный контекст: память не растёт с ходами, значимое на месте, полный журнал — в get_character', () => {
  const ctx = liteSetup();
  const sc = liteScenario();
  const u = importLite(ctx);
  scene(ctx, u, sc.scenes.evening);
  liteTurn(ctx, u, {turn_id: 'ins', player_text: '«Глеб, ты идиот»', acts: [{kind: 'insult', target: 'gleb', quote: 'ты идиот'}], duration_seconds: 3});
  for (let i = 0; i < 40; i++) liteTurn(ctx, u, {turn_id: 'b' + i, player_text: '«Глеб, налей пива»', acts: [{kind: 'request', target: 'gleb', quote: 'налей пива'}], duration_seconds: 10});
  const c = ctx.narrator('get_turn_context', {universe_id: u});
  const full = ctx.narrator('get_turn_context', {universe_id: u, detail: 'full'});
  const g = c.present.find(p => p.id === 'gleb'), gf = full.present.find(p => p.id === 'gleb');
  assert.equal(c.detail, 'compact');
  assert.equal(g.knowledge, undefined);
  assert.equal(g.personality, undefined, 'числовые параметры личности в компактном контексте не повторяются');
  assert.ok(g.portrait && g.manner);
  assert.equal(g.memory_total, gf.knowledge.length);
  assert.equal(ctx.narrator('get_character', {universe_id: u, character_id: 'gleb'}).knowledge.length, gf.knowledge.length, 'полный журнал доступен');
  assert.ok(g.memory.length <= MEMORY.SHOWN);
  assert.ok(g.memory.some(m => m.acts.includes('insult')), 'оскорбление Глеб помнит и после 40 заказов');
  assert.ok(g.memory.some(m => m.acts.includes('request') && m.times > 1), 'повторы заказа — одной записью с числом');
  assert.ok(JSON.stringify(c).length < JSON.stringify(full).length / 2, 'компактный контекст заметно короче полного');
  assert.ok(c.recent_turns.length <= 2 && c.protocol === undefined && c.constitution.articles.length === 30);
});

test('v3.3 контекст следующего хода приходит в ответе на сохранение и совпадает с get_turn_context', () => {
  const ctx = liteSetup();
  const sc = liteScenario();
  const u = importLite(ctx);
  scene(ctx, u, sc.scenes.evening);
  const {out} = liteTurn(ctx, u, {turn_id: 't1', player_text: '«Глеб, налей пива»', acts: [{kind: 'request', target: 'gleb', quote: 'налей пива'}], duration_seconds: 20});
  assert.equal(out.committed, true);
  assert.deepEqual(out.next_context, ctx.narrator('get_turn_context', {universe_id: u}));
  assert.equal(out.next_context.revision, rev(ctx, u), 'ревизия — уже после сохранения: следующий ход можно подавать сразу');
  assert.equal(out.next_context.game_time.iso, ctx.owner('get_turn_context', {universe_id: u}).game_time.iso, 'время хода уже учтено');
  // Компактный ответ: номера пунктов без текстов; полные — по detail=full.
  assert.ok(out.llm_checklist.every(x => Object.keys(x).join() === 'id'));
  assert.ok(out.constitution_unverified.every(x => Object.keys(x).sort().join() === 'article,level'));
  // Несохранённая попытка контекста следующего хода не несёт.
  const res = ctx.narrator('submit_action', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 't2', actor_id: 'player', duration_seconds: 5, player_text: '«Привет»', acts: []});
  const bad = ctx.narrator('submit_narration', {operation_id: op(), universe_id: u, expected_revision: res.revision, turn_id: 't2', narration: 'без оформления', reaction_spans: {}, commit: true});
  assert.equal(bad.committed, false);
  assert.equal(bad.next_context, undefined);
  const fb = ctx.narrator('commit_turn', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 't2', fallback: true});
  assert.equal(fb.next_context.revision, rev(ctx, u), 'и после резервного сохранения');
});

test('v3.3 MCP: длинный ответ не дублируется в content; короткий и ошибки — целиком; режим full — прежний', () => {
  const big = {turn_id: 't', revision: 5, committed: true, violations: [], next_context: {x: 'я'.repeat(5000)}};
  const s = contentText('submit_narration', big, undefined);
  assert.ok(s.length < 400 && s.includes('committed=true') && s.includes('revision=5') && s.includes('structuredContent'));
  assert.equal(contentText('submit_narration', big, 'full'), JSON.stringify(big));
  const small = {turn_id: 't', committed: true};
  assert.equal(contentText('x', small, undefined), JSON.stringify(small));
});
