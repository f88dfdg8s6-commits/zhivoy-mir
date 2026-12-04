// Канон (статьи 23 и 27), импорт без придумывания, изоляция тестовых вселенных, возобновление в новом чате, следы действия.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {op, rev, roles} from './helpers.mjs';
import {importLite, liteScenario, liteSetup, liteTurn, scene} from './lite-helpers.mjs';
import {SocialEngine} from '../src/engine.js';

const expectCode = (fn, code) => assert.throws(fn, e => e.code === code, `ожидалась ошибка ${code}`);

test('канон: запись только из сохранённого хода, с цитатой; факт, предположение, неизвестное', () => {
  const ctx = liteSetup();
  const sc = liteScenario();
  const u = importLite(ctx, sc);
  const imported = ctx.narrator('get_canon', {universe_id: u});
  assert.deepEqual(imported.entries.map(e => e.kind), ['fact', 'fact', 'assumption', 'unknown']);
  assert.equal(imported.entries.find(e => e.id === 'c-alla').holder, 'gleb', 'предположение помнит, чьё оно');
  scene(ctx, u, sc.scenes.evening);
  liteTurn(ctx, u, {turn_id: 't1', player_text: 'Я говорю Глебу: «Меня зовут Максим, я из Мурманска, работал на траулере».', acts: []});
  const rec = (entry, quote, turn_id = 't1') => ctx.narrator('record_canon', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id, entry, quote});
  rec({id: 'c-origin', kind: 'fact', text: 'Максим родом из Мурманска, работал на траулере.', about: ['player']}, 'я из Мурманска, работал на траулере');
  expectCode(() => rec({id: 'c-wife', kind: 'fact', text: 'У Максима есть жена.', about: ['player']}, 'у меня есть жена'), 'QUOTE_NOT_IN_SOURCE');
  expectCode(() => rec({id: 'c-guess', kind: 'assumption', text: 'Глеб решил, что Максим моряк.'}, 'работал на траулере'), 'INVALID_INPUT');
  expectCode(() => rec({id: 'c-origin', kind: 'fact', text: 'Максим из Сочи.'}, 'я из Мурманска'), 'CANON_EXISTS');
  expectCode(() => rec({id: 'c-x', kind: 'fact', text: 'x'}, 'Мурманска', 't-none'), 'TURN_NOT_FOUND');
  // Ход, который ещё не сохранён, не может установить канон.
  ctx.narrator('submit_action', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 't2', actor_id: 'player', duration_seconds: 0, player_text: 'Я говорю: «Я убил человека».', acts: []});
  expectCode(() => rec({id: 'c-kill', kind: 'fact', text: 'Максим убил человека.'}, 'Я убил человека', 't2'), 'INVALID_STATE');
  const c = ctx.narrator('get_canon', {universe_id: u, about: 'player'});
  assert.deepEqual(c.entries.map(e => e.id), ['c-alla', 'c-past', 'c-origin']);
  assert.deepEqual(c.entries.find(e => e.id === 'c-origin').source, {type: 'turn', turn_id: 't1'});
});

test('канон меняется только по авторскому распоряжению владельца, история сохраняется', () => {
  const ctx = liteSetup();
  const u = importLite(ctx);
  const amend = who => ctx[who]('amend_canon', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), entry_id: 'c-feud', text: 'Кирилл и Тимур поссорились весной.', reason: 'распоряжение автора: ссора была весной'});
  for (const who of ['narrator', 'controller', 'player', 'server']) expectCode(() => amend(who), 'FORBIDDEN');
  assert.equal(amend('owner').revision_count, 2);
  const st = ctx.engine.store.universe(u).state;
  const e = st.canon.find(x => x.id === 'c-feud');
  assert.equal(e.text, 'Кирилл и Тимур поссорились весной.');
  assert.deepEqual(e.history.map(h => [h.text, h.by]), [['Кирилл и Тимур поссорились летом из-за долга за ремонт мотора.', 'owner']]);
  assert.equal(ctx.narrator('get_canon', {universe_id: u, query: 'весной'}).entries[0].amended, true);
});

test('импорт без придумывания: неполные данные отклоняются целиком', () => {
  const ctx = liteSetup();
  const sc = liteScenario();
  const broken = structuredClone(sc);
  delete broken.characters.find(c => c.id === 'nina').personality;
  broken.characters.find(c => c.id === 'vera').relations.ghost = {trust: 10};
  broken.canon.push({id: 'c-bad', kind: 'assumption', text: 'Кто-то что-то думает.'});
  const err = assert.throws(() => ctx.owner('import_universe', {operation_id: op(), universe: sc.universe, characters: broken.characters, canon: broken.canon}),
    e => e.code === 'IMPORT_INCOMPLETE');
  void err;
  try { ctx.owner('import_universe', {operation_id: op(), universe: sc.universe, characters: broken.characters, canon: broken.canon}); }
  catch (e) {
    const p = e.details.problems.join('\n');
    assert.match(p, /nina: .*личность/);
    assert.match(p, /vera: отношения к неизвестному персонажу ghost/);
    assert.match(p, /c-bad: у предположения должен быть указан носитель/);
  }
  assert.equal(ctx.owner('list_universes', {}).universes.length, 0, 'вселенная не создана даже частично');
  // Полные данные: накопленные отношения сохраняются как есть.
  const u = importLite(ctx, sc);
  scene(ctx, u, sc.scenes.morning, 'owner');
  const vera = ctx.owner('get_character', {universe_id: u, character_id: 'vera'});
  assert.equal(vera.relations.kirill.trust, 80);
  assert.equal(vera.relations.player.cooperation, 60);
  assert.equal(ctx.owner('get_turn_context', {universe_id: u}).game_time.iso, '2026-11-28T19:40');
});

test('тестовые вселенные изолированы от основных', () => {
  const ctx = liteSetup();
  const main = importLite(ctx);
  const sbToken = ctx.engine.createPrincipal({id: 'sandbox-owner', role: 'owner', universes: 'sandbox'});
  const sbNarr = ctx.engine.createPrincipal({id: 'sandbox-narrator', role: 'narrator', universes: 'sandbox'});
  const sb = roles(ctx.engine, {owner: sbToken, narrator: sbNarr});
  // Тестовый токен создаёт только изолированные вселенные, даже если не просил.
  sb.owner('import_universe', {operation_id: op(), universe: {...liteScenario().universe, universe_id: 'test-1'}, characters: liteScenario().characters});
  assert.equal(ctx.engine.store.universe('test-1').state.sandbox, true);
  expectCode(() => sb.owner('create_universe', {operation_id: op(), universe_id: 'test-2', title: 'T', mode: 'standard', profile: 'lite', calendar: {start: '2026-01-01T10:00'}, sandbox: false}), 'FORBIDDEN');
  // Основная вселенная недоступна тестовым токенам ни для чтения, ни для записи.
  expectCode(() => sb.narrator('get_turn_context', {universe_id: main}), 'FORBIDDEN');
  expectCode(() => sb.owner('advance_time', {operation_id: op(), universe_id: main, expected_revision: 1, hours: 1}), 'FORBIDDEN');
  assert.deepEqual(sb.narrator('list_universes', {}).universes.map(x => [x.id, x.sandbox]), [['test-1', true]]);
  // Владелец основной установки видит обе и различает их.
  assert.deepEqual(ctx.owner('list_universes', {}).universes.map(x => [x.id, x.sandbox]), [['lite-harbor', false], ['test-1', true]]);
  // Глобальные правила может менять только владелец со всеми вселенными.
  expectCode(() => sb.owner('propose_rule', {operation_id: op(), scope: 'global', text: 'Не более 300 слов.'}), 'FORBIDDEN');
  expectCode(() => sb.owner('propose_rule', {operation_id: op(), scope: `universe:${main}`, text: 'Не более 300 слов.'}), 'FORBIDDEN');
  assert.ok(sb.owner('propose_rule', {operation_id: op(), scope: 'universe:test-1', text: 'Не более 300 слов.'}).rule_id);
});

test('новый чат: get_game_brief восстанавливает игру', () => {
  const ctx = liteSetup();
  const sc = liteScenario();
  const u = importLite(ctx, sc);
  scene(ctx, u, sc.scenes.evening);
  liteTurn(ctx, u, {turn_id: 't1', player_text: '«Привет, Глеб», — говорю я.', acts: [{kind: 'greet', target: 'gleb', quote: 'Привет, Глеб'}]});
  ctx.narrator('submit_action', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 't2', actor_id: 'player', duration_seconds: 0, player_text: 'Я заказываю пиво.', acts: []});
  // «Новый чат» — новый процесс с той же базой.
  ctx.engine.close();
  const engine = SocialEngine.open(ctx.path, {secret: 'test-secret-not-for-production-0123456789abcdef'});
  const again = roles(engine, ctx.tokens);
  const b = again.narrator('get_game_brief', {universe_id: u});
  assert.equal(b.title, 'Тихая гавань');
  assert.equal(b.presentation.heading, '# Тихая гавань');
  assert.equal(b.game_time.date, '28 ноября 2026');
  assert.equal(b.scene.location, 'Посёлок Тихая гавань, бар «Якорь»');
  assert.equal(b.pending_turn, 't2', 'незавершённый ход не теряется');
  assert.equal(b.last_turns.at(-1).turn_id, 't1');
  assert.equal(b.constitution.articles.length, 30);
  assert.equal(b.canon_total, 4);
  assert.ok(b.resume.some(x => x.includes('get_constitution')));
  // Игрок видит ту же сводку без внутреннего устройства NPC.
  const pb = again.player('get_game_brief', {universe_id: u});
  assert.ok(pb.present.every(p => !('personality' in p) && !('relations' in p)));
  assert.deepEqual(pb.incoming_contacts, []);
  engine.close();
});

test('следы скрытого действия указывают только на само действие', () => {
  const ctx = liteSetup();
  const sc = liteScenario();
  const u = importLite(ctx, sc);
  scene(ctx, u, sc.scenes.night);
  liteTurn(ctx, u, sc.covert_turn);
  const ev = ctx.engine.store.universe(u).state.world.evidence;
  assert.equal(ev.length, 1);
  assert.deepEqual(ev[0].indicates, sc.covert_turn.facts[0].proposition);
  assert.equal(ev[0].place, 'gostinitsa');
  assert.equal(ev[0].source, 'turn:t-cash');
  // Рассказчик не может «оставить следы» за другого персонажа: скрытый факт — только о действующем.
  scene(ctx, u, sc.scenes.night);
  expectCode(() => ctx.narrator('submit_action', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 't-frame', actor_id: 'player', duration_seconds: 0,
    player_text: 'Я подбрасываю нож Тимура к кассе.', acts: [],
    facts: [{mode: 'covert', quote: 'подбрасываю нож Тимура', proposition: {...sc.covert_turn.facts[0].proposition, subject: 'timur'}, traces: {strength: 0.9, difficulty: 0}}]}), 'INVALID_INPUT');
  // Никто из присутствующих не видел скрытого действия: знание NPC не изменилось.
  const cog = ctx.owner('get_cognition', {universe_id: u});
  assert.ok(!cog.memories.some(m => m.claim.value === 'cash-theft'));
});
