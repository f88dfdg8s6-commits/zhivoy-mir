// v3.5, правки по итогам живой проверки (docs/LITE_V35_LIVE_FINDINGS.md, план — docs/LITE_V35_FIX_PLAN.md, раздел А).
// Тесты написаны до реализации; номер в названии — номер в плане. Защитные тесты (35-64, 35-78) зелёные уже сейчас.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {op, rev} from './helpers.mjs';
import {liteNarration, liteScenario, liteSetup} from './lite-helpers.mjs';
import {reduce} from '../src/reducer.js';
import {absMs} from '../src/lite/rules.js';
import {SHOP, YARD} from './lite-v35-fixtures.mjs';
import {projection} from './fixtures/v35-projection.mjs';

const V35 = 'lite-3.5';
const H = 3_600_000, MIN = 60_000, DAY = 24 * H;

const yardScene = (extra = {}) => ({id: 'yard-evening', title: 'Во дворе', publicness: 'public', noise: 0.3, location: 'Двор дома на Баумана', place_id: 'yard',
  present: [{id: 'player', distance: 'near'}, {id: 'vera', distance: 'near'}, {id: 'gleb', distance: 'far'}], ...extra});
const elsewhere = (extra = {}) => ({id: 'flat', title: 'Квартира', publicness: 'private', noise: 0.1, location: 'Квартира Максима', place_id: 'flat',
  present: [{id: 'player', distance: 'near'}], ...extra});
const shopScene = () => ({id: 'shop', title: 'В магазине', publicness: 'public', noise: 0.2, location: 'Магазин «Продукты» на углу', place_id: 'shop',
  present: [{id: 'player', distance: 'near'}]});

function world35(ctx, {id = 'v35', places = [YARD()], rules = V35} = {}) {
  const sc = liteScenario();
  ctx.owner('import_universe', {operation_id: op(), universe: {...sc.universe, universe_id: id, rules}, characters: sc.characters, canon: sc.canon, ...(places ? {places} : {})});
  return id;
}
const scene = (ctx, u, s, extra = {}) => ctx.narrator('set_scene', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), scene: s, ...extra});
const advance = (ctx, u, hours) => ctx.narrator('advance_time', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), hours});
const describe = (ctx, u, place) => ctx.narrator('describe_place', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), place});
const context = (ctx, u, detail) => ctx.narrator('get_turn_context', {universe_id: u, ...(detail ? {detail} : {})});
const state = (ctx, u) => ctx.engine.store.universe(u).state;
const now = (ctx, u) => absMs(state(ctx, u));
const history = (ctx, u) => { const out = []; let after = 0; for (;;) { const h = ctx.owner('get_history', {universe_id: u, after, limit: 500}); out.push(...h.events); if (h.events.length < 500) return out; after = h.events.at(-1).seq; } };
const background = res => res.consequences.reactions.filter(r => r.role === 'background');
/** Перемотка до ближайших ЧЧ:ММ игрового времени. */
function until(ctx, u, hh, mm) {
  const g = context(ctx, u).game_time.minutes;
  const d = ((hh * 60 + mm - g) % 1440 + 1440) % 1440;
  if (d) advance(ctx, u, d / 60);
}
/** События вне присутствия из журнала: прежние записи периодов и новые записи отрезков отсутствия. */
const offscreenOf = (events, place) => events.filter(e => Array.isArray(e.payload?.happenings) && /^offscreen/.test(e.type))
  .flatMap(e => e.payload.happenings).filter(h => !place || h.place === place);
const liveStarted = events => events.flatMap(e => e.type === 'ambience_minutes' ? e.payload.ambience.started ?? []
  : e.type === 'turn_resolved' ? e.payload.consequences.ambience?.started ?? [] : []);

let turnNo = 0;
/** Сохранённый ход игрока с заданным текстом; повествование — каждая реакция своей строкой. */
function saved(ctx, u, player_text, {seconds = 30, edit} = {}) {
  const turn_id = `f${++turnNo}`;
  const res = ctx.narrator('submit_action', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id, actor_id: 'player', duration_seconds: seconds, player_text, acts: []});
  const n = liteNarration(ctx, u, res);
  if (edit) n.narration = edit(n.narration);
  const out = ctx.narrator('submit_narration', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id, ...n, commit: true});
  return {res, out, turn_id};
}
const change = (ctx, u, turn_id, quote, c, place_id = 'yard') =>
  ctx.narrator('record_place_change', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), place_id, turn_id, quote, change: c});

// ---------------------------------------------------------------- А1. Описание места после входа (находка 6)

test('35-47 describe_place для места текущей сцены сразу включает фон — без повторного входа и без событий задним числом', () => {
  const ctx = liteSetup();
  const u = world35(ctx, {places: []});
  scene(ctx, u, yardScene());
  assert.equal(context(ctx, u).ambience.missing_profile, true);
  describe(ctx, u, YARD());
  const a = context(ctx, u).ambience;
  assert.ok(!a.missing_profile, 'описанное место больше не «не описано»');
  assert.equal(a.place.id, 'yard');
  const st = state(ctx, u);
  assert.equal(st.ambience?.place_id, 'yard', 'фон сцены активирован');
  assert.deepEqual(st.ambience.extras, [], 'в миг описания двор ещё пуст');
  let seen = 0;
  for (let i = 0; i < 6; i++) { advance(ctx, u, 0.5); for (const x of state(ctx, u).ambience.extras) { seen++; assert.ok(x.arrived_ms >= st.places.yard.registered_ms, 'никто не появился раньше описания'); } }
  assert.ok(seen > 0, 'статисты потом появились');
  assert.ok(history(ctx, u).some(e => e.type === 'ambience_minutes'), 'фон идёт по минутам');
});

test('35-48 отклонённое описание оставляет сцену «не описанной»; следующее корректное — включает фон', () => {
  const ctx = liteSetup();
  const u = world35(ctx, {places: []});
  scene(ctx, u, yardScene());
  assert.throws(() => describe(ctx, u, {...YARD(), rhythm: [{when: '00:00-24:00', busy: 2}]}), e => e.code === 'INVALID_INPUT');
  assert.equal(context(ctx, u).ambience.missing_profile, true);
  assert.equal(state(ctx, u).places?.yard, undefined);
  describe(ctx, u, YARD());
  assert.ok(!context(ctx, u).ambience.missing_profile);
  assert.equal(state(ctx, u).ambience?.place_id, 'yard');
});

// ---------------------------------------------------------------- А2. Статисты с идентификатором (находка 9)

test('35-51 ambience.extras: идентификатор и метка каждого статиста из now; стабильны без хода; ушедший исчезает', () => {
  const ctx = liteSetup();
  const u = world35(ctx);
  scene(ctx, u, yardScene());
  advance(ctx, u, 0.5); // 20:10 — у гаражей курят, через двор ходят
  const a1 = context(ctx, u).ambience, a2 = context(ctx, u).ambience;
  assert.ok(Array.isArray(a1.extras) && a1.extras.length > 0, 'статисты с идентификаторами');
  assert.equal(a1.extras.length, a1.now.length);
  assert.deepEqual(a1.extras, a2.extras, 'без хода идентификаторы не меняются');
  const ids = new Set(state(ctx, u).ambience.extras.map(x => x.id));
  for (const e of a1.extras) { assert.equal(typeof e.label, 'string'); assert.ok(ids.has(e.id), `${e.id} — настоящий статист сцены`); }
  advance(ctx, u, 6); // 02:10 — двор пуст
  const later = context(ctx, u).ambience.extras ?? [];
  for (const e of a1.extras) assert.ok(!later.some(x => x.id === e.id), `${e.id} ушёл и больше не предлагается`);
});

test('35-52 бюджет: extras не больше NOW_MAX и не раздувают компактный контекст', () => {
  const ctx = liteSetup();
  const big = {...YARD(), figures: YARD().figures.map(f => ({...f, weight: 20, max: 20, stay_min: 30, stay_max: 60, when: ['00:00-24:00']}))};
  const u = world35(ctx, {places: [big]});
  scene(ctx, u, yardScene());
  advance(ctx, u, 1);
  const a = context(ctx, u).ambience;
  assert.ok(a.extras.length > 0 && a.extras.length <= 6 && a.extras.length === a.now.length);
  for (const e of a.extras) assert.ok(JSON.stringify(e).length <= 120, `запись статиста ${JSON.stringify(e).length} символов`);
});

// ---------------------------------------------------------------- А3. Подавление события места (находка 13)

const dogYard = () => ({...YARD(), happenings: [{...YARD().happenings[0], per_hour: 2}]});
const dogStarts = (events, fromSeq) => liveStarted(events.filter(e => e.seq > fromSeq)).filter(h => h.type === 'dog');

test('35-53 happening_suppressed по сохранённому ходу: событие репертуара больше не выпадает', () => {
  const ctx = liteSetup();
  const u = world35(ctx, {places: [dogYard()]});
  scene(ctx, u, yardScene());
  advance(ctx, u, 3);
  assert.ok(dogStarts(history(ctx, u), 0).length > 0, 'до изменения собака лает');
  const {turn_id} = saved(ctx, u, 'Соседи наконец увезли собаку из соседнего подъезда в деревню.');
  change(ctx, u, turn_id, 'увезли собаку из соседнего подъезда', {kind: 'happening_suppressed', happening: 'dog', label: 'собаку увезли в деревню'});
  const mark = history(ctx, u).at(-1).seq;
  advance(ctx, u, 72);
  assert.equal(dogStarts(history(ctx, u), mark).length, 0, 'после изменения — ни одного лая');
});

test('35-54 happening_restored возвращает событие; каждая редакция места сохраняется в истории', () => {
  const ctx = liteSetup();
  const u = world35(ctx, {places: [dogYard()]});
  scene(ctx, u, yardScene());
  const a = saved(ctx, u, 'Соседи наконец увезли собаку из соседнего подъезда в деревню.');
  change(ctx, u, a.turn_id, 'увезли собаку из соседнего подъезда', {kind: 'happening_suppressed', happening: 'dog', label: 'собаку увезли в деревню'});
  advance(ctx, u, 12);
  const b = saved(ctx, u, 'Собаку привезли обратно, она снова бегает у подъезда.');
  change(ctx, u, b.turn_id, 'Собаку привезли обратно', {kind: 'happening_restored', happening: 'dog', label: 'собаку привезли обратно'});
  const mark = history(ctx, u).at(-1).seq;
  advance(ctx, u, 24);
  assert.ok(dogStarts(history(ctx, u), mark).length > 0, 'собака снова лает');
  const P = state(ctx, u).places.yard;
  assert.equal(P.version, 3);
  assert.equal(P.history.length, 3);
  assert.deepEqual(P.history.map(h => h.version), [1, 2, 3]);
});

test('35-55 подавление: неизвестный вид — INVALID_INPUT; без цитаты — отказ; вернуть неподавленное — INVALID_INPUT', () => {
  const ctx = liteSetup();
  const u = world35(ctx, {places: [dogYard()]});
  scene(ctx, u, yardScene());
  const {turn_id} = saved(ctx, u, 'Соседи наконец увезли собаку из соседнего подъезда в деревню.');
  assert.throws(() => change(ctx, u, turn_id, 'увезли собаку из соседнего подъезда', {kind: 'happening_restored', happening: 'dog', label: 'вернули'}),
    e => e.code === 'INVALID_INPUT', 'нельзя вернуть то, что не подавлено');
  assert.throws(() => change(ctx, u, turn_id, 'увезли собаку из соседнего подъезда', {kind: 'happening_suppressed', happening: 'cat', label: 'кошки нет'}),
    e => e.code === 'INVALID_INPUT' && /cat/.test(e.message));
  assert.throws(() => change(ctx, u, turn_id, 'собаку пристрелили', {kind: 'happening_suppressed', happening: 'dog', label: 'собаки нет'}),
    e => e.code === 'QUOTE_NOT_IN_SOURCE');
  const r = change(ctx, u, turn_id, 'увезли собаку из соседнего подъезда', {kind: 'happening_suppressed', happening: 'dog', label: 'собаку увезли в деревню'});
  assert.equal(r.place_id, 'yard');
  assert.equal(state(ctx, u).places.yard.version, 2);
});

test('35-56 подавленное критическое не выпадает вне присутствия; другие места и их события — как без подавления', () => {
  const fight = {...YARD().happenings[3], when: ['00:00-24:00'], per_hour: 5, cooldown_h: 0};
  const places = [{...YARD(), happenings: [fight]}, {...YARD(), id: 'yard2', title: 'Двор дома на Гороховской', happenings: [fight]}];
  const run = suppress => {
    const ctx = liteSetup();
    const u = world35(ctx, {places});
    scene(ctx, u, yardScene());
    const {turn_id} = saved(ctx, u, 'У гаражей поставили фонарь и камеру, пьяные компании больше не собираются.');
    if (suppress) change(ctx, u, turn_id, 'пьяные компании больше не собираются', {kind: 'happening_suppressed', happening: 'fight', label: 'у гаражей фонарь и камера'});
    scene(ctx, u, elsewhere());
    advance(ctx, u, 72);
    const ev = history(ctx, u);
    return {yard: offscreenOf(ev, 'yard'), yard2: offscreenOf(ev, 'yard2').map(h => [h.type, h.started_ms, h.ends_ms])};
  };
  const a = run(true), b = run(false);
  assert.ok(b.yard.length > 0, 'без подавления драки у гаражей бывают');
  assert.equal(a.yard.length, 0, 'подавленное не выпадает');
  assert.ok(a.yard2.length > 0);
  assert.deepEqual(a.yard2, b.yard2, 'соседнее место не зависит от подавления');
});

// ---------------------------------------------------------------- А4. Метаданные слуха (находка 15)

function awayWithFight() {
  const ctx = liteSetup();
  const u = world35(ctx, {places: [{...YARD(), happenings: [{...YARD().happenings[3], when: ['00:00-24:00'], per_hour: 5, cooldown_h: 0}]}]});
  scene(ctx, u, yardScene());
  scene(ctx, u, elsewhere());
  advance(ctx, u, 48);
  return {ctx, u};
}

test('35-57 память о событии вне присутствия: «где и когда узнал» — место события (очевидец) или неизвестно (слух), не сцена игрока', () => {
  const {ctx, u} = awayWithFight();
  const mems = state(ctx, u).cognition.memories.filter(m => m.happening);
  assert.ok(mems.some(m => m.kind === 'observation') && mems.some(m => m.kind === 'statement'), 'есть и очевидцы, и слух');
  for (const m of mems) {
    assert.notEqual(m.at?.scene_id, 'flat', `${m.id}: сцена игрока не место, где NPC узнал(а)`);
    assert.notEqual(m.at?.place, 'Квартира Максима', `${m.id}: не квартира игрока`);
    if (m.kind === 'observation') assert.equal(m.at?.place, YARD().title, `${m.id}: очевидец был во дворе`);
  }
});

test('35-58 в контексте рассказчика нет места сцены игрока как места, где NPC узнал о событии', () => {
  const {ctx, u} = awayWithFight();
  scene(ctx, u, yardScene({id: 'back'}));
  const full = JSON.stringify(context(ctx, u, 'full'));
  assert.ok(full.includes('vera'), 'Вера в сцене');
  assert.ok(!full.includes('Квартира Максима'), 'место игрока не приписано знанию NPC');
});

// ---------------------------------------------------------------- А5. Частичное присутствие (находка 10)

const raid = (extra = {}) => ({type: 'raid', label: 'ночью мародёры пытались вскрыть ворота', tier: 'critical', when: ['00:00-05:00'], per_hour: 0.2,
  lasts_min: 5, lasts_max: 10, cooldown_h: 0, loud: true, reach: 'part', offscreen: true, cause: 'двор заметен с улицы',
  effects: [{kind: 'rumor'}], ...extra});
const placeWith = (...happenings) => ({...YARD(), happenings});
/** Ежедневный короткий заход во двор: в ЧЧ:ММ на minutes минут, остальное время — дома. */
function dailyVisits(ctx, u, days, hh, mm, minutes, step) {
  scene(ctx, u, elsewhere());
  for (let d = 0; d < days; d++) {
    if (step) { const g = context(ctx, u).game_time.minutes; let left = ((hh * 60 + mm - g) % 1440 + 1440) % 1440; while (left > 0) { const s = Math.min(step * 60, left); advance(ctx, u, s / 60); left -= s; } }
    else until(ctx, u, hh, mm);
    scene(ctx, u, yardScene({id: `y${d}`}));
    advance(ctx, u, minutes / 60);
    scene(ctx, u, elsewhere({id: `f${d}`}));
  }
}
const within3sigma = (count, n, p, what) => {
  const mean = n * p, sd = Math.sqrt(n * p * (1 - p));
  assert.ok(Math.abs(count - mean) <= 3 * sd, `${what}: ${count} из ${n}, ожидалось ${mean.toFixed(1)} ± ${(3 * sd).toFixed(1)}`);
};

test('35-59 приход в 07:01 не отменяет ночь: ночные события возможны с частотой по минутам отсутствия', () => {
  const ctx = liteSetup();
  const u = world35(ctx, {places: [placeWith(raid())]});
  scene(ctx, u, yardScene());
  const K = 40;
  dailyVisits(ctx, u, K, 7, 1, 30);
  const nights = new Set(offscreenOf(history(ctx, u), 'yard').filter(h => h.type === 'raid').map(h => Math.floor(h.started_ms / DAY)));
  within3sigma(nights.size, K, 1 - Math.exp(-0.2 * 5), 'ночей с набегом');
});

test('35-60 короткий утренний заход 08:10–08:12 не делает дневные события невозможными', () => {
  const ctx = liteSetup();
  const day = raid({type: 'fever', label: 'деду с лавочки стало плохо', when: ['08:00-16:00'], per_hour: 0.1, loud: false});
  const u = world35(ctx, {places: [placeWith(day)]});
  scene(ctx, u, yardScene());
  const K = 40;
  dailyVisits(ctx, u, K, 8, 10, 2);
  const days = new Set(offscreenOf(history(ctx, u), 'yard').filter(h => h.type === 'fever').map(h => Math.floor(h.started_ms / DAY)));
  within3sigma(days.size, K - 1, 1 - Math.exp(-0.1 * 478 / 60), 'дней с событием');
});

test('35-61 розыгрыш отсутствия не зависит от нарезки времени', () => {
  const run = step => {
    const ctx = liteSetup();
    const u = world35(ctx, {places: [placeWith(raid({per_hour: 1}))]});
    scene(ctx, u, yardScene());
    dailyVisits(ctx, u, 6, 7, 1, 30, step);
    return offscreenOf(history(ctx, u), 'yard').map(h => [h.type, h.started_ms, h.ends_ms]).sort((a, b) => a[1] - b[1]);
  };
  const whole = run(0), hourly = run(1);
  assert.ok(whole.length >= 3, `за 6 ночей набеги были (${whole.length})`);
  assert.deepEqual(hourly, whole);
});

test('35-62 событие вне присутствия не выпадает в минуты присутствия; с живым фоном одно окно паузы', () => {
  const ctx = liteSetup();
  const u = world35(ctx, {places: [placeWith(raid({when: ['00:00-24:00'], per_hour: 3, cooldown_h: 2}))]});
  const inside = [];
  for (let i = 0; i < 24; i++) {
    const a = now(ctx, u); scene(ctx, u, yardScene({id: `y${i}`})); advance(ctx, u, 1); inside.push([a, now(ctx, u)]);
    scene(ctx, u, elsewhere({id: `f${i}`})); advance(ctx, u, 1);
  }
  const ev = history(ctx, u);
  const off = offscreenOf(ev, 'yard').filter(h => h.type === 'raid');
  assert.ok(off.length > 0, 'в часы отсутствия события есть');
  for (const h of off) assert.ok(!inside.some(([a, b]) => h.started_ms >= a && h.started_ms < b), `событие в ${h.started_ms} — в минуты присутствия`);
  const all = [...off, ...liveStarted(ev).filter(h => h.type === 'raid')].map(h => h.started_ms).sort((a, b) => a - b);
  for (let i = 1; i < all.length; i++) assert.ok(all[i] - all[i - 1] >= 2 * H, 'пауза 2 ч между любыми двумя набегами');
});

test('35-63 событие, разыгранное при входе, — раньше входа; его след показывается в первом ходе на месте', () => {
  const ctx = liteSetup();
  const gate = raid({per_hour: 30, cooldown_h: 1000, effects: [{kind: 'condition', label: 'доски в воротах выбиты', lasts_h: 96}, {kind: 'rumor'}]});
  const u = world35(ctx, {places: [placeWith(gate)]});
  scene(ctx, u, yardScene());
  scene(ctx, u, elsewhere());
  until(ctx, u, 7, 1);
  const entry = now(ctx, u);
  scene(ctx, u, yardScene({id: 'morning'}));
  const st = context(ctx, u).ambience.state ?? [];
  assert.ok(st.some(s => s.label === 'доски в воротах выбиты' && s.must_show), 'след ночного набега виден сразу');
  const h = offscreenOf(history(ctx, u), 'yard').find(x => x.type === 'raid');
  assert.ok(h && h.started_ms < entry && h.started_ms >= entry - 7 * H - MIN, 'набег был этой ночью, до прихода');
  const res = ctx.narrator('submit_action', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 'gate', actor_id: 'player', duration_seconds: 60, player_text: 'Смотрю на ворота.', acts: []});
  assert.equal(background(res).filter(r => r.id.includes(':s')).length, 1);
});

test('35-64 защитный: журнал lite-3.5 до правок сворачивается в то же состояние', () => {
  const f = JSON.parse(readFileSync(new URL('./fixtures/v35-journal-before-fixes.json', import.meta.url), 'utf8'));
  let s = null;
  for (const e of f.events) s = reduce(s, e);
  assert.equal(createHash('sha256').update(JSON.stringify(projection(s))).digest('hex'), f.projection_sha256);
});

// ---------------------------------------------------------------- А7. Заголовок с диапазоном и воспоминания (находка 12)

/** Ход в текущей сцене; stamp(ctx) возвращает курсивную строку вместо стандартной; extra — дополнительные строки. */
const pending = new Map();
function stamped(ctx, u, turn_id, {stamp, extra = [], seconds = 60} = {}) {
  const key = `${ctx.path}/${u}/${turn_id}`;
  // Повторная подача повествования к тому же ходу (после отказа) — без нового действия.
  const res = pending.get(key) ?? ctx.narrator('submit_action', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id, actor_id: 'player', duration_seconds: seconds,
    player_text: 'Стою и смотрю по сторонам.', acts: []});
  pending.set(key, res);
  const c = context(ctx, u);
  const n = liteNarration(ctx, u, res, {extra});
  if (stamp) n.narration = n.narration.replace(c.presentation.stamp, stamp(c.presentation));
  return ctx.narrator('submit_narration', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id, ...n, commit: true});
}
const quietYard = () => ({...YARD(), happenings: []});
const rangeStamp = (from, to) => p => `*${p.date} года. ${from}–${to}. ${p.location}.*`;
const violation = (out, inv) => (out.violations ?? []).some(v => v.invariant === inv);

/** Ход в 09:08, затем перемотка до 16:27 того же дня. Возвращает время окончания первого хода. */
function longDay(ctx, u) {
  scene(ctx, u, {...yardScene(), present: [{id: 'player', distance: 'near'}]});
  until(ctx, u, 9, 7);
  assert.equal(stamped(ctx, u, 'morning').committed, true);
  const ended = context(ctx, u).presentation.time; // 09:08
  until(ctx, u, 16, 27);
  return ended;
}

test('35-75 заголовок с диапазоном «окончание прошлого хода – сейчас» после долгой перемотки принимается', () => {
  const ctx = liteSetup();
  const u = world35(ctx, {places: [quietYard()]});
  const from = longDay(ctx, u);
  const out = stamped(ctx, u, 'evening', {stamp: rangeStamp(from, '16:27')});
  assert.equal(out.committed, true, JSON.stringify(out.violations));
});

test('35-76 начало диапазона не совпадает с прошлым ходом — stamp_time', () => {
  const ctx = liteSetup();
  const u = world35(ctx, {places: [quietYard()]});
  longDay(ctx, u);
  const out = stamped(ctx, u, 'evening', {stamp: rangeStamp('07:08', '16:27')});
  assert.equal(out.committed, false);
  assert.ok(violation(out, 'stamp_time'));
});

test('35-77 конец диапазона расходится с текущим временем больше чем на 90 минут — stamp_time', () => {
  const ctx = liteSetup();
  const u = world35(ctx, {places: [quietYard()]});
  const from = longDay(ctx, u);
  const out = stamped(ctx, u, 'evening', {stamp: rangeStamp(from, '13:00')});
  assert.equal(out.committed, false);
  assert.ok(violation(out, 'stamp_time'));
});

test('35-78 защитный: в lite-3.4 заголовок с диапазоном проверяется как раньше', () => {
  const ctx = liteSetup();
  const u = world35(ctx, {id: 'v34', rules: 'lite-3.4', places: null});
  const {place_id, ...s} = {...yardScene(), present: [{id: 'player', distance: 'near'}]};
  scene(ctx, u, s);
  until(ctx, u, 9, 7);
  assert.equal(stamped(ctx, u, 'morning').committed, true);
  const from = context(ctx, u).presentation.time;
  until(ctx, u, 16, 27);
  const out = stamped(ctx, u, 'evening', {stamp: rangeStamp(from, '16:27')});
  assert.equal(out.committed, false);
  assert.ok(violation(out, 'stamp_time'));
});

/** Ход в 19:40 во дворе, ночь дома (во дворе дерутся), ход дома в 08:41, час спустя — третий ход. */
function threeTurns(ctx) {
  const u = world35(ctx, {places: [{...YARD(), happenings: [{...YARD().happenings[3], when: ['00:00-24:00'], per_hour: 5, cooldown_h: 0}]}]});
  scene(ctx, u, {...yardScene(), present: [{id: 'player', distance: 'near'}]});
  assert.equal(stamped(ctx, u, 'first').committed, true);
  scene(ctx, u, elsewhere());
  advance(ctx, u, 13);
  assert.equal(stamped(ctx, u, 'second').committed, true);
  advance(ctx, u, 1);
  return u;
}

test('35-79 воспоминание о времени до прошлого хода без подтверждения в журнале — retro_unbacked', () => {
  const ctx = liteSetup();
  const u = threeTurns(ctx);
  const out = stamped(ctx, u, 'third', {extra: ['*Ты вспоминаешь, как в 18:30 у гаражей кто-то дрался.*']});
  assert.equal(out.committed, false);
  assert.ok(violation(out, 'retro_unbacked'), JSON.stringify(out.violations));
  assert.equal(stamped(ctx, u, 'third').committed, true, 'тот же ход без выдуманного воспоминания сохраняется');
});

test('35-80 воспоминание о сохранённом ходе и о событии фона из журнала принимается', () => {
  const ctx = liteSetup();
  const u = threeTurns(ctx);
  const fight = offscreenOf(history(ctx, u), 'yard')[0];
  assert.ok(fight, 'ночью у гаражей дрались');
  const m = Math.floor((((fight.started_ms % DAY) + DAY) % DAY) / MIN), hm = `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  const out = stamped(ctx, u, 'third', {extra: ['*Ты вспоминаешь, как вчера в 19:40 стоял у подъезда.*', `*Около ${hm} со двора доносились крики.*`]});
  assert.equal(out.committed, true, JSON.stringify(out.violations));
});

test('35-81 отметка времени внутри текущего отрезка (после прошлого хода) принимается', () => {
  const ctx = liteSetup();
  const u = threeTurns(ctx);
  const out = stamped(ctx, u, 'third', {extra: ['*В 09:10 ты поставил чайник и сел у окна.*']});
  assert.equal(out.committed, true, JSON.stringify(out.violations));
});

// ---------------------------------------------------------------- А8. usual_busy (вопрос 1)

test('35-82 ambience.usual_busy вместо busy: обычная загруженность по часам места, даже когда вокруг никого', () => {
  const ctx = liteSetup();
  const u = world35(ctx, {places: [{...YARD(), figures: [], happenings: []}]});
  scene(ctx, u, yardScene());
  const a = context(ctx, u).ambience;
  assert.equal(a.busy, undefined, 'поле busy убрано');
  assert.equal(typeof a.usual_busy, 'string');
  assert.deepEqual(a.now, []);
});

// ---------------------------------------------------------------- А9. travel_minutes (вопрос 8)

test('35-83 set_scene с travel_minutes: время идёт в пути, прежнее место оставлено в начале пути, новое занято с прибытия', () => {
  const ctx = liteSetup();
  const u = world35(ctx, {places: [YARD(), SHOP()]});
  scene(ctx, u, yardScene());
  const t0 = now(ctx, u), g0 = context(ctx, u).game_time.minutes;
  scene(ctx, u, shopScene(), {travel_minutes: 25});
  const st = state(ctx, u);
  assert.equal(now(ctx, u) - t0, 25 * MIN);
  assert.equal(context(ctx, u).game_time.minutes, g0 + 25);
  assert.ok(st.places.yard.last_present_ms <= t0, 'двор оставлен в начале пути');
  assert.equal(st.ambience.place_id, 'shop');
  // Люди магазина восстанавливаются на момент прибытия (не ухода): так же, как при входе без дороги через 25 минут.
  for (const x of st.ambience.extras) assert.ok(x.leaves_ms > t0 + 25 * MIN, 'ушедшие за время пути не застаются');
  const ref = liteSetup();
  const r = world35(ref, {places: [YARD(), SHOP()]});
  scene(ref, r, yardScene());
  advance(ref, r, 25 / 60);
  scene(ref, r, shopScene());
  assert.deepEqual(st.ambience.extras, state(ref, r).ambience.extras, 'в магазине те же люди, что при входе в момент прибытия');
  assert.equal(st.ambience.cursor, Math.floor((t0 + 25 * MIN) / MIN), 'фон магазина идёт с прибытия');
});

test('35-84 travel_minutes в lite-3.4 — INVALID_STATE без изменений', () => {
  const ctx = liteSetup();
  const u = world35(ctx, {id: 'v34t', rules: 'lite-3.4', places: null});
  const {place_id, ...s} = yardScene();
  scene(ctx, u, s);
  const r = rev(ctx, u), g = context(ctx, u).game_time.minutes;
  assert.throws(() => scene(ctx, u, {...s, id: 'other'}, {travel_minutes: 20}), e => e.code === 'INVALID_STATE');
  assert.equal(rev(ctx, u), r);
  assert.equal(context(ctx, u).game_time.minutes, g);
});

test('35-85 повтор той же операции set_scene с travel_minutes — replayed, время не сдвигается второй раз', () => {
  const ctx = liteSetup();
  const u = world35(ctx, {places: [YARD(), SHOP()]});
  scene(ctx, u, yardScene());
  const t0 = now(ctx, u);
  const input = {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), scene: shopScene(), travel_minutes: 25};
  ctx.narrator('set_scene', input);
  const again = ctx.narrator('set_scene', input);
  assert.equal(again.replayed, true);
  assert.equal(now(ctx, u) - t0, 25 * MIN);
});

test('35-86 схема MCP: у set_scene необязательное целое travel_minutes 1..1440', () => {
  const tools = JSON.parse(readFileSync(new URL('../deploy/mcp-schemas/narrator.tools.json', import.meta.url), 'utf8'));
  const t = (Array.isArray(tools) ? tools : tools.tools).find(x => x.name === 'set_scene');
  const p = t.inputSchema.properties.travel_minutes;
  assert.ok(p, 'поле есть');
  assert.equal(p.type, 'integer');
  assert.equal(p.minimum, 1);
  assert.equal(p.maximum, 1440);
  assert.ok(!t.inputSchema.required.includes('travel_minutes'));
});

// ---------------------------------------------------------------- А10. Одинаковые следы (найдено при записи эталона)

test('35-87 несколько одинаковых следов за время отсутствия сливаются в один пункт; обычное повествование сохраняется', () => {
  const ctx = liteSetup();
  const u = world35(ctx, {places: [{...YARD(), happenings: [{...YARD().happenings[3], when: ['00:00-24:00'], per_hour: 3, cooldown_h: 4}]}]});
  scene(ctx, u, yardScene());
  scene(ctx, u, elsewhere());
  advance(ctx, u, 40);
  const fights = offscreenOf(history(ctx, u), 'yard');
  assert.ok(fights.length >= 2, `драк было несколько (${fights.length})`);
  scene(ctx, u, yardScene({id: 'back'}));
  const {res, out} = saved(ctx, u, 'Выхожу во двор и смотрю на дверь подъезда.', {seconds: 60});
  const traces = background(res).filter(r => r.id.includes(':s'));
  assert.equal(new Set(traces.map(r => r.label)).size, traces.length, 'одинаковые следы слиты');
  assert.equal(out.committed, true, JSON.stringify(out.violations));
});

test('35-89 одно событие вне присутствия на место за период: розыгрыш при входе и после ухода в том же периоде — вместе не больше одного', () => {
  const ctx = liteSetup();
  const u = world35(ctx, {places: [placeWith(raid({when: ['00:00-24:00'], per_hour: 30, cooldown_h: 0}))]});
  scene(ctx, u, yardScene());
  scene(ctx, u, elsewhere());
  let entries = 0;
  for (let d = 0; d < 6; d++) {
    until(ctx, u, 4, 0);
    scene(ctx, u, yardScene({id: `y${d}`})); // минуты 00:00–04:00 разыгрываются при входе
    advance(ctx, u, 0.5);
    scene(ctx, u, elsewhere({id: `f${d}`})); // 04:30–08:00 — при закрытии периода
    entries++;
  }
  advance(ctx, u, 8);
  const off = offscreenOf(history(ctx, u), 'yard');
  const byPeriod = new Map();
  for (const h of off) byPeriod.set(h.period, (byPeriod.get(h.period) ?? 0) + 1);
  assert.ok(off.some(h => Math.floor(((h.started_ms % DAY) + DAY) % DAY / MIN) < 240), 'при входе в 04:00 ночной набег разыгран');
  for (const [k, n] of byPeriod) assert.equal(n, 1, `период ${k}: ${n} события`);
  assert.ok(entries === 6 && byPeriod.size >= 6);
});

test('35-92 место, где герой встречает закрытие периода, вне присутствия не рассматривается; покинутое в периоде — рассматривается', () => {
  const ctx = liteSetup();
  const u = world35(ctx, {places: [placeWith(raid({when: ['00:00-24:00'], per_hour: 1, cooldown_h: 0})), SHOP()]});
  scene(ctx, u, yardScene());
  until(ctx, u, 23, 0);
  advance(ctx, u, 2); // во дворе через полночь: период 16–24 закрывается при герое
  const ev = history(ctx, u).filter(e => e.type === 'offscreen_period');
  const k = Math.floor(now(ctx, u) / (8 * H)) - 1; // период 16–24, закрытый при герое во дворе
  assert.ok(!ev.some(e => e.payload.period === k && e.payload.places.includes('yard')), 'двор с героем не рассматривается вне присутствия');
  assert.ok(!offscreenOf(ev, 'yard').some(h => h.period === k));
  scene(ctx, u, shopScene());
  advance(ctx, u, 8);
  const next = history(ctx, u).filter(e => e.type === 'offscreen_period' && e.payload.period === k + 1 && !e.payload.entry)[0];
  assert.ok(next.payload.places.includes('yard') && next.payload.partial.some(p => p.place === 'yard'), 'покинутый двор — с минут после ухода');
});
