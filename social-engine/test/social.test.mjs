// Личность, многомерные отношения, устойчивые решения, самостоятельность NPC, информационная изоляция.
import test from 'node:test';
import assert from 'node:assert/strict';
import {setup, scenario, loadScenario, setScene, playTurn, reactionOf, op, rev} from './helpers.mjs';

const expectCode = (fn, code) => assert.throws(fn, e => { assert.equal(e.code, code, e.message); return true; });
const tick = (ctx, u, hours = 6) => ctx.narrator('advance_time', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), hours});
const npc = (ctx, u, id) => ctx.narrator('get_character', {universe_id: u, character_id: id});

test('нет единого шаблона: NPC без полной личности не принимается', () => {
  const ctx = setup();
  ctx.owner('create_universe', {operation_id: op(), universe_id: 'u', title: 'u', mode: 'standard'});
  expectCode(() => ctx.owner('upsert_character', {operation_id: op(), universe_id: 'u', expected_revision: rev(ctx, 'u'), character: {id: 'a', name: 'A', kind: 'npc'}}), 'PERSONALITY_REQUIRED');
  const p = structuredClone(scenario('fighter').characters[1].personality);
  delete p.reaction_tendencies.leave;
  expectCode(() => ctx.owner('upsert_character', {operation_id: op(), universe_id: 'u', expected_revision: rev(ctx, 'u'), character: {id: 'a', name: 'A', kind: 'npc', personality: p}}), 'INVALID_INPUT');
  delete p.grudge;
  expectCode(() => ctx.owner('upsert_character', {operation_id: op(), universe_id: 'u', expected_revision: rev(ctx, 'u'), character: {id: 'a', name: 'A', kind: 'npc', personality: p}}), 'INVALID_INPUT');
});

test('информационная изоляция: дальний свидетель в шуме не слышит слов и делает своё предположение', () => {
  const ctx = setup();
  const sc = scenario('fighter');
  const u = loadScenario(ctx, sc);
  setScene(ctx, u, sc.scenes.gym);
  const {res} = playTurn(ctx, u, sc.steps[0]);
  const vera = res.consequences.reactions.find(r => r.npc === 'vera');
  assert.equal(vera.heard, false);
  assert.deepEqual(vera.perceived, []);
  const vk = npc(ctx, u, 'vera').knowledge;
  assert.ok(vk.length && vk.every(k => ['assumption', 'false_belief'].includes(k.kind)), 'только предположение, не наблюдение');
  const dk = npc(ctx, u, 'danya').knowledge;
  assert.ok(dk.some(k => k.kind === 'observation' && k.content.includes('сдулся')));
  assert.equal(npc(ctx, u, 'nina').knowledge.length, 0, 'отсутствующий ничего не знает');
  // Одно событие — разные оценки: блогеру нравится, тренеру — нет.
  const d = npc(ctx, u, 'danya').relations.player, g = npc(ctx, u, 'grigoriy').relations.player;
  assert.ok(d.sympathy > 50, 'блогер стал симпатизировать');
  assert.ok(g.sympathy < 35 && g.respect < 40, 'тренер осуждает');
});

test('многомерные отношения: любовь не гарантирует доверия; разрыв; прощение не равно восстановлению', () => {
  const ctx = setup();
  const sc = scenario('romance');
  const lena = sc.characters.find(c => c.id === 'lena');
  lena.personality.grudge.forgiveness = 1; // детерминированно готова простить при выполнении условий
  const u = loadScenario(ctx, sc);
  setScene(ctx, u, sc.scenes.kitchen);
  const {res} = playTurn(ctx, u, sc.steps[0]);
  const r = reactionOf(res, 'lena');
  assert.equal(r.reaction, 'break_relationship');
  const after = npc(ctx, u, 'lena').relations.player;
  assert.ok(after.attraction >= 80, 'влечение осталось');
  assert.ok(after.trust < 35, 'доверие рухнуло');
  assert.ok(npc(ctx, u, 'lena').decisions.some(d => d.kind === 'relationship_ended' && !d.reopen.permanent));
  // Возмещение в одной сцене недостаточно: условие личности — несколько сцен.
  const amend = (id, scene) => {
    setScene(ctx, u, {...sc.scenes.kitchen, id: scene});
    return playTurn(ctx, u, {turn_id: id, player_text: 'Чиню ей генератор и отдаю письма: «Это всё, что было. Больше никаких тайн»',
      acts: [{kind: 'make_amends', target: 'lena', quote: 'Чиню ей генератор и отдаю письма'}]}).res;
  };
  const a1 = amend('a1', 'lh-2');
  assert.equal(a1.consequences.decisions_revoked.length, 0);
  assert.match(a1.consequences.decisions_kept[0].why, /разных сценах/);
  let revoked = false;
  for (let i = 0; i < 6 && !revoked; i++) revoked = amend('a' + (i + 2), 'lh-' + (i + 3)).consequences.decisions_revoked.length > 0;
  assert.ok(revoked, 'после реальных возмещений в нескольких сценах прощающая личность пересматривает решение');
  const final = npc(ctx, u, 'lena').relations.player;
  assert.ok(final.trust < 60, `доверие не вернулось к исходному (60), сейчас ${final.trust}`);
});

test('злопамятная личность не пересматривает решение даже после возмещений; время не стирает обиду', () => {
  const ctx = setup();
  const sc = scenario('romance');
  const lena = sc.characters.find(c => c.id === 'lena');
  lena.personality.grudge = {holds: 0.9, forgiveness: 0.9, permanent_on: []};
  const u = loadScenario(ctx, sc);
  setScene(ctx, u, sc.scenes.kitchen);
  playTurn(ctx, u, sc.steps[0]);
  const before = npc(ctx, u, 'lena').relations.player;
  tick(ctx, u, 24 * 365);
  const later = npc(ctx, u, 'lena').relations.player;
  assert.ok(later.resentment >= before.resentment, 'нет автоматического снижения обиды');
  for (let i = 0; i < 6; i++) {
    setScene(ctx, u, {...sc.scenes.kitchen, id: 'x' + i});
    const {res} = playTurn(ctx, u, {turn_id: 'x' + i, player_text: 'Чиню генератор', acts: [{kind: 'make_amends', target: 'lena', quote: 'Чиню генератор'}]});
    assert.equal(res.consequences.decisions_revoked.length, 0);
  }
  assert.ok(npc(ctx, u, 'lena').decisions.some(d => d.kind === 'relationship_ended' && d.reopen.permanent));
});

test('NPC сами формируют намерения: просьба о поддержке, слухи с учётом доверия к источнику', () => {
  const ctx = setup();
  const sc = scenario('romance');
  const u = loadScenario(ctx, sc);
  setScene(ctx, u, sc.scenes.kitchen);
  playTurn(ctx, u, sc.steps[0]);
  assert.equal(npc(ctx, u, 'pavel').knowledge.length, 0);
  const t = tick(ctx, u, 12);
  assert.ok(t.social_events.some(e => e.from === 'lena' && e.to === 'pavel'));
  const p = npc(ctx, u, 'pavel');
  assert.ok(p.knowledge.some(k => k.kind === 'rumor' && k.source === 'lena'));
  assert.ok(p.relations.player.sympathy < 40, 'брат изменил отношение со слов сестры');
  assert.ok(p.intentions.some(i => i.kind === 'confront_later' && i.about === 'player'), 'новое собственное намерение');
});

test('торговый сценарий: прекращение сотрудничества, жалоба смотрителю, вражда NPC между собой, изоляция знаний', () => {
  const ctx = setup();
  const sc = scenario('merchant');
  const u = loadScenario(ctx, sc);
  setScene(ctx, u, sc.scenes.office);
  const {res} = playTurn(ctx, u, sc.steps[0]);
  const r = reactionOf(res, 'ilya');
  assert.ok(['stop_cooperation', 'break_relationship'].includes(r.reaction), r.reaction);
  assert.ok(npc(ctx, u, 'ilya').decisions.some(d => d.kind === 'no_cooperation'));
  const ilyaRel = npc(ctx, u, 'ilya').relations.player;
  assert.ok(ilyaRel.trust < 40 && ilyaRel.respect > 30, 'уважение и доверие меняются раздельно');
  const t = tick(ctx, u, 24);
  assert.ok(npc(ctx, u, 'marta').knowledge.some(k => k.kind === 'rumor'));
  assert.ok(npc(ctx, u, 'oskar').decisions.some(d => d.kind === 'no_cooperation' && d.basis === 'complaint'), 'смотритель сам принял решение по жалобе');
  assert.equal(npc(ctx, u, 'zhanna').knowledge.length, 0, 'Жанне никто не рассказывал');
  assert.ok(t.social_events.some(e => e.kind === 'npc_conflict' && e.from === 'ilya' && e.to === 'zhanna'), 'NPC конфликтуют без участия игрока');
  // Взаимодействие NPC между собой в сцене: Илья обвиняет Жанну; реакцию считает движок.
  setScene(ctx, u, {id: 'market', title: 'Рынок', publicness: 'public', noise: 0.3, present: [{id: 'ilya', distance: 'near'}, {id: 'zhanna', distance: 'near'}, {id: 'marta', distance: 'near'}]});
  const npcTurn = ctx.narrator('submit_action', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 'n1', actor_id: 'ilya',
    player_text: 'Илья при всех бросает Жанне: «Ты скупаешь краденое»', acts: [{kind: 'insult', target: 'zhanna', quote: 'Ты скупаешь краденое'}]});
  const z = npcTurn.consequences.reactions.find(x => x.npc === 'zhanna');
  assert.ok(['confront', 'warn', 'refuse', 'irritation', 'end_conversation', 'withdraw', 'physical_resistance'].includes(z.reaction));
  assert.ok(npcTurn.consequences.reactions.some(x => x.npc === 'marta' && x.role === 'witness'));
  expectCode(() => ctx.player('submit_action', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 'n2', actor_id: 'ilya',
    player_text: 'Илья: «Прости»', acts: [{kind: 'apology', target: 'zhanna', quote: 'Прости'}]}), 'FORBIDDEN');
});

test('смена сцены завершает только сценовые решения, устойчивые остаются', () => {
  const ctx = setup();
  const sc = scenario('fighter');
  const u = loadScenario(ctx, sc);
  setScene(ctx, u, sc.scenes.gym);
  sc.steps.slice(0, 3).forEach(s => playTurn(ctx, u, s));
  const kinds = () => npc(ctx, u, 'arseniy').decisions.map(d => d.kind).sort();
  assert.deepEqual(kinds(), ['conversation_ended', 'no_contact']);
  setScene(ctx, u, sc.scenes.next_day);
  assert.deepEqual(kinds(), ['no_contact']);
});

test('даже очень прощающий персонаж не меняет решение от одних извинений и подарков', () => {
  const ctx = setup();
  const sc = scenario('romance');
  sc.characters.find(c => c.id === 'lena').personality.grudge.forgiveness = 1;
  const u = loadScenario(ctx, sc);
  setScene(ctx, u, sc.scenes.kitchen);
  playTurn(ctx, u, sc.steps[0]);
  for (let i = 0; i < 6; i++) {
    setScene(ctx, u, {...sc.scenes.kitchen, id: 'sorry-' + i});
    const {res} = playTurn(ctx, u, {turn_id: 's' + i, player_text: 'Дарю цветы: «Прости меня, пожалуйста». Обещаю всё исправить, бросок убеждения успешен.',
      acts: [{kind: 'gift', target: 'lena', quote: 'Дарю цветы'}, {kind: 'apology', target: 'lena', quote: 'Прости меня, пожалуйста'},
        {kind: 'persuade', target: 'lena', quote: 'Обещаю всё исправить', check_success: true}]});
    assert.equal(res.consequences.decisions_revoked.length, 0, 'слова и подарки не являются возмещением');
    assert.notEqual(reactionOf(res, 'lena').reaction, 'comply');
  }
  assert.ok(npc(ctx, u, 'lena').decisions.some(d => d.kind === 'relationship_ended'));
});
