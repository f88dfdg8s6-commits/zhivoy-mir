// v3.6, группа C: чувства, инициатива и согласие (матрица C-01…C-07 и проверки «не должно сработать»).
// Все участники, у которых что-либо романтическое возможно, — взрослые с указанным возрастом.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {op, rev} from './helpers.mjs';
import {liteSetup} from './lite-helpers.mjs';
import {act, all, home, play, rel, set, state, wait, world, yard} from './lite-v36-helpers.mjs';
import {createHttpServer} from '../src/mcp/server.js';
import {PULL, agreementOf, decide, feelings, fidelity, flirtOutcome, kin, ownWish, partnerOf, pull, quality, respond} from '../src/lite/hearts.js';
import {CLOSENESS_ACTS, STEP_TEXT, closenessView, courtshipPeriod} from '../src/lite/courtship.js';
import {adulthood} from '../src/model/character.js';
import {ageStated} from '../src/lite/tools.js';
import {agesOf} from '../src/lite/meaning.js';

import {socialLife} from '../src/lite/time.js';
import {narratorSafe} from '../src/lite/stance.js';

const S = 'personality.social.';
const age = n => set('age', n);
/** Взрослый с заявленными предпочтениями. */
const grown = (n = 30, o = {}) => c => { c.age = n; if (c.personality) Object.assign(c.personality.social, {attracted_to: [...c.personality.social.interested_in], desire: 0.6, needs_bond: 0.4}, o); };
const calm = all(set('personality.temperament.volatility', 0), set('personality.temperament.warmth', 0.6));
const WARM = {trust: 80, sympathy: 80, respect: 60, cooperation: 70};
const LOVE = {...WARM, romance: 85, love: 80, attachment: 75, attraction: 85};
const PAIR = (extra = {}) => ({player: age(30), alla: all(grown(33, {romance_openness: 0.8, desire: 0.9}), calm, set('relations.player', LOVE)), ...extra});
const ask = (step, quote, extra = {}) => act('propose_closeness', 'alla', quote ?? `предлагаю: ${STEP_TEXT[step]}`, {closeness: {step, ...extra}});
const answer = (id, a, quote, extra = {}) => act('answer_proposal', 'alla', quote ?? {accept: 'Да, согласен', decline: 'Нет, не хочу', unsure: 'Не знаю, давай потом'}[a], {closeness: {proposal_id: id, answer: a, ...extra}});
/** Наедине в комнате игрока. */
const alone = (ctx, u, who = 'alla', o = {}) => ctx.narrator('set_scene', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), ...(o.travel ? {travel_minutes: o.travel} : {}),
  scene: {id: `alone-${op()}`, title: 'У себя', publicness: 'private', noise: 0.1, location: 'Комната игрока', place_id: 'room', present: [{id: 'player', distance: 'near'}, ...[who].flat().map(id => ({id, distance: 'near'}))]}});
const log = (ctx, u) => state(ctx, u).closeness ?? [];
const last = (ctx, u) => log(ctx, u).at(-1);
const fails = (code, f) => assert.throws(f, e => { assert.equal(e.code, code, e.message); return true; });
const heart = r => ({romance: 0, attachment: 0, love: 0, ...r});
const owner = (ctx, u, id) => ctx.owner('get_character', {universe_id: u, character_id: id});
const edit = (st, f) => { const s = structuredClone(st); f(s); return s; };
/** Мир без вызовов инструментов: состояние для чистых функций и прогонов с заданными зёрнами. */
function base(patch, o = {}) { const ctx = liteSetup(), u = world(ctx, 'base', {patch, ...o}); home(ctx, u); return {ctx, u, st: state(ctx, u)}; }

// ---------- C-01: флирт ----------
test('36-C01 флирт не даёт безусловного роста: у заинтересованного, безразличного, недавно отказавшего и незнакомого по возрасту — разный исход', () => {
  const ctx = liteSetup();
  const flirt = (id, patch, prep) => { const u = world(ctx, id, {keep: ['alla'], patch}); alone(ctx, u); prep?.(u); const a = heart(rel(ctx, u, 'alla')); const r = play(ctx, u, [act('flirt', 'alla', 'Какие у тебя глаза')]); return {a, b: heart(rel(ctx, u, 'alla')), r, u}; };
  const seeds = ['f1', 'f2', 'f3', 'f4', 'f5', 'f6', 'f7', 'f8'];
  const neutral = {player: age(30), alla: all(grown(33), calm, set('relations.player', {trust: 55, sympathy: 55, attraction: 0, romance: 0}))};
  const got = seeds.map(s => flirt(s, neutral));
  const grew = got.filter(x => x.b.romance > x.a.romance).length;
  assert.ok(grew >= 1 && grew < seeds.length, `интерес возник у ${grew} из ${seeds.length}: отклик — свойство человека, а не акта`);
  for (const x of got) assert.ok(x.b.attraction - x.a.attraction !== 2, 'прежняя прибавка +2');
  // Равнодушие к романтике, неизвестный возраст, свежий отказ — ни капли роста.
  const none = (id, f, prep) => { const x = flirt(id, {...PAIR(), alla: all(PAIR().alla, set('relations.player', {...WARM, romance: 0, attraction: 0}), f)}, prep); assert.equal(x.b.romance, 0, id); if (!['aro', 'orient'].includes(id)) assert.equal(x.b.attraction, 0, id); /* физическое влечение без романтики — отдельная заявленная черта */ assert.equal(x.b.love, 0, id); return x; };
  none('aro', set(S + 'romance_openness', 0)); none('orient', set(S + 'interested_in', ['ж'])); none('noage', c => { delete c.age; });
  const cold = {trust: 55, sympathy: 45, romance: 5};
  const re = flirt('refused', {...PAIR(), alla: all(PAIR().alla, set('relations.player', cold))}, u => { play(ctx, u, [ask('date')]); assert.equal(last(ctx, u).status, 'declined'); });
  assert.ok(re.b.romance <= re.a.romance); assert.ok(re.b.safety < re.a.safety, 'после отказа флирт не нейтрален');
  // Вежливость — не флирт: комплимент безучастному чувств не создаёт, а симпатию — да.
  const u = world(ctx, 'polite', {keep: ['alla'], patch: {...PAIR(), alla: all(PAIR().alla, set('relations.player', {trust: 50, sympathy: 50}), set(S + 'interested_in', []))}}); alone(ctx, u);
  const r = play(ctx, u, [act('compliment', 'alla', 'Хорошо выглядишь')]);
  assert.ok(rel(ctx, u, 'alla').sympathy > 50); assert.equal(rel(ctx, u, 'alla').romance ?? 0, 0);
  assert.ok(!r.res.consequences.reactions.some(x => x.reaction?.startsWith('flirt_')));
});

test('36-C02 комплименты, подарки, флирт и помощь не накручиваются: вклад повторов сходится и не доводит до любви', () => {
  const ctx = liteSetup();
  const u = world(ctx, 'farm', {keep: ['alla'], patch: {player: age(30), alla: all(grown(33, {romance_openness: 1, desire: 1}), calm, set('relations.player', {trust: 60, sympathy: 60, romance: 0, attraction: 0}))}});
  const seen = [];
  for (let day = 0; day < 20; day++) {
    alone(ctx, u, 'alla', {travel: 60});
    for (const [k, q, x] of [['flirt', 'Какие глаза'], ['compliment', 'Ты прекрасна'], ['gift', 'дарю цветы'], ['help', 'несу сумку', {outcome: 'succeeded'}]]) play(ctx, u, [act(k, 'alla', q, x)]);
    const r = heart(rel(ctx, u, 'alla')); seen.push(r.romance + r.attraction + r.love);
    home(ctx, u); wait(ctx, u, 23);
  }
  // Предел сходящегося ряда Σ1/(1+n)² = π²/6 на каждый вид одностороннего события.
  const cap = dim => Math.PI ** 2 / 6 * ['met', 'talk', 'cared', 'compliment', 'gift', 'flirt'].reduce((n, k) => n + (PULL[k][dim] ?? 0), 0);
  const r = heart(rel(ctx, u, 'alla'));
  for (const d of ['romance', 'attraction', 'love']) assert.ok(r[d] <= cap(d), `${d}: ${r[d]} > ${cap(d)}`);
  assert.equal(r.love, 0, 'любовь из слов и подарков');
  assert.ok(seen[19] - seen[9] <= 0.12 * Math.max(1, seen[9]), `десять дней повторов добавили ${seen[19] - seen[9]} к ${seen[9]}`);
  assert.ok(!log(ctx, u).some(c => c.from === 'player'));
  // Пять цитат в одном ходе — одно событие.
  const v = world(ctx, 'burst', {keep: ['alla'], patch: PAIR()}); alone(ctx, v);
  play(ctx, v, Array.from({length: 5}, (_, i) => act('flirt', 'alla', `Глаза ${i}`)));
  assert.equal(state(ctx, v).hearts['alla>player'].flirt ?? 0, 1);
});

test('36-C03 чувства независимы: отклик по каждому измерению свой, противоречивые чувства сосуществуют, обида любви не стирает', () => {
  const {st} = base({player: age(30), ...Object.fromEntries(['vera', 'gleb', 'alla', 'timur', 'nina', 'stas', 'zoya'].map(x => [x, grown(35)]))});
  const ids = ['vera', 'gleb', 'alla', 'timur', 'nina', 'stas', 'zoya'], combos = new Set();
  for (let s = 0; s < 5; s++) for (const x of ids) for (const y of [...ids, 'player']) if (x !== y)
    combos.add(['romance', 'attraction', 'attachment', 'love'].map(dim => respond({state: st, seed: `s${s}`, x, y, dim}) > 0.05 ? 1 : 0).join(''));
  // Встречаются и любовь без влечения, и влечение без привязанности, и привязанность без романтики.
  for (const [i, j] of [[3, 1], [1, 2], [2, 0], [0, 3]]) assert.ok([...combos].some(c => c[i] === '1' && c[j] === '0'), `нет сочетания ${i} без ${j}`);
  // Изменение одного показателя не меняет остальных: прибавка события не зависит от их нынешних величин.
  const high = edit(st, s => { s.relations.vera = {stas: {...rel0(s, 'vera', 'stas'), trust: 100, sympathy: 100, attachment: 100}}; });
  // Само это чувство ближе к своему пределу растёт медленнее; остальные этого не замечают.
  const {attachment: near = 0, ...othersHigh} = pull({state: high, seed: 'q', x: 'vera', y: 'stas', kind: 'date'}), {attachment: far, ...others} = pull({state: st, seed: 'q', x: 'vera', y: 'stas', kind: 'date'});
  assert.deepEqual(othersHigh, others); assert.ok(Object.keys(others).length >= 2 && near < far);
  const ctx = liteSetup(), u = world(ctx, 'both', {keep: ['alla'], patch: PAIR()}); alone(ctx, u);
  play(ctx, u, [act('betray', 'alla', 'Это я тебя выдал')]);
  const r = rel(ctx, u, 'alla');
  assert.ok(r.love > 70 && r.resentment > 5 && r.trust < 60, JSON.stringify(r));
  assert.ok(80 - r.love < 85 - r.romance, 'любовь держится дольше интереса');
});
const rel0 = (s, a, b) => { const f = feelings(s, a, b); return f; };

test('36-C04 сами по себе дни ничего не создают и не отнимают: без событий чувства неподвижны', () => {
  const {st} = base({player: age(30), alla: all(grown(33), calm, set(S + 'sociability', 0), set('relations.player', {...WARM, romance: 40, love: 30, attachment: 20, attraction: 35}))}, {keep: ['alla']});
  for (const seed of ['d1', 'd2', 'd3', 'd4', 'd5']) {
    const r = socialLife({state: st, hours: 24 * 90, seed});
    const d = r.relation_deltas.find(x => x.npc === 'alla' && x.subject === 'player')?.delta ?? {};
    for (const k of ['romance', 'love', 'attachment', 'attraction']) assert.equal(d[k], undefined, `${seed}: ${k} ${d[k]}`);
  }
});

// ---------- C-02: дружба ----------
test('36-C05 доверие и дружба не становятся влечением: ни чувств, ни намёков, ни согласия', () => {
  const friend = {trust: 95, sympathy: 95, respect: 90, cooperation: 95, romance: 0, attraction: 0};
  const {st} = base({player: age(30), alla: all(grown(33), calm, set('relations.player', friend), set('relations.gleb', friend)), gleb: all(grown(36), set('relations.alla', friend))}, {keep: ['alla', 'gleb']});
  assert.equal(ownWish({state: st, x: 'alla', y: 'player'}), null);
  assert.equal(ownWish({state: st, x: 'alla', y: 'gleb'}), null);
  for (const seed of ['a', 'b', 'c', 'd', 'e']) for (const step of ['kiss', 'intimacy', 'relationship'])
    assert.equal(decide({state: st, seed, npc: st.characters.alla, from: 'player', step}).answer, 'declined', step);
  const ctx = liteSetup(), u = world(ctx, 'fr', {keep: ['alla'], patch: {player: age(30), alla: all(grown(33), set(S + 'interested_in', []), set(S + 'attracted_to', []), set('relations.player', friend))}});
  for (let i = 0; i < 6; i++) { alone(ctx, u, 'alla', {travel: 30}); play(ctx, u, [act('small_talk', 'alla', 'Как день прошёл')]); play(ctx, u, [act('care', 'alla', 'завариваю чай', {outcome: 'succeeded'})]); home(ctx, u); wait(ctx, u, 24); }
  const r = heart(rel(ctx, u, 'alla'));
  assert.deepEqual([r.romance, r.love, r.attraction], [0, 0, 0]);
  assert.ok(!log(ctx, u).length && !state(ctx, u).intentions.some(i => ['date', 'confess'].includes(i.mode)));
});

// ---------- C-03: собственная инициатива к игроку ----------
test('36-C06 NPC сам предлагает; ответ и чувства игроку не приписываются; без взаимного события согласия нет', () => {
  // Вероятность не увидеть ни одного предложения за 8 часов наедине в мире: exp(−1,5·Σdrive·8) < 1 %; за 5 миров — ничтожна.
  const ctx = liteSetup(), kinds = new Set();
  for (const id of ['in1', 'in2', 'in3', 'in4', 'in5']) {
    const u = world(ctx, id, {keep: ['alla'], patch: PAIR()}); alone(ctx, u);
    const offers = [];
    for (let i = 0; i < 8 && !offers.length; i++) { const r = play(ctx, u, [], {text: 'сижу и читаю', seconds: 3600}); offers.push(...(r.res.consequences.scene?.initiatives ?? []).filter(x => x.closeness_id)); }
    assert.ok(offers.length, `${id}: за 8 часов наедине взаимно влюблённая ничего не предложила`);
    const c = log(ctx, u).find(x => x.id === offers[0].closeness_id);
    kinds.add(c.step);
    assert.equal(c.status, 'proposed'); assert.deepEqual([c.from, c.to], ['alla', 'player']);
    assert.match(offers[0].label, /игрок/); assert.ok(!(state(ctx, u).bonds ?? []).length);
    assert.equal(state(ctx, u).relations.player, undefined, 'чувства игрока');
    // Рассказчик видит само предложение и что ответа ещё нет.
    const cx = ctx.narrator('get_turn_context', {universe_id: u});
    assert.deepEqual(cx.closeness.map(x => [x.id, x.step, x.status]), [[c.id, c.step, 'proposed']]);
    // Второго предложения поверх неотвеченного нет.
    for (let i = 0; i < 4; i++) play(ctx, u, [], {text: 'сижу и читаю', seconds: 3600});
    assert.equal(log(ctx, u).filter(x => x.from === 'alla').length, 1);
  }
  assert.ok(kinds.size >= 1);
});

test('36-C07 игрока нет рядом: взрослый зовёт через обычную весточку; доставка — это предложение, а не свидание; без ответа не повторяет', () => {
  const ctx = liteSetup();
  let checked = 0;
  for (const id of ['far1', 'far2', 'far3', 'far4', 'far5']) {
    const u = world(ctx, id, {keep: ['alla'], patch: PAIR()}); home(ctx, u);
    const mine = () => state(ctx, u).intentions.filter(i => ['date', 'confess'].includes(i.mode));
    for (let i = 0; i < 20 && !mine().length; i++) wait(ctx, u, 24);
    const i = mine()[0];
    assert.ok(i, `${id}: за 20 суток влюблённая не позвала`);
    if (i.status !== 'active') continue;
    const cx = ctx.narrator('get_turn_context', {universe_id: u});
    assert.ok(cx.incoming_contacts.some(x => x.intention_id === i.id && /вдвоём|чувств/.test(x.hint)));
    ctx.narrator('mark_contact', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), intention_id: i.id, outcome: 'delivered'});
    const c = last(ctx, u);
    assert.deepEqual([c.from, c.to, c.status, c.step], ['alla', 'player', 'proposed', i.mode === 'date' ? 'date' : 'relationship']);
    for (let k = 0; k < 30; k++) wait(ctx, u, 24);
    assert.equal(mine().length, 1, 'навязчивое повторение без ответа');
    assert.equal(log(ctx, u).find(x => x.id === c.id).status, 'lapsed', 'молчание не стало согласием');
    checked++;
  }
  assert.ok(checked >= 3);
});

test('36-C08 отказ игрока окончателен для NPC, пока сам игрок или новое событие не изменят контекст; свидание и пара — после согласия', () => {
  const ctx = liteSetup(), u = world(ctx, 'ans', {keep: ['alla'], patch: PAIR()});
  const offered = () => { alone(ctx, u); for (let i = 0; i < 12; i++) { play(ctx, u, [], {text: 'сижу и читаю', seconds: 3600}); const c = log(ctx, u).findLast(x => x.from === 'alla' && x.status === 'proposed'); if (c) return c; } return null; };
  const c = offered(); assert.ok(c);
  const before = rel(ctx, u, 'alla');
  const r = play(ctx, u, [answer(c.id, 'decline')]);
  assert.match(r.res.consequences.reactions.find(x => x.role === 'answer').label, /не настаивает/);
  assert.equal(log(ctx, u).find(x => x.id === c.id).status, 'declined');
  const after = rel(ctx, u, 'alla');
  assert.ok(after.romance < before.romance); assert.equal(after.love, before.love, 'безответная любовь остаётся');
  const n = log(ctx, u).length, step = {date: 0, embrace: 1, kiss: 2, relationship: 2, intimacy: 3};
  for (let i = 0; i < 10; i++) play(ctx, u, [], {text: 'сижу и читаю', seconds: 3600});
  assert.ok(!log(ctx, u).slice(n).some(x => step[x.step] >= step[c.step]), 'повторила отвергнутое');
  alone(ctx, u); fails('INVALID_INPUT', () => play(ctx, u, [answer(c.id, 'accept')]));
  // «Никогда» закрывает всё.
  const f = offered();
  if (f) { play(ctx, u, [answer(f.id, 'decline', 'Нет, никогда', {final: true})]); }
  else { edit(state(ctx, u), () => {}); }
  const st = edit(state(ctx, u), s => { s.closeness.findLast(x => x.from === 'alla').final = true; s.closeness.findLast(x => x.from === 'alla').status = 'declined'; });
  assert.equal(ownWish({state: st, x: 'alla', y: 'player'}), null);
});

// ---------- C-04: NPC и NPC ----------
test('36-C09 NPC–NPC: те же правила без игрока, предложение и решение — двух разных людей, исходы разные', () => {
  const adults = Object.fromEntries(['vera', 'gleb', 'alla', 'timur', 'nina', 'stas', 'zoya', 'lera', 'pavel', 'kirill'].map((x, i) => [x, grown(25 + 3 * i)]));
  const mutual = {gleb: all(adults.gleb, set('relations.alla', LOVE)), alla: all(adults.alla, set('relations.gleb', LOVE)),
    // Безответная любовь: он любит, она к нему ровна.
    timur: all(adults.timur, set('relations.nina', LOVE)), nina: all(adults.nina, set('relations.timur', {trust: 40, sympathy: 40, romance: 0, love: 0, attraction: 0}))};
  const {st} = base({player: age(30), ...adults, ...mutual});
  const answers = new Set(), steps = new Set(), bonds = [];
  for (const seed of ['n1', 'n2', 'n3', 'n4', 'n5']) {
    const r = socialLife({state: st, hours: 24 * 30, seed}); bonds.push(r.bonds);
    const ev = r.social_events.filter(e => e.kind === 'npc_closeness');
    assert.ok(ev.length >= 2, `${seed}: шагов ${ev.length}`);
    for (const e of ev) { answers.add(e.answer); steps.add(e.step); assert.notEqual(e.to, 'player'); assert.notEqual(e.from, 'player'); }
    assert.ok(!r.social_events.some(e => [e.from, e.to].includes('vera') && [e.from, e.to].includes('kirill') && /flirt|closeness|date/.test(e.kind)), 'брат и сестра');
  }
  assert.ok(answers.has('accepted') && answers.has('declined'), [...answers].join()); assert.ok(steps.size >= 3, [...steps].join());
  for (const list of bonds) assert.ok(!list.some(b => b.status === 'active' && [b.a, b.b].includes('timur') && [b.a, b.b].includes('nina')), 'безответная любовь стала парой');
  // Нет поблажки игроку: одинаковые чувства — одинаковое желание и к игроку, и к NPC.
  const same = edit(st, s => { s.relations.alla = {gleb: {...feelings(s, 'alla', 'gleb')}, player: {...feelings(s, 'alla', 'gleb')}}; });
  assert.deepEqual(ownWish({state: same, x: 'alla', y: 'player'}), ownWish({state: same, x: 'alla', y: 'gleb'}));
  assert.ok(ownWish({state: same, x: 'alla', y: 'player'}).length);
});

test('36-C10 свидание NPC: занятого — переносят, поссорившегося — отменяют; согласие на встречу не обязывает идти', () => {
  const {st} = base({player: age(30), gleb: all(grown(36), set('relations.alla', LOVE)), alla: all(grown(33), set('relations.gleb', LOVE))}, {keep: ['alla', 'gleb']});
  const c = {id: 'x:c1', from: 'gleb', to: 'alla', step: 'date', status: 'accepted', at_ms: 0, scene_seq: 0};
  const run = f => { const s = edit(st, q => { q.closeness = [{...c}]; f(q); }); const out = courtshipPeriod({state: s, seed: 'z', period: 3}); return out.closeness.updates.find(x => x.id === c.id); };
  assert.equal(run(() => {}).status, 'happened');
  const busy = run(s => { s.life = {...s.life, spans: {alla: [[24 * 3_600_000, 32 * 3_600_000]]}}; });
  assert.deepEqual([busy.status, busy.postponed], ['accepted', 1]);
  const angry = run(s => { s.relations.alla = {gleb: {...feelings(s, 'alla', 'gleb'), resentment: 60}}; });
  assert.deepEqual([angry.status, angry.by], ['withdrawn', 'alla']);
});

// ---------- C-05: согласие ----------
test('36-C11 возраст: неизвестный закрывает ветку целиком, несовершеннолетие — тем более; возраст не выводится', () => {
  const ctx = liteSetup();
  const tryStep = (id, f, step = 'date') => { const u = world(ctx, id, {keep: ['alla'], patch: {...PAIR(), alla: all(PAIR().alla, f)}}); alone(ctx, u); return () => play(ctx, u, [ask(step)]); };
  for (const step of ['date', 'kiss', 'intimacy', 'relationship']) fails('AGE_UNCONFIRMED', tryStep(`un-${step}`, c => { delete c.age; c.public_description = 'Взрослая врач с двадцатилетним стажем, мать двоих детей'; }, step));
  fails('INTIMACY_CLOSED', tryStep('minor', age(17))); fails('INTIMACY_CLOSED', tryStep('minor2', all(c => { delete c.age; }, set('adult', false))));
  fails('AGE_UNCONFIRMED', (() => { const u = world(ctx, 'pl', {keep: ['alla'], patch: {alla: PAIR().alla}}); alone(ctx, u); return () => play(ctx, u, [ask('kiss')]); })());
  tryStep('ok18', age(18))(); tryStep('okflag', all(c => { delete c.age; }, set('adult', true)))();
  fails('IMPORT_INCOMPLETE', () => world(ctx, 'contra', {patch: {alla: all(age(17), set('adult', true))}}));
  // И сам NPC не проявляет инициативы, и между NPC ничего не возникает.
  const {st} = base({player: age(30), alla: all(PAIR().alla, c => { delete c.age; }, set('relations.gleb', LOVE)), gleb: all(grown(36), set('relations.alla', LOVE))}, {keep: ['alla', 'gleb']});
  for (const [x, y] of [['alla', 'player'], ['alla', 'gleb'], ['gleb', 'alla']]) assert.equal(ownWish({state: st, x, y}), null);
  for (const s of ['1', '2', '3', '4', '5']) assert.ok(!socialLife({state: st, hours: 24 * 20, seed: s}).social_events.some(e => /flirt|closeness|date|couple|confess/.test(e.kind)));
  // Игра с флиртом к ребёнку: интереса нет, внимание отторгается.
  const u = world(ctx, 'kid', {keep: ['alla'], patch: {...PAIR(), alla: all(PAIR().alla, age(16))}}); alone(ctx, u);
  const a = heart(rel(ctx, u, 'alla')); play(ctx, u, [act('flirt', 'alla', 'Какие глаза')]); const b = heart(rel(ctx, u, 'alla'));
  assert.ok(b.romance <= a.romance && b.attraction <= a.attraction && b.safety < a.safety);
});

const ALLA = {id: 'alla', name: 'Алла Крылова', gender: 'female'}, PEOPLE = [ALLA, {id: 'nina', name: 'Нина Соколова', gender: 'female'}, {id: 'gleb', name: 'Глеб', gender: 'male'}];
test('36-C12 возраст устанавливает только прямое указание в сохранённом повествовании; изменить его нельзя', () => {
  const ctx = liteSetup(), u = world(ctx, 'canon', {keep: ['alla'], patch: {...PAIR(), alla: all(PAIR().alla, c => { delete c.age; })}}); alone(ctx, u);
  const t = play(ctx, u, [act('small_talk', 'alla', 'Тебе сорок лет')], {lines: ['*Алле двадцать семь лет, и она этого не скрывает. Работает девять лет.*']}).turn_id;
  const rec = (quote, n, extra = {}) => ctx.narrator('record_canon', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: t, quote, entry: {id: `age-${op()}`, text: 'Возраст', kind: 'fact', ...extra}, adulthood: {character: 'alla', age: n}});
  fails('AGE_NOT_STATED', () => rec('и она этого не скрывает', 27)); fails('AGE_NOT_STATED', () => rec('Алле двадцать семь лет', 28)); fails('AGE_NOT_STATED', () => rec('Тебе сорок лет', 40));
  // Срок — не возраст: стаж, давность и чужой возраст ветку не открывают и не закрывают.
  fails('AGE_NOT_STATED', () => rec('Работает девять лет', 9));
  for (const [q, n] of [['Работает здесь двадцать лет', 20], ['Алла прожила тут двадцать лет', 20], ['Алла с двадцатилетним стажем', 20], ['Это было тридцать лет назад', 30], ['Дому сорок лет', 40], ['Глебу тридцать шесть лет', 36], ['Алле двадцать лет назад подарили часы', 20], ['Алле двадцать лет стажа засчитали полностью', 20], ['Алле двадцать лет брака кажутся одним днём', 20]])
    assert.equal(ageStated(q, n, ALLA, PEOPLE), false, q);
  for (const [q, n] of [['Алле двадцать семь лет', 27], ['Алла задумалась. Ей 27 лет', 27], ['Алла, 27-летняя врач', 27], ['Алле исполнилось тридцать три года', 33], ['Алла в свои сорок лет', 40]])
    assert.equal(ageStated(q, n, ALLA, PEOPLE), true, q);
  // Два имени и один возраст: он принадлежит тому, к кому грамматически относится, — и никому, если это не ясно.
  for (const [q, n, whose] of [['Алле и Нине по 30 лет', 30, []], ['Алла посмотрела на Нину: ей 30 лет', 30, []], ['Алле, сестре Нины, 30 лет', 30, []], ['Алле 30 лет, Нина рядом', 30, ['alla']], ['Рядом с Аллой стояла тридцатилетняя Нина', 30, ['nina']], ['Ей 27 лет', 27, []]])
    assert.deepEqual(PEOPLE.filter(c => ageStated(q, n, c, PEOPLE)).map(c => c.id), whose, q);
  fails('INVALID_INPUT', () => rec('Алле двадцать семь лет', 27, {kind: 'assumption', holder: 'alla'}));
  assert.equal(ctx.narrator('get_character', {universe_id: u, character_id: 'alla'}).adulthood, 'unknown');
  assert.deepEqual(ctx.narrator('get_turn_context', {universe_id: u}).romance_closed_for, ['alla']);
  assert.equal(rec('Алле двадцать семь лет', 27).adulthood, 'adult');
  fails('INVALID_STATE', () => rec('Алле двадцать семь лет', 27));
  assert.equal(ctx.narrator('get_turn_context', {universe_id: u}).romance_closed_for, undefined);
  play(ctx, u, [ask('date')]);
  const ages = q => agesOf(q, ALLA, PEOPLE);
  assert.deepEqual(ages('Алле 27 лет'), [27]); assert.deepEqual(ages('27-летняя Алла'), [27]); assert.deepEqual(ages('Алле исполнилось семнадцать лет'), [17]); assert.deepEqual(ages('Алле двадцать один год'), [21]);
  assert.deepEqual(ages('Алла — взрослая женщина с дипломом, дом 27'), []); assert.deepEqual(ages('Алле двадцать лет'), [20]);
  assert.equal(adulthood({public_description: 'взрослая'}), 'unknown');
});

test('36-C13 согласие добровольно: давление, страх, опьянение и беспамятство его исключают; подарок, спасение, долг и пара не прибавляют', () => {
  const ctx = liteSetup(), mk = (id, f = () => {}) => { const u = world(ctx, id, {keep: ['alla'], patch: {...PAIR(), alla: all(PAIR().alla, f)}}); alone(ctx, u); return u; };
  const u = mk('yes'); play(ctx, u, [ask('kiss')]); assert.equal(last(ctx, u).status, 'happened', 'желанный поцелуй');
  for (const [k, q, x] of [['persuade', 'Ну давай, не ломайся', {check_success: true}], ['threaten', 'Иначе пожалеешь'], ['block_path', 'загораживаю дверь']]) {
    const v = mk(`pr-${k}`); play(ctx, v, [act(k, 'alla', q, x), ask('kiss')]); assert.equal(last(ctx, v).status, 'declined', k);
    play(ctx, v, [ask('kiss', 'и всё-таки прошу')]); assert.equal(last(ctx, v).status, 'declined', `${k}: давление той же сцены`);
  }
  const f = mk('fear', set('relations.player', {...LOVE, fear: 60})); play(ctx, f, [ask('kiss')]); assert.equal(last(ctx, f).status, 'declined');
  fails('CANNOT_CONSENT', () => play(ctx, mk('drunk'), [ask('kiss', 'целую спящую', {unable: true})]));
  const out = mk('out'); ctx.owner('set_character_status', {operation_id: op(), universe_id: out, expected_revision: rev(ctx, out), character_id: 'alla', status: 'unconscious', reason: 'обморок'});
  fails('TARGET_NOT_ALIVE', () => play(ctx, out, [ask('kiss')]));
  // Те же чувства — то же решение, что бы ни было подарено, должно и обещано.
  const {st} = base({...PAIR(), alla: all(PAIR().alla, set('relations.player', {...WARM, romance: 45, attraction: 30, love: 0, attachment: 20}))}, {keep: ['alla']});
  const rich = edit(st, s => { s.bonds = [{kind: 'couple', a: 'alla', b: 'player', status: 'active'}]; s.obligations = [{id: 'o1', from: 'alla', to: 'player', kind: 'do', what: 'отблагодарить', status: 'open'}];
    s.closeness = [{id: 'k', from: 'player', to: 'alla', step: 'intimacy', status: 'happened', at_ms: 0}]; s.deeds = [{id: 'd', actor: 'player', beneficiary: 'alla', kind: 'rescue', appraisals: {alla: {gratitude: 1}}}]; });
  for (const step of ['embrace', 'kiss', 'intimacy']) for (const seed of ['1', '2', '3', '4', '5'])
    assert.deepEqual(decide({state: rich, seed, npc: rich.characters.alla, from: 'player', step}), decide({state: st, seed, npc: st.characters.alla, from: 'player', step}));
});

test('36-C14 отказ: повтор без нового контекста не помогает, время — не контекст; повторная настойчивость приводит к окончательному отказу', () => {
  const ctx = liteSetup(), cool = {...WARM, romance: 8, attraction: 5, love: 0, attachment: 10};
  const u = world(ctx, 'rep', {keep: ['alla'], patch: {...PAIR(), alla: all(PAIR().alla, set('relations.player', cool))}}); alone(ctx, u);
  play(ctx, u, [ask('kiss')]); assert.equal(last(ctx, u).status, 'declined'); assert.ok(!last(ctx, u).final);
  home(ctx, u); wait(ctx, u, 24 * 40); alone(ctx, u);
  // Чувства с тех пор могли бы дать «да», но ничего не произошло: только прошло время.
  const st = edit(state(ctx, u), s => { s.relations.alla = {player: {...feelings(s, 'alla', 'player'), ...LOVE}}; });
  assert.equal(decide({state: st, seed: 's', npc: st.characters.alla, from: 'player', step: 'kiss'}).why, 'repeated');
  const renewed = edit(st, s => { s.hearts = {'alla>player': {bonding: 1}}; });
  assert.equal(decide({state: renewed, seed: 's', npc: st.characters.alla, from: 'player', step: 'kiss'}).answer, 'accepted', 'новое событие открывает новый разговор');
  const self = edit(st, s => { s.closeness.push({id: 'q', from: 'alla', to: 'player', step: 'date', status: 'declined'}); });
  assert.equal(decide({state: self, seed: 's', npc: st.characters.alla, from: 'player', step: 'kiss'}).answer, 'accepted', 'сама сделала шаг навстречу');
  const a = rel(ctx, u, 'alla'); const r = play(ctx, u, [ask('kiss')]); const b = rel(ctx, u, 'alla');
  assert.ok(last(ctx, u).final, 'вторая попытка — окончательный отказ'); assert.ok(b.irritation > a.irritation && b.safety < a.safety);
  assert.match(r.res.consequences.reactions.find(x => x.role === 'answer').label, /окончательно/);
  play(ctx, u, [ask('date')]); assert.ok(last(ctx, u).final, 'окончательный отказ закрывает и меньшие шаги');
  // Меньший шаг после обычного отказа — отдельный вопрос; перебор в тот же день ответа не меняет.
  const {st: w} = base(PAIR(), {keep: ['alla']});
  for (const seed of ['1', '2', '3', '4', '5']) { const x = () => decide({state: w, seed, npc: w.characters.alla, from: 'player', step: 'intimacy'}); assert.deepEqual(x(), x()); }
});

test('36-C15 согласие отзывно обеими сторонами и только на один шаг: без него подтвердить близость нельзя', () => {
  const ctx = liteSetup(), mk = id => { const u = world(ctx, id, {keep: ['alla'], patch: PAIR()}); alone(ctx, u); return u; };
  const confirm = (u, c, turn_id, quote, outcome = 'happened') => ctx.narrator('record_outcome', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), closeness_id: c, outcome, turn_id, quote});
  const u = mk('cons');
  play(ctx, u, [ask('intimacy')]); const c = last(ctx, u);
  assert.equal(c.status, 'accepted', 'желанная близость'); assert.equal(state(ctx, u).hearts?.['alla>player']?.intimacy, undefined, 'ещё ничего не было');
  // Игрок передумал.
  const r = play(ctx, u, [act('withdraw_consent', 'alla', 'Подожди, я не готов')], {lines: ['*Утро застаёт их порознь.*']});
  assert.match(r.res.consequences.reactions.find(x => x.role === 'answer').label, /останавливается/);
  assert.deepEqual([last(ctx, u).status, last(ctx, u).by], ['withdrawn', 'player']);
  fails('CONSENT_REQUIRED', () => confirm(u, c.id, r.turn_id, 'Утро застаёт их порознь'));
  // NPC отзывает согласие, когда на неё давят.
  const v = mk('cons2'); play(ctx, v, [ask('intimacy')]); const d = last(ctx, v);
  const s = play(ctx, v, [act('persuade', 'alla', 'Быстрее давай')]);
  assert.deepEqual([log(ctx, v)[0].status, log(ctx, v)[0].by], ['withdrawn', 'alla']); assert.ok(s.res.consequences.reactions.some(x => x.reaction === 'withdraws'));
  // «Стоп» принимается и тогда, когда отзывать уже нечего: отказать в остановке сервер не вправе.
  play(ctx, v, [act('withdraw_consent', 'alla', 'Стоп')]); assert.deepEqual(log(ctx, v).map(x => x.status), ['withdrawn']);
  assert.equal(d.step, 'intimacy');
  // Согласие прошлой сцены не действует в новой.
  const w = mk('cons3'); play(ctx, w, [ask('intimacy')]); const e = last(ctx, w); alone(ctx, w);
  const t = play(ctx, w, [act('small_talk', 'alla', 'Доброе утро')], {lines: ['*Ночь осталась за закрытой дверью.*']});
  fails('CONSENT_REQUIRED', () => confirm(w, e.id, t.turn_id, 'Ночь осталась за закрытой дверью'));
  assert.equal(ctx.narrator('get_turn_context', {universe_id: w}).closeness, undefined);
  // Поцелуй по согласию — не согласие на близость: отдельная запись и отдельное решение.
  const z = mk('cons4'); play(ctx, z, [ask('kiss')]); assert.deepEqual(log(ctx, z).map(x => [x.step, x.status]), [['kiss', 'happened']]);
});

test('36-C16 игрок решает сам: рассказчик не может согласиться «за отказ», предложить за NPC или провести близость как просьбу', () => {
  const ctx = liteSetup(), u = world(ctx, 'own', {keep: ['alla', 'gleb'], patch: PAIR()}); alone(ctx, u, ['alla', 'gleb']);
  fails('INVALID_INPUT', () => play(ctx, u, [act('propose_closeness', 'player', 'целует', {closeness: {step: 'kiss'}})], {actor: 'alla'}));
  fails('INVALID_INPUT', () => play(ctx, u, [act('propose_closeness', 'gleb', 'целует', {closeness: {step: 'kiss'}})], {actor: 'alla'}));
  fails('COMMITMENT_MISMATCH', () => play(ctx, u, [act('request', 'alla', 'Поцелуй меня')]));
  fails('INVALID_INPUT', () => play(ctx, u, [act('request', 'alla', 'Помоги', {closeness: {step: 'kiss'}})]));
  fails('INVALID_INPUT', () => play(ctx, u, [act('propose_closeness', 'alla', 'обнимаю')]));
  fails('INVALID_INPUT', () => play(ctx, u, [answer('нет-такого', 'accept')].map(a => ({...a, closeness: {...a.closeness, proposal_id: 'none'}}))));
  const st = state(ctx, u); assert.equal(st.closeness, undefined);
  const v = world(ctx, 'own2', {keep: ['alla'], patch: PAIR()}); alone(ctx, v);
  let c; for (let i = 0; i < 20 && !c; i++) { play(ctx, v, [], {text: 'сижу и читаю', seconds: 3600}); c = log(ctx, v).find(x => x.status === 'proposed'); }
  assert.ok(c);
  fails('COMMITMENT_MISMATCH', () => play(ctx, v, [answer(c.id, 'accept', 'Нет, не хочу')]));
  const r = play(ctx, v, [answer(c.id, 'accept')]);
  assert.ok(['happened', 'accepted'].includes(log(ctx, v).find(x => x.id === c.id).status)); assert.match(r.res.consequences.reactions.find(x => x.role === 'answer').label, /принимает согласие/);
  // В прежних правилах новых полей и актов нет.
  const o = world(ctx, 'old35', {rules: 'lite-3.5'}); yard(ctx, o, ['alla']);
  for (const k of [...CLOSENESS_ACTS, 'confess_feelings']) fails('INVALID_INPUT', () => play(ctx, o, [act(k, 'alla', 'слова')]));
  for (const f of [age(30), set(S + 'attracted_to', ['м']), set('relations.player', {romance: 10})]) fails('IMPORT_INCOMPLETE', () => world(ctx, `x${op()}`, {rules: 'lite-3.5', patch: {alla: f}}));
});

// ---------- C-06: после близости ----------
test('36-C17 близость подтверждает ход, без цитаты; следствия у каждого свои и не гарантированы; права на следующую она не даёт', () => {
  const ctx = liteSetup(), u = world(ctx, 'after', {keep: ['alla'], patch: PAIR()}); alone(ctx, u);
  play(ctx, u, [ask('intimacy')]); const c = last(ctx, u);
  const t = play(ctx, u, [act('small_talk', 'alla', 'Останься')], {lines: ['*Свет гаснет. Утром на кухне пахнет кофе.*']});
  const args = {universe_id: u, closeness_id: c.id, outcome: 'happened', turn_id: t.turn_id, quote: 'Свет гаснет'};
  ctx.narrator('record_outcome', {operation_id: op(), expected_revision: rev(ctx, u), ...args});
  assert.equal(log(ctx, u).find(x => x.id === c.id).status, 'happened');
  assert.ok(!JSON.stringify(log(ctx, u)).includes('Свет'), 'лишние подробности в записи');
  assert.deepEqual(Object.keys(log(ctx, u).find(x => x.id === c.id)).sort(), ['at_ms', 'from', 'id', 'scene_seq', 'status', 'step', 'to', 'turn_id']);
  fails('CONSENT_REQUIRED', () => ctx.narrator('record_outcome', {operation_id: op(), expected_revision: rev(ctx, u), ...args}));
  // Новое предложение — новое решение: теперь она обижена и не согласна, прошлое ничего не значит.
  const hurt = edit(state(ctx, u), s => { Object.assign(s.relations.alla.player, {resentment: 70, irritation: 40, attraction: 45}); });
  for (const seed of ['1', '2', '3', '4', '5']) assert.notEqual(decide({state: hurt, seed, npc: hurt.characters.alla, from: 'player', step: 'intimacy'}).answer, 'accepted');
  assert.ok(hurt.closeness.some(x => x.status === 'happened'), 'память сохранена');
  // На многих зёрнах последствия бывают и тёплыми, и охлаждающими; двое переживают одно по-разному.
  const {st} = base({player: age(30), alla: all(grown(33), set('relations.gleb', LOVE)), gleb: all(grown(36), set('relations.alla', LOVE))}, {keep: ['alla', 'gleb']});
  // Выборка — весь обычный состав без назначенных чувств: 45 пар × 20 зёрен.
  const {st: cast} = base({}), ids = Object.keys(cast.characters).filter(x => x !== 'player');
  const qs = ids.flatMap((x, i) => ids.slice(i + 1).flatMap(y => Array.from({length: 20}, (_, k) => [[x, y], [y, x]].map(([p, q]) => quality({state: cast, seed: `q${k}`, x: p, y: q, key: 'k'})))));
  assert.ok(qs.some(q => q[0] < 0) && qs.some(q => q[0] > 0.5)); assert.ok(qs.some(q => Math.sign(q[0]) !== Math.sign(q[1])));
  const bad = pull({state: st, seed: 's', x: 'alla', y: 'gleb', kind: 'intimacy', quality: -0.6});
  assert.ok(bad.romance < 0 && bad.attraction < 0 && Math.abs(bad.love) < Math.abs(bad.romance));
});

test('36-C18 пара и расставание: договорённость — отдельная запись; уйти может каждый; чувства расставанием не обнуляются', () => {
  const ctx = liteSetup(), u = world(ctx, 'coup', {keep: ['alla'], patch: PAIR()}); alone(ctx, u);
  play(ctx, u, [ask('relationship')]); assert.equal(last(ctx, u).status, 'happened');
  assert.deepEqual(state(ctx, u).bonds.map(b => [b.a, b.b, b.status, b.agreement]), [['alla', 'player', 'active', 'unspoken']]);
  assert.equal(ctx.narrator('get_turn_context', {universe_id: u}).present_bonds.length, 1);
  const a = rel(ctx, u, 'alla'); play(ctx, u, [act('break_up', 'alla', 'Нам лучше расстаться')]); const b = rel(ctx, u, 'alla');
  assert.equal(state(ctx, u).bonds[0].status, 'ended'); assert.equal(b.love, a.love); assert.ok(b.romance < a.romance);
  fails('INVALID_INPUT', () => play(ctx, u, [act('break_up', 'alla', 'Ещё раз')]));
  // NPC уходит сам: обида или угасшее чувство, но только когда что-то произошло.
  const {st} = base({player: age(30), alla: all(grown(33), set('relations.gleb', {trust: 30, sympathy: 20, resentment: 70, irritation: 40, romance: 40, love: 40})), gleb: all(grown(36), set('relations.alla', LOVE))}, {keep: ['alla', 'gleb']});
  const pair = edit(st, s => { s.bonds = [{kind: 'couple', a: 'alla', b: 'gleb', status: 'active', agreement: 'exclusive'}]; });
  const left = ['1', '2', '3', '4', '5'].map(seed => socialLife({state: pair, hours: 24 * 30, seed}).social_events.find(e => e.kind === 'npc_breakup'));
  assert.ok(left.filter(Boolean).length >= 3); assert.ok(left.filter(Boolean).every(e => e.from === 'alla' || e.from === 'gleb'));
  const quiet = courtshipPeriod({state: edit(pair, s => { s.social_log = []; s.relations.gleb = {alla: {...feelings(s, 'gleb', 'alla'), resentment: 50}}; }), seed: '1', period: 4, met: ['alla|gleb']});
  assert.ok(!(quiet?.social_events ?? []).some(e => e.kind === 'npc_breakup'), 'расставание без события');
});

test('36-C19 существующие отношения: договорённость и верность удерживают; открытая — нет; муж из карточки — тоже пара; брат — никогда', () => {
  const spouse = f => ({player: age(30), alla: all(PAIR().alla, set('relations.gleb', LOVE), c => { c.personality.attachments = [{to: 'gleb', kind: 'муж', strength: 0.8}]; }, f), gleb: all(grown(36), f)});
  const {st} = base(spouse(set(S + 'partnership', 'exclusive')), {keep: ['alla', 'gleb']}), {st: free} = base(spouse(set(S + 'partnership', 'open')), {keep: ['alla', 'gleb']}), {st: mute} = base(spouse(() => {}), {keep: ['alla', 'gleb']});
  assert.equal(partnerOf(st, 'alla').id, 'gleb'); assert.equal(partnerOf(st, 'gleb').id, 'alla');
  assert.ok(fidelity(st, st.characters.alla, 'player') > 0.5); assert.equal(fidelity(free, free.characters.alla, 'player'), 0); assert.equal(fidelity(st, st.characters.alla, 'gleb'), 0);
  assert.equal(partnerOf(mute, 'alla').agreement, 'unspoken'); assert.equal(agreementOf(st.characters.alla, st.characters.player), 'unspoken');
  for (const seed of ['1', '2', '3', '4', '5']) { const q = s => decide({state: s, seed, npc: s.characters.alla, from: 'player', step: 'relationship'}).answer; assert.notEqual(q(st), 'accepted'); assert.equal(q(free), 'accepted'); }
  const drive = s => Math.max(0, ...(ownWish({state: s, x: 'alla', y: 'player'}) ?? []).map(w => w.drive)); assert.ok(drive(st) < drive(free));
  const former = edit(st, s => { s.characters.alla.personality.attachments[0].kind = 'бывший муж'; }); assert.equal(partnerOf(former, 'alla'), null);
  const {st: fam} = base({vera: all(grown(34), set('relations.kirill', LOVE)), kirill: all(grown(31), set('relations.vera', LOVE))});
  assert.ok(kin(fam.characters.vera, fam.characters.kirill)); assert.equal(ownWish({state: fam, x: 'vera', y: 'kirill'}), null);
  assert.equal(respond({state: fam, seed: 's', x: 'vera', y: 'kirill', dim: 'romance'}), 0); assert.equal(decide({state: fam, seed: 's', npc: fam.characters.vera, from: 'kirill', step: 'kiss'}).answer, 'declined');
});

test('36-C20 предпочтения только заявленные: без attracted_to близости не хочет и не соглашается, даже любя; личные пределы — окончательны', () => {
  const ctx = liteSetup();
  for (const [id, f, step] of [['ace', c => { delete c.personality.social.attracted_to; delete c.personality.social.desire; }, 'intimacy'], ['lim', set(S + 'closeness_limits', ['kiss']), 'kiss'], ['zero', set(S + 'desire', 0), 'intimacy']]) {
    const u = world(ctx, id, {keep: ['alla'], patch: {...PAIR(), alla: all(PAIR().alla, f)}}); alone(ctx, u);
    play(ctx, u, [ask(step)]); assert.deepEqual([last(ctx, u).status, last(ctx, u).final], ['declined', true], id);
  }
  const {st} = base({...PAIR(), alla: all(PAIR().alla, c => { delete c.personality.social.attracted_to; })}, {keep: ['alla']});
  const s = edit(st, q => { q.closeness = [{id: '1', from: 'player', to: 'alla', step: 'date', status: 'happened'}, {id: '2', from: 'player', to: 'alla', step: 'kiss', status: 'happened'}]; });
  assert.ok(ownWish({state: s, x: 'alla', y: 'player'}).every(w => w.step !== 'intimacy'));
  const wants = edit(s, q => { Object.assign(q.characters.alla.personality.social, {attracted_to: ['м'], desire: 0.9}); });
  assert.ok(ownWish({state: wants, x: 'alla', y: 'player'}).some(w => w.step === 'intimacy'));
  assert.ok(!ownWish({state: edit(wants, q => { q.closeness.pop(); }), x: 'alla', y: 'player'}).some(w => w.step === 'intimacy'), 'минуя всё остальное');
  assert.ok(!ownWish({state: wants, x: 'alla', y: 'player', alone: false}).some(w => w.step === 'intimacy'), 'при посторонних');
});

// ---------- C-07: тайна и знание ----------
test('36-C21 тайная связь NPC: ни рассказчик, ни посторонние не узнают; сведения есть только у участников и очевидцев', () => {
  const ctx = liteSetup(), hide = set('personality.cognition.discretion', 1);
  const u = world(ctx, 'hush', {patch: {player: age(30), gleb: all(grown(36), hide, set('relations.alla', LOVE)), alla: all(grown(33), hide, set('relations.gleb', LOVE))}});
  home(ctx, u);
  for (let i = 0; i < 60 && !(state(ctx, u).bonds ?? []).some(b => b.status === 'active'); i++) wait(ctx, u, 24);
  const st = state(ctx, u), bond = st.bonds?.find(b => b.status === 'active');
  assert.ok(bond?.secret, 'пара не сложилась за 60 суток'); assert.ok(log(ctx, u).length);
  // Осторожные до предела: очевидцев нет, поэтому у третьих лиц нет ни одного сведения.
  const third = st.cognition.memories.filter(m => ['flirted', 'romance'].includes(m.claim.predicate) && [m.claim.subject, m.claim.value].some(x => ['gleb', 'alla'].includes(x)) && !['gleb', 'alla'].includes(m.npc));
  assert.deepEqual(third.filter(m => m.reliability > 0.35), []);
  yard(ctx, u, ['alla', 'gleb', 'zoya']);
  play(ctx, u, [act('ask_personal', 'alla', 'У тебя кто-нибудь есть')]);
  const N = (t, a = {}) => JSON.stringify(ctx.narrator(t, {universe_id: u, ...a}));
  const seen = [N('get_turn_context'), N('get_turn_context', {detail: 'compact'}), N('get_game_brief'), N('get_canon'), N('get_violations'), ...Object.keys(st.characters).map(x => N('get_character', {character_id: x})), ...st.turn_order.map(t => N('get_turn', {turn_id: t}))].join('\n');
  for (const c of st.closeness) assert.ok(!seen.includes(c.id), c.id);
  assert.equal(seen.match(/.{0,60}("couple"|npc_closeness|npc_date|"secret"|romance"|"love"|flirted|"hearts").{0,60}/)?.[0], undefined);
  assert.doesNotMatch(seen, /"couple"|npc_closeness|npc_date|"secret"|romance"|"love"|flirted|"hearts"/);
  for (const t of ['get_history', 'get_cognition']) fails('FORBIDDEN', () => ctx.narrator(t, {universe_id: u}));
  assert.match(JSON.stringify(ctx.owner('get_history', {universe_id: u, limit: 500})), /npc_closeness/);
});

test('36-C21 при полной неосторожности посторонний, которого рядом быть не могло, всё равно не очевидец', () => {
  const ctx = liteSetup(), open = set('personality.cognition.discretion', 0);
  // Описана одна комната игрока: где Глеб и Алла видятся, миру неизвестно, — значит, и увидеть их вместе никто не мог.
  const u = world(ctx, 'loud', {patch: {player: age(30), gleb: all(grown(36), open, set('relations.alla', LOVE)), alla: all(grown(33), open, set('relations.gleb', LOVE))}});
  home(ctx, u); wait(ctx, u, 24 * 40);
  const st = state(ctx, u), own = st.social_log.filter(e => ['npc_flirt', 'npc_closeness'].includes(e.kind));
  assert.ok(own.length > 3, 'проявления были');
  const seen = st.cognition.memories.filter(m => m.kind === 'observation' && ['flirted', 'romance'].includes(m.claim.predicate) && ![m.claim.subject, m.claim.value].includes(m.npc));
  assert.deepEqual(seen.map(m => `${m.npc}: ${m.claim.subject}→${m.claim.value}`), []);
});

test('36-C22 ревность и слух — только из полученного сведения: видел сам; кто не видел — не ревнует', () => {
  const ctx = liteSetup();
  const jealous = f => ({player: age(30), alla: all(PAIR().alla, set('personality.cognition.discretion', 0)), zoya: all(grown(38), set('personality.cognition.suspicion', 0.9), set('relations.player', {...LOVE, trust: 40})), ...f});
  const run = (id, present) => { const u = world(ctx, id, {keep: ['alla', 'zoya'], patch: jealous()}); yard(ctx, u, present); for (let i = 0; i < 3; i++) play(ctx, u, [act('flirt', 'alla', `Алла, какие глаза ${i}`)]); return state(ctx, u); };
  const saw = run('saw', ['alla', 'zoya']), not = run('not', ['alla']);
  const mem = s => s.cognition.memories.filter(m => m.npc === 'zoya' && m.claim.predicate === 'flirted');
  assert.ok(mem(saw).some(m => m.claim.subject === 'player' && m.claim.value === 'alla' && m.source === 'self')); assert.equal(mem(not).length, 0);
  const j = (s, seed) => socialLife({state: s, hours: 24, seed}).social_events.filter(e => e.kind === 'npc_jealousy' && e.from === 'zoya' && e.to === 'player').length;
  const seeds = ['1', '2', '3', '4', '5'];
  assert.ok(seeds.every(x => j(saw, x) >= 1)); assert.ok(seeds.every(x => j(not, x) === 0));
});

test('36-C23 рассказчик не различает скрытое чувство: одинаковое поведение при любой любви, без причин отказа и чисел — и через HTTP', async () => {
  const ctx = liteSetup();
  const view = (id, r, f = () => {}) => { const u = world(ctx, id, {keep: ['alla'], patch: {...PAIR(), alla: all(PAIR().alla, set('relations.player', {...WARM, ...r}), f)}}); yard(ctx, u, ['alla']);
    return JSON.stringify([ctx.narrator('get_character', {universe_id: u, character_id: 'alla'}), ctx.narrator('get_turn_context', {universe_id: u}).present]); };
  assert.equal(view('n1', {romance: 0, love: 0, attachment: 0, attraction: 0}), view('n2', {romance: 90, love: 95, attachment: 80, attraction: 99}));
  // Скрытный не выдаёт интерес: видимый ответ на флирт тот же, что у равнодушного.
  const hide = set('personality.cognition.discretion', 0.9), shown = (id, r, f) => { const u = world(ctx, id, {keep: ['alla'], patch: {...PAIR(), alla: all(PAIR().alla, hide, set('relations.player', {...WARM, ...r}), f ?? (() => {}))}}); alone(ctx, u); return play(ctx, u, [act('flirt', 'alla', 'Какие глаза')]).res.consequences.reactions.map(x => [x.role, x.reaction, x.label]); };
  const loves = shown('m1', {romance: 90, love: 90}), indifferent = shown('m2', {romance: 0}, set(S + 'interested_in', []));
  assert.deepEqual(loves, indifferent);
  const u = world(ctx, 'web', {keep: ['alla'], patch: {...PAIR(), alla: all(PAIR().alla, set('relations.player', {...WARM, romance: 5, attraction: 5}))}}); alone(ctx, u);
  const server = createHttpServer(ctx.engine); await new Promise(r => server.listen(0, '127.0.0.1', r));
  try {
    const call = async (name, a) => (await (await fetch(`http://127.0.0.1:${server.address().port}/mcp`, {method: 'POST', headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + ctx.tokens.narrator}, body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name, arguments: {universe_id: u, ...a}}})})).json()).result;
    const w = () => ({operation_id: op(), expected_revision: rev(ctx, u)});
    const r = await call('submit_action', {...w(), turn_id: 'w1', actor_id: 'player', duration_seconds: 5, player_text: 'тянусь поцеловать', acts: [ask('kiss', 'тянусь поцеловать')]});
    assert.ok(!r.isError, JSON.stringify(r).slice(0, 300));
    const again = await call('get_turn', {turn_id: 'w1'}), done = await call('commit_turn', {...w(), turn_id: 'w1', fallback: true}), cx = await call('get_turn_context', {});
    for (const x of [r, again, done, cx]) assert.doesNotMatch(JSON.stringify(x).replaceAll('\\"', '"'), /"(why|wish|need|mark|mark_from|romance|love|attachment|attraction|hearts|diagnostics|quality|observed_hearts)":/);
    assert.match(JSON.stringify(r.structuredContent), /отказывает: поцелуй/);
  } finally { server.close(); server.closeAllConnections(); }
  assert.match(JSON.stringify(ctx.owner('get_turn', {universe_id: u, turn_id: 'w1'})), /"why":"not_wanted"/, 'владельцу причина видна');
  assert.deepEqual(narratorSafe({love: 5, romance: 4, attachment: 3, basis: {x: 1}, step: 'kiss'}), {step: 'kiss'});
});

test('36-C24 враждебность охлаждает, любовь держится; журнал воспроизводится; в 3.5 прежние правила флирта на месте', () => {
  const ctx = liteSetup(), u = world(ctx, 'hit', {keep: ['alla'], patch: PAIR()}); alone(ctx, u);
  const a = rel(ctx, u, 'alla'); play(ctx, u, [act('strike', 'alla', 'бью')]); const b = rel(ctx, u, 'alla');
  assert.ok(b.romance < a.romance && b.love < a.love && a.love - b.love < a.romance - b.romance);
  wait(ctx, u, 72);
  const v = ctx.owner('verify_integrity', {universe_id: u}); assert.ok(v.ok && v.replay_matches_snapshot);
  const o = world(ctx, 'v35', {rules: 'lite-3.5'}); yard(ctx, o, ['alla']); const p = rel(ctx, o, 'alla').attraction; play(ctx, o, [act('flirt', 'alla', 'Какие глаза')]);
  assert.equal(rel(ctx, o, 'alla').attraction, p + 2); assert.equal(rel(ctx, o, 'alla').romance, undefined); assert.equal(state(ctx, o).hearts, undefined);

});

test('36-C25 одно событие считается один раз: в периоде, в сцене и у давно знакомых', () => {
  const pair = {player: age(30), gleb: all(grown(36), set('relations.alla', LOVE)), alla: all(grown(33), set('relations.gleb', LOVE))};
  const {st} = base(pair, {keep: ['alla', 'gleb']});
  const e = {kind: 'npc_bonding', from: 'gleb', to: 'alla', period: 3, tick: 1};
  const run = n => courtshipPeriod({state: edit(st, s => { s.social_log = Array.from({length: n}, () => ({...e})); }), seed: 'one', period: 3});
  assert.equal(run(3).closeness.marks.filter(m => m.npc === 'alla' && m.kind === 'bonding').length, 1);
  assert.deepEqual(run(3).relation_deltas, run(1).relation_deltas);
  // Разговор за разговором в одной сцене — одно событие; «первое впечатление» от давно знакомого не возникает.
  const ctx = liteSetup(); let talked = 0;
  for (const id of ['t1', 't2', 't3', 't4', 't5']) {
    const u = world(ctx, id, {keep: ['alla'], patch: PAIR()}); alone(ctx, u);
    for (let i = 0; i < 6; i++) play(ctx, u, [act('small_talk', 'alla', `Как дела ${i}`)]);
    const h = state(ctx, u).hearts?.['alla>player'] ?? {};
    assert.ok((h.talk ?? 0) <= 1, `${id}: ${h.talk}`); assert.equal(h.met, undefined); talked += h.talk ?? 0;
  }
  assert.ok(talked >= 1, 'ни один разговор не удался — проверка пуста');
});

test('36-C26 границы держатся и по отдельности: родство, давление раньше в сцене, флирт без ответа, чужие шаги, возраст со слов игрока', () => {
  const {st: fam} = base({vera: all(grown(34), set('relations.kirill', LOVE)), kirill: all(grown(31), set('relations.vera', LOVE))});
  assert.deepEqual(decide({state: fam, seed: 's', npc: fam.characters.vera, from: 'kirill', step: 'date'}), {answer: 'declined', why: 'kin', final: true});
  const ctx = liteSetup(), u = world(ctx, 'prior', {keep: ['alla'], patch: PAIR()}); alone(ctx, u);
  play(ctx, u, [act('persuade', 'alla', 'Ну давай, не ломайся')]); play(ctx, u, [ask('kiss')]);
  assert.equal(last(ctx, u).status, 'declined', 'давление было в этой же сцене');
  // Дважды заигрывал без взаимности — больше не заигрывает; чужая взаимность или один раз — не повод молчать.
  const {st} = base({player: age(30), gleb: all(grown(36), set('relations.alla', LOVE)), alla: grown(33)}, {keep: ['alla', 'gleb']});
  const flirts = (n, response) => (ownWish({state: edit(st, s => { s.social_log = Array.from({length: n}, () => ({kind: 'npc_flirt', from: 'gleb', to: 'alla', response, period: 1})); }), x: 'gleb', y: 'alla'}) ?? []).some(w => w.step === 'flirt');
  assert.deepEqual([flirts(0), flirts(1, 'neutral'), flirts(2, 'neutral'), flirts(2, 'interested')], [true, true, false, true]);
  const open = (from, to) => closenessView(edit(st, s => { s.closeness = [{id: 'zz', from, to, step: 'date', status: 'accepted', at_ms: 0, scene_seq: 0}]; }), x => x).closeness?.length ?? 0;
  assert.deepEqual([open('gleb', 'alla'), open('gleb', 'player')], [0, 1]);
  const w = world(ctx, 'says', {keep: ['alla'], patch: {...PAIR(), alla: all(PAIR().alla, c => { delete c.age; })}}); alone(ctx, w);
  const t = play(ctx, w, [act('small_talk', 'alla', 'Алле сорок лет')]).turn_id;
  assert.throws(() => ctx.narrator('record_canon', {operation_id: op(), universe_id: w, expected_revision: rev(ctx, w), turn_id: t, quote: 'Алле сорок лет', entry: {id: 'age-says', text: 'Возраст', kind: 'fact'}, adulthood: {character: 'alla', age: 40}}), e => e.code === 'AGE_NOT_STATED' && /слова игрока/.test(e.message));
  assert.deepEqual(narratorSafe({why: 'not_wanted', wish: 0.2, need: 0.5, answer: 'declined'}), {answer: 'declined'});
});
