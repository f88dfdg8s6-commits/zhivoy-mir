// Независимый аудит, §21–22: межмодульные цепочки с проверкой каждого промежуточного состояния и равенство разных способов игры.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {SECRET, op, rev, throwsCode} from './helpers.mjs';
import {liteSetup, liteTurn, reattach} from './lite-helpers.mjs';
import {act, diff, home, play, rel, state, wait, world, yard} from './lite-v36-helpers.mjs';
import {town} from './lite-v36-town.mjs';
import {SocialEngine} from '../src/engine.js';
import {hashOf} from '../src/util.js';
import {examine, inspect} from '../src/lite/integrity.js';
import {Mind} from '../src/cognition/mind.js';
import {build, load, run} from '../tools/social-sim.mjs';

const call = (ctx, tool, u, input) => ctx.narrator(tool, {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), ...input});
const outcome = (ctx, u, turn_id, quote, o) => call(ctx, 'record_outcome', u, {turn_id, quote, ...o});
const did = (s, npc) => s.cognition.memories.filter(m => m.npc === npc && m.claim.predicate === 'did' && m.claim.subject === 'player');
const reopen = ctx => { ctx.engine.close(); ctx.engine = SocialEngine.open(ctx.path, {secret: SECRET}); reattach(ctx); };
const scene = (ctx, u, id, present, concealed) => call(ctx, 'set_scene', u, {scene: {id, title: 'Двор', publicness: 'public', noise: 0.2, location: 'Двор', place_id: 'yard', present: [{id: 'player', distance: 'near', ...(concealed ? {concealed: true} : {})}, ...present.map(p => ({id: p, distance: 'near'}))]}});

test('цепочка 1: скрытая помощь → результат → обнаружение → авторство → благодарность → пересказ → решение', () => {
  const ctx = liteSetup(), u = world(ctx, 'ch1', {keep: ['nina', 'vera'], patch: {nina: c => { c.relations = {...c.relations, player: {trust: 60, sympathy: 55, respect: 50}}; c.personality.temperament.warmth = 0.9; }}});
  scene(ctx, u, 'a', ['nina'], true); const b = rel(ctx, u, 'nina');
  play(ctx, u, [act('rescue', 'nina', 'незаметно оттаскиваю горящую балку от двери Нины', {outcome: 'attempted'})]);
  let d = state(ctx, u).deeds[0]; assert.deepEqual([d.outcome, d.observers], ['attempted', []]);
  const t = play(ctx, u, [], {text: 'Молчу.', lines: ['*Балка лежит в стороне, дверь Нины свободна.*']});
  outcome(ctx, u, t.turn_id, 'Балка лежит в стороне, дверь Нины свободна', {deed_id: d.id, outcome: 'succeeded'});
  assert.equal(state(ctx, u).deeds[0].outcome, 'succeeded'); assert.equal(did(state(ctx, u), 'nina').length, 0); assert.deepEqual(rel(ctx, u, 'nina'), b, 'обнаружен только результат');
  scene(ctx, u, 'b', ['nina']);
  play(ctx, u, [], {text: '— Это я убрал балку.', facts: [{mode: 'said', quote: 'Это я убрал балку', proposition: {subject: 'player', predicate: 'did', value: state(ctx, u).deeds[0].value, severity: 5, good: true, concerns: ['nina']}}]});
  d = state(ctx, u).deeds[0]; const a = rel(ctx, u, 'nina');
  assert.ok(d.appraisals.nina?.gratitude > 0, 'благодарность — когда стало известно, кому'); assert.ok(a.trust > b.trust && a.sympathy > b.sympathy);
  assert.equal(did(state(ctx, u), 'nina')[0].kind, 'statement', 'знает со слов, а не как очевидец');
  play(ctx, u, [], {text: '— Это я убрал балку.', facts: [{mode: 'said', quote: 'Это я убрал балку', proposition: {subject: 'player', predicate: 'did', value: d.value, severity: 5, good: true, concerns: ['nina']}}]});
  assert.equal(rel(ctx, u, 'nina').trust, a.trust, 'второй раз — ничего');
  home(ctx, u); for (let i = 0; i < 60 && !did(state(ctx, u), 'vera').length; i++) wait(ctx, u, 24);
  const heard = did(state(ctx, u), 'vera'); assert.ok(heard.length, 'Нина рассказала'); assert.ok(heard.every(m => m.kind === 'statement' && m.source === 'nina'));
  assert.ok(state(ctx, u).intentions.some(i => i.npc === 'nina' && i.about === 'player'), 'дальше Нина решает сама');
  assert.deepEqual(inspect(state(ctx, u)), []);
});

test('цепочка 2: просьба → обещание → попытка → частично → снова → успех → подтверждение → цель → воспоминание', () => {
  const ctx = liteSetup(), aim = {stages: [{id: 'p', label: 'починить насос', requires: [{kind: 'help', who: 'player', label: 'помочь починить насос'}]}], outcome: {subject: 'gleb', predicate: 'repaired', value: 'насос'}};
  const u = world(ctx, 'ch2', {keep: ['gleb', 'nina'], patch: {gleb: c => { c.personality.cognition.diligence = 0.2; c.personality.goals = [{id: 'pump', text: 'Починить насос', priority: 5, aim}]; c.relations = {...c.relations, player: {trust: 60, sympathy: 60, respect: 50}}; }}});
  const goal = () => (state(ctx, u).goals.gleb ?? [{status: 'active'}]).find(g => g.id === 'pump' || g.status), o = () => state(ctx, u).obligations?.[0], repaired = () => state(ctx, u).cognition.memories.filter(m => m.claim.predicate === 'repaired');
  yard(ctx, u, ['gleb']); play(ctx, u, [act('small_talk', 'gleb', 'Привет')]); home(ctx, u);
  for (let i = 0; i < 20 && !state(ctx, u).intentions.some(x => x.mode === 'ask_help'); i++) wait(ctx, u, 8);
  assert.ok(state(ctx, u).intentions.some(x => x.mode === 'ask_help' && x.npc === 'gleb'), 'попросил');
  yard(ctx, u, ['gleb'], {id: 'y2', travel: 5});
  play(ctx, u, [act('promise', 'gleb', 'Обещаю, помогу починить насос', {promise: {kind: 'do', what: 'починить насос'}})]); assert.equal(o().status, 'open'); assert.equal(goal().status, 'active');
  play(ctx, u, [act('help', 'gleb', 'берусь за насос', {outcome: 'attempted'})]); assert.equal(o().status, 'open', 'попытка — не исполнение');
  play(ctx, u, [act('keep_promise', 'gleb', 'меняю в насосе один узел из двух', {obligation_id: 'o1', outcome: 'partial'})]); assert.equal(o().status, 'partial');
  home(ctx, u); wait(ctx, u, 24); assert.equal(goal().status, 'active', 'половина ремонта — не ремонт'); assert.deepEqual(repaired(), []);
  yard(ctx, u, ['gleb'], {id: 'y3', travel: 5});
  const t = play(ctx, u, [act('help', 'gleb', 'дочиниваю насос', {outcome: 'attempted'})], {lines: ['*Насос загудел и дал воду.*']});
  outcome(ctx, u, t.turn_id, 'Насос загудел и дал воду', {deed_id: state(ctx, u).deeds.at(-1).id, outcome: 'succeeded'});
  outcome(ctx, u, t.turn_id, 'Насос загудел и дал воду', {obligation_id: 'o1', outcome: 'fulfilled'}); assert.match(o().status, /^fulfilled/);
  assert.deepEqual(repaired(), [], 'знание об итоге — после того, как цель закрыта');
  home(ctx, u); wait(ctx, u, 48); assert.equal(goal().status, 'achieved'); assert.ok(repaired().some(m => m.npc === 'gleb'));
  assert.deepEqual(inspect(state(ctx, u)), []);
});

test('цепочка 3: NPC сами — знакомство, встречи, общее время, симпатия, свидание; от нейтрального начала (36-C09)', async () => {
  let dated = 0, none = 0, outings = 0, refused = 0;
  // Миры взяты по номерам из выборки в 18 (docs/AUDIT_V36.md): в 16-м до свиданий дошло, в 1-м и 3-м за полгода — нет.
  for (const seed of [1, 3, 16]) {
    const r = await run({profile: 'strangers', seed, days: 150, story: true}), s = r.state, all = k => s.social_log.filter(e => e.kind === k);
    if (seed === 1) { const zero = build(await load(), 'strangers', 1), z = zero.ctx.engine.store.universe(zero.u).state; assert.ok(Object.values(z.characters).every(c => !Object.keys(c.initial_relations ?? {}).length) && !z.social_log.length, 'в начале никто никого не знает'); }
    assert.ok(all('npc_met').length > 0, 'знакомятся сами');
    outings += all('npc_outing').length; refused += all('npc_outing_declined').length;
    for (const d of all('npc_date')) {
      dated++; const before = k => all(k).findIndex(e => [e.from, e.to].includes(d.from) && [e.from, e.to].includes(d.to)), at = e => s.social_log.indexOf(e);
      const steps = ['npc_met', 'npc_outing', 'npc_closeness'].map(k => (before(k) < 0 ? null : at(all(k)[before(k)])));
      assert.ok(steps.every((x, i) => x !== null && x < at(d) && (i === 0 || steps[i - 1] < x)), `${d.from}–${d.to}: знакомство, общее время, предложение, свидание — ${steps}`);
    }
    if (!all('npc_date').length) none++;
    assert.deepEqual(inspect(s), []);
  }
  assert.ok(outings > 0 && refused > 0, 'зовут и отказывают'); assert.ok(dated > 0, 'до свиданий доходит'); assert.ok(none > 0, 'романтика не гарантирована');
});

test('цепочка 4: тайное событие → подозрение со слов → ошибочное убеждение → доказательство → пересмотр', () => {
  const ctx = liteSetup(), u = world(ctx, 'ch4', {keep: ['nina', 'vera', 'gleb']}); home(ctx, u);
  const s = structuredClone(state(ctx, u)), claim = {subject: 'gleb', predicate: 'did', value: 'кража', severity: 4};
  const m = new Mind(s, {tick: 1}), S = who => { const l = m.memoriesOf(who).filter(q => q.claim.value === 'кража'), w = x => m.strength(l.filter(q => !!q.claim.negated === x).map(q => [q, 1])).total; return w(false) - w(true); };
  assert.equal(m.memoriesOf('nina').length, 0, 'очевидцев не было');
  m.remember('vera', {kind: 'observation', claim: {subject: 'gleb', predicate: 'location', value: 'склад'}, source: 'self', reliability: 0.5, circumstances: 'видела у склада'});
  const said = m.remember('nina', {kind: 'statement', claim, source: 'vera', reliability: 0.5, circumstances: 'рассказала Вера'});
  assert.equal(said.source, 'vera'); assert.ok(S('nina') > 0, 'поверила слуху'); assert.equal((s.cognition.memories).filter(q => q.claim.value === 'кража' && q.kind === 'observation').length, 0, 'слух не стал наблюдением');
  m.remember('nina', {kind: 'observation', claim: {...claim, negated: true}, source: 'self', reliability: 0.95, circumstances: 'нашла пропажу'});
  assert.ok(S('nina') < 0, 'своё доказательство сильнее чужих слов');
});

test('цепочка 5: без игрока — беда, замечена, помощь, благодарность, отношение, дальнейшее', async () => {
  const r = await run({profile: 'ordinary', seed: 0, days: 60, story: true}), s = r.state, log = s.social_log;
  const e = log.find(x => x.kind === 'npc_helped' && x.need === 'upset'); assert.ok(e, 'кому-то стало плохо, и это заметили');
  assert.ok(e.cause && ['sympathy', 'duty', 'kindness', 'impress', 'gain'].includes(e.motive)); const d = s.deeds.find(x => x.id === e.deed_id);
  assert.deepEqual([d.actor, d.beneficiary, d.outcome], [e.from, e.to, 'succeeded']); assert.ok(d.appraisals[e.to]); assert.ok(log.some(x => x.period <= e.period && x.kind === 'npc_quarrel' && [x.from, x.to].includes(e.to)) || !e.cause.startsWith('quarrel'), 'причина настоящая');
  assert.ok(log.some(x => x.period >= e.period && x !== e && [x.from, x.to].includes(e.to) && [x.from, x.to].includes(e.from)), 'их история продолжилась');
  assert.ok(!s.turn_order.length && !s.deeds.some(x => x.actor === 'player'), 'игрок ни при чём');
});

test('цепочка 6: унижение → реакция → обида → решение → время → последствия держатся', () => {
  const ctx = liteSetup(), u = world(ctx, 'ch6', {keep: ['nina', 'vera']}); yard(ctx, u, ['nina', 'vera']); const b = rel(ctx, u, 'nina');
  const t = play(ctx, u, [act('spit', 'nina', 'плюю на Нину'), act('insult', 'nina', 'ничтожество')]); assert.ok(t.res.consequences.reactions.some(r => r.npc === 'nina'));
  const a = rel(ctx, u, 'nina'); assert.ok(a.resentment > b.resentment && a.respect < b.respect);
  assert.ok(did(state(ctx, u), 'vera').length, 'Вера видела'); const dec = state(ctx, u).decisions.filter(x => x.npc === 'nina' && x.status === 'active').length; assert.ok(dec > 0);
  home(ctx, u); wait(ctx, u, 24 * 20); const c = rel(ctx, u, 'nina'); assert.ok(c.resentment >= a.resentment * 0.8); assert.ok(c.respect <= a.respect && c.dislike >= a.dislike, 'само не прошло');
  const st = state(ctx, u); assert.deepEqual(st.decisions.map(x => `${x.scope}:${x.status}`), ['scene:expired'], 'решение «разговор окончен» было на ту сцену'); assert.ok(st.social_log.some(e => e.kind === 'npc_reflection' && e.from === 'nina'), 'обида обдумывалась');
  assert.ok(!st.social_log.some(e => ['npc_outing', 'npc_helped'].includes(e.kind) && e.from === 'nina' && e.to === 'player'));
});

test('цепочка 7: событие → перезапуск → та же жизнь, что без него; повторного начисления нет', () => {
  const life = stop => { const ctx = liteSetup(), u = world(ctx, 'ch7', {keep: ['nina', 'vera', 'gleb', 'alla']}); yard(ctx, u, ['nina', 'vera']); liteTurn(ctx, u, {turn_id: 'same', player_text: 'вытаскиваю Нину из-под балки', acts: [act('rescue', 'nina', 'вытаскиваю Нину из-под балки', {outcome: 'succeeded'})]});
    const r = rel(ctx, u, 'nina'); if (stop) { reopen(ctx); assert.deepEqual(rel(ctx, u, 'nina'), r); } home(ctx, u); for (let i = 0; i < 6; i++) { wait(ctx, u, 24); if (stop) reopen(ctx); }
    const v = ctx.owner('verify_integrity', {universe_id: u}); assert.ok(v.ok && v.replay_matches_snapshot); assert.equal(v.history.contradictions, 0);
    const s = state(ctx, u); return hashOf({r: s.relations, l: s.social_log, d: s.deeds.map(x => ({...x, turn_id: null, id: null})), n: s.cognition.memories.length, o: s.obligations ?? []}); };
  assert.equal(life(true), life(false));
});

// ---------- §22: способы игры ----------
const lived = s => JSON.parse(JSON.stringify({relations: s.relations, log: s.social_log, deeds: s.deeds.map(d => ({...d, appraisals: Object.fromEntries(Object.entries(d.appraisals).map(([k, a]) => [k, {...a, at_turn_seq: 0}]))})), goals: s.goals, ms: s.clock.social_ms, mem: s.cognition.memories.map(m => [m.npc, m.kind, m.claim, m.source]), plans: s.plans ?? []}));
test('время: сутки одним вызовом, 2×12, 6×4, 24×1 и ходами «молчу» — одна и та же жизнь', () => {
  const go = f => { const ctx = liteSetup(), u = town(ctx, 'slice'); home(ctx, u); f(ctx, u); return lived(state(ctx, u)); }, day = 5, one = go((c, u) => wait(c, u, 24 * day));
  assert.ok(one.log.length > 5);
  for (const [n, h] of [[2, 12], [6, 4], [24, 1]]) assert.deepEqual(go((c, u) => { for (let i = 0; i < n * day; i++) wait(c, u, h); }), one, `${n}×${h}`);
  assert.deepEqual(go((c, u) => { for (let i = 0; i < 6 * day; i++) play(c, u, [], {text: 'Сижу у себя.', seconds: 4 * 3600}); }), one, 'ходы без вмешательства');
});
test('подтверждение исхода: сразу, после смены сцены, после перезапуска и повтором запроса — одинаковый итог (36-24: серия)', () => {
  const go = mode => { const ctx = liteSetup(), u = world(ctx, 'conf', {keep: ['nina']}); let b; for (let k = 0; k < 4; k++) { yard(ctx, u, ['nina'], {id: `s${k}`}); b ??= rel(ctx, u, 'nina');
    if (mode === 'direct') { play(ctx, u, [act('help', 'nina', 'доношу сумки Нины до двери', {outcome: 'succeeded'})], {seconds: 5}); play(ctx, u, [], {text: 'Молчу.', seconds: 5, lines: ['*Сумки Нины у двери.*']}); continue; }
    play(ctx, u, [act('help', 'nina', 'доношу сумки Нины до двери', {outcome: 'attempted'})], {seconds: 5});
    if (mode === 'scene') yard(ctx, u, ['nina'], {id: `s${k}x`}); if (mode === 'restart') reopen(ctx);
    const t = play(ctx, u, [], {text: 'Молчу.', seconds: 5, lines: ['*Сумки Нины у двери.*']}), input = {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: t.turn_id, quote: 'Сумки Нины у двери', deed_id: state(ctx, u).deeds.at(-1).id, outcome: 'succeeded'};
    ctx.narrator('record_outcome', input); if (mode === 'replay') assert.equal(ctx.narrator('record_outcome', input).replayed, true); }
    assert.equal(state(ctx, u).deeds.length, 4); return diff(b, rel(ctx, u, 'nina')); };
  const base = go('direct');
  for (const m of ['confirm', 'scene', 'restart', 'replay']) { const r = go(m); for (const k of ['trust', 'sympathy', 'cooperation']) assert.ok(Math.abs(r[k] - base[k]) <= 0.15 * Math.abs(base[k]) + 0.05, `${m}.${k}: ${r[k]} против ${base[k]}`); }
});
test('сцена: переоткрытие той же сцены не начинает отношения заново; уход и длительное отсутствие — настоящие события', () => {
  const go = (id, f) => { const ctx = liteSetup(), u = world(ctx, 'sc', {keep: ['nina']}); yard(ctx, u, ['nina']); const b = rel(ctx, u, 'nina'); for (let i = 0; i < 6; i++) { f(ctx, u, i); play(ctx, u, [act('small_talk', 'nina', 'как дела')], {seconds: 5}); } return diff(b, rel(ctx, u, 'nina')).sympathy; };
  const one = go('one', () => {}), again = go('again', (c, u, i) => yard(c, u, ['nina'], {id: `r${i}`})), days = go('days', (c, u, i) => { home(c, u); wait(c, u, 48); yard(c, u, ['nina'], {id: `d${i}`}); });
  assert.ok(Math.abs(again - one) <= 1, `переоткрытия ${again}, одна сцена ${one}`); assert.ok(days >= one, 'дни порознь и новые встречи — больше поводов, чем минута');
});

// ---------- симуляции ----------
test('симулятор считает то же, что advance_time через MCP, и повторяется', async () => {
  const M = await load(), W = build(M, 'ordinary', 7); for (let d = 0; d < 8; d++) W.ctx.narrator('advance_time', {operation_id: op(), universe_id: W.u, expected_revision: M.H.rev(W.ctx, W.u), hours: 24});
  const real = W.ctx.engine.store.universe(W.u).state, a = await run({profile: 'ordinary', seed: 7, days: 8, trace: true}), b = await run({profile: 'ordinary', seed: 7, days: 8});
  assert.equal(hashOf(lived(a.state)), hashOf(lived(real))); assert.equal(hashOf(lived(a.state)), hashOf(lived(b.state)), 'счётчики диагностики на жизнь не влияют');
  assert.ok(Object.keys(a.snapshots.at(-1).funnel).length > 3);
});
test('диагностика: испорченная история старых сборок находится, но не переписывается; неизвестное остаётся неизвестным', () => {
  const ctx = liteSetup(), u = world(ctx, 'diag', {keep: ['nina', 'vera', 'gleb']}); yard(ctx, u, ['nina']);
  play(ctx, u, [act('help', 'nina', 'доношу сумки до двери', {outcome: 'succeeded'})]); assert.deepEqual(examine(state(ctx, u)), []);
  const s = structuredClone(state(ctx, u)), m = s.cognition.memories.find(q => q.claim.deed_id), d = s.deeds[0];
  s.cognition.memories.push({...m, id: 'bad1', npc: 'vera'}, {id: 'old1', npc: 'gleb', kind: 'observation', source: 'self', reliability: 0.5, circumstances: 'Вера и Нина были вместе', claim: {subject: 'vera', predicate: 'flirted', value: 'nina'}}, {...m, id: 'bad2', npc: 'gleb', kind: 'statement', source: null});
  d.appraisals.gleb = {via: 'saw', gratitude: 0.2, outcome: 'succeeded'}; d.confirmed = {turn_id: d.turn_id, quote: 'во дворе дует ветер'};
  s.obligations = [{id: 'o1', from: 'player', to: 'nina', kind: 'deliver', recipient: 'vera', status: 'fulfilled', history: [{status: 'open'}, {status: 'fulfilled'}, {status: 'open'}, {status: 'fulfilled'}]}];
  const before = hashOf(s), codes = examine(s).map(x => `${x.level}:${x.code}`).sort(); assert.equal(hashOf(s), before);
  for (const c of ['contradiction:eyewitness_not_present', 'contradiction:evidence_unrelated', 'contradiction:fulfilled_twice', 'contradiction:judged_without_knowing', 'contradiction:statement_without_teller', 'uncertain:delivery_without_receipt', 'uncertain:origin_unknown']) assert.ok(codes.includes(c), `${c} среди ${codes}`);
});
void throwsCode;
