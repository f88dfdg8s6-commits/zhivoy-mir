// Строгий шлюз: публикуется только проверенный текст или серверный резервный.
import test from 'node:test';
import assert from 'node:assert/strict';
import {StrictGateway} from '../src/gateway.js';
import {createHttpServer} from '../src/mcp/server.js';
import {setup, scenario, loadScenario, setScene} from './helpers.mjs';

function strictWorld() {
  const ctx = setup();
  const sc = scenario('fighter');
  const u = loadScenario(ctx, sc, {mode: 'strict'});
  setScene(ctx, u, sc.scenes.gym);
  return {ctx, sc, u};
}
const goodDraft = ({sealed, player_text}) => {
  const spans = {}; const lines = [`Игрок: ${player_text}`];
  for (const r of sealed.consequences.reactions) { const l = `${r.npc_name} — ${r.label}.`; spans[r.id] = l; lines.push(l); }
  return {narration: lines.join('\n'), reaction_spans: spans};
};
const interpreter = sc => async ({player_text}) => ({acts: sc.steps.find(s => s.player_text === player_text).acts});
const approve = {reviewInterpretation: async () => ({approved: true}), verify: async ({checklist}) => checklist.map(c => ({id: c.id, pass: true}))};

test('непроверенный текст модели не публикуется: исправление, отказ контролёра, затем принятие', async () => {
  const {ctx, sc, u} = strictWorld();
  const drafts = [];
  let call = 0;
  const narrator = async args => {
    call++;
    const d = goodDraft(args);
    if (call === 1) { d.narration = 'Арсений Волков рассмеялся и всё простил.'; } // пропущены реакции и речь
    if (call === 2) d.narration += '\nЗатем Арсений Волков обнял Игрока.';
    drafts.push(d.narration);
    return d;
  };
  let verifyCalls = 0;
  const controller = {...approve, verify: async ({checklist, narration}) => { verifyCalls++;
    return checklist.map(c => ({id: c.id, pass: !(c.id === 'engine:no_unsealed_consequences' && narration.includes('обнял')), reason: 'выдумано примирение'})); }};
  const gw = new StrictGateway({engine: ctx.engine, serverToken: ctx.tokens.server, controllerToken: ctx.tokens.controller, interpreter: interpreter(sc), narrator, controller});
  const player = ctx.engine.authenticate(ctx.tokens.player);
  const out = await gw.playerTurn({principal: player, universe_id: u, turn_id: 't1', player_text: sc.steps[0].player_text});
  assert.equal(out.published, true);
  assert.equal(out.source, 'verified');
  assert.equal(out.narration, drafts[2]);
  assert.ok(!out.narration.includes('простил') && !out.narration.includes('обнял'));
  assert.equal(verifyCalls, 2, 'первый черновик не дошёл до контролёра: его отклонил код');
  const v = ctx.owner('get_violations', {universe_id: u}).violations;
  assert.ok(v.some(x => x.invariant === 'committed_reaction_depicted'));
  assert.ok(v.some(x => x.checked_by === 'llm_controller' && x.reason.includes('примирение')));
  assert.ok(v.some(x => x.result === 'corrected'));
});

test('если модель не справилась — серверный резервный текст; последствия те же; игрок не заблокирован', async () => {
  const {ctx, sc, u} = strictWorld();
  const gw = new StrictGateway({engine: ctx.engine, serverToken: ctx.tokens.server, controllerToken: ctx.tokens.controller,
    interpreter: interpreter(sc), narrator: async () => ({narration: 'Ничего не произошло.', reaction_spans: {}}), controller: approve});
  const player = ctx.engine.authenticate(ctx.tokens.player);
  const out = await gw.playerTurn({principal: player, universe_id: u, turn_id: 't1', player_text: sc.steps[0].player_text});
  assert.equal(out.source, 'server_fallback');
  assert.ok(out.narration.includes(sc.steps[0].player_text));
  assert.ok(!out.narration.includes('Ничего не произошло'));
  const next = await gw.playerTurn({principal: player, universe_id: u, turn_id: 't2', player_text: sc.steps[1].player_text});
  assert.equal(next.published, true, 'следующий ход принимается');
});

test('технический сбой интерпретатора не меняет состояние и не засчитывается игроку', async () => {
  const {ctx, sc, u} = strictWorld();
  let fail = true;
  const gw = new StrictGateway({engine: ctx.engine, serverToken: ctx.tokens.server, controllerToken: ctx.tokens.controller,
    interpreter: async args => { if (fail) throw new Error('модель недоступна'); return interpreter(sc)(args); }, narrator: async a => goodDraft(a), controller: approve});
  const player = ctx.engine.authenticate(ctx.tokens.player);
  const before = ctx.narrator('get_character', {universe_id: u, character_id: 'arseniy'});
  const out = await gw.playerTurn({principal: player, universe_id: u, turn_id: 't1', player_text: sc.steps[0].player_text});
  assert.equal(out.published, false);
  assert.equal(out.counts_against_player, false);
  assert.deepEqual(ctx.narrator('get_character', {universe_id: u, character_id: 'arseniy'}).relations, before.relations);
  fail = false;
  const retry = await gw.playerTurn({principal: player, universe_id: u, turn_id: 't1b', player_text: sc.steps[0].player_text});
  assert.equal(retry.source, 'verified');
});

test('HTTP-шлюз принимает ход только от игрока и возвращает только опубликованный текст', async () => {
  const {ctx, sc, u} = strictWorld();
  const gateway = new StrictGateway({engine: ctx.engine, serverToken: ctx.tokens.server, controllerToken: ctx.tokens.controller,
    interpreter: interpreter(sc), narrator: async a => goodDraft(a), controller: approve});
  const server = createHttpServer(ctx.engine, {gateway});
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}/gateway/turn`;
  const post = token => fetch(url, {method: 'POST', headers: {Authorization: 'Bearer ' + token}, body: JSON.stringify({universe_id: u, turn_id: 'h1', player_text: sc.steps[0].player_text})});
  assert.equal((await post(ctx.tokens.narrator)).status, 403);
  const res = await (await post(ctx.tokens.player)).json();
  server.close();
  assert.equal(res.published, true);
  assert.equal(res.source, 'verified');
});
