// Исправления раздела 14: 14.1 происхождение сведений и независимость источников;
// 14.2 повторная интерпретация хода (acts и facts заменяются вместе, контролёр видит актуальное);
// 14.3 пересмотр подтверждённых и опровергнутых гипотез без отката истории.
import test from 'node:test';
import assert from 'node:assert/strict';
import {op, rev, roles, setScene, setup, tempDb, SECRET} from './helpers.mjs';
import {advance, cog, factTurn, inv, loadWorld, scene} from './cognition-helpers.mjs';
import {SocialEngine} from '../src/engine.js';
import {StrictGateway} from '../src/gateway.js';
import {createHttpServer, handleRpc} from '../src/mcp/server.js';

const expectCode = (fn, code) => assert.throws(fn, e => { assert.equal(e.code, code, e.message); return true; });
const stateOf = (ctx, u) => ctx.engine.store.universe(u).state;

function world(id, {mode, extra = 0} = {}) {
  const ctx = setup();
  const sc = inv();
  if (mode) sc.universe.mode = mode;
  const {u} = loadWorld(ctx, {id, sc});
  const base = sc.characters.find(c => c.id === 'sonya');
  for (let i = 1; i <= extra; i++) {
    ctx.owner('upsert_character', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u),
      character: {...structuredClone(base), id: 'g' + i, name: 'Сплетник ' + i, public_description: 'завсегдатай таверны'}});
  }
  return {ctx, u, sc};
}
let seq = 0;
/** Персонаж говорит утверждение вслух в сцене с перечисленными слушателями (обычный ход с фактом said). */
function says(ctx, u, speaker, listeners, claim) {
  const n = ++seq;
  setScene(ctx, u, {id: `say-${n}`, title: `Разговор ${n}`, publicness: 'private', noise: 0,
    present: [speaker, ...listeners].map(id => ({id, distance: 'near'}))});
  const q = `Говорю как есть: ${claim.subject} — ${claim.negated ? 'не ' : ''}${claim.predicate} ${claim.value}`;
  factTurn(ctx, u, {turn_id: `t-say-${n}`, player_text: q, facts: [{mode: 'said', quote: q, proposition: claim}]}, 'narrator', speaker);
}
const sees = (ctx, u, npc, proposition, reliability = 0.9) =>
  ctx.owner('world_observation', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), npc_ids: [npc], proposition, reliability, circumstances: 'видел(а) сам(а)'});
const allegation = (c, npc, claim, negated = false) => c.hypotheses.find(h => h.npc === npc && h.origin.type === 'allegation'
  && h.proposition.subject === claim.subject && h.proposition.value === claim.value && !!h.proposition.negated === negated);
const memOf = (c, npc, claim) => c.memories.filter(m => m.npc === npc && m.claim.subject === claim.subject && m.claim.value === claim.value && !!m.claim.negated === !!claim.negated);

const BRIBE = {subject: 'oskar', predicate: 'did', value: 'bribe', place: 'harbor', slot: 'day3', severity: 3, concerns: ['ilya']};
const SALT = {subject: 'zhanna', predicate: 'did', value: 'salt-smuggling', place: 'harbor', slot: 'day2', severity: 3, concerns: ['ilya']};
const WELL = {subject: 'oskar', predicate: 'did', value: 'poison-well', severity: 3, concerns: ['ilya']};
const BETRAY = {subject: 'fedor', predicate: 'did', value: 'betrayal', place: 'harbor', slot: 'day3', severity: 3, concerns: ['ilya']};
const FERRY = {subject: 'fedor', predicate: 'location', value: 'ferry', slot: 'day3'};

// ---------- 14.1 Происхождение и независимость ----------

test('1. два пересказа одного наблюдения — один независимый источник', () => {
  const run = (id, relays) => {
    const {ctx, u} = world(id);
    sees(ctx, u, 'marta', BRIBE);
    says(ctx, u, 'marta', ['fedor', 'zhanna'], BRIBE);
    for (const r of relays) says(ctx, u, r, ['ilya'], BRIBE);
    return {ctx, u, c: cog(ctx, u)};
  };
  const one = run('p1a', ['fedor']);
  const two = run('p1b', ['fedor', 'zhanna']);
  const h1 = allegation(one.c, 'ilya', BRIBE), h2 = allegation(two.c, 'ilya', BRIBE);
  assert.ok(Math.abs(h2.credence - h1.credence) < 1e-9, `второй пересказ не добавил силы (${h1.credence} → ${h2.credence})`);
  assert.deepEqual(two.c.provenance.hypotheses[h2.id].independent_agents, ['marta']);
  assert.notEqual(h2.status, 'confirmed');
  const mem = memOf(two.c, 'ilya', BRIBE);
  assert.equal(mem.length, 1, 'одно и то же сведение не дублируется в памяти');
  assert.deepEqual(mem[0].also_heard_from, ['zhanna'], 'но Илья помнит, что слышал это и от Жанны');
});

test('2. десять повторений слуха не увеличивают его доказательную силу', () => {
  const {ctx, u} = world('p2', {extra: 10});
  const gossips = Array.from({length: 10}, (_, i) => 'g' + (i + 1));
  says(ctx, u, 'player', gossips, WELL);
  says(ctx, u, gossips[0], ['ilya'], WELL);
  const first = allegation(cog(ctx, u, 'ilya'), 'ilya', WELL).credence;
  for (const g of gossips.slice(1)) says(ctx, u, g, ['ilya'], WELL);
  const c = cog(ctx, u, 'ilya');
  const h = allegation(c, 'ilya', WELL);
  assert.ok(Math.abs(h.credence - first) < 1e-9, `${first} → ${h.credence}`);
  assert.deepEqual(c.provenance.hypotheses[h.id].independent_agents, ['player']);
  assert.equal(h.status, 'open');
});

test('3. циклическая передача не создаёт новых независимых источников', () => {
  const {ctx, u} = world('p3');
  const anomaly = {subject: '?', predicate: 'did', value: 'theft-c17', place: 'warehouse', slot: 'night1', severity: 3, concerns: ['marta']};
  const claim = {...anomaly, subject: 'zhanna'};
  sees(ctx, u, 'marta', anomaly);
  sees(ctx, u, 'marta', claim, 0.7);
  const culprit = c => c.hypotheses.find(h => h.npc === 'marta' && h.kind === 'culprit' && h.proposition.subject === 'zhanna');
  const before = culprit(cog(ctx, u, 'marta')).credence;
  says(ctx, u, 'marta', ['fedor'], claim);   // Марта → Фёдор
  says(ctx, u, 'fedor', ['marta'], claim);   // Фёдор → Марта (возврат)
  says(ctx, u, 'fedor', ['oskar'], claim);   // Фёдор → Оскар
  says(ctx, u, 'oskar', ['marta'], claim);   // Оскар → Марта (круг)
  const c = cog(ctx, u, 'marta');
  assert.equal(culprit(c).credence, before, 'уверенность Марты не выросла от собственного слуха');
  assert.equal(memOf(c, 'marta', claim).length, 1);
  assert.ok(c.log.filter(l => l.type === 'echo_ignored').length >= 2);
  const all = cog(ctx, u);
  const oskarMem = memOf(all, 'oskar', claim)[0];
  assert.deepEqual(all.provenance.memories[oskarMem.id].chain, ['marta', 'fedor']);
});

test('4. действительно независимые наблюдения позволяют подтвердить гипотезу', () => {
  const indep = world('p4a');
  sees(indep.ctx, indep.u, 'marta', SALT);
  sees(indep.ctx, indep.u, 'sonya', SALT);
  says(indep.ctx, indep.u, 'marta', ['ilya'], SALT);
  says(indep.ctx, indep.u, 'sonya', ['ilya'], SALT);
  const c = cog(indep.ctx, indep.u, 'ilya');
  const h = allegation(c, 'ilya', SALT);
  assert.equal(h.status, 'confirmed');
  assert.deepEqual([...c.provenance.hypotheses[h.id].independent_agents].sort(), ['marta', 'sonya']);
  // Тот же объём разговоров, но первоисточник один — вывода нет.
  const dep = world('p4b');
  sees(dep.ctx, dep.u, 'marta', SALT);
  says(dep.ctx, dep.u, 'marta', ['ilya', 'sonya'], SALT);
  says(dep.ctx, dep.u, 'sonya', ['ilya'], SALT);
  assert.notEqual(allegation(cog(dep.ctx, dep.u, 'ilya'), 'ilya', SALT).status, 'confirmed');
});

test('5. NPC не получает скрытых сведений о происхождении информации', () => {
  const {ctx, u} = world('p5');
  sees(ctx, u, 'marta', SALT);
  says(ctx, u, 'marta', ['fedor'], SALT);
  says(ctx, u, 'fedor', ['zhanna'], SALT);
  says(ctx, u, 'zhanna', ['ilya'], SALT);
  const all = cog(ctx, u);
  const m = memOf(all, 'ilya', SALT)[0];
  const allowed = ['id', 'npc', 'kind', 'claim', 'source', 'informant_basis', 'at', 'circumstances', 'reliability', 'base_reliability', 'notes', 'also_heard_from'];
  for (const k of Object.keys(m)) assert.ok(allowed.includes(k), 'лишнее поле в субъективной памяти: ' + k);
  assert.equal(m.source, 'zhanna');
  assert.equal(m.informant_basis, 'heard', 'Жанна сама не видела — это всё, что Илья может знать');
  const raw = JSON.stringify(m);
  assert.ok(!raw.includes('marta') && !raw.includes('fedor') && !raw.includes('Марта') && !raw.includes('Фёдор'));
  assert.equal(memOf(all, 'fedor', SALT)[0].informant_basis, 'saw');
  assert.deepEqual(all.provenance.memories[m.id].chain, ['marta', 'fedor', 'zhanna'], 'служебная цепочка видна только владельцу');
  const ilyaHyp = allegation(all, 'ilya', SALT);
  assert.ok(!JSON.stringify(ilyaHyp).includes('marta'), 'и в гипотезе NPC нет первоисточника');
});

// ---------- 14.2 Повторная интерпретация ----------

const THOUGHT = 'Я молчу и только думаю про себя: никто не знает, что ящик C17 вынес я. Вслух ничего не говорю.';
const thoughtFact = mode => ({mode, quote: 'никто не знает, что ящик C17 вынес я',
  proposition: {subject: 'player', predicate: 'did', value: 'theft-c17', place: 'warehouse', slot: 'night1', severity: 3, concerns: ['ilya']}});

function strictWorld(id) {
  const w = world(id, {mode: 'strict'});
  scene(w.ctx, w.u, w.sc, 'shop');
  return w;
}
function finishStrict(ctx, u, turnId) {
  const n = ctx.narrator('submit_narration', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: turnId, narration: THOUGHT, reaction_spans: {}, commit: false});
  assert.equal(n.passed, true, JSON.stringify(n.violations));
  const t = ctx.controller('get_turn', {universe_id: u, turn_id: turnId});
  ctx.controller('submit_verdict', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: turnId, attempt: n.attempt, verdicts: t.checklist.map(c => ({id: c.id, pass: true}))});
  return ctx.server('commit_turn', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: turnId, attempt: n.attempt});
}
const noTrace = (ctx, u, before) => {
  const s = stateOf(ctx, u);
  assert.ok(!s.cognition.memories.some(m => m.claim.value === 'theft-c17' && m.claim.subject === 'player'), 'ни один NPC не получил сведение');
  assert.deepEqual(s.relations, before.relations, 'отношения не изменились');
  assert.equal(s.cognition.investigations.length, 0);
  assert.equal(s.cognition.hypotheses.length, before.cognition.hypotheses.length);
};

test('6, 8. отклонённый факт не попадает в память NPC; facts: [] удаляет его полностью; повторная проверка входа', () => {
  const {ctx, u} = strictWorld('r6');
  const before = structuredClone(stateOf(ctx, u));
  const sub = ctx.narrator('submit_action', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 'think', actor_id: 'player', player_text: THOUGHT, acts: [], facts: [thoughtFact('said')]});
  assert.equal(sub.status, 'awaiting_review');
  ctx.controller('review_interpretation', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 'think', approved: false, notes: 'это мысль, а не реплика'});
  // Повторная интерпретация проходит те же проверки, что и первая.
  const revise = extra => ctx.narrator('revise_interpretation', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 'think', acts: [], ...extra});
  expectCode(() => revise({}), 'INVALID_INPUT');
  expectCode(() => revise({facts: [{...thoughtFact('said'), quote: 'я украл ящик'}]}), 'QUOTE_NOT_IN_SOURCE');
  expectCode(() => revise({facts: [{...thoughtFact('covert'), proposition: {...thoughtFact('covert').proposition, subject: 'fedor'}}]}), 'INVALID_INPUT');
  expectCode(() => ctx.player('revise_interpretation', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 'think', acts: [], facts: []}), 'FORBIDDEN');
  const r = revise({facts: []});
  assert.equal(r.status, 'awaiting_review');
  assert.deepEqual(ctx.controller('get_turn', {universe_id: u, turn_id: 'think'}).interpretation.facts, []);
  ctx.controller('review_interpretation', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 'think', approved: true, interpretation_hash: r.interpretation_hash});
  assert.equal(finishStrict(ctx, u, 'think').committed, true);
  noTrace(ctx, u, before);
  assert.equal(stateOf(ctx, u).world.facts.length, before.world.facts.length, 'ни одного нового факта мира');
  assert.deepEqual(ctx.owner('get_turn', {universe_id: u, turn_id: 'think'}).consequences.hidden.cognition.memories, []);
});

test('7. исправление said → covert не раскрывает тайное действие', () => {
  const {ctx, u} = strictWorld('r7');
  const before = structuredClone(stateOf(ctx, u));
  ctx.narrator('submit_action', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 'think', actor_id: 'player', player_text: THOUGHT, acts: [], facts: [thoughtFact('said')]});
  ctx.controller('review_interpretation', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 'think', approved: false, notes: 'мысль'});
  const r = ctx.narrator('revise_interpretation', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 'think', acts: [], facts: [thoughtFact('covert')]});
  ctx.controller('review_interpretation', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 'think', approved: true, interpretation_hash: r.interpretation_hash});
  finishStrict(ctx, u, 'think');
  noTrace(ctx, u, before);
  const thefts = s => s.world.facts.filter(f => f.proposition.value === 'theft-c17' && f.proposition.subject === 'player').length;
  assert.equal(thefts(stateOf(ctx, u)), thefts(before) + 1, 'тайное действие стало фактом мира');
  advance(ctx, u, 48);
  assert.ok(!stateOf(ctx, u).cognition.memories.some(m => m.claim.value === 'theft-c17'));
  assert.ok(!JSON.stringify(ctx.narrator('get_turn_context', {universe_id: u})).includes('theft-c17'));
  assert.ok(!JSON.stringify(ctx.narrator('get_turn_context', {universe_id: u, detail: 'full'})).includes('theft-c17'));
});

test('9. контролёр проверяет актуальные facts (шлюз), устаревшее утверждение отклоняется', async () => {
  const {ctx, u} = strictWorld('r9');
  const before = structuredClone(stateOf(ctx, u));
  const reviews = [];
  let call = 0;
  const gw = new StrictGateway({engine: ctx.engine, serverToken: ctx.tokens.server, controllerToken: ctx.tokens.controller,
    interpreter: async () => (++call === 1 ? {acts: [], facts: [thoughtFact('said')]} : {acts: [], facts: [thoughtFact('covert')]}),
    narrator: async () => ({narration: THOUGHT, reaction_spans: {}}),
    controller: {
      reviewInterpretation: async args => { reviews.push(structuredClone(args)); return {approved: !args.facts.some(f => f.mode === 'said'), notes: 'мысль подана как реплика'}; },
      verify: async ({checklist}) => checklist.map(c => ({id: c.id, pass: true}))
    }});
  const out = await gw.playerTurn({principal: ctx.engine.authenticate(ctx.tokens.player), universe_id: u, turn_id: 'gw', player_text: THOUGHT});
  assert.equal(out.published, true);
  assert.equal(reviews.length, 2);
  assert.equal(reviews[0].facts[0].mode, 'said');
  assert.equal(reviews[1].facts.length, 1, 'исправленные факты дошли до контролёра');
  assert.equal(reviews[1].facts[0].mode, 'covert', 'на повторной проверке контролёр видел исправленные факты');
  noTrace(ctx, u, before);
  // Утверждение, выданное для устаревшей интерпретации, не принимается.
  scene(ctx, u, inv(), 'shop');
  const s1 = ctx.narrator('submit_action', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 'stale', actor_id: 'player', player_text: THOUGHT, acts: [], facts: [thoughtFact('said')]});
  const r = ctx.narrator('revise_interpretation', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 'stale', acts: [], facts: []});
  assert.notEqual(r.interpretation_hash, s1.interpretation_hash);
  expectCode(() => ctx.controller('review_interpretation', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 'stale', approved: true, interpretation_hash: s1.interpretation_hash}), 'INTERPRETATION_CHANGED');
});

test('сквозная проверка через MCP (HTTP), строгий режим: отклонение, исправление facts, утверждение, сохранение сервером', async () => {
  const {ctx, u} = strictWorld('r-mcp');
  const before = structuredClone(stateOf(ctx, u));
  const server = createHttpServer(ctx.engine);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}/mcp`;
  const call = async (role, name, args) => {
    const res = await fetch(base, {method: 'POST', headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + ctx.tokens[role]},
      body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name, arguments: args}})});
    const body = await res.json();
    if (body.result.isError) throw Object.assign(new Error(body.result.structuredContent.error.message), {code: body.result.structuredContent.error.code});
    return body.result.structuredContent;
  };
  const r = async () => (await call('owner', 'get_turn_context', {universe_id: u})).revision;
  try {
    const list = async role => (await (await fetch(base, {method: 'POST', headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + ctx.tokens[role]},
      body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/list'})})).json()).result.tools;
    const tools = await list('narrator');
    const reviseTool = tools.find(t => t.name === 'revise_interpretation');
    assert.ok(reviseTool.inputSchema.properties.facts && /facts/.test(reviseTool.description), 'MCP-схема описывает facts при исправлении');
    assert.ok(!tools.some(t => t.name === 'review_interpretation'), 'рассказчик не утверждает сам');
    assert.ok((await list('controller')).find(t => t.name === 'review_interpretation').inputSchema.properties.interpretation_hash);
    await call('narrator', 'submit_action', {operation_id: op(), universe_id: u, expected_revision: await r(), turn_id: 'm1', actor_id: 'player', player_text: THOUGHT, acts: [], facts: [thoughtFact('said')]});
    await call('controller', 'review_interpretation', {operation_id: op(), universe_id: u, expected_revision: await r(), turn_id: 'm1', approved: false, notes: 'мысль'});
    const rv = await call('narrator', 'revise_interpretation', {operation_id: op(), universe_id: u, expected_revision: await r(), turn_id: 'm1', acts: [], facts: []});
    const seen = await call('controller', 'get_turn', {universe_id: u, turn_id: 'm1'});
    assert.deepEqual(seen.interpretation.facts, []);
    await call('controller', 'review_interpretation', {operation_id: op(), universe_id: u, expected_revision: await r(), turn_id: 'm1', approved: true, interpretation_hash: rv.interpretation_hash});
    const n = await call('narrator', 'submit_narration', {operation_id: op(), universe_id: u, expected_revision: await r(), turn_id: 'm1', narration: THOUGHT, reaction_spans: {}, commit: true});
    assert.equal(n.committed, false);
    const t = await call('controller', 'get_turn', {universe_id: u, turn_id: 'm1'});
    await call('controller', 'submit_verdict', {operation_id: op(), universe_id: u, expected_revision: await r(), turn_id: 'm1', attempt: n.attempt, verdicts: t.checklist.map(c => ({id: c.id, pass: true}))});
    assert.equal((await call('server', 'commit_turn', {operation_id: op(), universe_id: u, expected_revision: await r(), turn_id: 'm1', attempt: n.attempt})).committed, true);
  } finally { server.close(); }
  noTrace(ctx, u, before);
});

// ---------- 14.3 Пересмотр убеждений ----------

/** Илья ошибочно убеждается в предательстве Фёдора: двое, кому он доверяет (Марта и Оскар), уверяют, что сами видели. */
function wrongConviction(id, opts = {}) {
  const w = world(id, opts);
  sees(w.ctx, w.u, 'marta', BETRAY);
  sees(w.ctx, w.u, 'oskar', BETRAY);
  says(w.ctx, w.u, 'marta', ['ilya'], BETRAY);
  says(w.ctx, w.u, 'oskar', ['ilya'], BETRAY);
  return w;
}
/** Оправдание: Илья сам находит письмо настоящего виновника, двое видели Фёдора на пароме, а Оскар и Марта признают, что обознались. */
function exonerate(ctx, u) {
  const innocent = {...BETRAY, negated: true};
  sees(ctx, u, 'ilya', innocent, 0.95);
  sees(ctx, u, 'zhanna', FERRY);
  sees(ctx, u, 'sonya', FERRY);
  says(ctx, u, 'zhanna', ['ilya'], FERRY);
  says(ctx, u, 'sonya', ['ilya'], FERRY);
  sees(ctx, u, 'oskar', innocent);
  says(ctx, u, 'oskar', ['ilya'], innocent);
  sees(ctx, u, 'marta', innocent);
  says(ctx, u, 'marta', ['ilya'], innocent);
}

test('10, 12, 13. подтверждённое убеждение пересматривается; история и решения остаются, отношения сами не восстанавливаются', () => {
  const {ctx, u} = wrongConviction('v10');
  let c = cog(ctx, u, 'ilya');
  const P = allegation(c, 'ilya', BETRAY);
  assert.equal(P.status, 'confirmed', 'Илья поверил двум независимым «очевидцам»: ' + P.credence);
  const s1 = structuredClone(stateOf(ctx, u));
  const decision = s1.decisions.find(d => d.npc === 'ilya' && d.subject === 'fedor' && d.kind === 'no_cooperation');
  assert.ok(decision, 'и принял устойчивое решение');
  const eventsBefore = ctx.owner('get_history', {universe_id: u, limit: 500}).events;
  advance(ctx, u, 24 * 180); // полгода
  const relBefore = structuredClone(stateOf(ctx, u).relations.ilya.fedor);
  exonerate(ctx, u);
  c = cog(ctx, u, 'ilya');
  const P2 = c.hypotheses.find(h => h.id === P.id);
  const N = allegation(c, 'ilya', BETRAY, true);
  assert.equal(N.status, 'confirmed', 'невиновность доказана');
  assert.equal(P2.status, 'refuted');
  assert.deepEqual(P2.status_history.map(x => x.to), ['confirmed', 'open', 'refuted'], 'сначала сомнение, затем опровержение');
  // 12. Произошедшее не переписано: прежние события журнала неизменны, вывод и решение остались в истории.
  const eventsAfter = ctx.owner('get_history', {universe_id: u, limit: 500}).events;
  assert.deepEqual(eventsAfter.slice(0, eventsBefore.length), eventsBefore);
  assert.ok(c.log.some(l => l.type === 'hypothesis_confirmed' && l.hypothesis === P.id));
  assert.ok(c.log.some(l => l.type === 'belief_revised' && l.hypothesis === P.id));
  assert.ok(ctx.owner('verify_integrity', {universe_id: u}).ok);
  // 13. Решение и отношения не сбрасываются автоматически.
  const s2 = stateOf(ctx, u);
  assert.equal(s2.decisions.find(d => d.id === decision.id).status, 'active');
  assert.deepEqual(s2.relations.ilya.fedor, relBefore, 'ни одно измерение отношения к Фёдору не восстановлено само собой');
  // Личность решает, что делать: тёплый и не слишком злопамятный Илья намерен помириться при встрече.
  assert.ok(s2.intentions.some(i => i.npc === 'ilya' && i.about === 'fedor' && i.kind === 'reconcile' && i.status === 'active' && i.disclosure === 'on_encounter'));
  // Информаторы сами отказались от прежних слов: их ранние показания больше не учитываются, но память о них сохранена.
  const oldWords = c.memories.filter(m => ['marta', 'oskar'].includes(m.source) && m.claim.value === 'betrayal' && !m.claim.negated);
  assert.equal(oldWords.length, 2);
  const counted = id => c.provenance.hypotheses[id].counted_support.concat(c.provenance.hypotheses[id].counted_against).map(x => x.memory);
  for (const m of oldWords) assert.ok(P2.supporting.includes(m.id) && !counted(P2.id).includes(m.id) && !counted(N.id).includes(m.id), 'в истории есть, в расчёте не участвует');
  assert.equal(c.log.filter(l => l.type === 'retraction_noticed').length, 2);
});

test('11. опровергнутая гипотеза может быть вновь открыта; расследование возобновляется', () => {
  const {ctx, u} = world('v11');
  says(ctx, u, 'player', ['ilya'], BETRAY);           // обвинение с чужих слов
  advance(ctx, u, 2);                                  // Илья начинает разбираться
  sees(ctx, u, 'oskar', FERRY); sees(ctx, u, 'marta', FERRY);
  says(ctx, u, 'oskar', ['ilya'], FERRY); says(ctx, u, 'marta', ['ilya'], FERRY);
  let c = cog(ctx, u, 'ilya');
  const P = allegation(c, 'ilya', BETRAY);
  assert.equal(P.status, 'refuted', 'алиби от двух независимых очевидцев');
  advance(ctx, u, 2);
  const invEnded = cog(ctx, u, 'ilya').investigations.find(i => i.group === P.group);
  assert.ok(invEnded && invEnded.status !== 'active');
  // Новые независимые сведения: Жанна и Соня сами видели Фёдора за делом, Илья сам видел его у причала.
  sees(ctx, u, 'zhanna', BETRAY); sees(ctx, u, 'sonya', BETRAY);
  says(ctx, u, 'zhanna', ['ilya'], BETRAY); says(ctx, u, 'sonya', ['ilya'], BETRAY);
  sees(ctx, u, 'ilya', {subject: 'fedor', predicate: 'location', value: 'harbor', slot: 'day3'});
  c = cog(ctx, u, 'ilya');
  const P2 = c.hypotheses.find(h => h.id === P.id);
  assert.notEqual(P2.status, 'refuted');
  assert.ok(P2.status_history.some(x => x.from === 'refuted' && x.to === 'open'), 'гипотеза вновь открыта');
  advance(ctx, u, 2);
  const again = cog(ctx, u, 'ilya').investigations.find(i => i.id === invEnded.id);
  assert.ok(again.rounds.length >= 1, 'расследование возобновлено, прежний этап сохранён');
  assert.ok(again.history.some(x => x.to === 'active' && x.reason));
});

test('14. повторный пересчёт и повторное подтверждение не начисляют социальные последствия дважды', () => {
  const {ctx, u} = wrongConviction('v14');
  const P = allegation(cog(ctx, u, 'ilya'), 'ilya', BETRAY);
  assert.equal(P.status, 'confirmed');
  const rel1 = structuredClone(stateOf(ctx, u).relations.ilya.fedor);
  // Сведения, не относящиеся к делу, вызывают пересчёт — отношения не меняются.
  sees(ctx, u, 'ilya', {subject: 'zhanna', predicate: 'location', value: 'harbor', slot: 'day5'});
  sees(ctx, u, 'ilya', {subject: 'oskar', predicate: 'location', value: 'office', slot: 'day5'});
  assert.deepEqual(stateOf(ctx, u).relations.ilya.fedor, rel1);
  // Сомнение (Оскар отказывается от своих слов) и повторное подтверждение (новый независимый очевидец).
  says(ctx, u, 'oskar', ['ilya'], {...BETRAY, negated: true});
  let h = cog(ctx, u, 'ilya').hypotheses.find(x => x.id === P.id);
  assert.equal(h.status, 'open', 'появилось сомнение: ' + h.credence);
  sees(ctx, u, 'ilya', {...BETRAY, place: 'harbor'}, 0.9);
  h = cog(ctx, u, 'ilya').hypotheses.find(x => x.id === P.id);
  assert.equal(h.status, 'confirmed');
  assert.deepEqual(h.status_history.map(x => x.to), ['confirmed', 'open', 'confirmed']);
  const s = stateOf(ctx, u);
  assert.deepEqual(s.relations.ilya.fedor, rel1, 'последствия подтверждения начислены один раз');
  assert.equal(s.decisions.filter(d => d.npc === 'ilya' && d.subject === 'fedor' && d.kind === 'no_cooperation').length, 1);
  assert.equal(s.intentions.filter(i => i.npc === 'ilya' && i.about === 'fedor' && i.kind === 'confront_later').length, 1);
});

test('15. происхождение сведений и история пересмотра сохраняются после перезапуска', () => {
  const path = tempDb();
  const ctx = setup({path});
  const sc = inv();
  const {u} = loadWorld(ctx, {id: 'v15', sc});
  sees(ctx, u, 'marta', BETRAY); sees(ctx, u, 'oskar', BETRAY);
  says(ctx, u, 'marta', ['ilya'], BETRAY); says(ctx, u, 'oskar', ['ilya'], BETRAY);
  exonerate(ctx, u);
  const before = cog(ctx, u);
  assert.ok(Object.keys(before.provenance.memories).length > 0);
  ctx.engine.close();
  const engine = SocialEngine.open(path, {secret: SECRET});
  const ctx2 = {engine, ...roles(engine, {owner: engine.createPrincipal({id: 'owner-new-chat', role: 'owner', universes: [u]})})};
  assert.deepEqual(cog(ctx2, u), before);
  assert.ok(ctx2.owner('verify_integrity', {universe_id: u}).ok, 'и пересчитывается из журнала');
  const P = allegation(before, 'ilya', BETRAY);
  assert.deepEqual(P.status_history.map(x => x.to), ['confirmed', 'open', 'refuted']);
  engine.close();
});

test('16. рассказчик не получает скрытого через новые поля, события, ошибки и побочные эффекты', () => {
  const {ctx, u, sc} = wrongConviction('v16');
  exonerate(ctx, u);
  const quiet = world('v16-quiet');
  // Побочный эффект: число событий за прошедшее время одинаково, есть скрытая деятельность или нет.
  const delta = (c, uu) => { const a = rev(c, uu); const r = advance(c, uu, 6, 'narrator'); return {d: r.revision - a, keys: Object.keys(r).sort()}; };
  const busy = delta(ctx, u), calm = delta(quiet.ctx, quiet.u);
  assert.deepEqual(busy, calm);
  // Поля контекста и хода.
  scene(ctx, u, sc, 'shop');
  const raw = JSON.stringify([ctx.narrator('get_turn_context', {universe_id: u}), ctx.narrator('get_turn_context', {universe_id: u, detail: 'full'})]);
  for (const leak of ['provenance', 'status_history', 'also_heard_from', 'informant_basis', 'chain', 'counted_support', 'obs:m', 'claim:marta', 'echo_ignored', 'retraction_noticed', 'belief_revised', 'regret', 'independent_agents'])
    assert.ok(!raw.includes(leak), 'утечка: ' + leak);
  const t = ctx.narrator('get_turn', {universe_id: u, turn_id: stateOf(ctx, u).turn_order.at(-1)});
  assert.equal(t.consequences.hidden, undefined);
  // Ошибки не служат оракулом: существующую улику и чужую память нельзя «прощупать».
  ctx.owner('add_evidence', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), evidence_id: 'letter', indicates: {...BETRAY, negated: true}, strength: 0.9, place: 'office', difficulty: 0});
  expectCode(() => ctx.narrator('add_evidence', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), evidence_id: 'letter', indicates: BETRAY, strength: 0.9, place: 'office', difficulty: 0}), 'FORBIDDEN');
  expectCode(() => ctx.narrator('get_cognition', {universe_id: u, character_id: 'ilya'}), 'FORBIDDEN');
  expectCode(() => ctx.narrator('get_cognition', {universe_id: u, character_id: 'nobody'}), 'FORBIDDEN');
  // MCP: инструменты скрытого слоя не предлагаются.
  const tools = handleRpc(ctx.engine, ctx.engine.authenticate(ctx.tokens.narrator), {jsonrpc: '2.0', id: 1, method: 'tools/list'}).result.tools.map(x => x.name);
  for (const x of ['get_cognition', 'get_history', 'add_evidence', 'add_world_fact', 'world_observation']) assert.ok(!tools.includes(x));
  // Подсказка при встрече не называет звеньев цепочки и источников.
  setScene(ctx, u, {id: 's-meet', title: 'Встреча', publicness: 'private', noise: 0, present: [{id: 'ilya', distance: 'near'}, {id: 'fedor', distance: 'near'}]});
  const met = ctx.narrator('get_turn_context', {universe_id: u});
  for (const b of met.encounter_briefs) assert.ok(!/Жанн|Сон|Оскар|Март/.test(b.behavior), b.behavior);
});
