// Раздел 14: самостоятельные подозрения, гипотезы и расследования NPC.
// Каждый тест работает в изолированной вселенной сценария «Склад» (scenarios/investigation.json).
// Тесты проверяют механизм (код), а не текст рассказчика.
import test from 'node:test';
import assert from 'node:assert/strict';
import {op, rev, roles, setScene, setup, tempDb, SECRET} from './helpers.mjs';
import {advance, cog, factTurn, inv, loadWorld, observe, scene} from './cognition-helpers.mjs';
import {SocialEngine, TOOLS} from '../src/engine.js';
import {handleRpc} from '../src/mcp/server.js';

const expectCode = (fn, code) => assert.throws(fn, e => { assert.equal(e.code, code, e.message); return true; });
const stateOf = (ctx, u) => ctx.engine.store.universe(u).state;
const culprit = (c, subject) => c.hypotheses.find(h => h.kind === 'culprit' && h.proposition.subject === subject);
const theft = {subject: '?', predicate: 'did', value: 'theft-c17', place: 'warehouse', slot: 'night1', severity: 3, concerns: ['ilya']};

/** Основная линия: игрок тайно вынес ящик; утром Илья обнаруживает пропажу. Никто не говорит Илье, что делать. */
function theftCase(ctx, id, {evidence = ['ledger-c17', 'footprints'], facts = false, witnesses = ['marta_saw_player', 'marta_saw_fedor', 'oskar_ferried_fedor', 'fedor_saw_player']} = {}) {
  const {u, sc} = loadWorld(ctx, {id, evidence, facts});
  scene(ctx, u, sc, 'night');
  factTurn(ctx, u, sc.turns.covert_theft);
  observe(ctx, u, sc, 'crate_missing');
  for (const w of witnesses) observe(ctx, u, sc, w);
  return {u, sc};
}

test('14.1 противоречие между двумя заявлениями игрока в разных сценах замечается и становится парой гипотез', () => {
  const ctx = setup();
  const {u, sc} = loadWorld(ctx, {id: 'c1'});
  scene(ctx, u, sc, 'tavern');
  factTurn(ctx, u, sc.turns.claim_home);
  let c = cog(ctx, u, 'ilya');
  assert.equal(c.hypotheses.length, 0, 'одно заявление — ещё не противоречие');
  const first = c.memories.find(m => m.source === 'player' && m.claim.value === 'home');
  assert.ok(first, 'заявление запомнено с источником');
  assert.equal(first.kind, 'statement');
  assert.equal(first.at.scene_id, 's-tavern');
  assert.match(first.circumstances, /Вчера ночью я был дома/, 'обстоятельства: дословная цитата');
  assert.ok(first.reliability > 0 && first.reliability < 1);

  scene(ctx, u, sc, 'pier');
  factTurn(ctx, u, sc.turns.claim_pier);
  c = cog(ctx, u, 'ilya');
  const pair = c.hypotheses.filter(h => h.origin.type === 'contradiction');
  assert.equal(pair.length, 2, 'две конкурирующие версии одного расхождения');
  assert.deepEqual(new Set(pair.map(h => h.proposition.value)), new Set(['home', 'pier']));
  assert.deepEqual(pair[0].origin.scenes, ['s-tavern', 's-pier'], 'сведения из разных сцен');
  assert.ok(pair.every(h => h.blames === 'player' && h.status === 'open'), 'обе версии — открытые: противоречие не равно разоблачению');
  assert.ok(c.log.some(l => l.type === 'contradiction_noticed'));
  // Марты не было ни в одной сцене — она ничего не знает.
  assert.equal(cog(ctx, u, 'marta').memories.filter(m => m.source === 'player').length, 0);

  // Илья сам вспоминает лодку игрока у причала той ночью: расхождение разрешено, старое сведение пересмотрено.
  ctx.owner('world_observation', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), npc_ids: ['ilya'],
    proposition: {subject: 'player', predicate: 'location', value: 'pier', slot: 'night1'}, circumstances: 'видел лодку игрока у причала ночью', reliability: 0.9});
  c = cog(ctx, u, 'ilya');
  const pier = c.hypotheses.find(h => h.origin.type === 'contradiction' && h.proposition.value === 'pier');
  const home = c.hypotheses.find(h => h.origin.type === 'contradiction' && h.proposition.value === 'home');
  assert.equal(pier.status, 'confirmed');
  assert.equal(home.status, 'refuted');
  const old = c.memories.find(m => m.id === first.id);
  assert.ok(old.reliability < first.reliability, 'старое заявление теперь весит меньше');
  assert.match(old.notes.at(-1).note, /пересмотрено/);
});

test('14.2 расследование начинается без указания игрока; 14.9 незаинтересованный NPC не расследует', () => {
  const ctx = setup();
  const {u, sc} = loadWorld(ctx, {id: 'c2'});
  observe(ctx, u, sc, 'crate_missing'); // и Илья, и Соня видят пропажу
  assert.equal(stateOf(ctx, u).turn_order.length, 0, 'ни одного хода игрока');
  advance(ctx, u, 2);
  const ilya = cog(ctx, u, 'ilya');
  assert.equal(ilya.investigations.length, 1);
  const i = ilya.investigations[0];
  assert.equal(i.status, 'active');
  assert.match(i.goal, /выяснить/);
  assert.ok(i.budget_hours > 0 && i.spent_hours > 0 && i.spent_hours <= 2, 'действует в пределах прошедшего времени');
  assert.ok(stateOf(ctx, u).intentions.some(x => x.npc === 'ilya' && x.kind === 'investigate' && x.disclosure === 'hidden' && x.origin === i.id),
    'собственное скрытое намерение выяснить');

  advance(ctx, u, 48);
  const sonya = cog(ctx, u, 'sonya');
  assert.equal(sonya.memories.length, 1, 'Соня видела то же самое');
  assert.equal(sonya.investigations.length, 0, 'но разбираться не стала');
  const skip = sonya.log.find(l => l.type === 'not_worth_attention');
  assert.ok(skip && skip.interest < skip.threshold, 'решение принято по её личности: интерес ниже порога');
});

test('14.3 NPC обмениваются и сопоставляют сведения без участия игрока', () => {
  const ctx = setup();
  const {u} = theftCase(ctx, 'c3');
  advance(ctx, u, 2);
  const ilya = cog(ctx, u, 'ilya');
  const q = ilya.log.find(l => l.type === 'questioned' && l.asked === 'marta');
  assert.ok(q && q.shared >= 1, 'Илья сам расспросил Марту');
  const told = ilya.memories.filter(m => m.kind === 'testimony' && m.source === 'marta');
  assert.ok(told.length >= 2, 'её сведения стали его показаниями с источником');
  assert.ok(told.every(m => m.reliability < 0.9), 'пересказ менее достоверен, чем собственное наблюдение');
  // Сопоставление: показание Марты стало основанием для подозрений.
  assert.ok(ilya.hypotheses.some(h => h.kind === 'culprit' && h.supporting.some(id => told.some(m => m.id === id))));
  advance(ctx, u, 2);
  const after = cog(ctx, u, 'ilya');
  assert.ok(after.log.some(l => l.type === 'questioned' && l.asked === 'oskar'));
  assert.ok(after.log.some(l => l.type === 'contradiction_noticed'), 'показания Марты и Оскара сопоставлены и не сошлись');
  // Сокрытие: Фёдор покрывает друга.
  advance(ctx, u, 2);
  const f = cog(ctx, u, 'ilya').log.find(l => l.asked === 'fedor');
  assert.equal(f.type, 'information_concealed');
  assert.equal(f.shared, 0);
  assert.ok(f.concealed >= 1);
  assert.equal(stateOf(ctx, u).turn_order.length, 1, 'единственный ход игрока — сама скрытая кража');
});

test('14.4 тайна раскрывается без признания игрока: улики и показания, найденные самим NPC', () => {
  const ctx = setup();
  const {u} = theftCase(ctx, 'c4'); // истина в мире появляется только из скрытого хода игрока
  for (const h of [2, 2, 2, 3]) advance(ctx, u, h);
  const c = cog(ctx, u, 'ilya');
  const h = culprit(c, 'player');
  assert.equal(h.status, 'confirmed');
  assert.equal(h.matches_world, 'true', 'вывод совпал с объективным фактом мира');
  const sup = c.memories.filter(m => h.supporting.includes(m.id));
  assert.ok(new Set(sup.map(m => m.source)).size >= 2, 'не менее двух независимых источников');
  assert.ok(sup.some(m => m.kind === 'evidence'), 'улика найдена при обыске');
  assert.deepEqual([...c.investigations[0].found].sort(), ['footprints', 'ledger-c17']);
  assert.equal(c.investigations[0].status, 'concluded');
  // Игрок ни разу не говорил о краже.
  const turns = Object.values(stateOf(ctx, u).turns);
  assert.ok(turns.every(t => t.facts.every(f => f.mode !== 'said' || f.proposition.value !== 'theft-c17')));
});

test('14.5 хорошо скрытая тайна остаётся скрытой', () => {
  const ctx = setup();
  // Игрок не оставил следов и свидетелей: улик нет, никто не видел его у склада.
  const {u} = theftCase(ctx, 'c5', {evidence: [], witnesses: ['oskar_ferried_fedor']});
  for (const h of [6, 12, 24, 48]) advance(ctx, u, h);
  const c = cog(ctx, u, 'ilya');
  const inv0 = c.investigations[0];
  assert.equal(inv0.status, 'abandoned');
  assert.match(inv0.end_reason, /нет доступных зацепок|интерес угас/, 'остановлено из-за отсутствия доказательств');
  assert.ok(inv0.searched.includes('warehouse'), 'Илья честно искал');
  assert.equal(c.hypotheses.filter(h => h.proposition.subject === 'player').length, 0, 'подозрения на игрока нет: не на чем его построить');
  assert.equal(c.hypotheses.find(h => h.kind === 'unknown_culprit').status, 'open', 'пропажа остаётся загадкой');
  for (const npc of ['ilya', 'marta', 'oskar', 'fedor', 'zhanna', 'sonya']) {
    assert.ok(!cog(ctx, u, npc).memories.some(m => m.claim.subject === 'player' && m.claim.value === 'theft-c17'), npc + ' не знает правды');
  }
});

test('14.6 подозрение падает на невиновного', () => {
  const ctx = setup();
  // Марта видела Фёдора у ворот; у пустого места лежит его рабочая перчатка (оставлена днём). Алиби Илья не знает.
  const {u} = theftCase(ctx, 'c6', {evidence: ['glove'], facts: true, witnesses: ['marta_saw_fedor']});
  for (const h of [2, 2, 3]) advance(ctx, u, h);
  const c = cog(ctx, u, 'ilya');
  const h = culprit(c, 'fedor');
  assert.ok(h, 'Фёдор стал подозреваемым');
  assert.equal(h.matches_world, 'false', 'а в действительности он невиновен');
  assert.ok(h.credence >= 0.25, `подозрение заметное: ${h.credence}`);
  assert.ok(c.hypotheses.filter(x => x.kind === 'culprit').every(x => x.credence <= h.credence), 'и главное');
  assert.ok(stateOf(ctx, u).relations.ilya.fedor.trust < 50, 'подозрение уже меняет отношение');
  assert.equal(culprit(c, 'player'), undefined, 'на настоящего виновника нет ни одной ниточки');
});

test('14.7 новое сведение опровергает ошибочную гипотезу', () => {
  const ctx = setup();
  const {u} = theftCase(ctx, 'c7', {facts: true});
  advance(ctx, u, 2);
  const before = culprit(cog(ctx, u, 'ilya'), 'fedor');
  assert.equal(before.status, 'open');
  advance(ctx, u, 2); // Илья расспрашивает Оскара: тот сам перевозил Фёдора ночным паромом
  const c = cog(ctx, u, 'ilya');
  const after = culprit(c, 'fedor');
  assert.equal(after.status, 'refuted');
  assert.ok(after.credence < before.credence && after.credence <= 0.12);
  const alibi = c.memories.find(m => after.contradicting.includes(m.id));
  assert.equal(alibi.source, 'oskar');
  assert.equal(alibi.claim.value, 'ferry');
  assert.ok(after.history.length >= 2, 'история доверия к гипотезе сохранена');
  assert.ok(c.log.some(l => l.type === 'hypothesis_refuted' && l.hypothesis === after.id));
});

test('14.8 два NPC по-разному истолковывают одни и те же сведения', () => {
  const ctx = setup();
  const {u} = loadWorld(ctx, {id: 'c8'});
  const both = (proposition) => ctx.owner('world_observation', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), npc_ids: ['ilya', 'marta'], proposition, reliability: 0.8});
  both(theft);
  both({subject: 'player', predicate: 'location', value: 'warehouse', slot: 'night1'});
  both({subject: 'fedor', predicate: 'location', value: 'warehouse', slot: 'night1'});
  const ilya = cog(ctx, u, 'ilya'), marta = cog(ctx, u, 'marta');
  assert.deepEqual(ilya.memories.map(m => m.claim), marta.memories.map(m => m.claim), 'сведения одинаковые');
  const top = c => c.hypotheses.filter(h => h.kind === 'culprit').sort((a, b) => b.credence - a.credence)[0].proposition.subject;
  assert.equal(top(ilya), 'player', 'Илья мало знает игрока и больше подозревает его');
  assert.equal(top(marta), 'fedor', 'Марта симпатизирует игроку и больше подозревает Фёдора');
});

test('14.10 подозрение меняет планы: решение, намерение, отложенная цель, отказ в просьбе', () => {
  const ctx = setup();
  const {u, sc} = theftCase(ctx, 'c10');
  const s0 = stateOf(ctx, u);
  assert.equal(s0.decisions.filter(d => d.npc === 'ilya').length, 0);
  for (const h of [2, 2, 2, 3]) advance(ctx, u, h);
  const s = stateOf(ctx, u);
  const h = culprit(cog(ctx, u, 'ilya'), 'player');
  assert.equal(h.status, 'confirmed');
  const d = s.decisions.find(x => x.npc === 'ilya' && x.subject === 'player' && x.kind === 'no_cooperation');
  assert.ok(d && d.status === 'active' && d.scope === 'durable' && d.basis === 'investigation:' + h.id);
  assert.ok(s.intentions.some(i => i.npc === 'ilya' && i.about === 'player' && i.kind === 'confront_later' && i.status === 'active'));
  assert.equal(s.goals.ilya.find(g => g.id === 'season').status, 'postponed', 'гибкий Илья отложил прежнюю цель');
  assert.ok(s.relations.ilya.player.trust < 35 - 20);
  scene(ctx, u, sc, 'shop');
  const res = ctx.narrator('submit_action', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 't-req',
    actor_id: 'player', player_text: 'Илья, дай мне в долг ещё один ящик соли.', acts: [{kind: 'request', target: 'ilya', quote: 'дай мне в долг ещё один ящик соли'}]});
  assert.notEqual(res.consequences.reactions.find(r => r.npc === 'ilya').reaction, 'comply');
});

test('14.11 расследование продолжается после перезапуска и в новом чате', () => {
  const path = tempDb();
  const ctx = setup({path});
  const {u} = theftCase(ctx, 'c11');
  advance(ctx, u, 2);
  const before = cog(ctx, u);
  ctx.engine.close();

  const engine = SocialEngine.open(path, {secret: SECRET});
  const tokens = {owner: engine.createPrincipal({id: 'owner-2', role: 'owner', universes: [u]}),
    narrator: engine.createPrincipal({id: 'narrator-new-chat', role: 'narrator', universes: [u]})};
  const ctx2 = {engine, ...roles(engine, tokens)};
  assert.deepEqual(cog(ctx2, u), before, 'всё познавательное состояние восстановлено из базы');
  assert.ok(ctx2.owner('verify_integrity', {universe_id: u}).ok, 'и пересчитывается из журнала событий');
  const id = before.investigations[0].id;
  for (const h of [2, 2, 3]) advance(ctx2, u, h);
  const c = cog(ctx2, u, 'ilya');
  const i = c.investigations.find(x => x.id === id);
  assert.ok(i.spent_hours > before.investigations[0].spent_hours, 'то же расследование продолжилось');
  assert.equal(i.status, 'concluded');
  assert.equal(culprit(c, 'player').status, 'confirmed');
  assert.ok(ctx2.owner('verify_integrity', {universe_id: u}).ok);
  engine.close();
});

test('14.12 игрок и рассказчик не видят скрытых подозрений без игрового основания', () => {
  const ctx = setup();
  const {u, sc} = theftCase(ctx, 'c12');
  const narratorTick = advance(ctx, u, 2, 'narrator');
  assert.deepEqual(Object.keys(narratorTick).sort(), ['hours', 'note', 'revision', 'social_hours']);
  for (const h of [2, 2, 3]) advance(ctx, u, h);
  assert.equal(culprit(cog(ctx, u, 'ilya'), 'player').status, 'confirmed');

  for (const who of ['narrator', 'player']) {
    expectCode(() => ctx[who]('get_cognition', {universe_id: u}), 'FORBIDDEN');
    expectCode(() => ctx[who]('get_history', {universe_id: u}), 'FORBIDDEN');
  }
  // Игрока нет рядом с Ильёй: ни следа подозрений в контексте рассказчика.
  setScene(ctx, u, {id: 's-office', title: 'Контора', publicness: 'private', noise: 0, present: [{id: 'ilya', distance: 'near'}, {id: 'marta', distance: 'near'}]});
  const away = JSON.stringify([ctx.narrator('get_turn_context', {universe_id: u}), ctx.narrator('get_turn_context', {universe_id: u, detail: 'full'})]);
  for (const leak of ['theft-c17', '"investigate"', 'hypothes', 'ledger-c17', 'confront_later']) assert.ok(!away.includes(leak), 'утечка: ' + leak);
  const turn = ctx.narrator('get_turn', {universe_id: u, turn_id: 't-theft'});
  assert.equal(turn.consequences.hidden, undefined, 'скрытая часть хода не выдаётся');
  assert.ok(ctx.owner('get_turn', {universe_id: u, turn_id: 't-theft'}).consequences.hidden.world_facts.length === 1);
  const playerView = JSON.stringify([ctx.player('get_turn_context', {universe_id: u}), ctx.player('get_turn_context', {universe_id: u, detail: 'full'})]);
  assert.ok(!playerView.includes('theft-c17') && !playerView.includes('investigat'));
  // MCP: инструменты скрытого слоя не предлагаются этим ролям вовсе.
  for (const who of ['narrator', 'player']) {
    const tools = handleRpc(ctx.engine, ctx.engine.authenticate(ctx.tokens[who]), {jsonrpc: '2.0', id: 1, method: 'tools/list'}).result.tools.map(t => t.name);
    for (const t of ['get_cognition', 'get_history', 'add_evidence', 'add_world_fact', 'world_observation']) assert.ok(!tools.includes(t), `${who}: ${t}`);
  }
  // Основание появляется при встрече: Илья с игроком в одной сцене — рассказчик получает поведенческую подсказку.
  scene(ctx, u, sc, 'shop');
  const met = ctx.narrator('get_turn_context', {universe_id: u});
  assert.ok(met.encounter_briefs.some(b => b.npc === 'ilya' && b.about === 'player'));
  assert.ok(met.active_intentions.some(i => i.npc === 'ilya' && i.kind === 'confront_later'));
  assert.ok(!JSON.stringify(met).includes('"investigate"'), 'скрытое намерение расследовать по-прежнему скрыто');
});

test('14.13 NPC расследуют друг друга', () => {
  const ctx = setup();
  const {u, sc} = loadWorld(ctx, {id: 'c13', evidence: ['manifest', 'tarp']});
  observe(ctx, u, sc, 'smuggling_suspected');
  observe(ctx, u, sc, 'oskar_saw_zhanna');
  for (const h of [3, 3, 3]) advance(ctx, u, h);
  const oskar = cog(ctx, u, 'oskar');
  const i = oskar.investigations[0];
  assert.ok(i, 'Оскар начал расследование');
  assert.ok(i.steps.some(s => s.action === 'search' && s.target === 'harbor'));
  assert.ok(i.found.includes('manifest') && i.found.includes('tarp'));
  const h = culprit(oskar, 'zhanna');
  assert.equal(h.status, 'confirmed');
  assert.equal(h.matches_world, 'true');
  // Вывод дошёл до партнёра Оскара, и у Ильи появилась собственная гипотеза о Жанне.
  const ilya = cog(ctx, u, 'ilya');
  assert.ok(ilya.memories.some(m => m.source === 'oskar' && m.claim.subject === 'zhanna' && m.claim.value === 'smuggling'));
  assert.ok(ilya.hypotheses.some(x => x.proposition.subject === 'zhanna' && x.origin.type === 'allegation'));
  assert.equal(stateOf(ctx, u).turn_order.length, 0, 'игрок в этом не участвовал');
});

test('14.14 нет сведений о событии, которое никто не наблюдал и о котором не рассказывали', () => {
  const ctx = setup();
  const {u} = loadWorld(ctx, {id: 'c14'});
  const key = {subject: 'player', predicate: 'did', value: 'take-key', place: 'warehouse', severity: 2, concerns: ['ilya']};
  // Улика существует объективно, но ни у кого нет повода её искать.
  ctx.owner('add_evidence', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), evidence_id: 'key-dust', indicates: key, strength: 0.9, place: 'warehouse', difficulty: 0});
  setScene(ctx, u, {id: 's-ware', title: 'Склад днём', publicness: 'private', noise: 0.2, place: 'warehouse', time_slot: 'day1-noon',
    present: [{id: 'player', distance: 'near'}, {id: 'ilya', distance: 'far'}]});
  factTurn(ctx, u, {turn_id: 't-key', player_text: 'Пока Илья отвернулся, я незаметно сунул ключ от склада в карман.',
    facts: [{mode: 'covert', quote: 'незаметно сунул ключ от склада в карман', proposition: key}]});
  for (const h of [6, 24, 72]) advance(ctx, u, h);
  const all = cog(ctx, u);
  assert.ok(all.world.facts.some(f => f.proposition.value === 'take-key'), 'событие в мире произошло');
  assert.ok(!all.memories.some(m => m.claim.value === 'take-key'), 'но ни один NPC о нём не знает');
  assert.ok(!all.hypotheses.some(h => h.proposition.value === 'take-key'));
  assert.equal(all.investigations.length, 0, 'существование тайны и улики — не повод для подозрений');
  assert.ok(!all.log.some(l => l.type === 'searched'));
});

test('14.15 принудительного раскрытия нет: вывод нельзя назначить, подстроить или получить из одного слуха', () => {
  const ctx = setup();
  const {u, sc} = theftCase(ctx, 'c15', {evidence: [], witnesses: []});
  // Нет инструмента, которым можно назначить гипотезу или вывод.
  assert.ok(!TOOLS.some(t => /hypothes|suspect|confirm|conclu|investigat/.test(t.name)));
  // Рассказчик и игрок не управляют объективным слоем и наблюдениями.
  for (const who of ['narrator', 'player']) {
    expectCode(() => ctx[who]('add_evidence', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), evidence_id: 'fake', indicates: {...theft, subject: 'player'}, strength: 0.9, place: 'warehouse', difficulty: 0}), 'FORBIDDEN');
    expectCode(() => ctx[who]('world_observation', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), npc_ids: ['ilya'], proposition: {...theft, subject: 'player'}}), 'FORBIDDEN');
  }
  // Даже владелец не может передать «готовый вывод» лишним полем.
  expectCode(() => ctx.owner('world_observation', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), npc_ids: ['ilya'], proposition: {...theft, subject: 'player'}, status: 'confirmed'}), 'INVALID_INPUT');
  // Скрытое действие нельзя записать за другого персонажа.
  scene(ctx, u, sc, 'night');
  expectCode(() => ctx.narrator('submit_action', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 't-frame', actor_id: 'player',
    player_text: 'Фёдор вынес ящик', acts: [], facts: [{mode: 'covert', quote: 'Фёдор вынес ящик', proposition: {...theft, subject: 'fedor'}}]}), 'INVALID_INPUT');
  // Один очень доверенный пересказ не подтверждает гипотезу: нужны независимые источники и прямое наблюдение.
  scene(ctx, u, sc, 'shop');
  factTurn(ctx, u, sc.turns.accuse_zhanna);
  // Второй пересказ из другого источника: два слуха — всё ещё не наблюдение.
  setScene(ctx, u, {...sc.scenes.shop, id: 's-shop-2', present: [...sc.scenes.shop.present, {id: 'fedor', distance: 'near'}]});
  ctx.narrator('submit_action', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 't-fedor-says', actor_id: 'fedor',
    player_text: 'Фёдор кивает: «Да, это Жанна украла ящик C17, я слышал».', acts: [],
    facts: [{mode: 'said', quote: 'это Жанна украла ящик C17', proposition: {...theft, subject: 'zhanna'}}]});
  ctx.narrator('submit_narration', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 't-fedor-says', narration: 'Фёдор кивает.', reaction_spans: {}, commit: true});
  const two = cog(ctx, u, 'marta');
  assert.ok(new Set(two.memories.filter(m => m.claim.subject === 'zhanna' && m.claim.value === 'theft-c17').map(m => m.source)).size >= 2, 'у Марты два независимых пересказа');
  // Улика в месте, куда у Ильи нет доступа, не находится, сколько бы он ни искал; расследование не создаёт улик.
  ctx.owner('add_evidence', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), evidence_id: 'boat-crate', indicates: {...theft, subject: 'player'}, strength: 0.95, place: 'player_boat', difficulty: 0});
  const evBefore = structuredClone(cog(ctx, u).world.evidence);
  for (const h of [6, 24, 72, 72]) advance(ctx, u, h);
  const marta = cog(ctx, u, 'marta');
  const alleg = marta.hypotheses.find(h => h.origin.type === 'allegation' && !h.proposition.negated);
  assert.ok(alleg.credence >= 0.6, `Марта склонна поверить (${alleg.credence})`);
  assert.notEqual(alleg.status, 'confirmed', 'но одного пересказа недостаточно');
  const all = cog(ctx, u);
  assert.ok(!all.hypotheses.some(h => h.status === 'confirmed' && h.kind !== 'unknown_culprit'), 'ни одного вывода без оснований');
  assert.ok(!all.investigations.some(i => i.found.includes('boat-crate')));
  assert.deepEqual(all.world.evidence, evBefore, 'улики не создаются и не меняются расследованием');
});

test('14.15 (б) единственный источник — подозрение, а не вывод, даже при высокой уверенности', () => {
  const ctx = setup();
  const {u} = theftCase(ctx, 'c15b', {evidence: [], witnesses: [], facts: true});
  // Илья в темноте сам «видел» Жанну у склада и с ящиком: уверенность высокая, но источник один — его собственные глаза.
  const saw = (proposition, circumstances) => ctx.owner('world_observation', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), npc_ids: ['ilya'], proposition, circumstances, reliability: 0.9});
  saw({subject: 'zhanna', predicate: 'location', value: 'warehouse', slot: 'night1'}, 'в темноте показалось, что у склада Жанна');
  saw({...theft, subject: 'zhanna'}, 'в темноте показалось, что Жанна выносит ящик');
  const c = cog(ctx, u, 'ilya');
  const h = culprit(c, 'zhanna');
  const threshold = Math.max(0.6, 0.85 - 0.25 * inv().characters.find(x => x.id === 'ilya').personality.cognition.credulity);
  assert.ok(h.credence >= threshold, `уверенность выше его порога (${h.credence} ≥ ${threshold})`);
  assert.deepEqual([...new Set(c.memories.filter(m => h.supporting.includes(m.id)).map(m => m.source))], ['self']);
  assert.equal(h.status, 'open', 'без независимого подтверждения подозрение не становится выводом');
  assert.equal(h.matches_world, 'false', 'и правильно: Илья ошибся');
});
