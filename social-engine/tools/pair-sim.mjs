// Двое взрослых знакомых с заданной открытостью: доходит ли до чувств, пары и расставания (docs/AUDIT_V36.md, «Романтика»).
//   node tools/pair-sim.mjs --openness 0.15 --from 0 --seeds 20 --days 365 [--other 0.8] [--couple] [--term 365]
// Вкусы, теплота и вспыльчивость случайны от номера; отклик друг на друга движок определяет сам. --couple — начать с готовой пары
// (чувства 55, симпатия 65) и смотреть, держится ли она. Порогов и чувств инструмент по ходу прогона не трогает.
// --term N — наблюдать каждую пару ровно N дней с её начала (готовую — с первого дня, сложившуюся — со дня, когда сложилась):
// иначе пара 351-го дня «выдерживает» год, прожив вместе две недели. В ответе: formed, lasted (дней) и together (дожила ли до срока).
import {load} from './social-sim.mjs';
import {seededRandom} from '../src/util.js';

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i < 0 ? d : process.argv[i + 1]; };
const openness = +arg('openness', 0.5), days = +arg('days', 365), from = +arg('from', 0), couple = process.argv.includes('--couple'), other = +arg('other', openness), term = +arg('term', 0);
const M = await load(undefined), LIKES = ['музыка', 'рыбалка', 'футбол', 'книги', 'танцы', 'карты', 'тишина', 'готовка', 'прогулки'];
for (let i = from; i < from + +arg('seeds', 10); i++) {
  const sc = M.scenario(), r = seededRandom(`pair:${i}`), u = `pair-${i}`, u2 = (a, b) => Math.round((a + (b - a) * r()) * 100) / 100;
  const chars = sc.characters.filter(c => ['player', 'vera', 'gleb'].includes(c.id));
  for (const c of chars) {
    c.age = 30 + Math.floor(20 * r()); delete c.relations; if (!c.personality) continue;
    const p = c.personality, mine = LIKES.map(x => [r(), x]).sort((a, b) => a[0] - b[0]).map(x => x[1]);
    c.gender = c.id === 'vera' ? 'ж' : 'м'; p.attachments = []; p.goals = []; p.preferences = {likes: mine.slice(0, 3), dislikes: mine.slice(3, 5)};
    for (const k of ['warmth', 'volatility', 'assertiveness']) p.temperament[k] = u2(0.2, 0.8);
    p.conflict_tolerance = u2(0.2, 0.8); const likes = [c.id === 'vera' ? 'м' : 'ж'];
    Object.assign(p.social, {sociability: 0.5, romance_openness: c.id === 'vera' ? openness : other, interested_in: likes, attracted_to: likes, desire: 0.5, needs_bond: 0.5, circles: ['двор']});
    c.relations = {[c.id === 'vera' ? 'gleb' : 'vera']: couple ? {sympathy: 65, trust: 60, romance: 55, attachment: 35, love: 30, attraction: 40} : {sympathy: 50, trust: 45}};
  }
  const ctx = M.L.liteSetup(), room = {id: 'room', title: 'Комната игрока', kind: 'съёмная комната', noise_base: 0.1, rhythm: [{when: '00:00-24:00', busy: 0}], figures: [], happenings: []};
  ctx.owner('import_universe', {operation_id: M.H.op(), universe: {...sc.universe, universe_id: u, title: `Двое ${i}`, rules: 'lite-3.6', calendar: {start: '2026-12-02T08:00'}}, characters: chars, places: [room]});
  ctx.narrator('set_scene', {operation_id: M.H.op(), universe_id: u, expected_revision: M.H.rev(ctx, u), scene: {id: 's', title: 'room', publicness: 'private', noise: 0.1, location: 'Комната игрока', place_id: 'room', present: [{id: 'player', distance: 'near'}]}});
  const seed = ctx.engine.store.seed(u), s = structuredClone(ctx.engine.store.universe(u).state), emit = (type, payload) => M.red.reduce(s, {type, payload});
  if (couple) emit('courtship_period', {period: 0, court: {origin: 'начало', closeness: {created: [], updates: [], marks: [], bonds: [{kind: 'couple', a: 'gleb', b: 'vera', status: 'active', agreement: 'unspoken'}]}}});
  let max = 0, top = 0; // top — самое сильное чувство vera (той, чья открытость задана --openness)
  let formed = couple ? 1 : null, lasted = null;
  for (let d = 1; term ? (formed ? d < formed + term && lasted === null : d <= days) : d <= days; d++) { M.tm.advanceLite({state: s, hours: 24, seed, emit, wait: true}); if (term) { const b = (s.bonds ?? []).filter(q => q.kind === 'couple').at(-1); if (b?.status === 'active') formed ??= d; if (b?.status === 'ended' && lasted === null) lasted = d - formed; } max = Math.max(max, Math.min(M.hearts.feelings(s, 'vera', 'gleb').romance, M.hearts.feelings(s, 'gleb', 'vera').romance)); top = Math.max(top, M.hearts.feelings(s, 'vera', 'gleb').romance); }
  const n = {}, day = {}; for (const e of s.social_log) { n[e.kind] = (n[e.kind] ?? 0) + 1; day[e.kind] ??= Math.floor((e.period ?? 0) / 3) + 1; }
  const R = (x, y) => M.hearts.respond({state: s, seed, x, y, dim: 'romance'}), end = (s.bonds ?? []).find(b => b.status === 'ended');
  console.log(JSON.stringify({i, openness, ...(term ? {formed, lasted: formed ? lasted ?? term : null, together: formed ? lasted === null : null} : {}), R: [R('vera', 'gleb'), R('gleb', 'vera')], both_max: Math.round(max), love: Math.round(top), flirt: n.npc_flirt ?? 0, date: n.npc_date ?? 0, first_date: day.npc_date, couple: n.npc_couple ?? 0, first_couple: day.npc_couple, breakup: n.npc_breakup ?? 0, first_breakup: day.npc_breakup, why: end?.reason, quarrels: n.npc_quarrel ?? 0, outings: n.npc_outing ?? 0}));
}
