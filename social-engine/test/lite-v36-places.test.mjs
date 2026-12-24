// v3.6, группа E: местонахождение, расписание, дорога, переход внутри хода.
import assert from 'node:assert/strict';
import test from 'node:test';
import {op, rev} from './helpers.mjs';
import {liteNarration, liteSetup} from './lite-helpers.mjs';
import {act, all, play, set, state, wait, world} from './lite-v36-helpers.mjs';
import {TOWN, go, town} from './lite-v36-town.mjs';
import {segmentsOf, travelMinutes, whereabouts} from '../src/lite/whereabouts.js';
import {lifePeriod} from '../src/lite/life.js';
import {socialLife} from '../src/lite/time.js';
import {absMs} from '../src/lite/rules.js';
import {sceneStep} from '../src/lite/scene.js';
import {createHttpServer} from '../src/mcp/server.js';

const H = 3_600_000, MIN = 60_000, D = 24 * H;
const fails = (code, f) => assert.throws(f, e => e.code === code || assert.fail(`${e.code}: ${e.message}`));
const NPCS = ['alla', 'gleb', 'kirill', 'lera', 'nina', 'pavel', 'stas', 'timur', 'vera', 'zoya'];

test('36-E01 у каждого одно положение в каждый момент: отрезки идут подряд, с дорогой, без наложений', () => {
  const ctx = liteSetup(), u = town(ctx, 'one'), s = state(ctx, u);
  for (const id of NPCS) {
    const list = segmentsOf(s, id, 0, 14 * D);
    assert.equal(list[0].from, 0); assert.equal(list.at(-1).to, 14 * D);
    for (let i = 1; i < list.length; i++) { assert.equal(list[i].from, list[i - 1].to, id); assert.ok(list[i].to > list[i].from); }
    for (let i = 1; i < list.length; i++) if (list[i].place_id && list[i - 1].place_id && list[i].place_id !== list[i - 1].place_id) assert.fail(`${id}: перенёсся из ${list[i - 1].place_id} в ${list[i].place_id} без дороги`);
    assert.ok(list.length < 14 * 12, 'отрезков — по числу перемен расписания, а не минут');
  }
  const nina = whereabouts(s, 0, D); // среда
  const at = (h, m = 0) => nina.at('nina', h * H + m * MIN);
  assert.deepEqual([at(3).place_id, at(3).rest, at(9).place_id, at(9).free, at(17).place_id, at(21).place_id], ['flat_nina', true, 'school', false, 'yard', 'flat_nina']);
  assert.ok(at(7, 55).moving && at(7, 45).place_id === 'flat_nina', 'к восьми она уже на месте: вышла заранее');
  assert.ok(at(15, 5).moving && !at(15, 30).moving, 'домой — после работы');
  assert.equal(whereabouts(s, 3 * D, 4 * D).at('nina', 3 * D + 9 * H).place_id, 'flat_nina', 'в субботу школы нет');
});

test('36-E02 вложенность: дорога считается по общему дому, известной связи или неизвестна; циклы и чужие ссылки отклоняются', () => {
  const ctx = liteSetup(), u = town(ctx, 'nest'), s = state(ctx, u);
  assert.equal(travelMinutes(s, 'flat_nina', 'flat_nina'), 0);
  assert.equal(travelMinutes(s, 'flat_nina', 'flat_vera'), 4);
  assert.equal(travelMinutes(s, 'flat_nina', 'yard'), 1 + 4);
  assert.equal(travelMinutes(s, 'yard', 'flat_nina'), 1 + 4);
  assert.equal(travelMinutes(s, 'school', 'hospital'), 20);
  const edit = f => places => { f(Object.fromEntries(places.map(p => [p.id, p]))); return places; };
  fails('IMPORT_INCOMPLETE', () => town(ctx, 'cycle', {places: edit(p => { p.house1.parent = 'flat_nina'; })}));
  fails('IMPORT_INCOMPLETE', () => town(ctx, 'lost', {places: edit(p => { p.stairs1.parent = 'nowhere'; })}));
  fails('IMPORT_INCOMPLETE', () => town(ctx, 'old', {rules: 'lite-3.5'}));
  fails('IMPORT_INCOMPLETE', () => town(ctx, 'link', {places: edit(p => { p.house1.links[0].to = 'nowhere'; })}));
});

test('36-E03 E-01: пока один на работе, а другой дома — ни встречи, ни разговора, ни помощи, ни ссоры между ними', () => {
  const ctx = liteSetup(), u = town(ctx, 'apart', {places: list => list.map(p => ({...p, ...(p.associated_npcs ? {associated_npcs: p.associated_npcs.filter(a => ['gleb', 'alla'].includes(a.id)).map(a => (a.role === 'works' ? {...a, when: [a.id === 'gleb' ? '00:00-12:00' : '12:00-24:00'], days: [1, 2, 3, 4, 5, 6, 7]} : a)).filter(a => a.role !== 'frequents')} : {})}))});
  const s = structuredClone(state(ctx, u)), W = whereabouts(s, 0, 7 * D);
  assert.equal(W.together('gleb', 'alla').share, 0);
  for (const seed of ['a', 'b', 'c', 'd']) {
    const out = socialLife({state: s, hours: 24 * 20, seed});
    const both = e => [e.from, e.to].includes('gleb') && [e.from, e.to].includes('alla');
    assert.deepEqual(out.social_events.filter(e => both(e) && e.kind.startsWith('npc_')).map(e => e.kind), []);
    assert.ok(!out.life.day.met.includes('alla|gleb'));
    assert.ok(out.social_events.some(e => e.kind.startsWith('npc_')), 'жизнь остальных идёт');
  }
});

test('36-E04 встреча возможна там, где оба; в гости — за вычетом дороги, не ночью, не на работу и не к незнакомому', () => {
  const ctx = liteSetup(), u = town(ctx, 'meet'), s = state(ctx, u), W = whereabouts(s, 0, D), share = (a, b, f, t) => W.together(a, b, f * H, t * H);
  assert.equal(share('timur', 'stas', 9, 13).same, 1);
  assert.equal(share('timur', 'stas', 9, 13).place_id, 'port');
  assert.equal(share('nina', 'vera', 1, 5).share, 0, 'ночью спят');
  const v = town(ctx, 'bed', {places: list => list.map(p => (p.id === 'flat_nina' ? {...p, associated_npcs: [{id: 'nina', role: 'lives'}, {id: 'lera', role: 'lives'}]} : p.id === 'flat_lera' ? {...p, associated_npcs: []} : p))}), home = whereabouts(state(ctx, v), 0, D);
  assert.equal(home.together('nina', 'lera', 1 * H, 5 * H).share, 0, 'спят под одной крышей — не беседуют'); assert.equal(home.together('nina', 'lera', 19 * H, 21 * H).same, 1);
  assert.equal(share('nina', 'alla', 15, 17).share, 0, 'к медсестре на смену не приходят');
  const visit = share('alla', 'timur', 19, 21);
  assert.equal(visit.same, 0); assert.ok(visit.share > 0.9 && visit.share < 1, 'дорога вычтена'); assert.ok(['flat_alla', 'flat_timur'].includes(visit.place_id));
  assert.equal(share('alla', 'timur', 19, 19.2).share, 0, 'за десять минут в гости не сходить');
});

test('36-E05 E-03: короткий визит игрока не стирает ни занятость, ни события остального периода', () => {
  const ctx = liteSetup(), u = world(ctx, 'visit', {keep: ['nina', 'vera', 'alla', 'gleb']}), st = structuredClone(state(ctx, u));
  st.life = {...st.life, version: 2, cursor: 3, accounted_from: 0, day: {index: 1, met: []}, last_together: {}, reappraised: {}};
  const met = (spans, seeds = 400) => { let n = 0; for (let k = 0; k < seeds; k++) { const s = {...st, life: {...st.life, spans, presence: {period: 3, ms: Object.fromEntries(Object.entries(spans).map(([id, l]) => [id, l.reduce((q, [a, b]) => q + b - a, 0)]))}}}; n += lifePeriod({state: s, seed: `k${k}`, period: 3}).life_state.met.filter(x => x.includes('alla') && x.includes('gleb')).length; } return n / seeds; };
  const free = met({}), short = met({alla: [[24 * H, 24 * H + 20 * MIN]]}), whole = met({alla: [[24 * H, 32 * H]]});
  assert.ok(free > 0.25, `${free}`); assert.equal(whole, 0, 'весь период с игроком — больше нигде');
  assert.ok(short > free * 0.8, `20 минут из восьми часов: ${short} против ${free}`);
  // Занятость помнит, когда именно: пока Алла у игрока, она не с Глебом; потом — может.
  const W = whereabouts({...st, life: {...st.life, spans: {alla: [[24 * H, 26 * H]]}}}, 24 * H, 32 * H);
  assert.equal(W.together('alla', 'gleb', 24 * H, 26 * H).share, 0); assert.equal(W.together('alla', 'gleb', 26 * H, 28 * H).share, 1);
});

test('36-E06 E-03: 30 суток с короткими визитами и без — события есть и там и там; нарезка времени и повтор вызова исхода не меняют', () => {
  const ctx = liteSetup(), run = (id, step) => { const u = town(ctx, id); go(ctx, u, 'room', [], {publicness: 'private', id: 'room'}); step(u); return state(ctx, u); };
  const seed = 'same';
  const a = run('days-a', u => { for (let d = 0; d < 6; d++) wait(ctx, u, 24); });
  // Тот же мир тем же зерном: одним куском, по суткам и по 5 часов.
  const cut = h => { const s = structuredClone(state(ctx, 'days-z')); let work = s, left = 24 * 10; const log = []; while (left > 0) { const r = Math.min(h, left); const out = socialLife({state: work, hours: r, seed}); log.push(...out.social_events.map(({id, ...e}) => e)); left -= r; work = replay(work, r, seed); } return log; };
  town(ctx, 'days-z');
  const whole = cut(240), daily = cut(24), five = cut(5);
  assert.ok(whole.length > 20, `${whole.length}`); assert.deepEqual(daily, whole); assert.deepEqual(five, whole);
  assert.ok(a.social_log.length > 20);
  const u = town(ctx, 'days-b'); let visits = 0;
  for (let d = 0; d < 30; d++) { go(ctx, u, 'yard', [], {id: `y${d}`}); play(ctx, u, [], {text: 'Стою во дворе.', seconds: 600}); visits++; go(ctx, u, 'room', [], {publicness: 'private', id: `r${d}`, travel: 5}); wait(ctx, u, 23.75); }
  const with_ = state(ctx, u).social_log.filter(e => e.period !== undefined && e.kind.startsWith('npc_')).length;
  const v = town(ctx, 'days-c'); go(ctx, v, 'room', [], {publicness: 'private'}); for (let d = 0; d < 30; d++) wait(ctx, v, 24);
  const without = state(ctx, v).social_log.filter(e => e.period !== undefined && e.kind.startsWith('npc_')).length;
  assert.equal(visits, 30); assert.ok(with_ > 0.6 * without && with_ < 1.6 * without, `${with_} и ${without}`);
  const again = {operation_id: op(), universe_id: v, expected_revision: rev(ctx, v), hours: 24};
  ctx.narrator('advance_time', again); const before = JSON.stringify(state(ctx, v)); ctx.narrator('advance_time', again); assert.equal(JSON.stringify(state(ctx, v)), before);
  for (const x of [u, v]) { const q = ctx.owner('verify_integrity', {universe_id: x}); assert.ok(q.ok && q.replay_matches_snapshot); }
});
import {reduce} from '../src/reducer.js';
import {advanceLite} from '../src/lite/time.js';
function replay(state, hours, seed) { const work = structuredClone(state); advanceLite({state: work, hours, seed, emit: (type, payload) => reduce(work, {type, payload})}); return work; }

test('36-E07 E-01: рассказчик не ставит в сцену того, кто занят в другом месте или не успел бы; причина не выдаёт, где он', () => {
  const ctx = liteSetup(), u = town(ctx, 'tele', {start: '2026-12-02T10:00'});
  for (const who of ['nina', 'timur']) try { go(ctx, u, 'yard', [who]); assert.fail('прошло'); } catch (e) { assert.equal(e.code, 'NPC_ELSEWHERE'); assert.doesNotMatch(JSON.stringify([e.message, e.details]), /школ|порт|school|port/i); }
  // Кто на месте работы — виден там и без упоминания рассказчика; лишних нет.
  const r = go(ctx, u, 'port', []);
  assert.deepEqual((r.also_present ?? []).map(x => x.id).sort(), ['pavel', 'stas', 'timur']);
  assert.deepEqual(state(ctx, u).scene.present.map(p => p.id).sort(), ['pavel', 'player', 'stas', 'timur']);
  // Ушёл вместе с игроком — да; остался в порту и «оказался» во дворе в ту же минуту — нет.
  const v = town(ctx, 'late', {start: '2026-12-02T18:30'}); go(ctx, v, 'house2', ['alla']); play(ctx, v, [], {text: 'Стою у подъезда.', seconds: 60});
  go(ctx, v, 'room', [], {publicness: 'private', travel: 5});
  fails('NPC_ELSEWHERE', () => go(ctx, v, 'market', ['alla'], {travel: 1}));
  go(ctx, v, 'market', ['alla'], {travel: 40});
});

test('36-E08 расписание в сцене: приходят и уходят сами, в свой час и один раз; хозяин квартиры из дома не «уходит по делам»', () => {
  const ctx = liteSetup(), u = town(ctx, 'flow', {start: '2026-12-02T16:20'}); // среда
  const w0 = () => { const x = town(ctx, 'trip', {start: '2026-12-02T18:00'}); go(ctx, x, 'flat_nina', [], {publicness: 'private'}); return x; };
  assert.equal((go(ctx, u, 'yard', []).also_present ?? []).map(x => x.id).join(), 'lera');
  const r = ctx.narrator('advance_time', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), hours: 0.5});
  const came = r.scene_recap.filter(x => x.npc === 'nina');
  assert.deepEqual(came.map(x => x.what), ['приходит']);
  assert.ok(state(ctx, u).scene.present.some(p => p.id === 'nina'));
  // Домой уходят не минута в минуту, поэтому — по двенадцати мирам: пришла ровно раз, раньше своего часа не ушла, почти везде уже ушла.
  let gone = 0;
  for (let i = 0; i < 12; i++) {
    const w = town(ctx, `flow-${i}`, {start: '2026-12-02T16:20'}); go(ctx, w, 'yard', []); wait(ctx, w, 2.2);
    const s = state(ctx, w), mine = s.scene_life.recap.filter(x => x.npc === 'nina'), left = mine.filter(x => x.kind === 'leave');
    assert.equal(mine.filter(x => x.kind === 'arrive').length, 1);
    assert.ok(left.length <= 1 && left.every(x => x.at_ms >= 17.5 * H)); assert.equal(s.scene.present.some(p => p.id === 'nina'), !left.length); gone += left.length;
  }
  assert.ok(gone >= 9, `ушла в ${gone} из 12`);
  // Утром у Нины дома: в школу она уходит вовремя, сколько бы игрок ни сидел, — и событие ухода записано до начала уроков.
  const v = town(ctx, 'home', {start: '2026-12-03T06:50'}); go(ctx, v, 'flat_nina', [], {publicness: 'private'}); wait(ctx, v, 1.5);
  const left = state(ctx, v).departures.find(d => d.npc === 'nina');
  assert.ok(left && left.at_ms <= 8 * H && left.at_ms >= 7 * H + 30 * MIN, `${left?.at_ms / H}`);
  // К назначенному часу выходят, когда пора идти, а не «как получится»: дорога 14 минут.
  const road = segmentsOf(state(ctx, v), 'nina', 0, D).find(x => x.moving); assert.ok(left.at_ms - road.from <= 2 * MIN, `${(left.at_ms - road.from) / MIN} мин после времени выхода`);
  // Нарезка времени на вызовы ничего не меняет: одним куском, по 5 минут и по 7.
  const morning = () => { const x = town(ctx, `cut-${op()}`, {start: '2026-12-03T06:50'}); go(ctx, x, 'flat_nina', [], {publicness: 'private', id: 'cut'}); return structuredClone(state(ctx, x)); }, m0 = morning();
  const outcome = step => { const s = structuredClone(m0); for (let k = 0; k < 105; k += step) advanceLite({state: s, ms: Math.min(step, 105 - k) * MIN, seed: 'cut', wait: true, emit: (type, payload) => reduce(s, {type, payload})}); return [s.departures, s.scene.present, s.life.last_seen?.nina]; };
  const whole = outcome(105); assert.ok(whole[0].some(d => d.npc === 'nina')); assert.deepEqual(outcome(5), whole); assert.deepEqual(outcome(7), whole);
  // Разовый отъезд без известной дороги тоже начинается в свой час.
  const st = structuredClone(state(ctx, w0())), from = absMs(st); st.plans = [{npc: 'nina', place_id: null, from_ms: from + 20 * MIN, until_ms: from + 10 * H}];
  const trip = sceneStep({state: st, seed: 's', toMs: from + H, mode: 'wait'}).effects.actions.filter(a => a.kind === 'leave_scene' && a.npc === 'nina');
  assert.equal(trip.length, 1); assert.ok(trip[0].at_ms - from >= 20 * MIN && trip[0].at_ms - from <= 22 * MIN);
  // Ушёл сам раньше срока — в тот же час не «приходит» снова.
  for (let i = 0; i < 6; i++) {
    const y = town(ctx, `once-${i}`, {start: '2026-12-02T14:00', places: list => list.map(p => (p.id === 'yard' ? {...p, associated_npcs: [{id: 'pavel', role: 'frequents', when: ['14:30-20:00']}]} : p))}); go(ctx, y, 'yard', []); wait(ctx, y, 5.5);
    const life = state(ctx, y).scene_life.recap.filter(x => x.npc === 'pavel').map(x => x.kind); assert.equal(life.filter(k => k === 'arrive').length, 1, life.join()); if (i === 0) assert.ok(life.includes('leave'), life.join());
  }
  // Та же сцена несколько дней: кто бывает здесь каждый день, приходит каждый день — и не уходит, едва придя, «по делам» сюда же.
  const z = town(ctx, 'days', {start: '2026-12-02T14:00'}); go(ctx, z, 'yard', []); for (let i = 0; i < 9; i++) wait(ctx, z, 8);
  const trail = state(ctx, z).scene_life.recap, days = id => new Set(state(ctx, z).departures.filter(d => d.npc === id).map(d => Math.floor(d.at_ms / D))).size;
  for (const id of ['nina', 'lera', 'zoya']) assert.equal(days(id), 3, `${id}: ${trail.filter(x => x.npc === id).map(x => `${x.kind}@${(x.at_ms / H).toFixed(1)}`)}`);
  for (const [i, x] of trail.entries()) if (['arrive', 'return'].includes(x.kind)) { const out = trail.slice(i + 1).find(q => q.npc === x.npc && q.kind === 'leave'); assert.ok(!out || out.at_ms - x.at_ms >= 10 * MIN, `${x.npc}: пришёл и сразу ушёл`); }
  const early = town(ctx, 'early', {start: '2026-12-02T18:20'}); go(ctx, early, 'yard', ['zoya']); const e0 = structuredClone(state(ctx, early));
  assert.ok(segmentsOf(e0, 'zoya', 0, D).some(x => x.moving && x.to === 18.5 * H));
  assert.deepEqual(sceneStep({state: e0, seed: 'e', toMs: absMs(e0) + 20 * MIN, mode: 'wait'}).effects.actions.filter(a => a.npc === 'zoya'), [], 'уже здесь — идти некуда');
  const w = town(ctx, 'stay', {start: '2026-12-02T17:40'}); go(ctx, w, 'flat_nina', [], {publicness: 'private'}); wait(ctx, w, 5);
  assert.ok(state(ctx, w).scene.present.some(p => p.id === 'nina'), 'она дома и дома остаётся');
});

test('36-E09 вложенное помещение: вход без отдельного описания — по place_parent; id однозначны; неописанное место без связи — ясный отказ', () => {
  const ctx = liteSetup(), u = town(ctx, 'room-in', {start: '2026-12-02T18:00'});
  fails('PLACE_NOT_DESCRIBED', () => go(ctx, u, 'kitchen_nina', ['nina'], {publicness: 'private'}));
  fails('UNKNOWN_PLACE', () => go(ctx, u, 'kitchen_nina', ['nina'], {place_parent: 'nowhere'}));
  go(ctx, u, 'kitchen_nina', ['nina'], {publicness: 'private', place_parent: 'flat_nina'});
  const s = state(ctx, u);
  assert.equal(s.places.kitchen_nina.profile.parent, 'flat_nina'); assert.equal(s.scene.place_id, 'kitchen_nina'); assert.equal(s.ambience.place_id, 'kitchen_nina'); assert.ok(!('place_parent' in s.scene));
  assert.equal(go(ctx, u, 'kitchen_nina', ['nina'], {publicness: 'private', place_parent: 'flat_nina'}).scene_changed, true);
  assert.equal(state(ctx, u).places.kitchen_nina.version, 1, 'второй вход места не пересоздаёт');
  fails('INVALID_INPUT', () => go(ctx, u, 'kitchen_nina', [], {place_parent: 'flat_vera'}));
  // Смежность и вложенность не дают ни видимости, ни слышимости: за стеной никого «рядом» нет.
  go(ctx, u, 'flat_vera', [], {publicness: 'private', travel: 5});
  assert.ok(!state(ctx, u).scene.present.some(p => p.id === 'nina'));
  // Одинаковые названия в разных домах — разные места.
  const flat = parent => ({id: `k5_${parent}`, title: 'Квартира 5', kind: 'квартира', noise_base: 0.1, rhythm: [{when: '00:00-24:00', busy: 0}], figures: [], happenings: [], parent});
  const put = parent => ctx.narrator('describe_place', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), place: flat(parent)});
  put('stairs1'); put('stairs2'); assert.throws(() => ctx.narrator('describe_place', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), place: {...flat('stairs1'), id: 'again'}}), e => e.code === 'PLACE_SIMILAR');
});

const submit = (ctx, u, extra) => ctx.narrator('submit_action', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: `m${op()}`, actor_id: 'player', acts: [], duration_seconds: 60, ...extra});
const narrate = (ctx, u, res) => ({operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: res.turn_id, ...liteNarration(ctx, u, res), commit: true});
const kitchen = present => ({id: 'kitchen', title: 'Кухня', publicness: 'private', noise: 0.1, location: 'Кухня Нины', place_id: 'kitchen_nina', place_parent: 'flat_nina', present: [{id: 'player', distance: 'near'}, ...present.map(id => ({id, distance: 'near'}))]});
const TEXT = '— Бывай, Зоя.\nИду к Нине на кухню.\n— Привет, Нина!';
const MOVE = {quote: 'Иду к Нине на кухню.', scene: kitchen(['nina']), travel_minutes: 7, duration_seconds: 30, acts: [act('small_talk', 'nina', 'Привет, Нина!')]};

test('36-E10 E-02: «говорю здесь — ухожу — прихожу туда» — одним ходом: место и время меняются один раз и только после принятой первой части', () => {
  const ctx = liteSetup(), u = town(ctx, 'go', {start: '2026-12-02T18:40'}); go(ctx, u, 'yard', ['zoya'], {id: 'yard'});
  const t0 = absMs(state(ctx, u));
  const res = submit(ctx, u, {player_text: TEXT, acts: [act('small_talk', 'zoya', 'Бывай, Зоя.')], move: MOVE});
  assert.equal(res.move.status, 'planned');
  assert.deepEqual([state(ctx, u).scene.id, absMs(state(ctx, u))], ['yard', t0], 'до сохранения — всё ещё во дворе');
  assert.ok(res.consequences.reactions.every(r => r.npc !== 'nina'), 'Нина ещё ничего не слышала');
  assert.deepEqual(res.speech_segments.join(), 'Бывай, Зоя.');
  const n = narrate(ctx, u, res), out = ctx.narrator('submit_narration', n);
  assert.ok(out.committed); assert.equal(out.move.status, 'arrived');
  const s = state(ctx, u);
  assert.equal(s.scene.id, 'kitchen'); assert.equal(absMs(s) - t0, 60_000 + 7 * MIN);
  const next = out.move.continuation;
  assert.equal(s.pending_turn, next.turn_id);
  assert.ok(next.consequences.reactions.some(r => r.npc === 'nina') && next.consequences.reactions.every(r => r.npc !== 'zoya'));
  const mem = (npc, x) => s.cognition.memories.some(m => m.npc === npc && m.claim.predicate === 'location' && m.claim.subject === 'player' && m.claim.value === x);
  assert.ok(mem('nina', 'Кухня Нины') && !mem('zoya', 'Кухня Нины') && !mem('nina', 'yard'), 'каждая видела только своё');
  // Повтор того же сохранения — тот же ответ, без второй дороги и второго прихода.
  assert.deepEqual(ctx.narrator('submit_narration', n), {...out, replayed: true}); assert.equal(absMs(state(ctx, u)), absMs(s));
  assert.ok(ctx.narrator('submit_narration', narrate(ctx, u, next)).committed);
  assert.equal(absMs(state(ctx, u)) - t0, 60_000 + 7 * MIN + 30_000);
  assert.deepEqual(state(ctx, u).turn_order.slice(-2).map(x => state(ctx, u).turns[x].player_text).join(''), TEXT, 'текст игрока сохранён целиком');
  const v = ctx.owner('verify_integrity', {universe_id: u}); assert.ok(v.ok && v.replay_matches_snapshot);
});

test('36-E11 переход: неверная цитата, занятый адресат и чужая часть отклоняются сразу, без следа; один уход без продолжения — тоже ход', () => {
  const ctx = liteSetup(), u = town(ctx, 'bad', {start: '2026-12-02T18:40'}); go(ctx, u, 'yard', ['zoya'], {id: 'yard'});
  const r = rev(ctx, u), bad = (code, extra) => { fails(code, () => submit(ctx, u, {player_text: TEXT, acts: [act('small_talk', 'zoya', 'Бывай, Зоя.')], move: MOVE, ...extra})); assert.equal(rev(ctx, u), r); };
  bad('QUOTE_NOT_IN_SOURCE', {move: {...MOVE, quote: 'Еду к Нине'}});
  bad('INVALID_INPUT', {player_text: `${TEXT} Иду к Нине на кухню.`});
  bad('QUOTE_NOT_IN_SOURCE', {move: {...MOVE, acts: [act('small_talk', 'nina', 'Бывай, Зоя.')]}});
  bad('NPC_ELSEWHERE', {move: {...MOVE, scene: {...kitchen(['nina', 'gleb'])}}});
  bad('INVALID_INPUT', {move: {...MOVE, scene: {...MOVE.scene, present: [{id: 'nina', distance: 'near'}]}}});
  bad('PLACE_NOT_DESCRIBED', {move: {...MOVE, scene: {...MOVE.scene, place_parent: 'x', place_id: 'x'}}});
  const res = submit(ctx, u, {player_text: '— Пока.\nУхожу к себе.', acts: [act('small_talk', 'zoya', 'Пока.')], move: {quote: 'Ухожу к себе.', scene: {id: 'mine', publicness: 'private', noise: 0.1, location: 'Комната', place_id: 'room', present: [{id: 'player', distance: 'near'}]}, travel_minutes: 5}});
  const out = ctx.narrator('submit_narration', narrate(ctx, u, res));
  assert.equal(out.move.status, 'arrived'); assert.ok(!out.move.continuation); assert.equal(state(ctx, u).pending_turn, null); assert.equal(state(ctx, u).scene.id, 'mine');
});

test('36-E12 переход прерван: удержали — персонаж остался, время дороги не прошло, непроизошедшее возвращено игроку', () => {
  const ctx = liteSetup(), u = town(ctx, 'held', {start: '2026-12-04T19:30'}); go(ctx, u, 'bar', ['timur'], {id: 'bar'});
  let out = null, tries = 0;
  // Ответ на удар решает характер: берём первый из фиксированных ходов, где Тимур действительно держит.
  while (tries++ < 12) {
    const res = submit(ctx, u, {player_text: 'Бью Тимура в плечо.\nУхожу к Нине.\n— Привет, Нина!', acts: [act('strike', 'timur', 'Бью Тимура в плечо')], move: {...MOVE, quote: 'Ухожу к Нине.', travel_minutes: 15}});
    const held = res.consequences.reactions.some(r => r.npc === 'timur' && r.reaction === 'physical_resistance'), t = absMs(state(ctx, u));
    out = ctx.narrator('submit_narration', narrate(ctx, u, res));
    if (!held) { assert.equal(out.move.status, 'arrived'); break; }
    assert.equal(out.move.status, 'interrupted'); assert.match(out.move.not_performed, /Ухожу к Нине[^]*Привет, Нина!/); assert.equal(state(ctx, u).scene.id, 'bar');
    assert.ok(absMs(state(ctx, u)) - t <= 60_000); assert.equal(state(ctx, u).pending_turn, null); return;
  }
  assert.fail(`Тимур ни разу не удержал: ${out?.move?.status}`);
});

test('36-E13 планы: разовое изменение и новая привычка — только из повествования; после срока всё по-прежнему', () => {
  const ctx = liteSetup(), u = town(ctx, 'plan', {start: '2026-12-02T18:00'}); go(ctx, u, 'flat_nina', [], {publicness: 'private'});
  const says = 'Нина говорит, что завтра весь день пробудет у сестры за городом';
  const {turn_id} = play(ctx, u, [], {text: 'Слушаю Нину. Нина теперь работает в порту.', seconds: 5, lines: [`*${says}. По субботам Нина теперь работает на рынке.*`]});
  const work = 'По субботам Нина теперь работает на рынке', rec = extra => ctx.narrator('record_plan', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), npc: 'nina', turn_id, quote: says, ...extra});
  fails('QUOTE_NOT_IN_SOURCE', () => rec({quote: 'Нина теперь работает в порту', habit: {place_id: 'port', role: 'works', when: ['08:00-15:00']}}));
  fails('INVALID_INPUT', () => rec({plan: {lasts_minutes: 60}})); fails('INVALID_INPUT', () => rec({})); fails('UNKNOWN_PLACE', () => rec({plan: {place_id: 'moon', lasts_minutes: 5}}));
  rec({plan: {away: true, in_minutes: 13 * 60, lasts_minutes: 600}});
  const W = whereabouts(state(ctx, u), 0, 3 * D);
  assert.ok(W.at('nina', D + 10 * H).away); assert.ok(W.at('nina', D + 16.75 * H).away && !W.at('nina', D + 17.25 * H).away, 'план кончается в свой час, а не с концом привычного дела'); assert.equal(W.at('nina', 2 * D + 10 * H).place_id, 'school'); assert.equal(W.together('nina', 'vera', D + 9 * H, D + 15 * H).share, 0);
  fails('EVIDENCE_UNRELATED', () => rec({habit: {place_id: 'market', role: 'works', when: ['08:00-15:00'], days: [6]}}));
  rec({quote: work, habit: {place_id: 'market', role: 'works', when: ['08:00-15:00'], days: [6]}});
  assert.equal(whereabouts(state(ctx, u), 3 * D, 4 * D).at('nina', 3 * D + 9 * H).place_id, 'market');
  assert.equal(state(ctx, u).places.market.history.at(-1).cause.quote, work);
});

test('36-E14 неизвестное местонахождение — это «неизвестно»: без расписания NPC живут, как жили, и сцену ничто не запрещает', () => {
  const ctx = liteSetup(), u = world(ctx, 'free'), s = state(ctx, u), W = whereabouts(s, 0, D);
  assert.deepEqual(W.segments('nina').map(x => [x.known, x.place_id]), [[false, null]]);
  assert.equal(W.together('nina', 'gleb').share, 1);
  const view = JSON.stringify(ctx.owner('get_character', {universe_id: u, character_id: 'nina'}).whereabouts); assert.match(view, /"known":false/);
});

test('36-E15 рассказчик не видит карты: ни расписания, ни положения отсутствующих — ни одним инструментом', () => {
  const ctx = liteSetup(), u = town(ctx, 'blind', {start: '2026-12-02T10:00'}); go(ctx, u, 'room', [], {publicness: 'private'}); wait(ctx, u, 30);
  const seen = [ctx.narrator('get_turn_context', {universe_id: u, detail: 'full'}), ctx.narrator('get_turn_context', {universe_id: u}), ctx.narrator('get_game_brief', {universe_id: u}), ctx.narrator('list_places', {universe_id: u}),
    ...NPCS.map(id => ctx.narrator('get_character', {universe_id: u, character_id: id}))];
  for (const v of seen) assert.doesNotMatch(JSON.stringify(v), /associated_npcs|"whereabouts"|"rest"|08:00-15:00|last_seen|"spans"/);
  assert.throws(() => ctx.narrator('get_social_log', {universe_id: u}), e => e.code === 'FORBIDDEN' || /прав/.test(e.message));
});

test('36-E16 через настоящий HTTP MCP: ход с переходом в неописанную комнату, план и внешность; ни в одном ответе нет карты, скрытых вещей и чисел', async () => {
  const ctx = liteSetup(), hidden = set('appearance', {visible: [{id: 'coat', kind: 'clothes', label: 'мокрое пальто', salience: 1}], hidden: [{id: 'key', label: 'чужой ключ в кармане'}]});
  const u = town(ctx, 'http', {start: '2026-12-02T18:40', patch: {player: hidden, nina: hidden}}), server = createHttpServer(ctx.engine), seen = [];
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  try {
    const call = async (name, args) => { const r = (await (await fetch(`http://127.0.0.1:${server.address().port}/mcp`, {method: 'POST', headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + ctx.tokens.narrator},
      body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name, arguments: args}})})).json()).result; seen.push(JSON.stringify(r)); return r.structuredContent; };
    const base = () => ({operation_id: op(), universe_id: u, expected_revision: rev(ctx, u)}), at = (id, distance = 'near') => ({id, distance});
    const wrong = await call('set_scene', {...base(), scene: {id: 'x', title: 'Двор', publicness: 'public', noise: 0.2, location: 'Двор', place_id: 'yard', present: [at('player'), at('gleb')]}}); assert.equal(wrong.error.code, 'NPC_ELSEWHERE');
    await call('set_scene', {...base(), scene: {id: 'yard', title: 'Двор', publicness: 'public', noise: 0.2, location: 'Двор', place_id: 'yard', present: [at('player'), at('zoya')]}});
    const res = await call('submit_action', {...base(), turn_id: 'h1', actor_id: 'player', duration_seconds: 60, player_text: TEXT, acts: [act('small_talk', 'zoya', 'Бывай, Зоя.')], move: MOVE});
    const out = await call('submit_narration', narrate(ctx, u, res)); assert.equal(out.move.status, 'arrived');
    const says = 'Нина говорит, что завтра уедет к сестре', next = out.move.continuation, n = narrate(ctx, u, next); n.narration += `\n\n*${says}. Она снимает пальто.*`;
    assert.ok((await call('submit_narration', n)).committed);
    assert.equal((await call('record_plan', {...base(), npc: 'nina', turn_id: next.turn_id, quote: says, plan: {away: true, in_minutes: 700, lasts_minutes: 600}})).recorded, 'plan');
    assert.deepEqual((await call('record_appearance', {...base(), character_id: 'nina', turn_id: next.turn_id, quote: 'Она снимает пальто', change: {kind: 'remove', feature_id: 'coat'}})).visible, []);
    await call('get_turn_context', {universe_id: u, detail: 'full'}); await call('get_character', {universe_id: u, character_id: 'nina'}); await call('get_character', {universe_id: u, character_id: 'gleb'}); await call('list_places', {universe_id: u});
    for (const s of seen) assert.doesNotMatch(s.replaceAll('\\"', '"'), /чужой ключ|associated_npcs|"(whereabouts|plans|noticed|spans|last_seen|talked|relations|relation_deltas|salience)":|16:00-01:00/);
  } finally { server.close(); server.closeAllConnections(); }
});
