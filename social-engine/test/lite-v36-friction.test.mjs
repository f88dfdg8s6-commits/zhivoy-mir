// v3.6: ссоры из-за настоящего повода (src/lite/friction.js). Находка собственной проверки после аудита: без повода и характера
// новой ссоры не бывает, но и «никогда» — тоже тупик: у начавших нейтрально ссора прежде была арифметически недоступна.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {FRICTION, aftermath, grievance, regrets, speaksUp} from '../src/lite/friction.js';
import {run} from '../tools/social-sim.mjs';
import {liteSetup} from './lite-helpers.mjs';
import {home, set, state, wait, world} from './lite-v36-helpers.mjs';

const P = 8 * 3_600_000, at = p => (p + 1) * P;
const st = (log = [], rels = {}) => ({social_log: log, relations: rels, characters: {vera: {}, stas: {}, gleb: {}}});
const why = (log, extra = {}) => grievance({state: st(log, {vera: {gleb: {sympathy: 70}, stas: {sympathy: 50}}}), events: [], x: 'vera', y: 'stas', at_ms: at(30), ...extra});
const npc = (t = {}, p = {}) => ({personality: {temperament: {volatility: 0.5, assertiveness: 0.5, warmth: 0.5, ...t}, conflict_tolerance: 0.5, grudge: {holds: 0.5}, ...p}});

test('повод — только то, что человек сам пережил от этого человека, и недавно; занятость и чужая беда — не обида', () => {
  assert.equal(why([]), null);
  assert.deepEqual(why([{kind: 'npc_gave_up_waiting', from: 'vera', to: 'stas', obligation: 'o1', period: 29}]), {over: 'let_down', cause: 'promise:o1'});
  assert.equal(why([{kind: 'npc_gave_up_waiting', from: 'vera', to: 'stas', obligation: 'o1', period: 20}]), null, 'через три дня остыла');
  assert.equal(why([{kind: 'npc_gave_up_waiting', from: 'stas', to: 'vera', obligation: 'o1', period: 29}]), null, 'подвела она, а не её');
  assert.equal(why([{kind: 'npc_gave_up_waiting', from: 'gleb', to: 'stas', obligation: 'o1', period: 29}]), null, 'подвели другого');
  assert.equal(why([{kind: 'npc_opinion', from: 'stas', to: 'vera', about: 'gleb', tone: 'bad', period: 29}]).over, 'bad_word');
  assert.equal(why([{kind: 'npc_opinion', from: 'stas', to: 'gleb', about: 'gleb', tone: 'bad', period: 29}]), null, 'сказано не ей — она этого не слышала');
  const no = (p, w = 'own_wish', from = 'vera') => ({kind: 'npc_outing_declined', from, to: from === 'vera' ? 'stas' : 'vera', why: w, period: p});
  assert.equal(why([no(29)]), null, 'один отказ — не повод');
  assert.equal(why([no(20), no(29)]).over, 'always_no'); assert.equal(why([no(20), no(29, 'busy')]), null); assert.equal(why([no(20, 'own_wish', 'stas'), no(29, 'own_wish', 'stas')]), null, 'отказывала сама');
  assert.equal(why([], {sour: true}).over, 'sour_talk');
});
test('один повод — одна ссора; привычная вражда с третьим — одна беда, а не новая каждую неделю', () => {
  const lapse = {kind: 'npc_help_lapsed', from: 'stas', to: 'vera', obligation: 'o1', period: 28}, tiff = {kind: 'npc_quarrel', from: 'vera', to: 'stas', cause: 'promise:o1', period: 29};
  assert.ok(why([lapse])); assert.equal(why([lapse, tiff]), null); assert.equal(why([lapse, {...lapse, kind: 'npc_gave_up_waiting', from: 'vera', to: 'stas', period: 29}, tiff]), null, 'то же обещание другими словами');
  const feud = p => ({kind: 'npc_quarrel', from: 'gleb', to: 'vera', period: p}), g = why([feud(20)], {at_ms: at(20)});
  assert.equal(g.over, 'bad_day'); assert.equal(why([feud(29)]).over, 'bad_day'); assert.equal(why([feud(20), {kind: 'npc_quarrel', from: 'vera', to: 'stas', cause: g.cause, over: 'bad_day', period: 21}, feud(29)]), null);
  assert.equal(why([{...lapse, period: 28}, {...tiff, period: 1}]), null, 'повод, из-за которого уже ссорились, старым не перестаёт быть использованным');
  assert.equal(why([{kind: 'npc_quarrel', from: 'vera', to: 'stas', cause: g.cause, over: 'bad_day', period: 1}, {...feud(299)}], {at_ms: at(300)}), null, 'через сто суток та же вражда — та же беда');
});
test('выскажется ли — дело характера и отношения: спокойный молчит чаще, приятному прощают больше, обещание весит больше плохого дня', () => {
  const hot = npc({volatility: 0.9, assertiveness: 0.9}, {conflict_tolerance: 0.1}), calm = npc({volatility: 0.1, assertiveness: 0.2}, {conflict_tolerance: 0.9}), r = {sympathy: 50};
  assert.ok(speaksUp(hot, r, 'let_down') > 4 * speaksUp(calm, r, 'let_down')); assert.ok(speaksUp(hot, {sympathy: 90}, 'let_down') < speaksUp(hot, r, 'let_down'));
  assert.ok(speaksUp(hot, r, 'let_down') > speaksUp(hot, r, 'bad_day')); assert.ok(speaksUp(calm, r, 'bad_day') < 0.05); assert.equal(Object.values(FRICTION.WEIGHT).every(w => w > 0 && w < 1), true);
  assert.ok(aftermath(hot, true).irritation > aftermath(hot, false).irritation); assert.equal(aftermath(npc({}, {grudge: {holds: 0}}), true).resentment, 0, 'незлопамятный обиды не держит');
  assert.equal(regrets(npc(), {sympathy: 40, resentment: 0}), 0); assert.equal(regrets(npc(), {sympathy: 80, resentment: 60}), 0); assert.ok(regrets(npc({warmth: 0.9}), {sympathy: 80, resentment: 5}) > regrets(npc({warmth: 0.1}), {sympathy: 80, resentment: 5}));
});
test('жизнь: начав нейтрально, люди могут поссориться — из-за записанного повода, с последствиями; кто дорог, с тем мирятся сами', async () => {
  const all = [];
  for (const [profile, seed] of [['strangers', 0], ['strangers', 1], ['strangers', 2], ['ordinary', 0]]) all.push(await run({profile, seed, days: 120, story: true}));
  const q = all.flatMap(r => r.log.filter(e => e.kind === 'npc_quarrel' && e.over !== 'hostility').map(e => ({...e, r})));
  assert.ok(q.some(e => e.r.profile === 'strangers'), 'за 120 суток в трёх мирах никто из начавших незнакомцами не поссорился — тупик');
  assert.ok(q.length < 60, `ссоры без повода: ${q.length}`);
  for (const e of q) { assert.ok(FRICTION.WEIGHT[e.over], 'повод записан'); assert.equal(e.r.log.filter(w => w.kind === 'npc_quarrel' && w.cause === e.cause).length, 1, 'один повод — дважды'); }
  const made = all.flatMap(r => r.log.filter(e => e.kind === 'npc_apologized').map(a => [a, r]));
  assert.ok(made.length > 0, 'никто ни с кем не помирился');
  for (const [a, r] of made) assert.ok(r.log.some(e => e.kind === 'npc_quarrel' && e.period <= a.period && [e.from, e.to].includes(a.from) && [e.from, e.to].includes(a.to)), 'мирится тот, кто ссорился');
});
test('в жизни мира решает характер: вспыльчивая ссорится чаще терпеливой в тех же мирах, и отношение от ссоры портится', () => {
  const run2 = patch => { let n = 0, worse = 0;
    for (let i = 0; i < 8; i++) {
      const ctx = liteSetup(), u = world(ctx, `tiff${i}`, {keep: ['vera', 'stas'], patch: {vera: c => { set('relations.stas', {sympathy: 55, trust: 50, irritation: 0, resentment: 0})(c); c.personality.temperament.warmth = 0.05; patch(c); }, stas: c => { set('relations.vera', {sympathy: 55, trust: 50})(c); }}});
      home(ctx, u); let was, e; const irr = () => state(ctx, u).relations.vera?.stas?.irritation ?? 0;
      for (let d = 0; d < 45 && !e; d++) { was = irr(); wait(ctx, u, 24); e = state(ctx, u).social_log.find(x => x.kind === 'npc_quarrel' && x.from === 'vera'); }
      if (!e) continue; n++;
      if (irr() - was > 10) worse++; // столько за сутки даёт только ссора: неприятный разговор — не больше пяти
    } return [n, worse]; };
  const [hot, worse] = run2(c => { c.personality.temperament.volatility = 0.95; c.personality.temperament.assertiveness = 0.95; c.personality.conflict_tolerance = 0.05; });
  const [calm] = run2(c => { c.personality.temperament.volatility = 0.05; c.personality.temperament.assertiveness = 0.1; c.personality.conflict_tolerance = 0.95; });
  assert.ok(hot > calm, `вспыльчивая ${hot}, терпеливая ${calm}`); assert.ok(worse > 0, 'ссора ничего не изменила');
});
