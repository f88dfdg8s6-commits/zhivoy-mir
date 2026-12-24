// Разные наборы людей: зависит ли жизнь мира от десяти знакомых характеров (docs/AUDIT_V36.md, «Романтика и дружба»).
//   node tools/cast-sim.mjs --cast random --from 0 --seeds 1 --days 365 [--root <каталог сборки>]
// cast: random — взрослые со случайными характерами, предпочтениями, кругами и началом; fixed — прежние десять;
//       order — прежние десять, созданные в другом порядке; ids — прежние десять под другими идентификаторами.
// Характеры выбираются до прогона генератором от номера набора: ни порогов, ни чувств здесь не задают.
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import {load} from './social-sim.mjs';
import {seededRandom} from '../src/util.js';

const AGE = {vera: 34, gleb: 36, alla: 33, timur: 29, nina: 41, stas: 45, lera: 24, pavel: 58, zoya: 38, kirill: 31};
const LIKES = ['музыка', 'рыбалка', 'футбол', 'книги', 'танцы', 'машины', 'карты', 'тишина', 'порядок', 'сплетни', 'готовка', 'прогулки'];
const VALUES = {honesty: [['betray', 'lie_exposed'], ['keep_promise']], order: [['invade_space'], ['help']], care: [['mock'], ['help']], respect: [['insult'], []], freedom: [['threaten'], []], loyalty: [['betray'], ['keep_promise']], work: [['break_promise'], ['help']], fun: [[], ['joke']]};
const STARTS = ['strangers', 'mixed', 'close'];

function randomise(chars, i) {
  const r = seededRandom(`cast:${i}`), u = (a, b) => Math.round((a + (b - a) * r()) * 100) / 100, pick = (l, n) => [...l].map(x => [r(), x]).sort((a, b) => a[0] - b[0]).slice(0, n).map(x => x[1]);
  const npcs = chars.filter(c => c.personality), start = STARTS[i % 3];
  for (const c of npcs) {
    const p = c.personality;
    c.age = Math.floor(22 + 43 * r()); c.gender = r() < 0.5 ? 'ж' : 'м';
    for (const k of Object.keys(p.temperament)) p.temperament[k] = u(0.05, 0.95);
    p.values = pick(Object.keys(VALUES), 2).map(id => ({id, weight: u(0.4, 0.9), violated_by: VALUES[id][0], upheld_by: VALUES[id][1]}));
    const all = pick(LIKES, 5); p.preferences = {likes: all.slice(0, 3), dislikes: all.slice(3)};
    const holds = u(0.1, 0.9); p.grudge = {holds, forgiveness: Math.round((1 - holds) * 100) / 100, permanent_on: r() < 0.3 ? ['betray'] : []};
    p.conflict_tolerance = u(0.1, 0.9); p.reputation_sensitivity = u(0.1, 0.9);
    for (const k of ['curiosity', 'suspicion', 'diligence', 'discretion', 'gossip', 'credulity']) p.cognition[k] = u(0.1, 0.9);
    const o = r(), other = c.gender === 'ж' ? 'м' : 'ж', by = o < 0.8 ? [other] : o < 0.9 ? [c.gender] : ['м', 'ж'];
    Object.assign(p.social, {sociability: u(0.1, 0.95), romance_openness: r() < 0.1 ? 0 : u(0.1, 0.95), interested_in: by, attracted_to: by, desire: u(0.1, 0.9), needs_bond: u(0.1, 0.9)});
    p.attachments = []; p.goals = []; delete c.relations;
  }
  if (start !== 'strangers') for (const c of npcs) for (const o of npcs) if (o !== c && r() < (start === 'close' ? 0.6 : 0.25)) {
    const s = Math.floor(25 + 55 * r()); (c.relations ??= {})[o.id] = {sympathy: s, trust: Math.floor(20 + 55 * r()), ...(s < 35 ? {irritation: 20, dislike: 25} : {})};
  }
  return start;
}
/** Те же люди под другими идентификаторами: замена во всём, что на них ссылается. */
const rename = (x, m) => JSON.parse(JSON.stringify(x), (k, v) => typeof v === 'string' && m[v] ? m[v] : v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).map(([q, w]) => [m[q] ?? q, w])) : v);

export async function runCast({root, cast, seed: i, days}) {
  const M = await load(root), sc = M.scenario(), funnel = {};
  let chars = sc.characters, places = M.town.TOWN(), start = 'cards', names = Object.fromEntries(Object.keys(AGE).map(x => [x, x]));
  for (const c of chars) { c.age = AGE[c.id] ?? 30; if (c.personality) Object.assign(c.personality.social, {attracted_to: [...c.personality.social.interested_in], desire: 0.5, needs_bond: 0.5}); }
  if (cast === 'random') start = randomise(chars, i);
  if (cast === 'order') { const r = seededRandom(`order:${i}`); chars = chars.map(c => [r(), c]).sort((a, b) => a[0] - b[0]).map(x => x[1]); }
  if (cast === 'ids') { const r = seededRandom(`ids:${i}`), free = Object.keys(AGE).map((x, n) => [r(), `n${n}`]).sort((a, b) => a[0] - b[0]).map(x => x[1]); const m = Object.fromEntries(Object.keys(AGE).map((x, n) => [x, free[n]])); chars = rename(chars, m); places = rename(places, m); names = Object.fromEntries(Object.entries(m).map(([a, b]) => [b, a])); }
  const u = `${cast === 'order' ? 'fixed' : cast}-${i}`, ctx = M.L.liteSetup();
  const room = {id: 'room', title: 'Комната игрока', kind: 'съёмная комната', noise_base: 0.1, rhythm: [{when: '00:00-24:00', busy: 0}], figures: [], happenings: []};
  ctx.owner('import_universe', {operation_id: M.H.op(), universe: {...sc.universe, universe_id: u, title: `Набор ${u}`, rules: 'lite-3.6', calendar: {start: '2026-12-02T08:00'}}, characters: chars, places: [...places.filter(p => p.id !== 'room'), room]});
  ctx.narrator('set_scene', {operation_id: M.H.op(), universe_id: u, expected_revision: M.H.rev(ctx, u), scene: {id: 's', title: 'room', publicness: 'private', noise: 0.1, location: 'Комната игрока', place_id: 'room', present: [{id: 'player', distance: 'near'}]}});
  const seed = ctx.engine.store.seed(u), s = structuredClone(ctx.engine.store.universe(u).state), emit = (type, payload) => M.red.reduce(s, {type, payload});
  if (M.trace) M.trace.traceTo((k, n) => { funnel[k] = (funnel[k] ?? 0) + n; });
  const out = [], marks = [45, 180, 365].filter(d => d <= days), ids = Object.values(s.characters).filter(c => c.kind === 'npc').map(c => c.id).sort();
  const first = {}, watch = d => { for (const a of ids) for (const b of ids) { if (a === b || !M.hearts.romantic(s.characters[a], s.characters[b])) continue; const f = M.hearts.feelings(s, a, b), k = `${a}>${b}`; for (const t of [15, 25, 45]) if (f.romance >= t) (first[k] ??= {})[t] ??= d; } };
  for (let d = 1; d <= days; d++) { M.tm.advanceLite({state: s, hours: 24, seed, emit, wait: true}); if (d % 5 === 0) watch(d); if (marks.includes(d)) out.push({day: d, pairs: pairsOf(d)}); }
  if (M.trace) M.trace.traceTo(null);
  function pairsOf() {
    const n = {}; for (const e of s.social_log) if (e.to && s.characters[e.from]?.kind === 'npc' && s.characters[e.to]?.kind === 'npc') { const k = [e.from, e.to].sort().join('|'); (n[k] ??= {})[e.kind] = (n[k][e.kind] ?? 0) + 1; }
    return ids.flatMap((a, i) => ids.slice(i + 1).map(b => {
      const side = (x, y) => { const f = M.hearts.feelings(s, x, y), R = Object.fromEntries(['romance', 'love', 'attachment', 'attraction'].map(dim => [dim, M.hearts.respond({state: s, seed, x, y, dim})]));
        return {f: Object.fromEntries(['sympathy', 'trust', 'irritation', 'resentment', 'dislike', 'romance', 'attraction', 'attachment', 'love'].map(k => [k, Math.round(f[k] ?? 0)])), R, open: M.hearts.romantic(s.characters[x], s.characters[y])}; };
      return {a: names[a] ?? a, b: names[b] ?? b, ab: side(a, b), ba: side(b, a), n: n[`${a}|${b}`] ?? {}, closed: s.decisions.some(q => q.status === 'active' && [a, b].includes(q.npc) && [a, b].includes(q.subject)), bond: (s.bonds ?? []).filter(q => q.kind === 'couple' && [q.a, q.b].includes(a) && [q.a, q.b].includes(b)).map(q => q.status)};
    }));
  }
  return {cast, seed: i, start, days, people: ids.map(x => { const p = s.characters[x].personality; return {id: names[x] ?? x, sociability: p.social.sociability, openness: p.social.romance_openness, warmth: p.temperament.warmth, age: s.characters[x].age}; }), snapshots: out, first, funnel, log: s.social_log.filter(e => ['npc_couple', 'npc_breakup', 'npc_date', 'npc_closeness', 'npc_quarrel', 'npc_resolve', 'npc_apologized'].includes(e.kind)).map(e => ({day: Math.floor(e.period / 3 + 1), kind: e.kind, from: names[e.from] ?? e.from, to: names[e.to] ?? e.to, ...(e.step ? {step: e.step, answer: e.answer} : {}), ...(e.over ? {over: e.over} : {}), ...(e.basis && e.kind === 'npc_quarrel' ? {basis: e.basis} : {})}))};
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i < 0 ? d : process.argv[i + 1]; };
  for (let i = +arg('from', 0); i < +arg('from', 0) + +arg('seeds', 1); i++) console.log(JSON.stringify(await runCast({root: arg('root', undefined), cast: arg('cast', 'random'), seed: i, days: +arg('days', 45)})));
}
