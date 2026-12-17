// Схемы для шлюза Lite Cloud (deploy/mcp-schemas/*.tools.json) — ровно то, что сервер отдаёт в tools/list.
// Если тест упал: схемы устарели — npm run schemas и обновите шлюз.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {ROLES_EXPORTED, render} from '../deploy/mcp-schemas/export.mjs';
import {createHttpServer} from '../src/mcp/server.js';
import {setup} from './helpers.mjs';

test('схемы для шлюза совпадают с ответом сервера; новые необязательные параметры на месте', async () => {
  for (const role of ROLES_EXPORTED) assert.equal(readFileSync(new URL(`../deploy/mcp-schemas/${role}.tools.json`, import.meta.url), 'utf8'), render(role), role);
  const ctx = setup();
  const server = createHttpServer(ctx.engine);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/mcp`, {method: 'POST', headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + ctx.tokens.narrator},
      body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/list'})});
    const live = (await res.json()).result.tools;
    const file = JSON.parse(readFileSync(new URL('../deploy/mcp-schemas/narrator.tools.json', import.meta.url), 'utf8'));
    assert.deepEqual(file.tools, live, 'файл = живой tools/list рассказчика по HTTP');
    const t = n => live.find(x => x.name === n).inputSchema;
    assert.ok(t('submit_action').properties.unspoken);
    assert.ok(t('submit_action').properties.acts.items.properties.volume);
    assert.ok(t('submit_action').properties.facts.items.properties.to && t('submit_action').properties.facts.items.properties.volume);
    assert.ok(t('submit_narration').properties.told);
    assert.ok(t('record_canon').properties.goal);
    assert.ok(t('import_universe').properties.knowledge);
    // v3.5: место сцены и места при импорте — необязательные параметры (обязательны только по правилам lite-3.5, проверка в движке).
    assert.ok(t('set_scene').properties.scene.properties.place_id && !(t('set_scene').properties.scene.required ?? []).includes('place_id'));
    assert.ok(t('import_universe').properties.places && t('create_universe').properties.places);
    for (const n of ['unspoken', 'told', 'goal', 'knowledge', 'places']) for (const x of live) assert.ok(!(x.inputSchema.required ?? []).includes(n), `${x.name}.${n} необязателен`);
  } finally { server.close(); server.closeAllConnections(); ctx.engine.close(); }
});
