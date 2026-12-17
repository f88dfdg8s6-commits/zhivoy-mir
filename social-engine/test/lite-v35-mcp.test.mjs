// v3.5, этап 1, тест 40: живое окружение через настоящий MCP по HTTP (токен рассказчика, как у шлюза).
// Новая игра со стартовым местом → ходы во дворе → ночь вне двора → возвращение со следами → перезапуск → новый чат.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHttpServer} from '../src/mcp/server.js';
import {SocialEngine} from '../src/engine.js';
import {SECRET, op, tempDb} from './helpers.mjs';
import {adopt, liteScenario} from './lite-helpers.mjs';
import {YARD} from './lite-v35-fixtures.mjs';

const sc = liteScenario();

async function serve(engine) {
  const server = createHttpServer(engine);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const rpc = async (token, method, params) => {
    const res = await fetch(base + '/mcp', {method: 'POST', headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + token},
      body: JSON.stringify({jsonrpc: '2.0', id: 1, method, params})});
    return (await res.json()).result;
  };
  const call = async (token, name, args) => {
    const r = await rpc(token, 'tools/call', {name, arguments: args});
    if (r.isError) { const e = new Error(r.structuredContent.error.message); e.code = r.structuredContent.error.code; throw e; }
    return r.structuredContent;
  };
  return {rpc, call, close: () => new Promise(r => { server.close(r); server.closeAllConnections(); })};
}

async function turn(h, N, u, turn_id, seconds) {
  const ctx = await h.call(N, 'get_turn_context', {universe_id: u});
  const res = await h.call(N, 'submit_action', {operation_id: op(), universe_id: u, expected_revision: ctx.revision, turn_id, actor_id: 'player',
    player_text: 'Стою у подъезда и смотрю, что происходит во дворе.', acts: [], duration_seconds: seconds});
  const lines = [ctx.presentation.heading, ctx.presentation.stamp];
  const spans = {};
  for (const r of res.consequences.reactions) { spans[r.id] = r.role === 'background' ? `${r.label}.` : `${r.npc_name} ${r.label}.`; lines.push(`*${spans[r.id]}*`); }
  const out = await h.call(N, 'submit_narration', {operation_id: op(), universe_id: u, expected_revision: res.revision, turn_id, narration: lines.join('\n\n'), reaction_spans: spans, commit: true});
  assert.equal(out.committed, true, JSON.stringify(out.violations));
  return {res, out};
}

test('35-40 HTTP MCP: игра со стартовым местом, ходы, ночь вне двора, возвращение со следами, перезапуск, новый чат', async () => {
  const path = tempDb();
  let engine = SocialEngine.open(path, {secret: SECRET}), h = null;
  try {
    const author = engine.createPrincipal({id: 'author', role: 'author', universes: '*'});
    adopt({author: (t, i) => engine.call(engine.authenticate(author), t, i)});
    const N = engine.createPrincipal({id: 'gateway-narrator', role: 'narrator', universes: []});
    h = await serve(engine);
    const names = (await h.rpc(N, 'tools/list', {})).tools.map(t => t.name);
    for (const t of ['describe_place', 'list_places', 'record_place_change']) assert.ok(names.includes(t), t);
    for (const t of ['amend_place', 'get_history', 'get_cognition']) assert.ok(!names.includes(t), t);
    const init = await h.rpc(N, 'initialize', {protocolVersion: '2025-06-18'});
    assert.match(init.instructions, /describe_place/);
    assert.match(init.instructions, /role=background/);

    const night = {...YARD(), happenings: YARD().happenings.map(x => x.type === 'fight' ? {...x, per_hour: 3, cooldown_h: 1000} : x)};
    const u = 'yard-rp';
    await h.call(N, 'import_universe', {operation_id: op(), universe: {...sc.universe, universe_id: u, rules: 'lite-3.5'}, characters: sc.characters, canon: sc.canon,
      places: [night], scene: {id: 'yard-evening', title: 'Во дворе', publicness: 'public', noise: 0.3, location: 'Двор дома на Баумана', place_id: 'yard',
        present: [{id: 'player', distance: 'near'}, {id: 'vera', distance: 'near'}]}});
    let c = await h.call(N, 'get_turn_context', {universe_id: u});
    assert.equal(c.ambience.place.id, 'yard');
    await turn(h, N, u, 't1', 900);
    await turn(h, N, u, 't2', 1200);
    // Игрок уходит домой; ночь проходит без него.
    c = await h.call(N, 'get_turn_context', {universe_id: u});
    await h.call(N, 'set_scene', {operation_id: op(), universe_id: u, expected_revision: c.revision, scene: {id: 'flat', title: 'Квартира', publicness: 'private', noise: 0.1,
      location: 'Квартира Максима', place_id: 'flat', present: [{id: 'player', distance: 'near'}]}});
    c = await h.call(N, 'get_turn_context', {universe_id: u});
    await h.call(N, 'advance_time', {operation_id: op(), universe_id: u, expected_revision: c.revision, hours: 13});
    // Перезапуск сервера на той же базе — новый чат.
    await h.close(); engine.close();
    engine = SocialEngine.open(path, {secret: SECRET});
    h = await serve(engine);
    assert.deepEqual((await h.call(N, 'list_places', {universe_id: u})).places.map(p => p.id).sort(), ['yard']);
    c = await h.call(N, 'get_turn_context', {universe_id: u});
    await h.call(N, 'set_scene', {operation_id: op(), universe_id: u, expected_revision: c.revision, scene: {id: 'yard-morning', title: 'Утро во дворе', publicness: 'public',
      noise: 0.3, location: 'Двор дома на Баумана', place_id: 'yard', present: [{id: 'player', distance: 'near'}]}});
    c = await h.call(N, 'get_turn_context', {universe_id: u});
    assert.ok(c.ambience.state.some(s => s.label === 'разбито стекло в двери подъезда' && s.must_show), JSON.stringify(c.ambience));
    const {res} = await turn(h, N, u, 't3', 300);
    assert.ok(res.consequences.reactions.some(r => r.role === 'background' && r.label.includes('разбито стекло')));
    // Повтор описания места не перезаписывает его.
    await assert.rejects(h.call(N, 'describe_place', {operation_id: op(), universe_id: u, expected_revision: (await h.call(N, 'get_turn_context', {universe_id: u})).revision, place: YARD()}),
      e => e.code === 'PLACE_EXISTS');
    const O = engine.createPrincipal({id: 'owner', role: 'owner', universes: '*'});
    assert.ok((await h.call(O, 'verify_integrity', {universe_id: u})).ok);
  } finally { await h?.close(); engine.close(); }
});
