// v3.5, подсказки слепому рассказчику (docs/LITE_V35_WITNESS_PLAN.md, аудит Р1–Р12 и требование глубины сцены):
// всё, что рассказчик без доступа к коду узнавал только через отказ или угадыванием, теперь видно в схемах,
// ответах и инструкции сервера. Только lite-3.5; обратная совместимость — прежние вызовы проходят как раньше.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {op, rev} from './helpers.mjs';
import {ACT, GENERATOR_YARD, brawlScene, fallbackNarration, hit} from './lite-v35-escalation-helpers.mjs';
import {liteScenario, liteSetup} from './lite-helpers.mjs';
import {YARD} from './lite-v35-fixtures.mjs';
import {checkReactionSpans} from '../src/rules/check.js';
import {INSTRUCTIONS} from '../src/mcp/server.js';
import {TOOLS} from '../src/engine.js';

const state = (ctx, u) => ctx.engine.store.universe(u).state;
const ROOM = () => ({id: 'room', title: 'Комната игрока', kind: 'съёмная комната', noise_base: 0.1, rhythm: [{when: '00:00-24:00', busy: 0}], figures: [], happenings: []});
function world(ctx, id, {places = [GENERATOR_YARD(), ROOM()], patch = {}} = {}) {
  const sc = liteScenario();
  for (const [cid, f] of Object.entries(patch)) f(sc.characters.find(c => c.id === cid));
  ctx.owner('import_universe', {operation_id: op(), universe: {...sc.universe, universe_id: id, rules: 'lite-3.5'}, characters: sc.characters, canon: sc.canon, places});
  return id;
}
const scene = (ctx, u, s) => ctx.narrator('set_scene', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), scene: s});
const advance = (ctx, u, hours) => ctx.narrator('advance_time', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), hours});
const room = {id: 'room', title: 'У себя', publicness: 'private', noise: 0.1, location: 'Комната игрока', place_id: 'room', present: [{id: 'player', distance: 'near'}]};

test('35-103 Р1 и глубина: после удара ответ submit_action называет записанный поступок и требует развёрнутой сцены; просьба — без этого', () => {
  const ctx = liteSetup();
  const u = world(ctx, 'h103');
  brawlScene(ctx, u);
  const {res} = hit(ctx, u, 't1', [ACT.strike]);
  const req = res.narration_requirements;
  assert.ok(req.deeds_recorded?.values.some(v => v.startsWith('удар') && v.includes('Тимур')), JSON.stringify(req.deeds_recorded));
  assert.match(req.depth ?? '', /физик/);
  assert.match(req.span_rule, /назван/);
  const calm = world(ctx, 'h103-calm');
  brawlScene(ctx, calm);
  const quiet = ctx.narrator('submit_action', {operation_id: op(), universe_id: calm, expected_revision: rev(ctx, calm), turn_id: 't1', actor_id: 'player', duration_seconds: 10,
    player_text: 'Тимур, подай ключ.', acts: [{kind: 'request', target: 'timur', quote: 'Тимур, подай ключ.'}]});
  assert.equal(quiet.narration_requirements.deeds_recorded, undefined);
  assert.equal(quiet.narration_requirements.depth, undefined);
});

test('35-104 Р2: фрагмент реакции может назвать персонажа уменьшительным из скобок (lite-3.5); прежняя проверка — без изменений', () => {
  const narration = '*Лёша отступает к двери и молчит.*';
  const args = {narration, consequences: {reactions: [{id: 't1:r1', npc: 'lesha', npc_name: 'Алексей (Лёша) Гуськов', role: 'target', label: 'уходит'}]},
    reaction_spans: {'t1:r1': 'Лёша отступает к двери'}, characters: {lesha: {name: 'Алексей (Лёша) Гуськов'}}};
  assert.deepEqual(checkReactionSpans({...args, nameParts: true}), []);
  assert.equal(checkReactionSpans(args).length, 1, 'без nameParts (lite-3.4 и раньше) — как было');
  assert.equal(checkReactionSpans({...args, nameParts: true, reaction_spans: {'t1:r1': 'отступает к двери'}}).length, 1, 'без имени — по-прежнему отказ');
});

test('35-105 Р3: после перемотки контекст даёт начало диапазона; диапазон через смену даты принимается', () => {
  const ctx = liteSetup();
  const u = world(ctx, 'h105');
  scene(ctx, u, room);
  hit(ctx, u, 't1', []);
  advance(ctx, u, 12);
  const c = ctx.narrator('get_turn_context', {universe_id: u});
  assert.ok(c.presentation.range_from, 'есть range_from');
  assert.match(c.presentation.range_hint, /range_from/);
  const res = ctx.narrator('submit_action', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 't2', actor_id: 'player', duration_seconds: 10,
    player_text: 'Просыпаюсь.', acts: []});
  const n = fallbackNarration(ctx, u, res);
  const p = c.presentation;
  n.narration = n.narration.replace(p.stamp, `*${p.range_from} – ${p.date} года, ${p.time}. ${p.location}.*`);
  const out = ctx.narrator('submit_narration', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 't2', ...n, commit: true});
  assert.equal(out.committed, true, JSON.stringify(out.violations));
});

test('35-106 Р5: introduce_character — пустые списки можно не передавать; недостающие поля перечислены все сразу', () => {
  const ctx = liteSetup();
  const u = world(ctx, 'h106');
  const vera = structuredClone(liteScenario().characters.find(c => c.id === 'vera'));
  for (const k of ['beliefs', 'habits', 'fears', 'attachments', 'goals', 'goal_triggers']) delete vera.personality[k];
  const r = ctx.narrator('introduce_character', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), character: {...vera, id: 'lesha', name: 'Алексей Гуськов', relations: {}}});
  assert.equal(r.introduced, true);
  assert.deepEqual(state(ctx, u).characters.lesha.personality.goal_triggers, []);
  const bad = structuredClone(vera);
  delete bad.temperament; delete bad.personality.temperament; delete bad.personality.values;
  assert.throws(() => ctx.narrator('introduce_character', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), character: {...bad, id: 'lesha2', name: 'Лёша', relations: {}}}),
    e => e.code === 'INVALID_INPUT' && /temperament/.test(e.message) && /values/.test(e.message));
  const tool = TOOLS.find(t => t.name === 'introduce_character');
  assert.match(tool.description, /Минимальный пример/);
});

test('35-107 Р6: статист, ставший персонажем (from_extra), остаётся в сцене', () => {
  const ctx = liteSetup();
  const u = world(ctx, 'h107', {places: [YARD(), ROOM()]});
  scene(ctx, u, {id: 'yard-evening', title: 'Во дворе', publicness: 'public', noise: 0.3, location: 'Двор дома на Баумана', place_id: 'yard',
    present: [{id: 'player', distance: 'near'}, {id: 'vera', distance: 'near'}]});
  let extra = null;
  for (let i = 0; i < 12 && !extra; i++) { advance(ctx, u, 0.5); extra = state(ctx, u).ambience.extras[0]; }
  assert.ok(extra, 'во дворе кто-то есть');
  const vera = liteScenario().characters.find(c => c.id === 'vera');
  const r = ctx.narrator('introduce_character', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), character: {...vera, id: 'kolya', name: 'Коля', relations: {}}, from_extra: extra.id});
  assert.equal(r.in_scene, true);
  assert.ok(state(ctx, u).scene.present.some(p => p.id === 'kolya' && p.distance === 'near'));
  const res = ctx.narrator('submit_action', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 't1', actor_id: 'player', duration_seconds: 10,
    player_text: 'Коля, ты чей?', acts: [{kind: 'small_talk', target: 'kolya', quote: 'Коля, ты чей?'}]});
  assert.ok(res.consequences.reactions.some(x => x.npc === 'kolya'), 'с ним можно говорить без нового set_scene');
});

test('35-108 Р7: весточка NPC приходит со временем появления и правилом содержания; чувства NPC (основание) скрыты', () => {
  const ctx = liteSetup();
  let found = 0;
  for (let i = 0; i < 6 && !found; i++) {
    const u = world(ctx, `h108-${i}`, {patch: {vera: c => {
      c.personality.attachments = [...c.personality.attachments.filter(a => a.to !== 'player'), {to: 'player', kind: 'подруга', strength: 0.9}];
      c.relations = {...c.relations, player: {...(c.relations?.player ?? {}), sympathy: 85, trust: 70}};
    }}});
    scene(ctx, u, room);
    for (let d = 0; d < 6 && !found; d++) {
      advance(ctx, u, 24);
      const contacts = ctx.narrator('get_turn_context', {universe_id: u}).incoming_contacts;
      for (const x of contacts) { assert.ok(x.since && x.content && x.hint, JSON.stringify(x)); assert.ok(!('basis' in x) && !('reason' in x)); found++; }
    }
  }
  assert.ok(found > 0, 'обращение случилось');
});

test('35-109 Р9 и Р10: людное место без фигур — предупреждение; list_places показывает виды событий', () => {
  const ctx = liteSetup();
  const u = world(ctx, 'h109');
  const r = ctx.narrator('describe_place', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u),
    place: {id: 'market', title: 'Рынок у моста', kind: 'рынок', noise_base: 0.5, rhythm: [{when: '08:00-18:00', busy: 0.8}], figures: [],
      happenings: [{type: 'dog', label: 'лает собака', tier: 'ambient', when: ['08:00-18:00'], per_hour: 1, lasts_min: 1, lasts_max: 3, cooldown_h: 1, reach: 'whole', cause: 'собака сторожа'}]}});
  assert.match(r.warnings?.[0] ?? '', /людно/);
  const quiet = ctx.narrator('describe_place', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), place: {...ROOM(), id: 'attic', title: 'Чердак'}});
  assert.equal(quiet.warnings, undefined);
  const market = ctx.narrator('list_places', {universe_id: u}).places.find(p => p.id === 'market');
  assert.deepEqual(market.happenings, [{type: 'dog', label: 'лает собака', tier: 'ambient'}]);
});

test('35-110 Р11: отметить обращение нельзя, пока ход не сохранён', () => {
  const ctx = liteSetup();
  const u = world(ctx, 'h110');
  brawlScene(ctx, u);
  ctx.narrator('submit_action', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 't1', actor_id: 'player', duration_seconds: 10,
    player_text: 'Жду.', acts: []});
  assert.throws(() => ctx.narrator('mark_contact', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), intention_id: 'i1', outcome: 'delivered'}),
    e => e.code === 'TURN_PENDING');
});

test('35-111 Р12: бриф перечисляет персонажей с id; get_constitution принимает universe_id; игрок вне сцены — подсказка в отказе', () => {
  const ctx = liteSetup();
  const u = world(ctx, 'h111');
  const b = ctx.narrator('get_game_brief', {universe_id: u});
  assert.ok(b.cast?.some(c => c.id === 'nina' && c.name), JSON.stringify(b.cast));
  const k = ctx.narrator('get_constitution', {universe_id: u});
  assert.deepEqual(k, ctx.narrator('get_constitution', {}), 'universe_id принимается и не влияет');
  scene(ctx, u, {...room, present: []});
  assert.throws(() => ctx.narrator('submit_action', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 't1', actor_id: 'player', duration_seconds: 10,
    player_text: 'Жду.', acts: []}), e => e.code === 'ACTOR_NOT_PRESENT' && /set_scene/.test(e.message));
});

test('35-112 инструкция сервера: оформление, поступки did, глубина сцены при нападении, обещания NPC — только по намерениям', () => {
  for (const re of [/\*\*Имя:\*\*/, /predicate did/, /глубина сцены/, /эмоциональное напряжение/, /живые последствия/, /обещания NPC/, /get_game_brief\.cast/, /range_from/])
    assert.match(INSTRUCTIONS, re);
});
