// v3.4 через настоящий HTTP MCP: совместимость набора инструментов рассказчика и полный игровой протокол
// (контекст → действие → повествование → ожидание → сводка) на изолированной вселенной.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHttpServer} from '../src/mcp/server.js';
import {op} from './helpers.mjs';
import {liteScenario, liteSetup} from './lite-helpers.mjs';

// Набор v3.3: 22 инструмента рассказчика. Имена и обязательные параметры не должны меняться.
const NARRATOR_V33 = ['list_universes', 'set_scene', 'get_turn_context', 'submit_action', 'revise_interpretation', 'submit_narration', 'commit_turn',
  'advance_time', 'get_character', 'get_turn', 'get_violations', 'get_active_rules', 'list_rules', 'get_rule', 'get_constitution',
  'get_constitution_coverage', 'get_constitution_history', 'record_canon', 'get_canon', 'get_game_brief', 'rewrite_narration', 'mark_contact'];
// Создание игр из чата (v3.4, пользовательское управление вселенными): ровно эти три сверх прежних 22.
const NARRATOR_NEW = ['create_universe', 'import_universe', 'introduce_character'];
// v3.5: места (работают только во вселенных lite-3.5; во вселенных v3.3/v3.4 отвечают INVALID_STATE).
const NARRATOR_V35 = ['describe_place', 'list_places', 'record_place_change'];
// v3.6: подтверждение исхода, планы и внешность (работают только во вселенных lite-3.6; в прежних — INVALID_INPUT).
const NARRATOR_V36 = ['record_appearance', 'record_outcome', 'record_plan'];
const REQUIRED_V33 = {submit_action: ['acts', 'actor_id', 'expected_revision', 'operation_id', 'player_text', 'turn_id', 'universe_id'],
  submit_narration: ['expected_revision', 'narration', 'operation_id', 'reaction_spans', 'turn_id', 'universe_id'],
  advance_time: ['expected_revision', 'hours', 'operation_id', 'universe_id'], get_turn_context: ['universe_id']};

async function withServer(ctx, fn) {
  const server = createHttpServer(ctx.engine);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  try { await fn(`http://127.0.0.1:${server.address().port}`); } finally { server.close(); }
}
const rpc = async (base, token, method, params) => {
  const res = await fetch(base + '/mcp', {method: 'POST', headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + token},
    body: JSON.stringify({jsonrpc: '2.0', id: 1, method, params})});
  return (await res.json()).result;
};
const call = async (base, token, name, args) => {
  const r = await rpc(base, token, 'tools/call', {name, arguments: args});
  if (r.isError) { const e = new Error(r.structuredContent.error.message); e.code = r.structuredContent.error.code; throw e; }
  return r.structuredContent;
};

test('v3.4 MCP: прежние 22 инструмента рассказчика с теми же обязательными параметрами и три для создания игр; перевод правил — только у владельца', async () => {
  const ctx = liteSetup();
  await withServer(ctx, async base => {
    const tools = (await rpc(base, ctx.tokens.narrator, 'tools/list')).tools;
    assert.deepEqual(tools.map(t => t.name).sort(), [...NARRATOR_V33, ...NARRATOR_NEW, ...NARRATOR_V35, ...NARRATOR_V36].sort());
    for (const t of ['upsert_character', 'set_character_status', 'get_cognition', 'get_history', 'upgrade_rules', 'world_observation', 'amend_canon', 'amend_place']) assert.ok(!tools.some(x => x.name === t), t);
    for (const [name, req] of Object.entries(REQUIRED_V33)) assert.deepEqual([...tools.find(t => t.name === name).inputSchema.required].sort(), [...req].sort(), name);
    assert.ok((await rpc(base, ctx.tokens.owner, 'tools/list')).tools.some(t => t.name === 'upgrade_rules'));
    const init = await rpc(base, ctx.tokens.narrator, 'initialize', {protocolVersion: '2025-06-18'});
    assert.match(init.instructions, /unspoken/);
    assert.match(init.instructions, /role=initiative/);
  });
});

test('v3.4 MCP: полный протокол на изолированной вселенной — ход, инициативы, ожидание, сводка, may_tell', async () => {
  const ctx = liteSetup();
  const sc = liteScenario();
  await withServer(ctx, async base => {
    const N = ctx.tokens.narrator, O = ctx.tokens.owner;
    const u = 'mcp-v34';
    await call(base, O, 'import_universe', {operation_id: op(), universe: {...sc.universe, universe_id: u, sandbox: true, rules: 'lite-3.4'}, characters: sc.characters, canon: sc.canon});
    let rev = (await call(base, N, 'get_turn_context', {universe_id: u})).revision;
    const evening = {...sc.scenes.evening, present: [{id: 'player', distance: 'near'}, {id: 'gleb', distance: 'near', role: 'staff'}, {id: 'lera', distance: 'near'}, {id: 'timur', distance: 'far'}]};
    await call(base, N, 'set_scene', {operation_id: op(), universe_id: u, expected_revision: rev, scene: evening});
    rev = (await call(base, N, 'get_turn_context', {universe_id: u})).revision;
    await call(base, O, 'world_observation', {operation_id: op(), universe_id: u, expected_revision: rev, npc_ids: ['lera'], proposition: {subject: 'sklad', predicate: 'status', value: 'closed', place: 'port'}, reliability: 0.9});
    let ctxN = await call(base, N, 'get_turn_context', {universe_id: u});
    assert.ok(ctxN.present.find(p => p.id === 'lera').may_tell?.some(x => x.text.includes('closed')), 'may_tell у знающей');
    const played = {initiatives: 0, recap: 0};
    for (let j = 0; j < 8; j++) {
      const text = j === 0 ? '«Ну и вечер», — думаю я. Шепчу Глебу: «Налей потише».' : 'Я сижу у стойки и жду.';
      const res = await call(base, N, 'submit_action', {operation_id: op(), universe_id: u, expected_revision: ctxN.revision, turn_id: 't' + j, actor_id: 'player',
        player_text: text, duration_seconds: j === 0 ? 10 : 900, ...(j === 0 ? {unspoken: ['Ну и вечер'], acts: [{kind: 'request', target: 'gleb', quote: 'Налей потише', volume: 'whisper'}]} : {acts: []})});
      if (j === 0) assert.deepEqual(res.speech_segments, ['Налей потише']);
      const lines = [ctxN.presentation.heading, ctxN.presentation.stamp, ...res.narration_requirements.verbatim_speech.map(s => `**Ты:**\n\n— ${s}`)];
      const spans = {};
      for (const r of res.consequences.reactions) { spans[r.id] = `${r.npc_name} ${r.label}.`; lines.push(`*${spans[r.id]}*`); }
      played.initiatives += res.consequences.reactions.filter(r => r.role === 'initiative').length;
      played.recap += res.consequences.reactions.filter(r => r.role === 'recap').length;
      const out = await call(base, N, 'submit_narration', {operation_id: op(), universe_id: u, expected_revision: res.revision, turn_id: 't' + j, narration: lines.join('\n\n'), reaction_spans: spans, commit: true});
      assert.equal(out.committed, true, JSON.stringify(out.violations));
      ctxN = out.next_context;
      if (j === 3) {
        const w = await call(base, N, 'advance_time', {operation_id: op(), universe_id: u, expected_revision: ctxN.revision, hours: 6});
        assert.ok(!('social_events' in w), 'рассказчику — не скрытая жизнь, а видимое');
        ctxN = await call(base, N, 'get_turn_context', {universe_id: u});
      }
      assert.ok(JSON.stringify(ctxN).length < 16_000);
    }
    const st = ctx.engine.store.universe(u).state;
    assert.ok(played.initiatives + played.recap > 0, 'NPC действовали сами');
    assert.ok(!JSON.stringify(st.turns.t0.speech).includes('Ну и вечер'));
    assert.equal((await call(base, O, 'verify_integrity', {universe_id: u})).ok, true);
  });
});
