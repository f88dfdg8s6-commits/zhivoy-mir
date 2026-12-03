// MCP-интерфейс: HTTP и stdio, роли, ошибки, сохранение между процессами.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn, spawnSync} from 'node:child_process';
import {join} from 'node:path';
import {createHttpServer} from '../src/mcp/server.js';
import {setup, scenario, op, ROOT} from './helpers.mjs';

async function withServer(ctx, fn) {
  const server = createHttpServer(ctx.engine);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try { await fn(base); } finally { server.close(); }
}
const rpc = async (base, token, method, params, path = '/mcp') => {
  const res = await fetch(base + path, {method: 'POST', headers: {'Content-Type': 'application/json', ...(token ? {Authorization: 'Bearer ' + token} : {})},
    body: JSON.stringify({jsonrpc: '2.0', id: 1, method, params})});
  return {status: res.status, body: res.status === 200 ? await res.json() : null};
};

test('HTTP MCP: инициализация, инструменты по ролям, вызовы и ошибки', async () => {
  const ctx = setup();
  await withServer(ctx, async base => {
    const init = await rpc(base, ctx.tokens.narrator, 'initialize', {protocolVersion: '2025-06-18'});
    assert.equal(init.body.result.serverInfo.name, 'social-engine');
    assert.match(init.body.result.instructions, /не может помешать клиенту/);
    const names = async role => (await rpc(base, ctx.tokens[role], 'tools/list')).body.result.tools.map(t => t.name);
    const narratorTools = await names('narrator');
    assert.ok(narratorTools.includes('submit_action') && narratorTools.includes('get_active_rules'));
    for (const t of ['set_rule_status', 'approve_rule', 'propose_rule', 'edit_rule', 'upsert_character', 'set_character_status']) assert.ok(!narratorTools.includes(t), t);
    assert.ok((await names('owner')).includes('approve_rule'));
    assert.ok(!(await names('player')).includes('get_history'));
    const created = await rpc(base, ctx.tokens.owner, 'tools/call', {name: 'create_universe', arguments: {operation_id: op(), universe_id: 'm', title: 'M', mode: 'standard'}});
    assert.equal(created.body.result.isError, false);
    assert.equal(created.body.result.structuredContent.universe_id, 'm');
    const denied = await rpc(base, ctx.tokens.narrator, 'tools/call', {name: 'set_rule_status', arguments: {operation_id: op(), rule_id: 'rule-1', action: 'disable'}});
    assert.equal(denied.body.result.isError, true);
    assert.equal(denied.body.result.structuredContent.error.code, 'FORBIDDEN');
    const stale = await rpc(base, ctx.tokens.owner, 'tools/call', {name: 'set_scene', arguments: {operation_id: op(), universe_id: 'm', expected_revision: 99, scene: {id: 's', publicness: 'private', noise: 0, present: []}}});
    assert.equal(stale.body.result.structuredContent.error.technical, true);
    assert.equal(stale.body.result.structuredContent.error.counts_against_player, false);
    assert.equal((await rpc(base, null, 'tools/list')).status, 401);
    assert.equal((await rpc(base, 'x'.repeat(40), 'tools/list')).status, 401);
    const viaPath = await rpc(base, null, 'tools/call', {name: 'list_universes', arguments: {}}, '/mcp/t/' + ctx.tokens.owner);
    assert.ok(viaPath.body.result.structuredContent.universes.some(u => u.id === 'm'));
    assert.equal((await rpc(base, ctx.tokens.owner, 'unknown/method')).body.error.code, -32601);
  });
});

test('stdio MCP и сохранение между процессами («новый чат»)', async () => {
  const ctx = setup();
  const sc = scenario('fighter');
  ctx.owner('create_universe', {operation_id: op(), ...sc.universe});
  ctx.owner('propose_rule', {operation_id: op(), scope: 'global', text: 'Запрещено использовать слово «чемпион».'});
  const newChat = ctx.engine.createPrincipal({id: 'stdio-narrator', role: 'narrator', universes: '*'});
  ctx.engine.close();
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', join(ROOT, 'bin/social-engine.js'), 'stdio', '--db', ctx.path],
    {env: {...process.env, SOCIAL_ENGINE_TOKEN: newChat, SOCIAL_ENGINE_SECRET: 'test-secret-not-for-production-0123456789abcdef'}});
  const lines = [];
  child.stdout.on('data', d => lines.push(...d.toString().split('\n').filter(Boolean)));
  const send = m => child.stdin.write(JSON.stringify(m) + '\n');
  send({jsonrpc: '2.0', id: 1, method: 'initialize', params: {}});
  send({jsonrpc: '2.0', method: 'notifications/initialized'});
  send({jsonrpc: '2.0', id: 2, method: 'tools/call', params: {name: 'list_rules', arguments: {include_inactive: true}}});
  send({jsonrpc: '2.0', id: 3, method: 'tools/call', params: {name: 'list_universes', arguments: {}}});
  for (let i = 0; i < 100 && lines.length < 3; i++) await new Promise(r => setTimeout(r, 30));
  child.kill();
  const byId = Object.fromEntries(lines.map(l => JSON.parse(l)).map(m => [m.id, m]));
  assert.equal(byId[1].result.serverInfo.name, 'social-engine');
  assert.ok(byId[2].result.structuredContent.rules.some(r => r.text.includes('чемпион')), 'правило видно в новом процессе');
  assert.ok(byId[3].result.structuredContent.universes.some(u => u.id === sc.universe.universe_id));
});

test('демонстрация: состояние сохраняется между отдельными процессами', () => {
  const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', join(ROOT, 'demo/persistence.mjs'), '--json'], {encoding: 'utf8'});
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout.trim().split('\n').at(-1));
  assert.equal(out.different_processes, true);
  assert.equal(out.same_decisions_after_restart, true);
  assert.deepEqual(out.session_1.arseniy_reactions, ['refuse', 'warn', 'end_conversation']);
  assert.notEqual(out.session_2.reconciliation, 'comply');
  assert.equal(out.session_2.integrity, true);
  assert.ok(out.session_2.relations_to_player.resentment >= out.session_1.relations_to_player.resentment - 1);
});
