// Диагностическая симуляция самостоятельной жизни NPC (docs/AUDIT_V36.md, раздел «Симуляции»).
//
//   node tools/social-sim.mjs --profile ordinary --seeds 5 --days 45 [--root <каталог другой сборки>] [--trace] [--story]
//   node tools/social-sim.mjs --list
//
// Одна строка JSON на прогон: срезы по горизонтам (события, воронка помощи, чувства, инварианты). Движок — настоящий:
// advanceLite + reduce, те же события и случайность, что в advance_time; без хранилища, поэтому год считается быстро.
// Равенство с путём через MCP проверяет test/lite-v36-chains.test.mjs. --root считает ту же выборку на другой сборке.
// Миры audit и auditAdult — sim0…sim4 независимого аудитора: на 4e62b03 дают в точности его числа.
import {pathToFileURL} from 'node:url';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const here = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const AGE = {vera: 34, gleb: 36, alla: 33, timur: 29, nina: 41, stas: 45, lera: 24, pavel: 58, zoya: 38, kirill: 31, player: 30};
const IDS = Object.keys(AGE).filter(x => x !== 'player');
const adult = c => { c.age = AGE[c.id]; if (c.personality) Object.assign(c.personality.social, {attracted_to: [...c.personality.social.interested_in], desire: 0.5, needs_bond: 0.5}); };
const strangers = c => { delete c.relations; if (c.personality) c.personality.attachments = []; };
const T = (c, d) => { for (const [k, v] of Object.entries(d)) c.personality.temperament[k] = Math.min(1, Math.max(0, c.personality.temperament[k] + v)); };
const npcOnly = f => c => { if (c.personality) f(c); };
const busy = list => list.map(p => ({...p, associated_npcs: (p.associated_npcs ?? []).flatMap(a => a.role === 'frequents' ? [] : a.role === 'works' && a.when ? [{...a, when: ['07:00-22:00'], days: [1, 2, 3, 4, 5, 6]}] : [a])}));
const need = c => { const g = c.personality.goals?.[0]; if (g && !g.aim) g.aim = {stages: [{id: 's1', label: g.text.slice(0, 80), requires: [{kind: 'effort', hours: 30}, {kind: 'help', any_of: IDS.filter(x => x !== c.id).slice(0, 4), label: g.text.slice(0, 80)}]}]}; };
const grudge = npcOnly(c => { T(c, {volatility: 0.3, warmth: -0.2}); c.relations = {...c.relations}; const i = IDS.indexOf(c.id); for (const o of [IDS[(i + 1) % 10], IDS[(i + 3) % 10]]) c.relations[o] = {...c.relations[o], sympathy: 30, resentment: 35, irritation: 30, trust: 25}; });

/** Типы миров: одни и те же десять человек, разная обстановка. Романтические чувства не заданы нигде. */
export const PROFILES = {
  audit: {title: 'миры аудитора, исходные карточки', world: 'plain', id: i => `sim${i}`},
  auditAdult: {title: 'миры аудитора, возраст подтверждён', world: 'plain', id: i => `sim${i}`, each: adult},
  ordinary: {title: '1. обычная жизнь города', each: adult},
  strangers: {title: '2. незнакомые люди', each: c => { adult(c); strangers(c); }},
  community: {title: '3. сложившийся коллектив (отношения карточек, все из одного круга)', each: c => { adult(c); if (c.personality) c.personality.social.circles = [...new Set([...c.personality.social.circles, 'collective'])]; }},
  joint: {title: '4. общая деятельность: дела требуют помощи друг друга', each: c => { adult(c); if (c.personality) need(c); }},
  busy: {title: '5. дефицит времени', each: adult, places: busy},
  needs: {title: '6. взаимопомощь: каждую неделю кому-то плохо', each: adult, weekly: 'unwell'},
  conflict: {title: '7. конфликтующий коллектив', each: c => { adult(c); grudge(c); }},
  romance: {title: '8. взрослые с разными предпочтениями', each: c => { adult(c); if (c.personality) { const i = IDS.indexOf(c.id); c.personality.social.romance_openness = [0, 0.3, 0.6, 0.9][i % 4]; if (i % 5 === 4) c.personality.social.interested_in = ['female', 'male']; } }},
  isolated: {title: '9. игрок полностью изолирован: никто его не знает', each: c => { adult(c); if (c.personality) { c.personality.attachments = c.personality.attachments.filter(a => a.to !== 'player'); if (c.relations) delete c.relations.player; } }},
  active: {title: '10. игрок участвует: каждый день во дворе и на рынке', each: adult, active: true}
};
const HORIZONS = [1, 7, 30, 45, 90, 180, 365];

export async function load(root = here) {
  const at = p => import(pathToFileURL(resolve(root, p)).href), own = p => import(pathToFileURL(resolve(here, p)).href);
  const [L, H, tm, red, hearts, store, trace, town, yard, vis, mind] = await Promise.all([at('test/lite-helpers.mjs'), at('test/helpers.mjs'), at('src/lite/time.js'), at('src/reducer.js'), at('src/lite/hearts.js'), at('src/social/state.js'),
    at('src/lite/trace.js').catch(() => null), own('test/lite-v36-town.mjs'), own('test/lite-v35-escalation-helpers.mjs'), at('src/lite/integrity.js').catch(() => null), at('src/cognition/mind.js')]);
  return {L, H, tm, red, hearts, store, trace, town, yard, vis, mind, scenario: (await own('test/lite-helpers.mjs')).liteScenario};
}
export function build(M, name, i) {
  const P = PROFILES[name], sc = M.scenario(), chars = sc.characters;
  for (const c of chars) P.each?.(c);
  if (P.world === 'plain') for (const c of chars) if (name === 'auditAdult' && c.id === 'player') c.age = AGE.player;
  const room = {id: 'room', title: 'Комната игрока', kind: 'съёмная комната', noise_base: 0.1, rhythm: [{when: '00:00-24:00', busy: 0}], figures: [], happenings: []};
  const u = P.id ? P.id(i) : `${name}-${i}`, ctx = M.L.liteSetup();
  const places = P.world === 'plain' ? [M.yard.GENERATOR_YARD(), room] : (P.places ?? (x => x))(M.town.TOWN());
  ctx.owner('import_universe', {operation_id: M.H.op(), universe: {...sc.universe, universe_id: u, title: P.world === 'plain' ? `Мир ${u}` : `Город ${u}`, rules: 'lite-3.6', ...(P.world === 'plain' ? {} : {calendar: {start: '2026-12-02T08:00'}})}, characters: chars, places});
  const set = (place_id, publicness, present = []) => ctx.narrator('set_scene', {operation_id: M.H.op(), universe_id: u, expected_revision: M.H.rev(ctx, u),
    scene: {id: `s-${M.H.op()}`, title: place_id, publicness, noise: 0.1, location: place_id === 'room' ? 'Комната игрока' : place_id, place_id, present: [{id: 'player', distance: 'near'}, ...present.map(id => ({id, distance: 'near'}))]}});
  set('room', 'private');
  return {ctx, u, P, set, seed: ctx.engine.store.seed(u)};
}

/** Срез: всё, что можно посчитать из журнала и состояния, без выводов. */
export function snapshot(M, s, seed, day, funnel) {
  const n = {}, C = s.characters, inc = (k, v = 1) => { n[k] = (n[k] ?? 0) + v; };
  const npc = id => C[id]?.kind === 'npc';
  for (const e of s.social_log) {
    inc(e.kind === 'npc_closeness' ? `npc_closeness:${e.step}:${e.answer ?? 'offered'}` : e.kind);
    if (e.kind === 'npc_helped') { inc(`helped:${e.need}`); if (e.motive) inc(`motive:${e.motive}`); if (e.concealed) inc('helped:hidden'); }
    if (e.kind === 'npc_goal_help') inc(`goal_help:${e.result}`);
    if (e.kind === 'npc_outing_declined') inc(`outing_declined:${e.why}`);
    if (e.kind === 'npc_flirt') inc(`flirt:${e.response}`);
    if (e.kind === 'goal_step') inc(`goal_step:${e.result ?? '?'}`);
    if (npc(e.from) && npc(e.to)) inc('among_npcs');
  }
  const f = (a, b) => M.hearts.feelings(s, a, b), pairs = IDS.flatMap(a => IDS.filter(b => b !== a).map(b => [a, b, f(a, b)])), both = (t, q) => pairs.filter(([a, b, r]) => a < b && q(r) >= t && q(f(b, a)) >= t).length;
  const open = pairs.filter(([a, b]) => M.hearts.romantic(C[a], C[b]));
  const deeds = s.deeds ?? [], ob = s.obligations ?? [], mem = s.cognition.memories, count = (l, q) => l.filter(q).length;
  return {day, events: n, funnel: {...funnel},
    deeds: {all: deeds.length, good_npc: count(deeds, d => d.good && npc(d.actor)), succeeded: count(deeds, d => d.good && npc(d.actor) && d.outcome === 'succeeded'), partial: count(deeds, d => npc(d.actor) && d.outcome === 'partial'), failed: count(deeds, d => npc(d.actor) && d.outcome === 'failed'),
      first_day: deeds.length ? Math.ceil((deeds[0].at_ms) / 86400000) : null, actors: new Set(deeds.filter(d => d.good && npc(d.actor)).map(d => d.actor)).size},
    obligations: Object.fromEntries([...new Set(ob.map(o => o.status))].map(k => [k, count(ob, o => o.status === k)])),
    goals: Object.fromEntries(['active', 'achieved', 'abandoned', 'failed', 'postponed'].map(k => [k, count(Object.values(s.goals).flat(), g => g.status === k)])),
    ties: {friends: both(60, r => r.sympathy), foes: count(pairs, ([, , r]) => Math.max(r.resentment, r.dislike) >= 40), couples: count(s.bonds ?? [], b => b.kind === 'couple' && b.status === 'active'), ended: count(s.bonds ?? [], b => b.kind === 'couple' && b.status === 'ended')},
    romance: {directions: open.length, zero: count(open, ([a, b]) => !M.hearts.respond({state: s, seed, x: a, y: b, dim: 'romance'})), ...Object.fromEntries([5, 15, 25, 45, 65].map(t => [`ge${t}`, count(open, ([, , r]) => (r.romance ?? 0) >= t)])),
      mutual15: both(15, r => r.romance ?? 0), max: Math.max(0, ...open.map(([, , r]) => r.romance ?? 0)), attraction_only: count(open, ([, , r]) => (r.attraction ?? 0) >= 15 && (r.romance ?? 0) < 5)},
    memory: {all: mem.length, own: count(mem, m => m.kind === 'observation'), told: count(mem, m => m.kind === 'statement'), beliefs: s.cognition.hypotheses.length},
    violations: M.vis ? M.vis.inspect(s).length : null};
}

export async function run({root, profile, seed: i, days, trace, story}) {
  const M = await load(root), W = build(M, profile, i), funnel = {}, t0 = Date.now(), out = [];
  if (trace && M.trace) M.trace.traceTo((k, n) => { funnel[k] = (funnel[k] ?? 0) + n; });
  let s = structuredClone(W.ctx.engine.store.universe(W.u).state);
  const emit = (type, payload) => M.red.reduce(s, {type, payload});
  const marks = HORIZONS.filter(d => d <= days); if (!marks.includes(days)) marks.push(days);
  for (let d = 1; d <= days; d++) {
    if (W.P.weekly && d % 7 === 3) { const id = IDS[Math.floor(d / 7 + i) % 10], mind = new M.mind.Mind(s); for (const o of IDS.filter(x => x !== id && M.hearts.feelings(s, x, id).sympathy >= 50).slice(0, 3))
      mind.remember(o, {kind: 'observation', claim: {subject: id, predicate: 'unwell', value: `простуда, день ${d}`}, source: 'self', reliability: 0.9, circumstances: 'видел(а)'});
    emit('cognition_updated', {consequences: mind.consequences()}); }
    if (W.P.active) { // игрок действует через обычный путь MCP: сцена, разговор, время
      const go = (h, place) => { W.ctx.narrator('advance_time', {operation_id: M.H.op(), universe_id: W.u, expected_revision: M.H.rev(W.ctx, W.u), hours: h});
        W.set(place, 'public'); const who = W.ctx.engine.store.universe(W.u).state.scene.present.map(p => p.id).filter(x => x !== 'player');
        if (who.length) M.L.liteTurn(W.ctx, W.u, {turn_id: `t${d}-${place}`, player_text: 'Здороваюсь и болтаю о погоде.', acts: who.slice(0, 3).map(t => ({kind: 'small_talk', target: t, quote: 'болтаю о погоде'})), duration_seconds: 900}); };
      go(3, 'market'); go(5.75, 'yard'); W.set('room', 'private');
      W.ctx.narrator('advance_time', {operation_id: M.H.op(), universe_id: W.u, expected_revision: M.H.rev(W.ctx, W.u), hours: Math.round(((d * 24) - W.ctx.engine.store.universe(W.u).state.clock.social_hours) * 1e6) / 1e6});
      s = W.ctx.engine.store.universe(W.u).state;
    } else M.tm.advanceLite({state: s, hours: 24, seed: W.seed, emit, wait: true});
    if (marks.includes(d)) out.push(snapshot(M, s, W.seed, d, funnel));
  }
  if (M.trace) M.trace.traceTo(null);
  return {profile, seed: i, days, ms: Date.now() - t0, snapshots: out, ...(story ? {log: s.social_log.map(e => ({...e, basis: undefined}))} : {}), state: s};
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i < 0 ? d : process.argv[i + 1] ?? true; }, has = k => process.argv.includes(`--${k}`);
  if (has('list')) for (const [k, p] of Object.entries(PROFILES)) console.log(`${k.padEnd(12)} ${p.title}`);
  else for (const profile of String(arg('profile', 'ordinary')).split(',')) for (let i = +arg('from', 0); i < +arg('from', 0) + +arg('seeds', 1); i++) {
    const {state, ...r} = await run({root: arg('root', undefined), profile, seed: i, days: +arg('days', 45), trace: has('trace'), story: has('story')});
    console.log(JSON.stringify(r));
  }
}
