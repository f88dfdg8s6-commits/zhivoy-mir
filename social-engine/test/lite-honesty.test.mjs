// Честность — не скрытность (ТЗ v3, раздел 3 и тесты 4.3): ответ на обвинение зависит от памяти, ценностей,
// скрытности, опасений, доверия, темперамента и обстоятельств; несуществующий поступок не признаётся;
// слова — сведение с источником, а не факт; за игрока ничего не отвечается; рассказчику причины не видны.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {advance, importLite, liteScenario, liteSetup, scene} from './lite-helpers.mjs';
import {answerAccusation, honestyOf} from '../src/lite/life.js';
import {advanceLite, summarize} from '../src/lite/time.js';
import {reduce} from '../src/reducer.js';
import {Mind, applyCognition} from '../src/cognition/mind.js';
import {relation} from '../src/social/state.js';
import {seededRandom} from '../src/util.js';

const ctx0 = liteSetup();
const U0 = importLite(ctx0);
const BASE = ctx0.engine.store.universe(U0).state;
const SEED = ctx0.engine.store.seed(U0);

function person(id, {honesty, discretion}) {
  const c = structuredClone(BASE.characters[id]), p = c.personality;
  p.values = p.values.filter(v => v.id !== 'honesty' && !v.violated_by.includes('lie_exposed'));
  if (honesty !== undefined) p.values.push({id: 'honesty', weight: honesty, violated_by: ['lie_exposed'], upheld_by: []});
  p.cognition = {...p.cognition, discretion};
  return c;
}
const cur = () => ({trust: 50, attraction: 40});
function tally(y, {did, feels, n = 400}) {
  const x = BASE.characters.gleb, out = {admitted: 0, minimized: 0, denied: 0, refused: 0, lies: 0, reasons: null};
  for (let k = 0; k < n; k++) {
    const a = answerAccusation({y, x, rival: 'lera', did, feels, cur, couple: true, rng: seededRandom(`j:${k}`)});
    out[a.answer]++; if (!a.honest) out.lies++; out.reasons = a.reasons;
    if (!did) assert.ok(a.statements.every(s => s.predicate !== 'flirted' || s.negated), 'несуществующий поступок не признаётся');
    if (!did && !feels) assert.ok(a.honest && ['denied', 'refused'].includes(a.answer), 'невиновному незачем лгать');
    assert.ok(a.statements.every(s => s.subject === y.id && s.value === 'lera'), 'интерес и поступок — отдельные утверждения о себе');
  }
  return out;
}

test('4.3J при одинаковой скрытности разная честность даёт разные ответы и разные основания', () => {
  const honest = tally(person('alla', {honesty: 0.95, discretion: 0.5}), {did: true, feels: true});
  const liar = tally(person('alla', {honesty: 0.05, discretion: 0.5}), {did: true, feels: true});
  assert.equal(honest.reasons.discretion, liar.reasons.discretion);
  assert.notEqual(honest.reasons.honesty, liar.reasons.honesty);
  assert.ok(liar.lies > honest.lies, JSON.stringify({honest, liar}));
  assert.ok(honest.admitted > liar.admitted);
  // Без заданной ценности честности — нейтральное значение, а не выдуманное убеждение.
  assert.equal(honestyOf(person('alla', {discretion: 0.5})), 0.5);
});

test('4.3J честный скрытный молчит, но не лжёт; открытый лжец говорит охотно, но неправду', () => {
  const secretive = tally(person('nina', {honesty: 0.95, discretion: 0.95}), {did: true, feels: true});
  const openLiar = tally(person('zoya', {honesty: 0.05, discretion: 0.05}), {did: true, feels: true});
  assert.ok(secretive.refused > openLiar.refused, JSON.stringify({secretive, openLiar}));
  assert.ok(secretive.lies < openLiar.lies);
  assert.ok(openLiar.lies > 0 && secretive.refused > 0);
  // Невиновный (ни поступка, ни чувства): и тот и другой — правда или молчание (проверяется внутри tally).
  tally(person('nina', {honesty: 0.95, discretion: 0.95}), {did: false, feels: false});
  tally(person('zoya', {honesty: 0.05, discretion: 0.05}), {did: false, feels: false});
  // Только чувство без поступка: флирт не «признаётся».
  tally(person('zoya', {honesty: 0.05, discretion: 0.05}), {did: false, feels: true});
});

// ---------- Сцены выяснения отношений в жизни NPC ----------
function world() {
  const st = structuredClone(BASE);
  for (const c of Object.values(st.characters)) if (c.personality && !['alla', 'gleb', 'lera'].includes(c.id)) c.personality = {...c.personality, social: null};
  st.bonds = [{kind: 'couple', a: 'alla', b: 'gleb', status: 'active', since_tick: 0, since_hours: 0}];
  st.scene.present = [];
  return st;
}
const rel = (st, a, b, over) => { st.relations[a] = {...st.relations[a], [b]: {...relation(st, a, b), ...over}}; };
function hear(st, npc, source, claim) {
  const m = new Mind(st);
  const mem = m.remember(npc, {kind: 'statement', claim, source, reliability: relation(st, npc, source).trust / 100, circumstances: 'сказал(а) при встрече'});
  applyCognition(st, m.patch());
  return mem;
}
function live(st, seed, hours) {
  const before = structuredClone(st);
  return summarize(before, st, advanceLite({state: st, hours, seed, emit: (type, payload) => reduce(st, {type, payload})}));
}
function confrontations({guilty, n = 24, accused}) {
  const out = [];
  for (let k = 0; k < n; k++) {
    const st = world();
    if (accused) st.characters.gleb = person('gleb', accused);
    const p = st.characters.alla.personality;
    st.characters.alla = {...st.characters.alla, personality: {...p, temperament: {...p.temperament, assertiveness: 0.9}}};
    rel(st, 'alla', 'gleb', {trust: 55, attraction: 70, sympathy: 70});
    rel(st, 'alla', 'zoya', {trust: 85});
    if (guilty) {
      rel(st, 'gleb', 'lera', {attraction: 65});
      st.social_log.push({id: 'f-real', tick: 0, period: 0, kind: 'npc_flirt', from: 'gleb', to: 'lera'});
    } else rel(st, 'gleb', 'lera', {attraction: 0});
    hear(st, 'alla', 'zoya', {subject: 'gleb', predicate: 'romance', value: 'lera'});
    const life = live(st, `${SEED}:k${k}`, 72);
    for (const e of life.social_events.filter(x => x.kind === 'npc_jealous_scene')) out.push({e, st, life});
  }
  return out;
}

test('4.3K ложный слух: невиновный отрицает или отказывается отвечать; его слова — сведение с источником', () => {
  const scenes = confrontations({guilty: false});
  assert.ok(scenes.length > 0, 'сцены выяснения были');
  const answers = new Set();
  for (const {e, st, life} of scenes) {
    answers.add(e.answer);
    assert.ok(['denied', 'refused'].includes(e.answer) && e.honest, JSON.stringify(e));
    const words = life.cognition.memories.filter(m => m.npc === 'alla' && m.source === 'gleb');
    if (e.answer === 'refused') assert.deepEqual(words, [], 'отказ отвечать слов не оставляет');
    else {
      assert.ok(words.length > 0 && words.every(m => m.kind === 'statement' && m.claim.negated && m.reliability < 1), 'отрицание — слова Глеба, а не факт');
    }
    assert.ok(!st.world.facts.some(f => ['romance', 'flirted'].includes(f.proposition?.predicate)), 'ничего не стало фактом мира');
  }
  // Честный и скрытный обвиняемый — тот же ложный слух: иногда просто не хочет обсуждать личное.
  const quiet = confrontations({guilty: false, n: 40, accused: {honesty: 0.9, discretion: 0.95}});
  assert.ok(quiet.some(s => s.e.answer === 'refused'), quiet.map(s => s.e.answer).join());
  assert.ok(quiet.every(s => s.e.honest));
});

test('4.3K настоящий флирт: ответы разные — правда, частичное признание, ложь или молчание; ложь помечена в журнале', () => {
  const scenes = confrontations({guilty: true, n: 40});
  assert.ok(scenes.length > 0);
  const answers = new Set(scenes.map(s => s.e.answer));
  assert.ok(answers.size >= 2, `исход не предрешён: ${[...answers]}`);
  // Тот же поступок у честного: чаще признаёт, реже лжёт — по своим ценностям, а не по сценарию.
  const candid = confrontations({guilty: true, n: 40, accused: {honesty: 0.95, discretion: 0.3}});
  const lies = xs => xs.filter(s => !s.e.honest).length / xs.length;
  assert.ok(candid.some(s => s.e.answer === 'admitted'), candid.map(s => s.e.answer).join());
  assert.ok(lies(candid) < lies(scenes), `${lies(candid)} < ${lies(scenes)}`);
  for (const {e, life} of [...scenes, ...candid]) {
    assert.ok(['admitted', 'minimized', 'denied', 'refused'].includes(e.answer));
    assert.equal(e.reasons.guilty, true);
    if (e.answer === 'denied') assert.equal(e.honest, false, 'отрицание при настоящем флирте — ложь');
    for (const m of life.cognition.memories.filter(x => x.npc === 'alla' && x.source === 'gleb'))
      assert.ok(m.kind === 'statement' && m.reliability < 1, 'слова не превращаются в истину');
  }
});

test('4.3L за игрока не отвечают; причины и честность не видны рассказчику; роли разделены', () => {
  // Партнёр Аллы — игрок, слух о нём: ревность возможна, но ответа за игрока жизнь NPC не создаёт.
  for (let k = 0; k < 12; k++) {
    const st = world();
    st.bonds = [{kind: 'couple', a: 'alla', b: 'player', status: 'active', since_tick: 0, since_hours: 0}];
    const p = st.characters.alla.personality;
    st.characters.alla = {...st.characters.alla, personality: {...p, temperament: {...p.temperament, assertiveness: 0.9}}};
    rel(st, 'alla', 'player', {trust: 55, attraction: 70, sympathy: 70});
    rel(st, 'alla', 'zoya', {trust: 85});
    hear(st, 'alla', 'zoya', {subject: 'player', predicate: 'romance', value: 'lera'});
    const life = live(st, `${SEED}:p${k}`, 72);
    assert.ok(!life.social_events.some(e => e.kind === 'npc_jealous_scene' && e.to === 'player'), 'сцена с ответом игрока не разыгрывается');
    assert.ok(!life.cognition.memories.some(m => m.source === 'player'), 'слова игроку не приписываются');
    assert.ok(!life.relation_deltas.some(d => d.npc === 'player'), 'чувства игрока не меняются');
    assert.ok(!life.social_events.some(e => e.from === 'player'), 'поступки игроку не приписываются');
  }
  // Через движок: рассказчик и игрок не видят причин, честности и переосмыслений; контролёр видит.
  const ctx = liteSetup();
  const sc = liteScenario();
  const u = importLite(ctx, sc);
  scene(ctx, u, sc.scenes.road);
  const r = advance(ctx, u, 24 * 30);
  scene(ctx, u, sc.scenes.evening);
  const present = ctx.narrator('get_turn_context', {universe_id: u}).scene.present.map(p => p.id).filter(id => id !== 'player');
  const views = [r, ctx.narrator('get_turn_context', {universe_id: u}), ctx.narrator('get_turn_context', {universe_id: u, detail: 'full'}), ctx.narrator('get_game_brief', {universe_id: u}),
    ...present.map(id => ctx.narrator('get_character', {universe_id: u, character_id: id})),
    ctx.player('get_turn_context', {universe_id: u}), ctx.player('get_turn_context', {universe_id: u, detail: 'full'})];
  for (const v of views) {
    const s = JSON.stringify(v);
    // Черты личности (в т. ч. скрытность) рассказчик знает по карточке — он играет NPC; скрыты основания конкретных ответов.
    for (const secret of ['"honest":', '"answer":', 'guilty', 'stake', 'npc_jealous_scene', 'reappraised', 'переосмысл', 'npc_reflection', 'basis'])
      assert.ok(!s.includes(secret), `виден «${secret}»`);
  }
  // Владелец (право на скрытые данные) видит жизнь NPC по периодам — разделение ролей, а не потеря сведений.
  const c = ctx.owner('advance_time', {operation_id: `ctl-${process.pid}`, universe_id: u, expected_revision: ctx.owner('get_turn_context', {universe_id: u}).revision, hours: 24});
  assert.equal(c.life.periods, 3);
  assert.ok(Array.isArray(c.social_events));
});
