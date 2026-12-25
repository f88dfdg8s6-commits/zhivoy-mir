// v3.6: дружба не наступает сама. «Удачный» разговор — тот, что удался, а не всякий; повторённое мнение — не новость;
// равнодушие, неприязнь, вражда и конец общения достижимы так же, как дружба (docs/AUDIT_V36.md, «Дружба»).
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {BAD_AT, GOOD_AT, NEUTRAL, SOUR_AT, TALK, shuns, talkMood, talkWeight} from '../src/lite/talk.js';
import {confirmDeed} from '../src/lite/deeds.js';
import {likesGender, ownWish, pull, respond, romantic} from '../src/lite/hearts.js';
import {apart} from '../src/lite/friction.js';
import {seededRandom} from '../src/util.js';
import {runCast} from '../tools/cast-sim.mjs';
import {liteSetup} from './lite-helpers.mjs';
import {act, home, play, state, wait, world, yard} from './lite-v36-helpers.mjs';

const T = (warmth = 0.5, volatility = 0.4) => ({warmth, volatility}), R = (sympathy = NEUTRAL, x = {}) => ({sympathy, resentment: 0, dislike: 0, ...x});
const share = o => { const rng = seededRandom('доля'); let g = 0, b = 0; for (let i = 0; i < 4000; i++) { const m = talkMood({comp: 0, T: T(), r: R(), ...o, roll: rng()}); g += m > GOOD_AT; b += m < BAD_AT; } return [g / 4000, b / 4000]; };

test('болтовня чужих людей обычно ничего не меняет: удачной и неприятной она бывает одинаково редко', () => {
  const [good, bad] = share({}); assert.ok(good < 0.1, String(good)); assert.ok(Math.abs(good - bad) < 0.03, `${good} ${bad}`);
  assert.equal(talkMood({comp: 0, T: T(), r: R(), roll: 0.5}), 0); assert.equal(GOOD_AT, -BAD_AT); assert.ok(SOUR_AT < BAD_AT);
});
test('приятное и неприятное решают вкусы, теплота и отношение — в обе стороны', () => {
  const like = share({comp: 0.8, r: R(70)}), dull = share({comp: -0.6, r: R(35), T: T(0.2)}); assert.ok(like[0] > 0.6 && like[1] < 0.01, String(like)); assert.ok(dull[1] > 0.6 && dull[0] < 0.01, String(dull));
  assert.ok(share({r: R(50, {resentment: 60})})[1] > 0.7);
});
test('сотня бесед о погоде — не дружба навек', () => { let s = 0; for (let i = 0; i < 100; i++) s += TALK.GOOD.sympathy * talkWeight(i); assert.ok(s < 16, String(s)); });
test('повторённое мнение — не новость: то же о том же от того же второй раз не говорится', async () => {
  const ctx = liteSetup(), u = world(ctx, 'said'); home(ctx, u); wait(ctx, u, 24 * 60); const last = {}; let n = 0;
  for (const e of state(ctx, u).social_log.filter(x => x.kind === 'npc_opinion')) { const k = `${e.from}>${e.to}:${e.about}`; assert.notEqual(last[k], e.tone, `${k} ${e.tone} повторено`); last[k] = e.tone; n++; }
  assert.ok(n > 10, String(n));
});
test('к тому, на кого злы, в гости не ходят; прекратившие общение не заговаривают', () => {
  assert.ok(shuns(R(50, {resentment: 55}))); assert.ok(shuns(R(30, {irritation: 60}))); assert.ok(!shuns(R(45, {irritation: 60}))); assert.ok(!shuns(R(30)));
  const ctx = liteSetup(), u = world(ctx, 'over', {keep: ['nina', 'vera']}); home(ctx, u);
  ctx.engine.mutate({id: 'owner', role: 'owner', universes: '*'}, {operation_id: 'over-1', universe_id: u, expected_revision: ctx.engine.store.universe(u).revision}, (s, emit) => { emit('mutual_period', {mutual: {origin: 'проба', decisions_created: [{npc: 'nina', subject: 'vera', kind: 'no_contact', scope: 'durable', reopen: {permanent: true}}]}}); return {}; });
  wait(ctx, u, 24 * 60); const l = state(ctx, u).social_log.filter(e => [e.from, e.to].includes('nina') && [e.from, e.to].includes('vera')); assert.deepEqual(l.map(e => e.kind), []);
});
test('через год возможны и дружба, и равнодушие, и неприязнь, и разрыв: никто не становится другом всем', async () => {
  const seen = {friends: 0, even: 0, cold: 0, foes: 0}; let pairs = 0;
  for (const seed of [0, 1, 2]) { const r = await runCast({cast: 'random', seed, days: 180}); for (const q of r.snapshots.at(-1).pairs) { pairs++;
    const lo = Math.min(q.ab.f.sympathy, q.ba.f.sympathy), bad = Math.max(q.ab.f.resentment, q.ab.f.dislike, q.ba.f.resentment, q.ba.f.dislike); seen[bad >= 40 ? 'foes' : lo >= 60 ? 'friends' : lo >= 45 ? 'even' : 'cold']++; } }
  for (const [k, n] of Object.entries(seen)) assert.ok(n > 0, `${k}: ${JSON.stringify(seen)}`); assert.ok(seen.friends < pairs / 2, JSON.stringify(seen));
});
test('«ж», «женский» и female — одно и то же: разнобой в карточках не отменяет чувств, а чужое слово остаётся чужим', () => {
  assert.ok(likesGender(['female'], 'ж')); assert.ok(likesGender(['Мужской'], 'male')); assert.ok(!likesGender(['ж'], 'м')); assert.ok(!likesGender(['агендер'], 'ж')); assert.ok(likesGender(['агендер'], 'агендер')); assert.ok(!likesGender(undefined, 'ж'));
  const c = (id, gender, likes) => ({id, gender, age: 30, personality: {attachments: [], social: {romance_openness: 0.5, interested_in: likes}}}); assert.ok(romantic(c('a', 'м', ['female']), c('b', 'ж', ['м'])));
});
test('без сознания — не свидетель: исход помощи знает только тот, кто мог его видеть', () => {
  const ctx = liteSetup(), u = world(ctx, 'eyes', {keep: ['nina', 'vera', 'timur']}); yard(ctx, u, ['nina', 'vera', 'timur']); play(ctx, u, [act('help', 'nina', 'Помогаю Нине донести сумки', {outcome: 'attempted'})]);
  const s = structuredClone(state(ctx, u)), deed = s.deeds.at(-1); assert.ok(deed?.observers.includes('vera'), JSON.stringify(deed)); const who = () => confirmDeed({state: s, deed, outcome: 'succeeded', witnesses: ['nina', 'vera']}).appraisals.map(a => a.npc);
  assert.ok(who().includes('vera')); s.characters.vera.status = 'unconscious'; assert.ok(!who().includes('vera'));
});
// ---------- Чувства: пороги, до которых обычный человек дойти не мог ----------
const two = (open = 0.5) => ({id: 'чувства', characters: Object.fromEntries([['a', 'м', 'ж'], ['b', 'ж', 'м']].map(([id, gender, likes]) => [id, {id, gender, kind: 'npc', status: 'alive', age: 30, name: id, personality: {temperament: {warmth: 0.5, assertiveness: 0.5, volatility: 0.3}, preferences: {likes: [], dislikes: []}, values: [], attachments: [], reputation_sensitivity: 0.3, cognition: {discretion: 0.5},
  social: {romance_openness: open, desire: 0.5, sociability: 0.5, needs_bond: 0.5, interested_in: [likes], attracted_to: [likes], circles: []}}}])), relations: {}, decisions: [], closeness: [], bonds: [], hearts: {}, history: {}, social_log: [], clock: {social_ms: 0, scene_seq: 1}, turns: {}, turn_order: []});
const full = x => ({sympathy: 60, trust: 60, irritation: 0, resentment: 0, dislike: 0, fear: 0, attraction: 0, romance: 0, love: 0, attachment: 0, ...x});
const seedWith = (s, lo, hi) => { for (let i = 0; i < 5000; i++) { const R = respond({state: s, seed: `s${i}`, x: 'a', y: 'b', dim: 'romance'}); if (R >= lo && R <= hi) return [`s${i}`, R]; } assert.fail(`отклика от ${lo} до ${hi} не бывает ни у кого`); };
/** Много свиданий подряд: чувство a к b после каждого. */
function dates(s, seed, n, q = 0.4) { const f = full({romance: 5}); s.relations.a = {b: f}; const out = []; for (let i = 0; i < n; i++) { s.hearts['a>b'] = {date: i}; for (const [k, v] of Object.entries(pull({state: s, seed, x: 'a', y: 'b', kind: 'date', quality: q}))) f[k] = Math.max(0, (f[k] ?? 0) + v); out.push(f.romance); } return out; }
test('способность чувствовать не зависит от открытости: сдержанный может полюбить так же сильно, но решается реже', () => {
  const shy = two(0.15), open = two(0.9), [seed, R] = seedWith(shy, 0.7, 0.8); assert.equal(respond({state: open, seed, x: 'a', y: 'b', dim: 'romance'}), R);
  for (const s of [shy, open]) s.relations.a = {b: full({romance: 30})}; const drive = s => ownWish({state: s, x: 'a', y: 'b'}).find(w => w.step === 'date').drive; assert.ok(drive(open) > 1.4 * drive(shy));
});
test('свидания за год доводят до сильного чувства, но не выше отклика человека; без отклика — ни сколько бы их ни было', () => {
  const s = two(), [seed, R] = seedWith(s, 0.6, 0.65), l = dates(s, seed, 40); assert.ok(l.at(-1) >= 45 && l.at(-1) <= 100 * R, `${l.at(-1)} при пределе ${100 * R}`); assert.ok(l[4] < 30, 'влюбляются постепенно');
  const [none] = seedWith(s, 0, 0); assert.equal(dates(s, none, 40).at(-1), 5); const [weak, r] = seedWith(s, 0.2, 0.3); assert.ok(dates(s, weak, 200).at(-1) <= 100 * r && 100 * r < 45, 'слабый отклик до пары не доводит');
});
test('неудачные свидания охлаждают, и чувство может уйти', () => { const s = two(), [seed] = seedWith(s, 0.6, 0.65); s.relations.a = {b: full({romance: 50})}; const v = pull({state: s, seed, x: 'a', y: 'b', kind: 'date', quality: -0.5}); assert.ok(v.romance < -3); });
test('после ссоры несколько дней держатся порознь; примирение или время это снимают', () => {
  const q = p => ({kind: 'npc_quarrel', from: 'a', to: 'b', period: p}); assert.ok(apart([q(10)], 'b', 'a', 12)); assert.ok(!apart([q(10)], 'a', 'b', 19)); assert.ok(!apart([q(10), {kind: 'npc_apologized', from: 'a', to: 'b', period: 11}], 'a', 'b', 12)); assert.ok(!apart([q(10)], 'a', 'c', 12));
});
