// v3.5, правки: проверки через настоящий MCP по HTTP с токеном рассказчика, как у шлюза (35-49, 35-50, 35-74).
// Рассказчик видит только то, что отдаёт MCP: внутреннее состояние тесты не читают.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHttpServer} from '../src/mcp/server.js';
import {SocialEngine} from '../src/engine.js';
import {SECRET, op, tempDb} from './helpers.mjs';
import {adopt, liteScenario} from './lite-helpers.mjs';
import {YARD} from './lite-v35-fixtures.mjs';
import {ACT, ALLOWED_A3, GENERATOR_YARD, PEACEFUL, PLAYER_TEXT, WITNESS_ALLOWED} from './lite-v35-escalation-helpers.mjs';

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

/** Изолированная база, принятая конституция, токен рассказчика шлюза; fn получает {h, N, engine}. */
async function withServer(fn) {
  const engine = SocialEngine.open(tempDb(), {secret: SECRET});
  let h = null;
  try {
    const author = engine.createPrincipal({id: 'author', role: 'author', universes: '*'});
    adopt({author: (t, i) => engine.call(engine.authenticate(author), t, i)});
    const N = engine.createPrincipal({id: 'gateway-narrator', role: 'narrator', universes: []});
    h = await serve(engine);
    await fn({h, N, engine});
  } finally { await h?.close(); engine.close(); }
}
const revOf = async (h, N, u) => (await h.call(N, 'get_turn_context', {universe_id: u})).revision;
const yardScene = (extra = {}) => ({id: 'yard-evening', title: 'Во дворе', publicness: 'public', noise: 0.3, location: 'Двор дома на Баумана', place_id: 'yard',
  present: [{id: 'player', distance: 'near'}, {id: 'vera', distance: 'near'}], ...extra});

test('35-49 HTTP MCP: место описано после входа — подсказка «не описано» и PLACE_EXISTS не приходят одновременно', async () => {
  await withServer(async ({h, N}) => {
    const u = 'late-place';
    await h.call(N, 'import_universe', {operation_id: op(), universe: {...sc.universe, universe_id: u, rules: 'lite-3.5'}, characters: sc.characters, canon: sc.canon, scene: yardScene()});
    let c = await h.call(N, 'get_turn_context', {universe_id: u});
    assert.equal(c.ambience.missing_profile, true);
    await h.call(N, 'describe_place', {operation_id: op(), universe_id: u, expected_revision: c.revision, place: YARD()});
    c = await h.call(N, 'get_turn_context', {universe_id: u});
    await assert.rejects(h.call(N, 'describe_place', {operation_id: op(), universe_id: u, expected_revision: c.revision, place: YARD()}), e => e.code === 'PLACE_EXISTS');
    assert.ok(!c.ambience.missing_profile, `после описания контекст не просит описать место снова: ${JSON.stringify(c.ambience)}`);
  });
});

test('35-50 HTTP MCP: статист → NPC только по данным контекста (ambience.extras), без доступа к внутреннему состоянию', async () => {
  await withServer(async ({h, N}) => {
    const u = 'extras';
    await h.call(N, 'import_universe', {operation_id: op(), universe: {...sc.universe, universe_id: u, rules: 'lite-3.5'}, characters: sc.characters, canon: sc.canon,
      places: [YARD()], scene: yardScene()});
    await h.call(N, 'advance_time', {operation_id: op(), universe_id: u, expected_revision: await revOf(h, N, u), hours: 0.5});
    const c = await h.call(N, 'get_turn_context', {universe_id: u});
    assert.ok(c.ambience.extras?.length > 0, `в контексте статисты с идентификаторами: ${JSON.stringify(c.ambience)}`);
    const x = c.ambience.extras[0];
    const vera = sc.characters.find(ch => ch.id === 'vera');
    const r = await h.call(N, 'introduce_character', {operation_id: op(), universe_id: u, expected_revision: c.revision,
      character: {...vera, id: 'kolya', name: 'Коля', relations: {}}, from_extra: x.id});
    assert.equal(r.from_extra, x.id);
    const after = await h.call(N, 'get_turn_context', {universe_id: u});
    assert.ok(!(after.ambience.extras ?? []).some(e => e.id === x.id), 'статист стал персонажем и ушёл из фона');
  });
});

test('35-74 HTTP MCP: сцена «Тимур» — удар, оскорбление матери, публичное стягивание штанов; Тимур не мирится, Нина не молчит', async () => {
  await withServer(async ({h, N}) => {
    const u = 'timur';
    await h.call(N, 'import_universe', {operation_id: op(), universe: {...sc.universe, universe_id: u, rules: 'lite-3.5'}, characters: sc.characters, canon: sc.canon,
      places: [GENERATOR_YARD()], scene: {id: 'generator', title: 'У генератора', publicness: 'public', noise: 0.3, location: 'Двор с генератором', place_id: 'yard',
        present: [{id: 'player', distance: 'near'}, {id: 'timur', distance: 'near'}, {id: 'nina', distance: 'near'}], help: [{label: 'жильцы из подъездов'}]}});
    const turns = [[ACT.strike, ACT.shove, ACT.threaten], [ACT.invade, ACT.mock, ACT.insult, ACT.challenge], [ACT.mock, ACT.pants]];
    for (const [k, acts] of turns.entries()) {
      const turn_id = `t${k + 1}`;
      const res = await h.call(N, 'submit_action', {operation_id: op(), universe_id: u, expected_revision: await revOf(h, N, u), turn_id, actor_id: 'player',
        duration_seconds: 20, player_text: PLAYER_TEXT, acts});
      const t = res.consequences.reactions.find(r => r.npc === 'timur' && r.role === 'target');
      const w = res.consequences.reactions.find(r => r.npc === 'nina' && r.role === 'witness');
      assert.ok(t && !PEACEFUL.has(t.reaction), `ход ${k + 1}: Тимур «${t?.reaction}»`);
      if (k !== 1) assert.ok(ALLOWED_A3.has(t.reaction), `ход ${k + 1}: Тимур «${t.reaction}»`);
      assert.ok(w && w.reaction !== 'ignore' && WITNESS_ALLOWED.has(w.reaction) && !w.optional, `ход ${k + 1}: Нина «${w?.reaction}»`);
      const c = await h.call(N, 'get_turn_context', {universe_id: u});
      const lines = [c.presentation.heading, c.presentation.stamp, '**Ты:**', ...res.narration_requirements.verbatim_speech.map(s => `— ${s}`)];
      const spans = {};
      for (const r of res.consequences.reactions) { spans[r.id] = `${r.npc_name} ${r.label}.`; lines.push(`*${spans[r.id]}*`); }
      const out = await h.call(N, 'submit_narration', {operation_id: op(), universe_id: u, expected_revision: res.revision, turn_id, narration: lines.join('\n\n'), reaction_spans: spans, commit: true});
      assert.equal(out.committed, true, JSON.stringify(out.violations));
    }
  });
});
