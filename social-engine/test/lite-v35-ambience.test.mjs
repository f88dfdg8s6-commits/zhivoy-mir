// v3.5, этап 1: живое окружение и фоновая жизнь (правила lite-3.5).
// Тесты написаны до реализации по документу docs/LITE_V35_DESIGN.md; номер в названии — пункт раздела 10.
//
// Принципы этапа (раздел 0): фон даёт NPC только знания и восприятие и не пишет чувства, отношения, намерения,
// решения; статья 28 — фон не выбирает игрока; v3.4 не меняется, старые вселенные не мигрируют; никаких событий
// задним числом; репертуар места создаётся один раз и меняется только событием с причиной.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {op, rev} from './helpers.mjs';
import {liteNarration, liteScenario, liteSetup} from './lite-helpers.mjs';
import {SocialEngine} from '../src/engine.js';
import {reduce} from '../src/reducer.js';
import {absMs} from '../src/lite/rules.js';
import {SHOP, YARD} from './lite-v35-fixtures.mjs';

const V35 = 'lite-3.5';
const H = 3_600_000, MIN = 60_000;

// Сцены: место — двор; игрок и несколько NPC; шум задаёт рассказчик.
const yardScene = (extra = {}) => ({id: 'yard-evening', title: 'Во дворе', publicness: 'public', noise: 0.3, location: 'Двор дома на Баумана', place_id: 'yard',
  present: [{id: 'player', distance: 'near'}, {id: 'vera', distance: 'near'}, {id: 'gleb', distance: 'far'}], ...extra});
const elsewhere = () => ({id: 'flat', title: 'Квартира', publicness: 'private', noise: 0.1, location: 'Квартира Максима', place_id: 'flat',
  present: [{id: 'player', distance: 'near'}]});

/** Вселенная v3.5 из сценария приёмки с местами. */
function world35(ctx, {id = 'v35', places = [YARD()], rules = V35} = {}) {
  const sc = liteScenario();
  ctx.owner('import_universe', {operation_id: op(), universe: {...sc.universe, universe_id: id, rules}, characters: sc.characters, canon: sc.canon, ...(places ? {places} : {})});
  return id;
}
const scene = (ctx, u, s, extra = {}) => ctx.narrator('set_scene', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), scene: s, ...extra});
const advance = (ctx, u, hours) => ctx.narrator('advance_time', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), hours});
const context = (ctx, u, detail) => ctx.narrator('get_turn_context', {universe_id: u, ...(detail ? {detail} : {})});
const history = (ctx, u) => { const out = []; let after = 0; for (;;) { const h = ctx.owner('get_history', {universe_id: u, after, limit: 500}); out.push(...h.events); if (h.events.length < 500) return out; after = h.events.at(-1).seq; } };
const state = (ctx, u) => ctx.engine.store.universe(u).state;
let turnNo = 0;
/** Ход игрока: молчаливое ожидание длительностью seconds; повествование изображает каждую запечатанную реакцию. */
function wait(ctx, u, seconds, {narrate = true, skip = new Set()} = {}) {
  const turn_id = `t${++turnNo}`;
  const res = ctx.narrator('submit_action', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id, actor_id: 'player',
    duration_seconds: seconds, player_text: 'Стою и смотрю по сторонам.', acts: []});
  if (!narrate) return {res, turn_id};
  const n = liteNarration(ctx, u, res);
  for (const id of skip) { n.narration = n.narration.replace(n.reaction_spans[id], ''); delete n.reaction_spans[id]; }
  const out = ctx.narrator('submit_narration', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id, ...n, commit: true});
  return {res, out, turn_id};
}
const background = res => res.consequences.reactions.filter(r => r.role === 'background');
/** Записи фона из журнала: результаты минут сцены (в ходе и в ожидании) и периодов вне присутствия. */
function ambienceRecords(events) {
  const minutes = [], offscreen = [];
  for (const e of events) {
    if (e.type === 'turn_resolved' && e.payload.consequences.ambience) minutes.push(e.payload.consequences.ambience);
    if (e.type === 'ambience_minutes') minutes.push(e.payload.ambience);
    if (e.type === 'offscreen_period') offscreen.push(e.payload);
  }
  return {minutes, offscreen};
}
const hm = ms => { const m = Math.floor((((ms % (24 * H)) + 24 * H) % (24 * H)) / MIN); return m; };
const inWindow = (ms, w) => { const [a, b] = w.split('-').map(x => { const [h, m] = x.split(':').map(Number); return h * 60 + m; }); const t = hm(ms); return a <= b ? t >= a && t < b : t >= a || t < b; };
const FEELINGS = s => JSON.stringify({relations: s.relations, history: s.history, decisions: s.decisions, intentions: s.intentions, goals: s.goals, characters: s.characters, knowledge: s.knowledge});

// ---------------------------------------------------------------- Реестр мест и неизменность

test('35-1 стартовое место из import_universe.places и create_universe.places сохраняется и используется в первой сцене', () => {
  const ctx = liteSetup();
  const u = world35(ctx);
  assert.deepEqual(ctx.narrator('list_places', {universe_id: u}).places.map(p => p.id), ['yard']);
  scene(ctx, u, yardScene());
  const a = context(ctx, u).ambience;
  assert.equal(a.place.id, 'yard');
  assert.ok(!a.missing_profile);
  // Рассказчик создаёт игру из чата со стартовым местом.
  const c = ctx.narrator('create_universe', {operation_id: op(), universe_id: 'chat35', title: 'Чат v3.5', mode: 'standard', profile: 'lite', rules: V35,
    calendar: {start: '1989-10-12T18:30'}, places: [SHOP()]});
  assert.equal(c.rules, V35);
  assert.deepEqual(ctx.narrator('list_places', {universe_id: 'chat35'}).places.map(p => p.id), ['shop']);
});

test('35-2 describe_place: PLACE_EXISTS без перезаписи; повтор — replayed; другой ввод с тем же operation_id — IDEMPOTENCY_CONFLICT', () => {
  const ctx = liteSetup();
  const u = world35(ctx, {places: []});
  const id = op();
  const first = ctx.narrator('describe_place', {operation_id: id, universe_id: u, expected_revision: rev(ctx, u), place: SHOP()});
  assert.equal(first.place_id, 'shop'); assert.equal(first.version, 1);
  const again = ctx.narrator('describe_place', {operation_id: id, universe_id: u, expected_revision: rev(ctx, u) - 1, place: SHOP()});
  assert.equal(again.replayed, true);
  assert.throws(() => ctx.narrator('describe_place', {operation_id: id, universe_id: u, expected_revision: rev(ctx, u), place: {...SHOP(), title: 'Другое'}}), e => e.code === 'IDEMPOTENCY_CONFLICT');
  const before = state(ctx, u).places.shop;
  assert.throws(() => ctx.narrator('describe_place', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), place: {...SHOP(), noise_base: 0.9}}),
    e => e.code === 'PLACE_EXISTS' && e.details?.place?.id === 'shop');
  assert.deepEqual(state(ctx, u).places.shop, before);
});

test('35-3 десять входов и выходов без событий: профиль и состояние места не меняются', () => {
  const ctx = liteSetup();
  const u = world35(ctx);
  scene(ctx, u, yardScene());
  const profile = JSON.stringify(state(ctx, u).places.yard.profile);
  const cond = JSON.stringify(state(ctx, u).places.yard.conditions);
  for (let i = 0; i < 10; i++) { scene(ctx, u, elsewhere()); scene(ctx, u, yardScene({id: `yard-${i}`})); }
  assert.equal(JSON.stringify(state(ctx, u).places.yard.profile), profile);
  assert.equal(JSON.stringify(state(ctx, u).places.yard.conditions), cond);
  assert.equal(state(ctx, u).places.yard.version, 1);
  // Те же люди в том же месте в ту же минуту: двор не придумывается заново при возвращении.
  const now = context(ctx, u).ambience.now;
  scene(ctx, u, elsewhere()); scene(ctx, u, yardScene({id: 'yard-again'}));
  assert.deepEqual(context(ctx, u).ambience.now, now);
});

test('35-4 похожее название места — PLACE_SIMILAR; создание только с confirm_new', () => {
  const ctx = liteSetup();
  const u = world35(ctx);
  const similar = {...SHOP(), id: 'yard2', title: 'двор дома на Баумана'};
  assert.throws(() => ctx.narrator('describe_place', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), place: similar}),
    e => e.code === 'PLACE_SIMILAR' && e.details.similar.some(p => p.id === 'yard'));
  const ok = ctx.narrator('describe_place', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), place: similar, confirm_new: true});
  assert.equal(ok.place_id, 'yard2');
});

test('35-5 record_place_change только с дословной цитатой сохранённого хода; прежняя редакция в истории', () => {
  const ctx = liteSetup();
  const u = world35(ctx);
  scene(ctx, u, yardScene());
  const turn_id = 'smash';
  const res = ctx.narrator('submit_action', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id, actor_id: 'player',
    duration_seconds: 30, player_text: 'Со злости бью кулаком по стеклу в двери подъезда, и оно трескается.', acts: []});
  const n = liteNarration(ctx, u, res);
  ctx.narrator('submit_narration', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id, ...n, commit: true});
  const change = {kind: 'condition_set', label: 'треснуло стекло в двери подъезда'};
  assert.throws(() => ctx.narrator('record_place_change', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), place_id: 'yard', turn_id,
    quote: 'разбил всё вокруг', change}), e => e.code === 'QUOTE_NOT_IN_SOURCE'); // код как у канона
  assert.throws(() => ctx.narrator('record_place_change', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), place_id: 'yard', turn_id: 'нет-такого',
    quote: 'бью кулаком по стеклу', change}), e => ['TURN_NOT_FOUND', 'INVALID_INPUT'].includes(e.code));
  const r = ctx.narrator('record_place_change', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), place_id: 'yard', turn_id,
    quote: 'бью кулаком по стеклу', change});
  const P = state(ctx, u).places.yard;
  assert.equal(P.version, 2);
  assert.equal(P.history.length, 2);
  assert.equal(P.history[0].version, 1);
  assert.deepEqual(P.history[1].cause, {kind: 'turn', turn_id, quote: 'бью кулаком по стеклу'});
  assert.ok(P.conditions.some(c => c.id === r.condition_id && c.label === change.label && c.cause.turn_id === turn_id));
  // Владелец правит профиль (режим автора) только с причиной; прежняя редакция сохраняется.
  assert.throws(() => ctx.owner('amend_place', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), place_id: 'yard', place: {...YARD(), noise_base: 0.5}}), e => e.code === 'INVALID_INPUT');
  ctx.owner('amend_place', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), place_id: 'yard', place: {...YARD(), noise_base: 0.5}, reason: 'во дворе сделали автостоянку'});
  const Q = state(ctx, u).places.yard;
  assert.equal(Q.profile.noise_base, 0.5);
  assert.equal(Q.history.at(-2).profile.noise_base, 0.3);
  assert.throws(() => ctx.narrator('amend_place', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), place_id: 'yard', place: YARD(), reason: 'x'}), e => e.code === 'FORBIDDEN');
});

test('35-6 сцена без профиля: missing_profile, движок ничего не придумывает', () => {
  const ctx = liteSetup();
  const u = world35(ctx);
  scene(ctx, u, {...yardScene(), id: 'park', place_id: 'park', location: 'Парк'});
  const a = context(ctx, u).ambience;
  assert.equal(a.missing_profile, true);
  assert.deepEqual(a.now ?? [], []);
  const {res} = wait(ctx, u, 3600);
  assert.equal(background(res).length, 0);
  assert.equal(state(ctx, u).places.park, undefined);
  // В v3.5 место сцены обязательно.
  const {place_id, ...noPlace} = yardScene();
  assert.throws(() => scene(ctx, u, noPlace), e => e.code === 'INVALID_INPUT');
});

test('35-7 проверка профиля: лимиты, формат часов, critical без последствий, неизвестный вид последствия, связь с неизвестным NPC', () => {
  const ctx = liteSetup();
  const u = world35(ctx, {places: []});
  const bad = [
    {...SHOP(), rhythm: [{when: '25:00-26:00', busy: 0.5}]},
    {...SHOP(), happenings: [{...YARD().happenings[3], effects: []}]},
    {...SHOP(), happenings: [{...YARD().happenings[3], cause: ''}]},
    {...SHOP(), happenings: [{...YARD().happenings[3], effects: [{kind: 'explosion'}]}]},
    {...SHOP(), happenings: [{...YARD().happenings[4], effects: [{kind: 'regular_absent', figure: 'nobody', lasts_h: 5}]}]},
    {...SHOP(), figures: [SHOP().figures[0], SHOP().figures[0]]},
    {...SHOP(), associated_npcs: [{id: 'ghost', role: 'lives'}]},
    {...SHOP(), figures: Array.from({length: 21}, (_, i) => ({...SHOP().figures[0], type: `f${i}`}))}
  ];
  for (const place of bad) assert.throws(() => ctx.narrator('describe_place', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), place}),
    e => e.code === 'INVALID_INPUT', JSON.stringify(place).slice(0, 120));
  assert.deepEqual(ctx.narrator('list_places', {universe_id: u}).places, []);
});

// ---------------------------------------------------------------- Время и детерминизм

function eveningRun({steps, seedSecret} = {}) {
  const ctx = liteSetup(seedSecret ? {secret: seedSecret} : {});
  const u = world35(ctx);
  scene(ctx, u, yardScene());
  for (const s of steps) s.kind === 'turn' ? wait(ctx, u, s.seconds) : advance(ctx, u, s.hours);
  const st = state(ctx, u);
  return {ctx, u, st, amb: {extras: st.ambience.extras, happenings: st.ambience.happenings, places: st.places}};
}

test('35-8 детерминизм: одно зерно и одни шаги — один и тот же фон, и после перезапуска процесса', () => {
  const steps = [{kind: 'turn', seconds: 600}, {kind: 'wait', hours: 1.5}, {kind: 'turn', seconds: 900}];
  const a = eveningRun({steps}), b = eveningRun({steps});
  assert.deepEqual(a.amb, b.amb);
  a.ctx.engine.close();
  const reopened = SocialEngine.open(a.ctx.path, {secret: 'test-secret-not-for-production-0123456789abcdef'});
  assert.deepEqual(reopened.store.universe(a.u).state.ambience, a.st.ambience);
  assert.ok(reopened.call(reopened.authenticate(a.ctx.tokens.owner), 'verify_integrity', {universe_id: a.u}).ok);
});

test('35-9 нарезка времени: 2 ч одним шагом = 120 шагов по минуте = ходы разной длины', () => {
  const one = eveningRun({steps: [{kind: 'wait', hours: 2}]});
  const minutes = eveningRun({steps: Array.from({length: 120}, () => ({kind: 'wait', hours: 1 / 60}))});
  const mixed = eveningRun({steps: [{kind: 'turn', seconds: 1500}, {kind: 'wait', hours: 0.5}, {kind: 'turn', seconds: 2700}, {kind: 'wait', hours: 0.25}, {kind: 'turn', seconds: 300}]}); // 25+30+45+15+5 = 120 мин
  const strip = r => ({extras: r.amb.extras.map(({id, type, arrived_ms, leaves_ms}) => ({id, type, arrived_ms, leaves_ms})),
    happenings: r.amb.happenings.map(({id, type, started_ms, ends_ms, zone}) => ({id, type, started_ms, ends_ms, zone}))});
  assert.deepEqual(strip(minutes), strip(one));
  assert.deepEqual(strip(mixed), strip(one));
  assert.ok(one.amb.extras.length > 0, 'вечером во дворе есть люди (иначе проверка пустая)');
});

test('35-10 ритм места: при busy 0 статистов нет, в часы пик — заметно больше; определяется профилем, а не константой кода', () => {
  const count = (place, hours) => {
    const ctx = liteSetup();
    const u = world35(ctx, {places: [place]});
    scene(ctx, u, yardScene());
    advance(ctx, u, hours);
    const {minutes} = ambienceRecords(history(ctx, u));
    return minutes.flatMap(m => m.arrived ?? []);
  };
  // Старт 19:40. До 06:00 — ночь с busy 0 после 22:00 по профилю «пустая ночь».
  const night = {...YARD(), rhythm: [{when: '06:00-22:00', busy: 0.9}]};
  const arrivals = count(night, 10);
  const t0 = Date.UTC(2026, 10, 28, 19, 40);
  const byHour = h => arrivals.filter(a => !a.regular && inWindow(a.arrived_ms, h)).length;
  assert.equal(byHour('22:00-06:00'), 0, 'в часы с busy 0 случайные статисты не приходят');
  assert.ok(byHour('19:40-22:00') > 0);
  // Тот же час, другой ритм — другое число: ритм задаёт место.
  const quiet = count({...YARD(), rhythm: [{when: '00:00-24:00', busy: 0.05}]}, 2).filter(a => !a.regular).length;
  const busy = count({...YARD(), rhythm: [{when: '00:00-24:00', busy: 1}]}, 2).filter(a => !a.regular).length;
  assert.ok(busy > quiet, `${busy} > ${quiet}`);
  assert.ok(t0 > 0);
});

test('35-11 постоянное лицо появляется в своё окно в разные дни, вне окна — нет; при regular_absent — нет до конца срока', () => {
  const ctx = liteSetup();
  const u = world35(ctx, {places: [{...YARD(), happenings: []}]});
  scene(ctx, u, yardScene());
  advance(ctx, u, 24 * 3);
  const {minutes} = ambienceRecords(history(ctx, u));
  const neighbor = minutes.flatMap(m => m.arrived ?? []).filter(a => a.type === 'neighbor');
  const days = new Set(neighbor.map(a => Math.floor(a.arrived_ms / (24 * H))));
  assert.ok(days.size >= 3, `соседка была в разные дни: ${days.size}`);
  for (const a of neighbor) { assert.ok(inWindow(a.arrived_ms, '18:00-20:00')); assert.equal(a.regular_key.split(':')[1], 'neighbor'); }
  assert.equal(new Set(neighbor.map(a => a.regular_key)).size, 1, 'это одно и то же лицо');
  // Отсутствие: владелец (или последствие события) задаёт regular_absent — деда нет до конца срока, причина видна.
  const ctx2 = liteSetup();
  const u2 = world35(ctx2, {places: [{...YARD(), happenings: []}]});
  scene(ctx2, u2, yardScene());
  const tq = 'gone';
  const res = ctx2.narrator('submit_action', {operation_id: op(), universe_id: u2, expected_revision: rev(ctx2, u2), turn_id: tq, actor_id: 'player',
    duration_seconds: 10, player_text: 'Соседка говорит, что деда с лавочки положили в больницу.', acts: []});
  ctx2.narrator('submit_narration', {operation_id: op(), universe_id: u2, expected_revision: rev(ctx2, u2), turn_id: tq, ...liteNarration(ctx2, u2, res), commit: true});
  ctx2.narrator('record_place_change', {operation_id: op(), universe_id: u2, expected_revision: rev(ctx2, u2), place_id: 'yard', turn_id: tq,
    quote: 'деда с лавочки положили в больницу', change: {kind: 'regular_absent', figure: 'grandpa', lasts_h: 48}});
  advance(ctx2, u2, 24 * 3);
  const g = ambienceRecords(history(ctx2, u2)).minutes.flatMap(m => m.arrived ?? []).filter(a => a.type === 'grandpa');
  const from = state(ctx2, u2).places.yard.history.at(-1).at_ms;
  assert.ok(g.length > 0, 'после срока дед возвращается');
  for (const a of g) assert.ok(a.arrived_ms >= from + 48 * H, 'не раньше конца отсутствия');
});

test('35-12 ушедший статист не возвращается в ту же сцену сам собой', () => {
  const ctx = liteSetup();
  const u = world35(ctx);
  scene(ctx, u, yardScene());
  advance(ctx, u, 3);
  const {minutes} = ambienceRecords(history(ctx, u));
  const arrived = minutes.flatMap(m => m.arrived ?? []).map(a => a.id);
  const left = minutes.flatMap(m => m.left ?? []).map(a => a.id);
  assert.ok(left.length > 0);
  assert.equal(new Set(arrived).size, arrived.length, 'каждое появление — новый человек');
  for (const id of left) assert.ok(!state(ctx, u).ambience.extras.some(x => x.id === id));
});

test('35-13 пауза события соблюдается и в сцене, и вне присутствия', () => {
  const ctx = liteSetup();
  const u = world35(ctx);
  scene(ctx, u, yardScene());
  advance(ctx, u, 24 * 6);
  const {minutes, offscreen} = ambienceRecords(history(ctx, u));
  const all = [...minutes.flatMap(m => m.started ?? []), ...offscreen.flatMap(p => p.happenings)];
  for (const h of YARD().happenings) {
    const starts = all.filter(x => x.type === h.type).map(x => x.started_ms).sort((a, b) => a - b);
    for (let i = 1; i < starts.length; i++) assert.ok(starts[i] - starts[i - 1] >= h.cooldown_h * H, `${h.type}: пауза ${h.cooldown_h} ч`);
  }
  assert.ok(all.some(x => x.type === 'teens'), 'событие вообще происходит (иначе проверка пустая)');
});

test('35-14 лимит на ход: заметные сверх 3 откладываются с причиной; критическое не откладывается', () => {
  const ctx = liteSetup();
  const many = {...YARD(), happenings: Array.from({length: 6}, (_, i) => ({type: `n${i}`, label: `заметное ${i}`, tier: 'notable', when: ['00:00-24:00'], per_hour: 6,
    lasts_min: 1, lasts_max: 2, cooldown_h: 0, loud: true, reach: 'whole', cause: 'шумный вечер'})).concat([{type: 'crit', label: 'обрушился балкон', tier: 'critical',
    when: ['00:00-24:00'], per_hour: 6, lasts_min: 1, lasts_max: 2, cooldown_h: 0, loud: true, reach: 'whole', cause: 'ветхий дом', effects: [{kind: 'condition', label: 'обломки балкона во дворе', lasts_h: 24}]}])};
  const u = world35(ctx, {places: [many]});
  scene(ctx, u, yardScene());
  const {res} = wait(ctx, u, 3600);
  const bg = background(res);
  assert.ok(bg.filter(r => r.tier === 'notable').length <= 3);
  const a = res.consequences.ambience;
  assert.ok(a.deferred.length > 0 && a.deferred.every(d => d.reason === 'turn_cap' && d.tier !== 'critical'));
  assert.ok(bg.some(r => r.tier === 'critical'));
  assert.equal(a.started.filter(h => h.tier === 'critical').length, bg.filter(r => r.tier === 'critical' && r.id.includes(':b')).length);
});

// ---------------------------------------------------------------- Три уровня

test('35-15 заметное, воспринимаемое игроком, обязательно: повествование без него отклоняется', () => {
  const ctx = liteSetup();
  const u = world35(ctx, {places: [{...YARD(), happenings: [{...YARD().happenings[1], per_hour: 6, reach: 'whole', cooldown_h: 0}]}]});
  scene(ctx, u, yardScene());
  const {res, turn_id} = wait(ctx, u, 1800, {narrate: false});
  const bg = background(res);
  assert.ok(bg.length > 0 && bg.every(r => r.tier === 'notable' && !r.npc));
  const n = liteNarration(ctx, u, res);
  const id = bg[0].id;
  const without = {narration: n.narration.replace(n.reaction_spans[id], ''), reaction_spans: Object.fromEntries(Object.entries(n.reaction_spans).filter(([k]) => k !== id))};
  const bad = ctx.narrator('submit_narration', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id, ...without, commit: true});
  assert.equal(bad.committed, false);
  assert.ok(bad.violations.some(v => v.invariant === 'committed_reaction_depicted' && v.reaction_id === id));
  const good = ctx.narrator('submit_narration', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id, ...n, commit: true});
  assert.equal(good.committed, true);
});

test('35-16 заметное, которое игрок не воспринимает (дальняя часть, шум), рассказчику как обязательное не выдаётся', () => {
  const ctx = liteSetup();
  const quiet = {...YARD().happenings[2], per_hour: 6, cooldown_h: 0, reach: 'part', loud: false};
  const u = world35(ctx, {places: [{...YARD(), happenings: [quiet]}]});
  scene(ctx, u, yardScene({noise: 0.7}));
  let far = 0, near = 0, hiddenNow = 0;
  for (let i = 0; i < 24; i++) {
    const {res} = wait(ctx, u, 600);
    const started = res.consequences.ambience.started;
    const shown = new Set(background(res).map(r => r.happening));
    for (const h of started) {
      if (h.zone === 'far') { far++; assert.ok(!shown.has(h.id), 'дальнее тихое при шуме 0.7 не слышно'); assert.equal(h.perceived.player, false); }
      else { near++; assert.ok(shown.has(h.id)); assert.equal(h.perceived.player, true); }
    }
    // Невоспринятое не попадает и в контекст рассказчика.
    const ongoing = (context(ctx, u).ambience.ongoing ?? []).map(x => x.id);
    for (const h of state(ctx, u).ambience.happenings.filter(x => x.zone === 'far')) { hiddenNow++; assert.ok(!ongoing.includes(h.id)); }
  }
  assert.ok(far > 0 && near > 0, `${far} / ${near}`);
  assert.ok(hiddenNow > 0, 'дальнее шло и в момент запроса контекста');
});

test('35-17 критическое: изображение обязательно; последствия сохраняются после смены сцены и перезапуска', () => {
  const ctx = liteSetup();
  const crit = {...YARD().happenings[3], when: ['00:00-24:00'], per_hour: 6, reach: 'whole', cooldown_h: 1000};
  const u = world35(ctx, {places: [{...YARD(), happenings: [crit]}]});
  scene(ctx, u, yardScene());
  const {res} = wait(ctx, u, 3600);
  const c = background(res).filter(r => r.tier === 'critical');
  assert.equal(c.length, 1);
  scene(ctx, u, elsewhere());
  ctx.engine.close();
  const e2 = SocialEngine.open(ctx.path, {secret: 'test-secret-not-for-production-0123456789abcdef'});
  const st = e2.store.universe(u).state;
  const cond = st.places.yard.conditions.find(x => x.label === 'разбито стекло в двери подъезда');
  assert.ok(cond && cond.cause.happening && cond.since_ms > 0);
});

test('35-18 критическое без игрока: при первом восприятии следа изображение обязательно, после — нет', () => {
  const ctx = liteSetup();
  const crit = {...YARD().happenings[3], when: ['22:00-04:00'], per_hour: 3, cooldown_h: 1000};
  const u = world35(ctx, {places: [{...YARD(), happenings: [crit]}]});
  scene(ctx, u, elsewhere());
  advance(ctx, u, 14);  // ночь проходит без игрока
  const off = ambienceRecords(history(ctx, u)).offscreen.flatMap(p => p.happenings);
  assert.equal(off.length, 1, 'ночью у гаражей была драка');
  scene(ctx, u, yardScene({id: 'yard-morning'}));
  const st = context(ctx, u).ambience.state;
  assert.ok(st.some(s => s.label === 'разбито стекло в двери подъезда' && s.must_show));
  const first = wait(ctx, u, 60);
  const traces = background(first.res).filter(r => r.id.includes(':s'));
  assert.equal(traces.length, 1);
  const second = wait(ctx, u, 60);
  assert.equal(background(second.res).filter(r => r.id.includes(':s')).length, 0, 'показано один раз');
  assert.ok(context(ctx, u).ambience.state.some(s => s.label === 'разбито стекло в двери подъезда' && !s.must_show), 'след остаётся видимым');
});

test('35-19 обычный фон не обязателен и не проверяется', () => {
  const ctx = liteSetup();
  const u = world35(ctx, {places: [{...YARD(), happenings: [{...YARD().happenings[0], per_hour: 6, cooldown_h: 0}]}]});
  scene(ctx, u, yardScene());
  const {res, out} = wait(ctx, u, 1800);
  assert.ok(res.consequences.ambience.started.some(h => h.tier === 'ambient'));
  assert.equal(background(res).length, 0);
  assert.equal(out.committed, true);
});

test('35-20 повтор повествования не пересчитывает фон', () => {
  const ctx = liteSetup();
  const u = world35(ctx, {places: [{...YARD(), happenings: [{...YARD().happenings[1], per_hour: 6, reach: 'whole', cooldown_h: 0}]}]});
  scene(ctx, u, yardScene());
  const {res, turn_id} = wait(ctx, u, 1800, {narrate: false});
  const n = liteNarration(ctx, u, res);
  const bad = ctx.narrator('submit_narration', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id, narration: n.narration, reaction_spans: {}, commit: true});
  assert.equal(bad.committed, false);
  const t = state(ctx, u).turns[turn_id];
  const hash = t.consequences.hash;
  const good = ctx.narrator('submit_narration', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id, ...n, commit: true});
  assert.equal(good.committed, true);
  assert.equal(state(ctx, u).turns[turn_id].consequences.hash, hash);
  // Ответ рассказчику — сокращённое представление; события фона в нём те же, что запечатаны в ходе.
  const sealed = state(ctx, u).turns[turn_id].consequences.ambience;
  assert.ok(sealed.started.length > 0);
  assert.deepEqual(sealed.started.map(h => h.id), res.consequences.ambience.started.map(h => h.id));
});

// ---------------------------------------------------------------- Следы вне присутствия

function nightAway({steps, places = [YARD()], secret} = {}) {
  const ctx = liteSetup(secret ? {secret} : {});
  const u = world35(ctx, {places});
  scene(ctx, u, yardScene());
  scene(ctx, u, elsewhere());
  for (const h of steps) advance(ctx, u, h);
  return {ctx, u, st: state(ctx, u), events: history(ctx, u)};
}

test('35-21 вход игрока разыгрывает только минуты отсутствия до входа (правка А5); остальное — при продвижении времени', () => {
  // Событие в последние часы перед входом бывает не каждый раз: несколько миров и часов, и хотя бы однажды оно обязано случиться.
  const busyYard = {...YARD(), happenings: YARD().happenings.map(x => x.offscreen ? {...x, per_hour: 1, cooldown_h: 1} : x)};
  let atEntries = 0, away = 0;
  for (let i = 0; i < 8; i++) {
    const {ctx, u, events} = nightAway({steps: [72 + i], secret: `вход-${i}`, places: [busyYard]});
    away += ambienceRecords(events).offscreen.flatMap(p => p.happenings).length;
    const lastSeq = events.at(-1).seq;
    const entry = absMs(state(ctx, u)), periodStart = Math.floor(entry / (8 * H)) * 8 * H;
    scene(ctx, u, yardScene({id: 'back'}));
    const after = history(ctx, u).filter(e => e.seq > lastSeq);
    const atEntry = after.filter(e => e.type === 'offscreen_period');
    assert.ok(atEntry.length <= 1, 'при входе — не больше одной записи');
    for (const e of atEntry) {
      assert.equal(e.payload.entry.place, 'yard');
      for (const h of e.payload.happenings) { atEntries++; assert.ok(h.place === 'yard' && h.started_ms < entry && h.started_ms >= periodStart, 'событие — раньше входа, в текущем периоде'); }
      assert.ok(e.seq < after.find(x => x.type === 'scene_set').seq, 'розыгрыш записан до входа');
    }
    wait(ctx, u, 1800);
    const later = history(ctx, u).filter(e => e.seq > lastSeq);
    for (const h of later.filter(e => e.type === 'offscreen_period').flatMap(e => e.payload.happenings)) assert.ok(h.started_ms < entry, 'за минуты присутствия событий вне присутствия нет');
  }
  assert.ok(away > 0, 'за трое суток без игрока что-то случалось');
  assert.ok(atEntries > 0, 'розыгрыш перед входом проверен на настоящем событии');
});

test('35-22 размер шага не влияет: 3 суток одним переходом = несколько переходов на те же 3 суток', () => {
  const pick = r => ({off: ambienceRecords(r.events).offscreen, places: r.st.places,
    memories: r.st.cognition.memories.filter(m => String(m.circumstances ?? '').length && (m.source === 'self' || String(m.source).startsWith('place:')) && m.claim.predicate === 'happened')});
  const one = nightAway({steps: [72]});
  const parts = nightAway({steps: [5, 0.25, 17.75, 7, 1, 41]}); // с остановками внутри периодов, итого 72 ч
  assert.deepEqual(pick(parts), pick(one));
  // События первых периодов одинаковы, вернётся ли игрок через 13 ч или через 3 суток.
  // Старт 19:40: за 13 ч закрывается период 00–08, первый целиком без игрока (период 16–24 двор не рассматривает — игрок там был).
  const early = nightAway({steps: [13]});
  const eo = ambienceRecords(early.events).offscreen;
  assert.ok(eo.length > 0 && eo.some(p => p.places.includes('yard')), 'за 13 ч закрыт период без игрока, двор рассмотрен');
  assert.deepEqual(eo, ambienceRecords(one.events).offscreen.slice(0, eo.length));
});

test('35-23 нарезка по периодам: сутки одним шагом = по часу', () => {
  const a = nightAway({steps: [24]});
  const b = nightAway({steps: Array.from({length: 24}, () => 1)});
  assert.deepEqual(ambienceRecords(b.events).offscreen, ambienceRecords(a.events).offscreen);
  assert.deepEqual(b.st.places, a.st.places);
});

test('35-24 нет событий раньше обработанного курсора и раньше регистрации места', () => {
  const ctx = liteSetup();
  const u = world35(ctx, {places: []});
  scene(ctx, u, elsewhere());
  advance(ctx, u, 30);
  ctx.narrator('describe_place', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), place: YARD()});
  const registered = state(ctx, u).places.yard.registered_ms;
  advance(ctx, u, 72);
  const off = ambienceRecords(history(ctx, u)).offscreen;
  assert.ok(off.flatMap(p => p.happenings).length > 0);
  for (const h of off.flatMap(p => p.happenings)) assert.ok(h.started_ms >= registered, 'у места нет придуманной предыстории');
  let prev = -1;
  for (const p of off) { assert.ok(p.period > prev, 'периоды идут только вперёд'); prev = p.period; for (const h of p.happenings) assert.ok(h.started_ms >= p.period * 8 * H && h.started_ms < (p.period + 1) * 8 * H); }
});

test('35-25 у каждого события вне присутствия — причина из репертуара, время и выполненные условия', () => {
  const {events} = nightAway({steps: [24 * 5]});
  const profile = YARD();
  const off = ambienceRecords(events).offscreen.flatMap(p => p.happenings);
  assert.ok(off.length > 0);
  for (const h of off) {
    const def = profile.happenings.find(x => x.type === h.type);
    assert.ok(def && def.offscreen && def.tier !== 'ambient', 'только объявленные события вне присутствия, не обычный фон');
    assert.equal(h.cause, def.cause);
    assert.ok(def.when.some(w => inWindow(h.started_ms, w)), 'в своё окно');
    assert.ok(h.conditions && h.conditions.window && 'busy' in h.conditions && 'cooldown_ok' in h.conditions);
    assert.ok(Array.isArray(h.effects));
  }
});

test('35-26 не больше одного события вне присутствия на место за период; места сверх 50 не считаются, с предупреждением', () => {
  const busyNight = {...YARD(), happenings: YARD().happenings.map(h => h.offscreen ? {...h, per_hour: 5, cooldown_h: 0, when: ['00:00-24:00']} : h)};
  const {events} = nightAway({steps: [48], places: [busyNight]});
  for (const p of ambienceRecords(events).offscreen) assert.ok(p.happenings.filter(h => h.place === 'yard').length <= 1);
  const ctx = liteSetup();
  const places = Array.from({length: 52}, (_, i) => ({...busyNight, id: `p${i}`, title: `Место номер ${i}`}));
  const u = world35(ctx, {places});
  scene(ctx, u, elsewhere());
  advance(ctx, u, 8);
  const per = ambienceRecords(history(ctx, u)).offscreen.at(-1);
  assert.ok(new Set(per.happenings.map(h => h.place)).size <= 50);
  assert.ok(per.skipped_places >= 2 && per.warning);
});

test('35-27 текущая сцена не обрабатывается как «вне присутствия»', () => {
  const ctx = liteSetup();
  const crit = {...YARD().happenings[3], when: ['00:00-24:00'], per_hour: 5, cooldown_h: 0};
  const u = world35(ctx, {places: [{...YARD(), happenings: [crit]}]});
  scene(ctx, u, yardScene());
  advance(ctx, u, 24);
  const {offscreen, minutes} = ambienceRecords(history(ctx, u));
  assert.equal(offscreen.flatMap(p => p.happenings).filter(h => h.place === 'yard').length, 0);
  assert.ok(minutes.flatMap(m => m.started ?? []).some(h => h.type === 'fight'), 'в присутствии событие идёт по минутам сцены');
});

const vera28 = {own: 0, told: 0};
for (const hours of ['18:00-08:00', '10:00-11:00']) test(`35-28 слух: связанный NPC в свои часы (${hours}) — очевидец, вне часов — «от соседей», несвязанный не узнаёт`, () => {
  const yard = YARD(); yard.associated_npcs = yard.associated_npcs.map(a => a.id === 'vera' ? {...a, when: [hours]} : a);
  const {st, events} = nightAway({steps: [24 * 6], places: [yard]});
  const off = ambienceRecords(events).offscreen.flatMap(p => p.happenings).filter(h => h.effects.some(e => e.kind === 'rumor'));
  assert.ok(off.length > 0);
  const mem = npc => st.cognition.memories.filter(m => m.npc === npc && m.claim.predicate === 'happened');
  for (const h of off) {
    const vera = mem('vera').filter(m => m.claim.value === h.label && m.happening === h.id);
    assert.equal(vera.length, 1, 'Вера живёт во дворе — узнаёт');
    const own = inWindow(h.started_ms, hours); vera28[own ? 'own' : 'told']++;
    if (own && !h.witnesses_blocked?.includes('vera')) { assert.equal(vera[0].kind, 'observation'); assert.equal(vera[0].source, 'self'); }
    else { assert.equal(vera[0].kind, 'statement'); assert.equal(vera[0].source, 'place:yard'); assert.ok(vera[0].reliability <= 0.6); }
  }
  // Несвязанные с двором NPC от фона ничего не получают: ни наблюдения, ни слуха «от соседей», ни ссылки на событие.
  // Узнать они могут только обычной передачей v3.4 — от того, кто уже знал (цепочка до связанного NPC).
  const unrelated = ['gleb', 'alla', 'timur', 'stas', 'lera', 'pavel', 'zoya', 'kirill'];
  for (const npc of unrelated) for (const m of mem(npc)) {
    assert.ok(m.happening === undefined && m.source !== 'self' && !String(m.source).startsWith('place:'), `${npc} с двором не связан: фон ему не пишет`);
    assert.equal(m.kind, 'statement');
    const all = st.cognition.memories, at = all.indexOf(m);
    const teller = all.find((x, i) => i < at && x.npc === m.source && x.claim.predicate === 'happened' && x.claim.value === m.claim.value);
    assert.ok(teller, `${npc} узнал(а) от ${m.source}, который(ая) знал(а) раньше`);
  }
});

test('35-28 контроль: были и увиденные самой Верой, и пересказанные соседями события', () => assert.ok(vera28.own > 0 && vera28.told > 0, JSON.stringify(vera28)));

test('35-29 занятость v3.4: NPC, бывший в сцене с игроком в этот период, не становится очевидцем во дворе', () => {
  const ctx = liteSetup();
  const crit = {...YARD().happenings[3], when: ['20:00-24:00'], per_hour: 6, cooldown_h: 0};
  const u = world35(ctx, {places: [{...YARD(), happenings: [crit]}]});
  scene(ctx, u, {...elsewhere(), present: [{id: 'player', distance: 'near'}, {id: 'vera', distance: 'near'}]});
  advance(ctx, u, 6);
  const off = ambienceRecords(history(ctx, u)).offscreen.flatMap(p => p.happenings).filter(h => h.type === 'fight');
  assert.ok(off.length > 0);
  for (const h of off) {
    assert.ok(h.witnesses_blocked.includes('vera'));
    const m = state(ctx, u).cognition.memories.find(x => x.npc === 'vera' && x.happening === h.id);
    assert.ok(m && m.kind === 'statement' && m.source === 'place:yard', 'узнаёт только от соседей');
  }
});

// ---------------------------------------------------------------- Принципы

test('35-30 принцип 1: фон пишет только свои события; они не трогают чувства, отношения, намерения, решения; дальше — обычные механизмы', () => {
  const {ctx, u, events} = nightAway({steps: [24 * 4]});
  scene(ctx, u, yardScene({id: 'back'}));
  wait(ctx, u, 1800); advance(ctx, u, 3); wait(ctx, u, 900);
  const all = history(ctx, u);
  const AMBIENCE = new Set(['place_registered', 'place_changed', 'ambience_minutes', 'offscreen_period']);
  const types = new Set(all.map(e => e.type));
  const KNOWN_V34 = new Set(['universe_created', 'universe_imported', 'character_upserted', 'canon_recorded', 'scene_set', 'npc_returned', 'clock_advanced', 'social_tick', 'life_period',
    'agenda_period', 'cognition_updated', 'scene_minutes', 'life_scheduler_started', 'action_submitted', 'turn_resolved', 'narration_checked', 'turn_committed', 'world_fact_added', 'observation_recorded']);
  for (const t of types) assert.ok(KNOWN_V34.has(t) || AMBIENCE.has(t) || !t.startsWith('ambience') && !t.startsWith('offscreen') && !t.startsWith('place'), `вид события ${t}`);
  // (б) Применение каждого события фона меняет только места, фон сцены и наблюдения NPC.
  let s = null, checked = 0;
  for (const e of all) {
    const before = s && FEELINGS(s);
    s = reduce(s, e);
    if (AMBIENCE.has(e.type)) { assert.equal(FEELINGS(s), before, `${e.type} не меняет чувств`); checked++; }
  }
  assert.ok(checked > 0);
  // (в) Последствия фона внутри хода (consequences.ambience) не содержат изменений отношений и намерений.
  for (const e of all.filter(x => x.type === 'turn_resolved' && x.payload.consequences.ambience)) {
    const a = e.payload.consequences.ambience;
    for (const k of ['relation_deltas', 'intentions', 'decisions', 'decisions_created']) assert.equal(a[k], undefined);
  }
});

test('35-31 статья 28: бытовые обращения фона к игроку не чаще, чем к NPC на той же позиции', () => {
  // Бытовая мелочь «попросили прикурить» адресуется случайному присутствующему рядом; игрок и NPC в одном положении.
  const asks = {type: 'light', label: 'прохожий просит прикурить', tier: 'ambient', when: ['00:00-24:00'], per_hour: 6, lasts_min: 1, lasts_max: 1, cooldown_h: 0,
    reach: 'part', cause: 'курильщики во дворе', addresses_someone: true};
  const ctx = liteSetup();
  const u = world35(ctx, {places: [{...YARD(), happenings: [asks]}]});
  // NPC по распорядку v3.4 уходят домой; рассказчик раз в 2 ч снова сводит всех троих во дворе — выборка набирается при равном положении.
  for (let i = 0; i < 60; i++) {
    scene(ctx, u, yardScene({id: `yard-${i}`, present: [{id: 'player', distance: 'near'}, {id: 'vera', distance: 'near'}, {id: 'gleb', distance: 'near'}]}));
    advance(ctx, u, 2);
  }
  const started = ambienceRecords(history(ctx, u)).minutes.flatMap(m => m.started ?? []).filter(h => h.type === 'light' && h.addressee);
  for (const h of started) assert.ok(h.among.includes(h.addressee), 'адресат — из стоящих рядом');
  // Сравниваются только события, где игрок был среди возможных адресатов вместе с кем-то ещё.
  const shared = started.filter(h => h.among.includes('player') && h.among.length > 1);
  const n = shared.length, k = shared.filter(h => h.addressee === 'player').length;
  assert.ok(n >= 600, `выборка ${n}`);
  // Допуск задан до прогона: три стандартных отклонения суммы бернуллиевских величин с p = 1/|among|.
  const mean = shared.reduce((a, h) => a + 1 / h.among.length, 0), sd = Math.sqrt(shared.reduce((a, h) => a + (1 / h.among.length) * (1 - 1 / h.among.length), 0));
  assert.ok(Math.abs(k - mean) <= 3 * sd, `к игроку ${k} из ${n}, ожидается ${mean.toFixed(0)} ± ${(3 * sd).toFixed(0)}`);
  // Когда рядом только игрок, обращение к нему — не выбор игрока, а единственный присутствующий; NPC на его месте получил бы то же.
  // В непубличной сцене и вдали — никогда.
  scene(ctx, u, yardScene({id: 'private', publicness: 'private', present: [{id: 'player', distance: 'near'}, {id: 'vera', distance: 'near'}]}));
  advance(ctx, u, 24);
  const priv = ambienceRecords(history(ctx, u)).minutes.flatMap(m => m.started ?? []).filter(h => h.type === 'light' && h.scene === 'private');
  assert.ok(priv.every(h => !h.addressee));
});

test('35-32 статья 28: критические события никогда не выбирают игрока участником', () => {
  const ctx = liteSetup();
  const crit = {...YARD().happenings[3], when: ['00:00-24:00'], per_hour: 6, cooldown_h: 0, addresses_someone: true};
  // Импорт отклоняется целиком (код импорта IMPORT_INCOMPLETE) с названной причиной; описание места напрямую — INVALID_INPUT.
  assert.throws(() => world35(ctx, {places: [{...YARD(), happenings: [crit]}]}),
    e => e.code === 'IMPORT_INCOMPLETE' && e.details.problems.some(x => x.includes('статья 28')), 'обращение к кому-то — только у обычного фона');
  const v = world35(ctx, {id: 'bare', places: []});
  assert.throws(() => ctx.narrator('describe_place', {operation_id: op(), universe_id: v, expected_revision: rev(ctx, v), place: {...YARD(), happenings: [crit]}}),
    e => e.code === 'INVALID_INPUT' && JSON.stringify(e.details ?? e.message).includes('статья 28'));
  const {addresses_someone, ...plain} = crit;
  assert.equal(addresses_someone, true);
  const u = world35(ctx, {id: 'ok', places: [{...YARD(), happenings: [plain]}]});
  scene(ctx, u, yardScene());
  advance(ctx, u, 12);
  const crits = ambienceRecords(history(ctx, u)).minutes.flatMap(m => m.started ?? []).filter(h => h.tier === 'critical');
  assert.ok(crits.length > 0);
  // Идентификатор игрока не встречается ни в одном значении события (ключ perceived.player — флаг восприятия, не участие).
  const values = x => x && typeof x === 'object' ? Object.values(x).flatMap(values) : [x];
  for (const h of crits) { assert.equal(h.addressee, undefined); assert.equal(h.among, undefined); assert.ok(!values(h).includes('player')); }
});

test('35-33 частота фона не зависит от «затишья» вокруг героя', () => {
  const run = busyHero => {
    const ctx = liteSetup();
    const u = world35(ctx);
    scene(ctx, u, yardScene());
    if (busyHero) for (let i = 0; i < 6; i++) {
      const turn_id = `hero${i}`;
      const res = ctx.narrator('submit_action', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id, actor_id: 'player', duration_seconds: 600,
        player_text: `Громко ругаюсь с Верой, раз ${i}.`, acts: []});
      ctx.narrator('submit_narration', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id, ...liteNarration(ctx, u, res), commit: true});
    } else advance(ctx, u, 1);
    advance(ctx, u, 2);
    return ambienceRecords(history(ctx, u)).minutes.flatMap(m => m.started ?? []).map(({id, type, started_ms}) => ({id, type, started_ms}));
  };
  assert.deepEqual(run(true), run(false));
});

// ---------------------------------------------------------------- Совместимость, права, объём

test('35-34 вселенные v3.4 и v3.3 не получают фона; профиль места в них не принимается', () => {
  for (const rules of ['lite-3.4', 'lite-3.3']) {
    const ctx = liteSetup();
    assert.throws(() => world35(ctx, {id: 'old', rules}), e => e.code === 'IMPORT_INCOMPLETE' && e.details.problems.some(x => x.includes('lite-3.5')));
    const u = world35(ctx, {id: 'old2', rules, places: null});
    const {place_id, ...plain} = yardScene();
    scene(ctx, u, plain);
    assert.equal(context(ctx, u).ambience, undefined);
    advance(ctx, u, 24);
    assert.equal(state(ctx, u).places, undefined);
    assert.ok(!history(ctx, u).some(e => ['ambience_minutes', 'offscreen_period', 'place_registered'].includes(e.type)));
    assert.throws(() => ctx.narrator('describe_place', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), place: YARD()}), e => e.code === 'INVALID_STATE');
  }
});

test('35-35 перевода на lite-3.5 нет: upgrade_rules его не принимает', () => {
  const ctx = liteSetup();
  const sc = liteScenario();
  ctx.owner('import_universe', {operation_id: op(), universe: {...sc.universe, universe_id: 'old', rules: 'lite-3.3'}, characters: sc.characters, canon: sc.canon});
  assert.throws(() => ctx.owner('upgrade_rules', {operation_id: op(), universe_id: 'old', expected_revision: rev(ctx, 'old'), rules: V35}), e => e.code === 'INVALID_INPUT');
  const u = world35(ctx);
  assert.throws(() => ctx.owner('upgrade_rules', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), rules: 'lite-3.4'}), e => e.code === 'INVALID_STATE');
  // Новые вселенные без явного rules по-прежнему получают lite-3.4.
  delete process.env.SOCIAL_LITE_RULES;
  const c = ctx.narrator('create_universe', {operation_id: op(), universe_id: 'dflt', title: 'По умолчанию', mode: 'standard', profile: 'lite', calendar: {start: '2026-11-28T19:40'}});
  assert.equal(c.rules, 'lite-3.4');
});

test('35-36 права: рассказчик описывает места без read.hidden; игрок — только чтение', () => {
  const ctx = liteSetup();
  const u = world35(ctx, {places: []});
  ctx.narrator('describe_place', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), place: YARD()});
  assert.deepEqual(ctx.narrator('list_places', {universe_id: u}).places.map(p => p.id), ['yard']);
  assert.throws(() => ctx.narrator('amend_place', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), place_id: 'yard', place: YARD(), reason: 'проверка'}), e => ['FORBIDDEN', 'INVALID_INPUT'].includes(e.code));
  assert.throws(() => ctx.narrator('get_history', {universe_id: u}), e => e.code === 'FORBIDDEN');
  assert.throws(() => ctx.player('describe_place', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), place: YARD()}), e => e.code === 'FORBIDDEN');
  assert.ok(Array.isArray(ctx.player('list_places', {universe_id: u}).places));
});

test('35-37 объём блока ambience в компактном контексте в пределах лимита; рост контекста хода замеряется', () => {
  const ctx = liteSetup();
  const big = {...YARD(), figures: YARD().figures.map(f => ({...f, weight: 20, max: 20, stay_min: 30, stay_max: 60, when: ['00:00-24:00']}))};
  const u = world35(ctx, {places: [big]});
  scene(ctx, u, yardScene());
  advance(ctx, u, 1);
  const c = context(ctx, u);
  const len = JSON.stringify(c.ambience).length;
  assert.ok(len <= 700, `ambience ${len} символов`);
  assert.ok(c.ambience.now.length <= 6);
  const full = context(ctx, u, 'full');
  assert.ok(JSON.stringify(full.ambience).length >= len);
});

test('35-38 сутки и месяц с 50 местами: фон идёт везде, но состояние не разрастается (время измеряет tools/bench.mjs)', () => {
  const ctx = liteSetup();
  const places = Array.from({length: 50}, (_, i) => ({...YARD(), id: `p${i}`, title: `Место номер ${i}`}));
  const u = world35(ctx, {places});
  scene(ctx, u, elsewhere());
  const size = () => JSON.stringify(state(ctx, u).ambience ?? {}).length, seen = () => new Set(ambienceRecords(history(ctx, u)).offscreen.flatMap(p => p.happenings).map(h => h.place));
  advance(ctx, u, 24); const day = size(), some = seen().size;
  advance(ctx, u, 24 * 30);
  assert.ok(some > 0 && seen().size > 25, `мест с событиями: за сутки ${some}, за месяц ${seen().size}`);
  assert.ok(size() < day * 4 + 20_000, `состояние фона: сутки ${day}, месяц ${size()}`);
});

test('35-39 from_extra: статист становится NPC, не дублируется и не возвращается в фон', () => {
  const ctx = liteSetup();
  const u = world35(ctx);
  scene(ctx, u, yardScene());
  advance(ctx, u, 0.5);
  const extra = state(ctx, u).ambience.extras.find(x => x.type === 'smokers' || x.type === 'passerby' || x.type === 'neighbor');
  assert.ok(extra, 'во дворе кто-то есть');
  const vera = liteScenario().characters.find(c => c.id === 'vera');
  const npc = {...vera, id: 'kolya', name: 'Коля', relations: {}};
  ctx.narrator('introduce_character', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), character: npc, from_extra: extra.id});
  const st = state(ctx, u);
  assert.ok(!st.ambience.extras.some(x => x.id === extra.id));
  assert.equal(st.characters.kolya.from_extra, extra.id);
  assert.throws(() => ctx.narrator('introduce_character', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), character: {...npc, id: 'kolya2'}, from_extra: extra.id}),
    e => e.code === 'INVALID_INPUT');
  advance(ctx, u, 2);
  assert.ok(!ambienceRecords(history(ctx, u)).minutes.flatMap(m => m.arrived ?? []).some(a => a.id === extra.id && a.arrived_ms > extra.arrived_ms));
});

// ---------------------------------------------------------------- Добавлены после проверки мутантами
// Пробелы, которые нашли выжившие мутанты: требования документа, которых не проверял ни один тест.

test('35-41 изменение места — только по сохранённому ходу: несохранённый ход не основание', () => {
  const ctx = liteSetup();
  const u = world35(ctx);
  scene(ctx, u, yardScene());
  ctx.narrator('submit_action', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 'draft', actor_id: 'player',
    duration_seconds: 30, player_text: 'Бью кулаком по стеклу в двери подъезда, и оно трескается.', acts: []});
  assert.throws(() => ctx.narrator('record_place_change', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), place_id: 'yard', turn_id: 'draft',
    quote: 'стеклу в двери подъезда', change: {kind: 'condition_set', label: 'треснуло стекло в двери подъезда'}}), e => e.code === 'INVALID_STATE');
  assert.equal(state(ctx, u).places.yard.version, 1);
});

/** Двор, где критическое событие вне присутствия возможно в любой час. */
const anyHourFight = (extra = {}) => ({...YARD(), happenings: [{...YARD().happenings[3], when: ['00:00-24:00'], per_hour: 5, cooldown_h: 0, ...extra}]});

test('35-42 событие вне присутствия не выпадает в минуты присутствия; минуты после ухода в том же периоде разыгрываются (правка А5)', () => {
  const ctx = liteSetup();
  const u = world35(ctx, {places: [anyHourFight()]});
  scene(ctx, u, yardScene());
  const came = absMs(state(ctx, u));
  advance(ctx, u, 0.5); // игрок во дворе 19:40–20:10
  scene(ctx, u, elsewhere());
  const left = state(ctx, u).places.yard.last_present_ms;
  assert.equal(left, came + 30 * MIN);
  advance(ctx, u, 30);
  const yard = ambienceRecords(history(ctx, u)).offscreen.flatMap(p => p.happenings).filter(h => h.place === 'yard');
  assert.ok(yard.length > 0, 'в следующих периодах без игрока события есть');
  for (const h of yard) assert.ok(!(h.started_ms >= came && h.started_ms < left), `событие в ${h.started_ms}: игрок был во дворе`);
  const periods = yard.map(h => h.period);
  assert.equal(new Set(periods).size, periods.length, 'не больше одного события на место за период');
  const same = yard.find(h => h.period === Math.floor(left / (8 * H)));
  if (same) assert.ok(same.started_ms >= left, 'в периоде присутствия — только после ухода');
});

test('35-43 у места нет предыстории: окно события целиком до регистрации — события нет и в периоде регистрации', () => {
  const ctx = liteSetup();
  const u = world35(ctx, {places: []});
  scene(ctx, u, elsewhere());
  advance(ctx, u, 30); // 01:40 третьих суток
  ctx.narrator('describe_place', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), place: anyHourFight({when: ['00:00-01:40']})});
  const registered = state(ctx, u).places.yard.registered_ms;
  advance(ctx, u, 8 * 3 + 6.5); // до 08:00 следующих суток включительно
  const off = ambienceRecords(history(ctx, u)).offscreen.flatMap(p => p.happenings).filter(h => h.place === 'yard');
  assert.ok(off.length > 0, 'на следующие сутки в своё окно событие есть');
  for (const h of off) assert.ok(h.started_ms >= registered, 'ничего раньше регистрации');
  assert.ok(!off.some(h => h.period === Math.floor(registered / (8 * H))), 'в периоде регистрации окно уже прошло');
});

test('35-44 без эффекта rumor событие вне присутствия знают только очевидцы — слуха «от соседей» нет', () => {
  const fight = YARD().happenings[3];
  const quiet = {...YARD(), happenings: [{...fight, when: ['00:00-24:00'], per_hour: 2, cooldown_h: 0, effects: fight.effects.filter(e => e.kind !== 'rumor')}]};
  const {st, events} = nightAway({steps: [24 * 3], places: [quiet]});
  const off = ambienceRecords(events).offscreen.flatMap(p => p.happenings);
  assert.ok(off.length > 0);
  let unseen = 0;
  for (const h of off) for (const npc of ['vera', 'nina']) {
    const m = st.cognition.memories.filter(x => x.npc === npc && x.happening === h.id);
    if (h.witnesses.includes(npc)) { assert.equal(m.length, 1); assert.equal(m[0].kind, 'observation'); }
    else { assert.equal(m.length, 0, `${npc} не видел(а) ${h.id} и слуха нет`); unseen++; }
  }
  assert.ok(unseen > 0, 'есть события, которые связанный NPC пропустил');
});

test('35-45 увиденное игроком во время ожидания обязательно в следующем ходе; критическое не вытесняется пределом отложенного', () => {
  const ctx = liteSetup();
  // Семь разных заметных видов (повторы одного вида сливаются в один пункт «не раз») и одно критическое.
  const notables = Array.from({length: 7}, (_, i) => ({...YARD().happenings[1], type: `n${i}`, label: `заметное ${i}`, per_hour: 3, reach: 'whole', cooldown_h: 0, min_busy: 0, when: ['00:00-24:00']}));
  const crit = {...YARD().happenings[3], reach: 'whole', when: ['00:00-24:00'], per_hour: 30, cooldown_h: 1000};
  const u = world35(ctx, {places: [{...YARD(), happenings: [crit, ...notables]}]});
  scene(ctx, u, yardScene());
  advance(ctx, u, 3);
  const started = ambienceRecords(history(ctx, u)).minutes.flatMap(m => m.started ?? []).filter(h => h.perceived.player);
  const critical = started.find(h => h.tier === 'critical');
  assert.ok(critical && new Set(started.filter(h => h.tier === 'notable' && h.started_ms > critical.started_ms).map(h => h.type)).size > 6, 'после критического — больше разных заметных, чем помещается');
  const pending = state(ctx, u).ambience.pending;
  assert.equal(new Set(pending.map(p => p.type)).size, pending.length, 'повторы одного вида слиты');
  assert.ok(pending.length <= 6 && pending.some(p => p.happening === critical.id), 'критическое осталось среди отложенного');
  const {res, turn_id} = wait(ctx, u, 60, {narrate: false});
  const deferred = background(res).filter(r => r.id.startsWith(`${turn_id}:p`));
  assert.equal(deferred.length, pending.length);
  assert.ok(deferred.some(r => r.happening === critical.id));
  const n = liteNarration(ctx, u, res);
  const id = deferred[0].id;
  const bad = ctx.narrator('submit_narration', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id,
    narration: n.narration.replace(n.reaction_spans[id], ''), reaction_spans: Object.fromEntries(Object.entries(n.reaction_spans).filter(([k]) => k !== id)), commit: true});
  assert.equal(bad.committed, false);
  assert.equal(ctx.narrator('submit_narration', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id, ...n, commit: true}).committed, true);
  assert.equal(state(ctx, u).ambience.pending.length, 0, 'изображённое снято с отложенного');
});

test('35-46 фон сцены в ожидании идёт в том же цикле периодов, что жизнь NPC: запись минут не пересекает границу периода', () => {
  const ctx = liteSetup();
  const u = world35(ctx);
  scene(ctx, u, yardScene());
  advance(ctx, u, 10); // 19:40 → 05:40, через границу 00:00
  const recs = history(ctx, u).filter(e => e.type === 'ambience_minutes').map(e => e.payload.ambience);
  assert.ok(recs.length >= 2);
  const P = 8 * 60;
  for (const a of recs) assert.equal(Math.floor(a.from / P), Math.floor((a.cursor - 1) / P), `минуты ${a.from}–${a.cursor} в одном периоде`);
});
