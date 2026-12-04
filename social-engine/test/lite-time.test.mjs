// Социальное время «Живого мира Lite»: жизнь NPC зависит от накопленного игрового времени,
// а не от того, на сколько вызовов advance_time его разбили (ТЗ v3, раздел 1 и тесты 4.1).
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {copyFileSync, mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {SECRET, op, rev, roles} from './helpers.mjs';
import {advance, importLite, liteScenario, liteSetup, liteTurn, reattach, scene} from './lite-helpers.mjs';
import {SocialEngine} from '../src/engine.js';
import {socialLife} from '../src/lite/time.js';

const state = (ctx, u) => ctx.engine.store.universe(u).state;
const r2 = v => Math.round(v * 100) / 100;

/** Каноническое смысловое состояние: без технических номеров событий, тиков и подписей. */
export function semantic(st) {
  const strip = ({id, tick, ...e}) => e;
  return {
    hours: r2(st.clock.social_hours),
    life: st.life && {cursor: st.life.cursor, periods: st.life.periods_processed, days: st.life.days_reflected, day: st.life.day},
    relations: Object.fromEntries(Object.entries(st.relations).sort().map(([a, m]) => [a, Object.fromEntries(Object.entries(m).sort()
      .map(([b, r]) => [b, Object.fromEntries(Object.entries(r).sort().map(([k, v]) => [k, r2(v)]))]))])),
    bonds: (st.bonds ?? []).map(({since_tick, ended_tick, ...b}) => b),
    intentions: st.intentions.map(i => ({npc: i.npc, kind: i.kind, about: i.about, mode: i.mode ?? null, status: i.status})),
    decisions: st.decisions.map(d => ({npc: d.npc, subject: d.subject, kind: d.kind, status: d.status})),
    social_log: st.social_log.map(strip),
    knowledge: Object.fromEntries(Object.entries(st.knowledge).map(([k, v]) => [k, v.map(({id, origin, ...x}) => x)])),
    memories: st.cognition.memories.map(m => ({npc: m.npc, kind: m.kind, claim: m.claim, source: m.source, reliability: m.reliability, hours: m.at.social_hours})),
    hypotheses: st.cognition.hypotheses.map(h => ({npc: h.npc, proposition: h.proposition, status: h.status, credence: h.credence})),
    investigations: st.cognition.investigations.map(i => ({npc: i.npc, status: i.status, steps: i.steps.length, found: i.found}))
  };
}

function trip(steps, {id} = {}) {
  const ctx = liteSetup();
  const sc = liteScenario();
  const u = importLite(ctx, sc, {id});
  scene(ctx, u, sc.scenes.road);
  const contacts = [];
  for (const h of steps) contacts.push(...advance(ctx, u, h).incoming_contacts.map(c => c.intention_id));
  return {ctx, u, st: state(ctx, u), contacts};
}

test('4.1A одни сутки одним вызовом и мелкими шагами дают одну и ту же социальную жизнь', () => {
  const whole = trip([24]);
  const ref = semantic(whole.st);
  for (const steps of [[8, 8, 8], Array(24).fill(1), Array(96).fill(0.25), [1.5, 0.1, 5.4, 7, 2, 8]]) {
    const part = trip(steps);
    assert.deepEqual(semantic(part.st), ref, `разбиение ${steps.length} шагов: ${steps.slice(0, 6).join('+')}…`);
  }
});

test('4.1E три недели: длинная перемотка и короткие шаги совпадают; ничего не теряется и не дублируется', () => {
  const long = trip([24 * 21]);
  const daily = trip(Array(21).fill(24));
  assert.deepEqual(semantic(daily.st), semantic(long.st));
  assert.ok(long.st.social_log.some(e => e.kind === 'npc_reflection'), 'суточное переосмысление происходило');
});

const journal = (ctx, u) => ctx.engine.store.events(u, {limit: 1e9});
const periodsOf = (ctx, u) => journal(ctx, u).filter(e => e.type === 'life_period').map(e => e.payload.period);

test('4.1B 23 ч + 1 ч и переход через полночь: граница суток обрабатывается один раз, в своё время', () => {
  // Начало сценария — 19:40. 23 ч + 1 ч и 24 ч одним вызовом — одно и то же.
  assert.deepEqual(semantic(trip([23, 1]).st), semantic(trip([24]).st));
  // 19:40 → 23:55 (сутки ещё не кончились) → 00:10 (граница пересечена ровно один раз).
  const a = trip([4.25]);
  assert.equal(a.st.life.days_reflected, 0, 'до полуночи переосмысления нет');
  assert.deepEqual(periodsOf(a.ctx, a.u), [], 'незавершённый период не обрабатывается');
  advance(a.ctx, a.u, 0.25);
  assert.deepEqual(periodsOf(a.ctx, a.u), [2], 'обработан ровно последний период первых суток');
  assert.equal(state(a.ctx, a.u).life.days_reflected, 1);
  assert.equal(state(a.ctx, a.u).life.cursor, 3);
  assert.equal(state(a.ctx, a.u).life.day.index, 1, 'с 00:00 идут новые сутки: их встречи учитываются уже в них');
  advance(a.ctx, a.u, 8);   // 08:10 — первый период вторых суток завершён
  assert.deepEqual(periodsOf(a.ctx, a.u), [2, 3]);
  assert.equal(state(a.ctx, a.u).life.day.index, 1);
});

test('4.1C перезапуск посреди периода и восстановление из копии: 8 ч + 16 ч = 24 ч, журнал цел', () => {
  const ref = semantic(trip([24]).st);
  const ctx = liteSetup();
  const sc = liteScenario();
  const u = importLite(ctx, sc);
  scene(ctx, u, sc.scenes.road);
  advance(ctx, u, 8);   // 03:40 — середина периода 00–08
  const cursor = state(ctx, u).life.cursor;
  ctx.engine.close();
  const backup = join(mkdtempSync(join(tmpdir(), 'lite-backup-')), 'backup.db');
  copyFileSync(ctx.path, backup);
  // Перезапуск: новый процесс движка на той же базе.
  ctx.engine = SocialEngine.open(ctx.path, {secret: SECRET});
  reattach(ctx);
  assert.equal(state(ctx, u).life.cursor, cursor, 'курсор пережил перезапуск');
  advance(ctx, u, 16);
  assert.deepEqual(semantic(state(ctx, u)), ref, 'перезапуск не меняет социальную жизнь');
  const ps = periodsOf(ctx, u);
  assert.deepEqual(ps, [...new Set(ps)], 'ни один период не обработан дважды');
  assert.equal(ctx.owner('verify_integrity', {universe_id: u}).ok, true);
  // Восстановление из резервной копии и продолжение — тот же результат.
  const engine = SocialEngine.open(backup, {secret: SECRET});
  const r = {engine, ...roles(engine, ctx.tokens)};
  assert.equal(r.owner('verify_integrity', {universe_id: u}).ok, true);
  advance(r, u, 16);
  assert.deepEqual(semantic(state(r, u)), ref, 'копия, продолженная на 16 ч, совпадает');
  assert.deepEqual(periodsOf(r, u), ps);
  assert.equal(r.owner('verify_integrity', {universe_id: u}).ok, true);
});

test('4.1D встреча в первом периоде суток учитывается суточным переосмыслением', () => {
  const t = trip([24 * 21]);
  const ev = journal(t.ctx, t.u).filter(e => e.type === 'life_period').map(e => e.payload);
  let early = 0;
  for (const p of ev.filter(p => p.life.life_state.reflected)) {
    const day = Math.floor(p.period / 3);
    const metDay = new Set(ev.filter(q => Math.floor(q.period / 3) === day).flatMap(q => q.life.life_state.met));
    const firstOnly = ev.filter(q => q.period === 3 * day).flatMap(q => q.life.life_state.met)
      .filter(k => !ev.some(q => q.period > 3 * day && q.period <= p.period && q.life.life_state.met.includes(k)));
    early += firstOnly.length;
    for (const r of p.life.social_events.filter(e => e.kind === 'npc_reflection'))
      assert.ok(!metDay.has([r.from, r.to].sort().join('|')), `сутки ${day}: ${r.from}→${r.to} виделись, но «переосмысляли» как в разлуке`);
  }
  assert.ok(early > 0, 'проверка содержательна: были пары, встретившиеся только в первом периоде суток');
});

test('4.1E+ длинная перемотка (40 суток = 120 периодов) — без потерь и повторов', () => {
  const t = trip([24 * 40]);
  const ps = periodsOf(t.ctx, t.u);
  // 19:40 + 960 ч: завершены периоды 2…121 (первый — частичный, с 19:40).
  assert.deepEqual(ps, Array.from({length: 120}, (_, i) => i + 2));
  assert.equal(t.st.life.days_reflected, 40);
  assert.equal(t.st.clock.social_hours, 960);
  const ms = journal(t.ctx, t.u).filter(e => e.type === 'clock_advanced').reduce((s, e) => s + e.payload.ms, 0);
  assert.equal(ms, 960 * 3_600_000, 'всё время учтено в журнале ровно один раз');
});

test('4.1F ходы, OOC, «перепиши», чтение контекста и повтор запроса не создают периодов и не двигают часы', () => {
  const ctx = liteSetup();
  const sc = liteScenario();
  const u = importLite(ctx, sc);
  scene(ctx, u, sc.scenes.evening);
  advance(ctx, u, 5);
  const snap = () => { const s = state(ctx, u); return JSON.stringify([s.clock.social_hours, s.life, s.social_log.length]); };
  const before = snap(), n = periodsOf(ctx, u).length;
  const {res} = liteTurn(ctx, u, {turn_id: 't1', player_text: 'Я молча стучу пальцем по стойке и говорю: «Глеб, налей».', acts: [{kind: 'request', target: 'gleb', quote: 'Глеб, налей'}]});
  assert.throws(() => ctx.narrator('submit_action', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 'o1', actor_id: 'player', duration_seconds: 0,
    player_text: '((сколько сейчас времени?))', acts: []}), e => e.code === 'OOC_ONLY');
  const tc = ctx.narrator('get_turn_context', {universe_id: u});
  const spans = Object.fromEntries(res.consequences.reactions.map(r => [r.id, `${r.npc_name} ${r.label}.`]));
  const text = `${tc.presentation.heading}\n\n${tc.presentation.stamp}\n\n*Ты молча стучишь пальцем по стойке.*\n\n**Ты:**\n\n— Глеб, налей.\n\n`
    + Object.values(spans).map(x => `*${x}*`).join('\n\n');
  assert.equal(ctx.narrator('rewrite_narration', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 't1', narration: text, reaction_spans: spans}).rewritten, true);
  ctx.narrator('get_game_brief', {universe_id: u});
  ctx.controller('get_cognition', {universe_id: u});
  assert.equal(snap(), before, 'ходы и чтение не двигают часы и не обрабатывают периодов');
  // Повтор advance_time с тем же идентификатором операции не продвигает время второй раз.
  const id = op(), input = {operation_id: id, universe_id: u, expected_revision: rev(ctx, u), hours: 8};
  const first = ctx.narrator('advance_time', input);
  const again = ctx.narrator('advance_time', input);
  assert.equal(again.replayed, true);
  assert.deepEqual(again.game_time, first.game_time);
  assert.equal(state(ctx, u).clock.social_hours, 13);
  assert.equal(periodsOf(ctx, u).length, n + 1);
});

test('переход старой вселенной Lite на планировщик: учёт с текущего момента, без ретроактивных событий', () => {
  const t = trip([0.5]);
  const old = structuredClone(t.st);
  delete old.life;                          // состояние Lite v2: планировщика ещё нет
  delete old.clock.social_ms;               // и счёта в миллисекундах тоже
  old.clock.social_hours = 50;              // время уже шло по старым правилам
  const log = old.social_log.length;
  const out = socialLife({state: old, hours: 1, seed: 's'});
  assert.equal(out.periods, 0, 'прошлое не досчитывается задним числом');
  assert.deepEqual(out.social_events, []);
  assert.equal(out.life.accounted_from, (1180 + 3000) * 60_000);
  assert.equal(out.life.cursor, Math.floor((1180 + 3000) / 480));
  const next = socialLife({state: old, hours: 24, seed: 's'});
  assert.equal(next.periods, 3);
  assert.ok(next.social_events.every(e => e.period >= Math.floor((1180 + 3000) / 480)));
  assert.equal(old.social_log.length, log, 'исходное состояние не изменено');
});

test('4.1G дробные шаги не накапливают ошибку округления: 1,1 ч = 10 × 0,11 ч', () => {
  const one = trip([1.1]), ten = trip(Array(10).fill(0.11));
  assert.equal(ten.st.clock.social_hours, one.st.clock.social_hours);
  assert.deepEqual(ten.ctx.narrator('get_turn_context', {universe_id: ten.u}).presentation.stamp, one.ctx.narrator('get_turn_context', {universe_id: one.u}).presentation.stamp);
  // Неровные дробные шаги на сутки и одно и то же время одним вызовом.
  const steps = [0.11, 0.13, 0.17, 0.19, 0.23, 1.29, 2.31, 0.37, 4.41, 0.43, 3.47, 0.53, 10.36];
  const sum = steps.reduce((s, h) => s + Math.round(h * 100), 0) / 100;
  assert.equal(sum, 24);
  assert.deepEqual(semantic(trip(steps).st), semantic(trip([24]).st));
});

test('4.1H совместно проведённое время учитывается, даже если к границе периода игрок уже ушёл', () => {
  // 19:40 — вечер в баре с Глебом, Лерой и Тимуром, 4 ч; затем игрок уходит; через полчаса — полночь.
  const ctx = liteSetup();
  const sc = liteScenario();
  const u = importLite(ctx, sc);
  scene(ctx, u, sc.scenes.evening);
  advance(ctx, u, 4);                  // 23:40 — граница периода ещё не пройдена
  scene(ctx, u, sc.scenes.road);       // игрок ушёл
  advance(ctx, u, 0.5);                // 00:10 — обработан период 16–24 и суточное переосмысление
  const L = state(ctx, u).life;
  const t2340 = (1180 + 240) * 60000;
  for (const npc of ['gleb', 'lera', 'timur']) {
    assert.equal(L.last_together[`${npc}|player`], t2340, `${npc}: вечер с игроком не забыт`);
  }
  assert.equal(L.last_together['vera|player'], undefined, 'кого не было рядом — тот не был рядом');
  // Переосмысление этих суток не считает их «давно не видевшимися».
  const p2 = journal(ctx, u).find(e => e.type === 'life_period' && e.payload.period === 2).payload.life;
  for (const r of p2.social_events.filter(e => e.kind === 'npc_reflection' && e.to === 'player'))
    assert.ok(!['gleb', 'lera', 'timur'].includes(r.from), `${r.from}: «интерес угасает без встреч» после вечера вместе`);
  // То же самое при другом разбиении: 2 + 2 ч вместе, потом 0,25 + 0,25 ч.
  const ctx2 = liteSetup();
  const u2 = importLite(ctx2, sc);
  scene(ctx2, u2, sc.scenes.evening); advance(ctx2, u2, 2); advance(ctx2, u2, 2);
  scene(ctx2, u2, sc.scenes.road); advance(ctx2, u2, 0.25); advance(ctx2, u2, 0.25);
  assert.deepEqual(semantic(state(ctx2, u2)), semantic(state(ctx, u)));
});
