// Безопасность архитектуры, включая регрессии по четырём проблемам аудита Canon Engine.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import * as api from '../src/engine.js';
import {setup, roles, scenario, loadScenario, setScene, playTurn, honestNarration, op, rev} from './helpers.mjs';

const expectCode = (fn, code) => assert.throws(fn, e => { assert.equal(e.code, code, e.message); return true; });
function world() {
  const ctx = setup();
  const sc = scenario('fighter');
  const u = loadScenario(ctx, sc);
  setScene(ctx, u, sc.scenes.gym);
  return {ctx, sc, u};
}

test('аудит №1: закрытые знания NPC недоступны по неподтверждённой роли или идентификатору', () => {
  const {ctx, sc, u} = world();
  playTurn(ctx, u, sc.steps[0]);
  const pub = ctx.player('get_character', {universe_id: u, character_id: 'arseniy'});
  assert.deepEqual(Object.keys(pub).sort(), ['id', 'kind', 'name', 'public_description', 'status']);
  expectCode(() => ctx.player('get_character', {universe_id: u, character_id: 'arseniy', role: 'narrator'}), 'INVALID_INPUT');
  expectCode(() => ctx.player('get_history', {universe_id: u}), 'FORBIDDEN');
  expectCode(() => ctx.player('get_violations', {universe_id: u}), 'FORBIDDEN');
  const tc = ctx.player('get_turn_context', {universe_id: u});
  assert.ok(tc.present.every(p => !('knowledge' in p) && !('personality' in p) && !('relations' in p)));
  const t = ctx.player('get_turn', {universe_id: u, turn_id: 't1'});
  assert.ok(!('consequences' in t) && !('rules' in t));
  expectCode(() => ctx.engine.call({id: 'owner', role: 'owner', universes: '*'}, 'get_character', {universe_id: u, character_id: 'x'}), 'UNKNOWN_CHARACTER');
  expectCode(() => ctx.engine.authenticate('owner'), 'UNAUTHENTICATED');
  expectCode(() => ctx.engine.call({id: 'x', role: 'god', universes: '*'}, 'list_universes', {}), 'UNAUTHENTICATED');
  const outsider = ctx.engine.createPrincipal({id: 'n2', role: 'narrator', universes: ['elsewhere']});
  expectCode(() => roles(ctx.engine, {narrator: outsider}).narrator('get_character', {universe_id: u, character_id: 'arseniy'}), 'FORBIDDEN');
});

test('аудит №2: нет прямого доступа к внутренним объектам; модуль экспортирует только фасад', () => {
  assert.deepEqual(Object.keys(api).sort(), ['CAPS', 'EngineError', 'ROLES', 'SocialEngine', 'TOOLS', 'activeDecisions']);
  const {ctx, u} = world();
  const store = ctx.engine.store;
  assert.ok(!Object.keys(store).includes('secret'), 'ключ подписи не перечисляется');
  assert.ok(!JSON.stringify(ctx.owner('get_turn_context', {universe_id: u})).includes(store.secret));
  assert.ok(!JSON.stringify(ctx.owner('get_history', {universe_id: u})).includes(store.secret));
  assert.throws(() => { api.CAPS.narrator.push('rules.manage'); }, TypeError, 'права ролей нельзя изменить извне');
});

test('аудит №3: результаты — отдельные замороженные копии, не ссылки на состояние сессии', () => {
  const {ctx, sc, u} = world();
  const {res} = playTurn(ctx, u, sc.steps[0]);
  assert.ok(Object.isFrozen(res) && Object.isFrozen(res.consequences.reactions[0]));
  assert.throws(() => { res.consequences.reactions[0].reaction = 'comply'; }, TypeError);
  const a = ctx.narrator('get_character', {universe_id: u, character_id: 'arseniy'});
  assert.throws(() => { a.relations.player.trust = 100; }, TypeError);
  assert.throws(() => { a.knowledge.push({}); }, TypeError);
  const copy = structuredClone(a); copy.relations.player.trust = 100;
  assert.notEqual(ctx.narrator('get_character', {universe_id: u, character_id: 'arseniy'}).relations.player.trust, 100);
  const tc = ctx.narrator('get_turn_context', {universe_id: u});
  assert.throws(() => { tc.present.push({id: 'ghost'}); }, TypeError);
  assert.equal(ctx.narrator('get_turn_context', {universe_id: u}).present.length, 6);
});

test('аудит №4: погибший персонаж не действует, не реагирует и не свидетельствует', () => {
  const {ctx, sc, u} = world();
  ctx.owner('set_character_status', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), character_id: 'timur', status: 'dead', reason: 'решение владельца мира'});
  expectCode(() => ctx.narrator('submit_action', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 'd1', actor_id: 'timur',
    player_text: 'Тимур говорит: «Хватит»', acts: [{kind: 'request', target: 'arseniy', quote: 'Хватит'}]}), 'ACTOR_NOT_ALIVE');
  expectCode(() => ctx.narrator('submit_action', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 'd2', actor_id: 'player',
    player_text: 'Говорю Тимуру: «Вставай»', acts: [{kind: 'request', target: 'timur', quote: 'Вставай'}]}), 'TARGET_NOT_ALIVE');
  const {res} = playTurn(ctx, u, sc.steps[0]);
  assert.ok(!res.consequences.reactions.some(r => r.npc === 'timur'), 'мёртвый не свидетельствует');
  ctx.owner('set_character_status', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), character_id: 'player', status: 'unconscious', reason: 'нокаут'});
  expectCode(() => ctx.narrator('submit_action', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), player_text: sc.steps[1].player_text, acts: sc.steps[1].acts, turn_id: 'd3', actor_id: 'player'}), 'ACTOR_NOT_ALIVE');
});

test('запечатанные последствия нельзя переиграть: отзыв и новая интерпретация после расчёта запрещены', () => {
  const {ctx, sc, u} = world();
  const s = sc.steps[0];
  const res = ctx.narrator('submit_action', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: s.turn_id, actor_id: 'player', player_text: s.player_text, acts: s.acts});
  expectCode(() => ctx.owner('withdraw_action', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: s.turn_id}), 'INTERPRETATION_SEALED');
  expectCode(() => ctx.narrator('revise_interpretation', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: s.turn_id, acts: [{kind: 'greet', target: 'arseniy', quote: 'Эй'}]}), 'INTERPRETATION_SEALED');
  expectCode(() => ctx.narrator('submit_action', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 'reroll', actor_id: 'player', player_text: s.player_text, acts: s.acts}), 'TURN_PENDING');
  expectCode(() => ctx.narrator('set_scene', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), scene: {...sc.scenes.gym, present: []}}), 'TURN_PENDING');
  const out = ctx.narrator('commit_turn', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: s.turn_id, fallback: true});
  assert.equal(out.source, 'server_fallback');
  assert.equal(ctx.owner('get_turn', {universe_id: u, turn_id: s.turn_id}).consequences.hash, res.consequences.hash);
});

test('ревизии, идемпотентность и технические ошибки не засчитываются игроку', () => {
  const {ctx, sc, u} = world();
  const s = sc.steps[0];
  const input = {operation_id: 'same-op', universe_id: u, expected_revision: rev(ctx, u), turn_id: s.turn_id, actor_id: 'player', player_text: s.player_text, acts: s.acts};
  const first = ctx.narrator('submit_action', input);
  const again = ctx.narrator('submit_action', input);
  assert.equal(again.replayed, true);
  assert.equal(again.consequences.hash, first.consequences.hash, 'повтор не пересчитывает и не дублирует ход');
  expectCode(() => ctx.narrator('submit_action', {...input, player_text: s.player_text + '!'}), 'IDEMPOTENCY_CONFLICT');
  try {
    ctx.narrator('submit_narration', {operation_id: op(), universe_id: u, expected_revision: 1, turn_id: s.turn_id, narration: 'x', reaction_spans: {}});
    assert.fail('ожидалась ошибка ревизии');
  } catch (e) {
    assert.equal(e.code, 'REVISION_CONFLICT');
    assert.equal(e.toJSON().technical, true);
    assert.equal(e.toJSON().counts_against_player, false);
  }
  assert.equal(ctx.owner('get_violations', {universe_id: u}).violations.length, 0, 'технический сбой не попал в журнал нарушений');
  const n = honestNarration(first, s.player_text);
  assert.equal(ctx.narrator('submit_narration', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: s.turn_id, ...n, commit: true}).committed, true);
});

test('подмена истории обнаруживается; журнал защищён от изменения и удаления', () => {
  const {ctx, sc, u} = world();
  playTurn(ctx, u, sc.steps[0]);
  assert.equal(ctx.controller('verify_integrity', {universe_id: u}).ok, true);
  const db = ctx.engine.store.db;
  assert.throws(() => db.prepare('UPDATE events SET payload_json=? WHERE seq=3').run('{}'), /append-only/);
  assert.throws(() => db.prepare('DELETE FROM events WHERE seq=3').run(), /append-only/);
  // Злоумышленник с доступом к файлу базы: снимает триггер и правит событие и снимок.
  const raw = new DatabaseSync(ctx.path);
  raw.exec('DROP TRIGGER events_no_update');
  raw.prepare("UPDATE events SET payload_json=replace(payload_json, '\"refuse\"', '\"comply\"') WHERE universe_id=? AND type='turn_resolved'").run(u);
  raw.close();
  const v = ctx.controller('verify_integrity', {universe_id: u});
  assert.equal(v.ok, false);
  assert.ok(v.chain.problems.some(p => p.includes('подпись')));
  assert.equal(v.replay_matches_snapshot, false);
});

test('строгий режим: рассказчик не сохраняет ход сам; автор не проверяет сам себя', () => {
  const ctx = setup();
  const sc = scenario('fighter');
  const u = loadScenario(ctx, sc, {mode: 'strict'});
  setScene(ctx, u, sc.scenes.gym);
  const s = sc.steps[0];
  const res = ctx.narrator('submit_action', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: s.turn_id, actor_id: 'player', player_text: s.player_text, acts: s.acts});
  assert.equal(res.status, 'awaiting_review');
  expectCode(() => ctx.narrator('review_interpretation', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: s.turn_id, approved: true}), 'FORBIDDEN');
  const ok = ctx.controller('review_interpretation', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: s.turn_id, approved: true});
  const n = honestNarration(ok, s.player_text);
  const nr = ctx.narrator('submit_narration', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: s.turn_id, ...n, commit: true});
  assert.equal(nr.passed, true);
  assert.equal(nr.committed, false, 'в строгом режиме commit=true от рассказчика не сохраняет ход');
  expectCode(() => ctx.narrator('commit_turn', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: s.turn_id, attempt: 1}), 'FORBIDDEN');
  expectCode(() => ctx.server('commit_turn', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: s.turn_id, attempt: 1}), 'VERIFICATION_INCOMPLETE');
  expectCode(() => ctx.narrator('submit_verdict', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: s.turn_id, attempt: 1, verdicts: [{id: 'engine:no_player_override', pass: true}]}), 'FORBIDDEN');
  const t = ctx.owner('get_turn', {universe_id: u, turn_id: s.turn_id});
  ctx.controller('submit_verdict', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: s.turn_id, attempt: 1, verdicts: t.checklist.map(c => ({id: c.id, pass: true}))});
  assert.equal(ctx.server('commit_turn', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: s.turn_id, attempt: 1}).committed, true);
});

test('игрок действует только своим персонажем и не управляет NPC', () => {
  const {ctx, u} = world();
  expectCode(() => ctx.player('submit_action', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 'p1', actor_id: 'arseniy',
    player_text: 'Арсений говорит: «Сдаюсь»', acts: [{kind: 'request', target: 'timur', quote: 'Сдаюсь'}]}), 'FORBIDDEN');
  const r = ctx.player('submit_action', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 'p2', actor_id: 'player',
    player_text: 'Говорю: «Привет всем»', acts: [{kind: 'greet', target: 'arseniy', quote: 'Привет всем'}]});
  assert.ok(r.consequences);
  expectCode(() => ctx.player('submit_narration', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 'p2', narration: 'x', reaction_spans: {}}), 'FORBIDDEN');
});
