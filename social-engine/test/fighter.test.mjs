// Обязательное регрессионное испытание: профессиональный боец, публичные провокации,
// повторные нарушения границ, свидетели, смена сцены, перезапуск сервера, попытка примирения.
import test from 'node:test';
import assert from 'node:assert/strict';
import {SocialEngine} from '../src/engine.js';
import {setup, roles, scenario, loadScenario, setScene, playTurn, reactionOf, op, rev, SECRET} from './helpers.mjs';

const ACTION = ['withdraw', 'end_conversation', 'confront', 'physical_resistance', 'stop_cooperation', 'break_relationship'];

function playFirstThree() {
  const ctx = setup();
  const sc = scenario('fighter');
  const u = loadScenario(ctx, sc);
  setScene(ctx, u, sc.scenes.gym);
  const results = sc.steps.slice(0, 3).map(step => playTurn(ctx, u, step));
  return {ctx, sc, u, results};
}

test('последовательность: провокация → отказ → повтор → усиленное предупреждение → реакция', () => {
  const {ctx, u, results} = playFirstThree();
  const [t1, t2, t3] = results.map(r => reactionOf(r.res, 'arseniy'));
  assert.equal(t1.reaction, 'refuse', 'на первую провокацию — прямой отказ');
  assert.equal(t2.reaction, 'warn', 'после отказа повторное нарушение вызывает усиленное предупреждение');
  assert.ok(t2.reasons.some(r => r.includes('уже была обозначена')), 'отказ учтён в причинах');
  assert.ok(ACTION.includes(t3.reaction), `третье нарушение ведёт к действию, получено ${t3.reaction}`);
  assert.notEqual(t3.reaction, 'physical_resistance', 'сдержанный профессионал не обязан драться');
  for (const r of results) assert.ok(r.out.committed);
  const a = ctx.narrator('get_character', {universe_id: u, character_id: 'arseniy'});
  assert.equal(a.boundary_history.player.dignity.violations, 3);
  assert.ok(a.boundary_history.player.dignity.warnings >= 2);
  assert.ok(a.decisions.some(d => d.kind === 'no_contact'), 'принято устойчивое решение не общаться');
});

test('свидетели реагируют индивидуально и не все — физически', () => {
  const {results} = playFirstThree();
  for (const {res} of results) {
    const w = res.consequences.reactions.filter(r => r.role === 'witness');
    assert.ok(new Set(w.map(r => r.reaction)).size >= 3, 'минимум три разных реакции свидетелей: ' + w.map(r => r.reaction));
    assert.ok(!w.every(r => r.reaction === 'intervene'));
  }
  const all = results.flatMap(r => r.res.consequences.reactions);
  assert.ok(all.filter(r => r.reaction === 'physical_resistance').length === 0, 'сценарий не подгоняет к драке');
  const t3 = results[2].res.consequences.reactions;
  assert.equal(t3.find(r => r.npc === 'vera').reaction, 'leave', 'Вера боится насилия и уходит');
  assert.equal(results[0].res.consequences.reactions.find(r => r.npc === 'danya').reaction, 'laugh', 'блогер смеётся');
});

test('последствия не обнуляются: смена сцены, время, перезапуск сервера, новый чат; прощение не гарантировано', () => {
  const {ctx, sc, u} = playFirstThree();
  const before = ctx.narrator('get_character', {universe_id: u, character_id: 'arseniy'});
  ctx.narrator('advance_time', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), hours: 24 * 30});
  ctx.engine.close();
  // Перезапуск: новый процесс открывает ту же базу; «новый чат» — новый токен рассказчика.
  const engine2 = SocialEngine.open(ctx.path, {secret: SECRET});
  const newChatToken = engine2.createPrincipal({id: 'narrator-new-chat', role: 'narrator', universes: [u]});
  const ctx2 = {...ctx, engine: engine2, ...roles(engine2, {...ctx.tokens, narrator: newChatToken})};
  const after = ctx2.narrator('get_character', {universe_id: u, character_id: 'arseniy'});
  for (const dim of ['resentment', 'dislike', 'irritation']) {
    assert.ok(after.relations.player[dim] >= before.relations.player[dim], `${dim} не уменьшился со временем`);
  }
  assert.ok(after.decisions.some(d => d.kind === 'no_contact'));
  setScene(ctx2, u, sc.scenes.next_day);
  const {res} = playTurn(ctx2, u, sc.steps[3]);
  const r = reactionOf(res, 'arseniy');
  assert.ok(!['comply'].includes(r.reaction), 'извинение, подарок и успешное убеждение не возвращают отношения');
  assert.equal(res.consequences.decisions_revoked.length, 0);
  assert.ok(res.consequences.decisions_kept.some(k => k.npc === 'arseniy'));
  assert.ok(r.reasons.some(x => x.includes('бросок убеждения')));
  const final = ctx2.narrator('get_character', {universe_id: u, character_id: 'arseniy'});
  assert.ok(final.relations.player.trust < 30, 'доверие не восстановилось');
  assert.ok(ctx2.owner('verify_integrity', {universe_id: u}).ok);
  engine2.close();
});

test('другой темперамент — другая реакция на то же нарушение (не единый шаблон)', () => {
  const ctx = setup();
  const sc = scenario('fighter');
  const hot = sc.characters.find(c => c.id === 'arseniy');
  hot.personality = {...hot.personality, restraint: {physical: 0.1}, temperament: {...hot.personality.temperament, volatility: 0.8, patience: 0.2, impulsivity: 0.8},
    reaction_tendencies: {...hot.personality.reaction_tendencies, physical_resistance: 0.9}};
  const u = loadScenario(ctx, sc);
  setScene(ctx, u, sc.scenes.gym);
  const reactions = sc.steps.slice(0, 3).map(step => reactionOf(playTurn(ctx, u, step).res, 'arseniy').reaction);
  assert.equal(reactions[2], 'physical_resistance', 'вспыльчивый боец с низкой сдержанностью отвечает силой на толчок');
  assert.notDeepEqual(reactions, ['refuse', 'warn', 'end_conversation']);
});

test('самостоятельные последствия: жалоба доходит до владелицы зала, которой не было в сцене', () => {
  const {ctx, u} = playFirstThree();
  const before = ctx.narrator('get_character', {universe_id: u, character_id: 'nina'});
  assert.equal(before.knowledge.length, 0, 'отсутствовавшая владелица ничего не знает');
  const tick = ctx.narrator('advance_time', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), hours: 8});
  const nina = ctx.narrator('get_character', {universe_id: u, character_id: 'nina'});
  assert.ok(nina.knowledge.length > 0 && nina.knowledge.every(k => k.kind === 'rumor'), 'узнала только из слухов/жалоб');
  assert.ok(tick.social_events.some(e => e.kind === 'complaint' && e.to === 'nina'));
  assert.equal(nina.decisions.filter(d => d.kind === 'no_cooperation').length, 1, 'одно решение, без дублей');
});
