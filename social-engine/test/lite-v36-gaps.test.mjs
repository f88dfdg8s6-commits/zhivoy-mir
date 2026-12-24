// v3.6: проверки, которых не хватало — их отсутствие показали выжившие мутанты полного прогона. Каждая называет правило, а не строку кода.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {op, rev} from './helpers.mjs';
import {liteSetup} from './lite-helpers.mjs';
import {act, home, play, state, wait, world, yard} from './lite-v36-helpers.mjs';
import {town} from './lite-v36-town.mjs';
import {epochMs} from '../src/lite/time.js';
import {COMPANY, agrees, impression, invites} from '../src/lite/company.js';
import {accepts, effort, motiveOf} from '../src/lite/kindness.js';
import {keptDelta} from '../src/lite/obligations.js';
import {closenessProblems, courtshipPeriod} from '../src/lite/courtship.js';
import {reconsider} from '../src/social/appraise.js';

const H = 3_600_000, DAY = 24 * H;
const full = o => ({trust: 60, respect: 50, sympathy: 50, fear: 0, resentment: 0, irritation: 0, dislike: 0, cooperation: 50, attraction: 0, attachment: 0, romance: 0, love: 0, ...o});
const st = (id, keep = ['nina', 'vera']) => { const ctx = liteSetup(); return structuredClone(state(ctx, world(ctx, id, {keep}))); };
const feel = (s, x, y, o) => { (s.relations[x] ??= {})[y] = full(o); return s; };
const out = (kind, from, to, day, why) => ({kind, from, to, at_ms: day * DAY, ...(why ? {why} : {})});

test('C4: зовут провести время того, кто приятен; того, на кого злы или кого боятся, — нет', () => {
  const s = st('g-invite'), may = o => invites(feel(s, 'nina', 'vera', o), 'nina', 'vera', 30 * DAY);
  assert.ok(may({sympathy: 80}) > 0); assert.equal(may({sympathy: COMPANY.LIKES - 1}), 0);
  for (const k of ['resentment', 'dislike', 'irritation', 'fear']) assert.equal(may({sympathy: 90, [k]: 40}), 0, k);
});
test('C4: после двух отказов подряд больше не зовут; занятость — не отказ, а ответный шаг снимает запрет', () => {
  const s = feel(st('g-twice'), 'nina', 'vera', {sympathy: 80}), may = (...log) => { s.social_log = log; return invites(s, 'nina', 'vera', 60 * DAY); }, no = (d, why = 'own_wish') => out('npc_outing_declined', 'nina', 'vera', d, why);
  assert.ok(may(no(10)) > 0, 'один отказ — ещё не конец'); assert.equal(may(no(10), no(20)), 0);
  assert.ok(may(no(10, 'busy'), no(20, 'busy')) > 0); assert.ok(may(no(10), no(20), out('npc_outing', 'vera', 'nina', 30)) > 0);
});
test('C4: на приглашение могут ответить отказом — и симпатичному человеку, и всегда неприятному', () => {
  const s = st('g-agree'), share = o => { feel(s, 'vera', 'nina', o); let n = 0; for (let i = 0; i < 100; i++) n += agrees(s, 'vera', 'nina', (i + 0.5) / 100) ? 1 : 0; return n; };
  const liked = share({sympathy: 70}); assert.ok(liked > 30 && liked < 100, String(liked)); assert.ok(share({sympathy: 95}) > liked); assert.equal(share({sympathy: 30}), 0); assert.equal(share({sympathy: 90, resentment: 50}), 0);
});
test('C4: сотая встреча впечатляет меньше первой', () => {
  const s = feel(st('g-hundred'), 'nina', 'vera', {sympathy: 70}), seen = n => { s.social_log = Array.from({length: n}, (_, i) => out('npc_outing', 'nina', 'vera', i)); return n; };
  const key = Array.from({length: 40}, (_, i) => `k${i}`).find(k => impression({state: s, seed: 's', x: 'nina', y: 'vera', key: k}).q > 0.3); assert.ok(key, 'хорошей встречи не нашлось');
  const gain = n => { seen(n); return impression({state: s, seed: 's', x: 'nina', y: 'vera', key}).delta.sympathy; };
  assert.ok(gain(0) > 0); assert.ok(Math.abs(gain(1) - gain(0) / 2) < 0.02); assert.ok(gain(99) < gain(0) / 50);
});
test('B2: корысть — мотив только при выгоде; без дела, где нужен этот человек, помогают не из расчёта', () => {
  const s = feel(st('g-gain'), 'nina', 'vera', {sympathy: 50}), p = s.characters.nina.personality; p.temperament.warmth = 0.05; p.values = []; p.attachments = [];
  s.goals.nina = []; assert.notEqual(motiveOf(s, 'nina', 'vera'), 'gain');
  s.goals.nina = [{id: 'g', status: 'active', aim: {stages: [{id: 'p', requires: [{kind: 'help', who: 'vera'}]}]}, progress: {stage: 0, done: {}}}]; assert.equal(motiveOf(s, 'nina', 'vera'), 'gain');
});
test('B2: помощь от того, кого не выносят, боятся или кому не верят, не принимают', () => {
  const s = st('g-accept'), ok = o => accepts(feel(s, 'vera', 'nina', o), 'vera', 'nina'); s.characters.vera.personality.cognition.suspicion = 1;
  assert.equal(ok({}), true); for (const o of [{resentment: 45}, {dislike: 45}, {fear: 30}, {trust: 10}]) assert.equal(ok(o), false, JSON.stringify(o));
});
test('B2: мелочь удаётся всегда, настоящее дело — как выйдет, и усердие помогает', () => {
  const who = d => ({personality: {cognition: {diligence: d}}}), n = (d, r) => { let k = 0; for (let i = 0; i < 100; i++) k += effort(who(d), 'project', (i + 0.5) / 100) === r ? 1 : 0; return k; };
  assert.equal(effort(who(0), 'everyday', 0.999), 'succeeded'); assert.ok(n(0.1, 'failed') > 5 && n(0.1, 'partial') > 5); assert.ok(n(1, 'succeeded') > n(0, 'succeeded'));
});
test('D1: двадцатое исполненное обещание о том же ценится меньше первого; о другом — как первое', () => {
  const s = st('g-kept'), o = (id, what) => ({id, from: 'player', to: 'nina', kind: 'do', what, quote: what, made_ms: 0, status: 'open', history: []}), now = o('o99', 'починить кран');
  const worth = past => { s.obligations = [...past.map((w, i) => ({...o(`o${i}`, w), status: 'fulfilled'})), now]; return keptDelta(s, now, 1).delta.trust; };
  const first = worth([]); assert.ok(first > 0); assert.ok(worth(Array(19).fill('починить кран')) < first / 10); assert.equal(worth(Array(19).fill('отвезти письмо в порт')), first);
});
test('R2: признание, предложение или разрыв, оставшиеся в мыслях, вслух не сказаны', () => {
  for (const kind of ['confess_feelings', 'propose_closeness', 'break_up', 'flirt']) {
    assert.ok(closenessProblems({kind, quote: 'я тебя люблю'}, 'Подумал, что я тебя люблю').some(p => p.detected === 'not_said'), kind);
    assert.deepEqual(closenessProblems({kind, quote: 'я тебя люблю'}, 'Говорю: я тебя люблю'), [], kind);
  }
});
test('D2: подтверждённая повествованием доставка сообщена получателю — он знает содержание и от кого', () => {
  const ctx = liteSetup(), u = world(ctx, 'g-deliver', {keep: ['nina', 'vera', 'timur']}); yard(ctx, u, ['nina']);
  play(ctx, u, [act('promise', 'nina', 'Обещаю, передам Вере привет', {promise: {kind: 'deliver', recipient: 'vera', what: 'привет от Нины'}})]);
  yard(ctx, u, ['vera', {id: 'timur', distance: 'far'}], {id: 'y2'}); const before = state(ctx, u).cognition.memories.filter(m => m.npc === 'vera').length;
  const t = play(ctx, u, [], {text: 'Молчу и жду.', lines: ['*Вере передан привет от Нины.*']});
  ctx.narrator('record_outcome', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: t.turn_id, quote: 'Вере передан привет от Нины', obligation_id: 'o1', outcome: 'fulfilled'});
  const s = state(ctx, u), got = s.cognition.memories.filter(m => m.npc === 'vera').slice(before); assert.equal(s.obligations[0].status, 'fulfilled');
  assert.ok(got.some(m => m.kind === 'statement' && m.source === 'player'), JSON.stringify(got)); assert.ok(!s.cognition.memories.some(m => m.npc === 'nina' && m.claim.predicate === 'delivered'));
});
test('A3: десять возмещений за минуту — одно; пересмотр решения требует возмещений, между которыми прошло время', () => {
  const s = st('g-amends'), run = gap => {
    s.decisions = [{id: 'd1', npc: 'nina', subject: 'player', kind: 'no_contact', scope: 'durable', status: 'active', created_turn_seq: 0, reopen: {permanent: false, min_amends_scenes: 2, max_resentment: 100, min_trust: 0}}];
    const repairs = Array.from({length: 10}, (_, i) => ({kind: 'make_amends', turn_seq: i + 1, scene_seq: i + 1})); s.turn_order = repairs.map(r => `t${r.turn_seq}`); s.turns = Object.fromEntries(repairs.map((r, i) => [`t${r.turn_seq}`, {id: `t${r.turn_seq}`, seq: r.turn_seq, started_ms: i * gap}]));
    s.characters.nina.personality.grudge.forgiveness = 1; return reconsider({state: s, npc: s.characters.nina, actorId: 'player', rel: full({}), rng: () => 0, turnSeq: 11, sceneSeq: 11, newRepairs: repairs}).revoked.length; };
  assert.equal(run(6_000), 0); assert.equal(run(DAY), 1);
});
test('B1: в одиночку дело занимает сутки свободных часов, а не одну минуту', () => {
  const ctx = liteSetup(), aim = {stages: [{id: 'p', label: 'починить насос', requires: [{kind: 'help', who: 'vera', label: 'помочь починить насос'}]}], outcome: {subject: 'gleb', predicate: 'repaired', value: 'насос'}};
  const u = world(ctx, 'g-alone', {keep: ['gleb', 'vera'], patch: {gleb: c => { c.personality.cognition.diligence = 0.9; c.personality.goals = [{id: 'pump', text: 'Починить насос', priority: 5, aim}]; }, vera: c => { c.personality.temperament.warmth = 0; c.relations = {...c.relations, gleb: {trust: 10, sympathy: 5, dislike: 80, resentment: 80}}; }}});
  home(ctx, u); let from = null, to = null;
  for (let d = 0; d < 60 && to === null; d++) { wait(ctx, u, 8); const p = state(ctx, u).goals.gleb.find(x => x.id === 'pump').progress; if (from === null && p.effort_h?.['p:0']) from = d; if (p.done['p:0']) to = d; }
  assert.ok(from !== null && to !== null); assert.ok(to - from >= 3, `начал в периоде ${from}, закончил в ${to}`);
});
test('C1: кто в это время был на встрече в другом месте, чужого флирта не видел', () => {
  const love = o => c => { c.age = 30; c.personality.social.romance_openness = 0.9; c.personality.social.sociability = 1; c.personality.cognition.discretion = 0; c.relations = {...c.relations, [o]: full({sympathy: 70, attraction: 80, romance: 75})}; };
  const ctx = liteSetup(), u = town(ctx, 'g-eyes', {patch: {gleb: love('lera'), lera: love('gleb'), nina: c => { c.personality.social.sociability = 1; }}, places: list => list.map(P => ({...P, associated_npcs: P.id === 'flat_gleb' ? ['gleb', 'lera', 'nina'].map(id => ({id, role: 'lives', rest: '03:00-04:00'})) : (P.associated_npcs ?? []).filter(a => !['gleb', 'lera', 'nina'].includes(a.id))}))});
  home(ctx, u); wait(ctx, u, 24); const s = state(ctx, u), period = 5, from = period * 8 * H, to = from + 2 * H; assert.ok(epochMs(s) >= 0);
  const run = (busy, i) => courtshipPeriod({state: structuredClone(s), seed: `e${i}`, period, met: ['gleb|lera'], meetings: [{pair: 'gleb|lera', place_id: 'flat_gleb', from, to}, ...(busy ? [{pair: 'nina|vera', place_id: 'flat_vera', from, to}] : [])]});
  const seen = busy => { let n = 0; for (let i = 0; i < 80; i++) n += (JSON.stringify(run(busy, i)).match(/"npc":"nina"[^{}]*"claim":\{"subject":"(?:gleb|lera)","predicate":"flirted"/g) ?? []).length; return n; };
  assert.ok(seen(false) > 0, 'проверка пустая: Нина и дома ничего не заметила'); assert.equal(seen(true), 0);
});
