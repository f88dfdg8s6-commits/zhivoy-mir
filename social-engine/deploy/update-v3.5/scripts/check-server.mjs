// Проверка сервера после обновления: версия схем, число инструментов рассказчика, инструкции, видимые вселенные.
// Запуск: node check-server.mjs   (переменные SE_NARRATOR_TOKEN, необязательно SE_URL). Ничего не меняет.
import {readFileSync} from 'node:fs';
import {rpc, tool, URL_} from './mcp-call.mjs';
const expected = JSON.parse(readFileSync(new URL('../../mcp-schemas/narrator.tools.json', import.meta.url), 'utf8'));
const init = await rpc('initialize', {protocolVersion: '2025-06-18', capabilities: {}, clientInfo: {name: 'update-check', version: '1'}});
const list = await rpc('tools/list');
const names = list.tools.map(t => t.name).sort(), want = expected.tools.map(t => t.name).sort();
const same = JSON.stringify(list.tools) === JSON.stringify(expected.tools);
const forbidden = names.filter(n => ['get_cognition', 'get_history', 'upsert_character', 'amend_place', 'upgrade_rules'].includes(n));
const universes = await tool('list_universes');
const report = {
  url: URL_,
  server: init.serverInfo,
  tools: names.length, expected_tools: want.length,
  schemas_match_package: same,
  missing: want.filter(n => !names.includes(n)), extra: names.filter(n => !want.includes(n)),
  forbidden_for_narrator: forbidden,
  instructions_v35: /lite-3\.5/.test(init.instructions ?? '') && /глубина сцены/i.test(init.instructions ?? ''),
  universes: (universes.universes ?? universes).map(u => ({id: u.universe_id ?? u.id, title: u.title, rules: u.rules}))
};
console.log(JSON.stringify(report, null, 2));
const ok = same && !forbidden.length && report.instructions_v35;
console.log(ok ? 'ИТОГ: сервер v3.5, схемы совпадают с пакетом.' : 'ИТОГ: есть расхождения — см. выше. Не подключайте ChatGPT, пока не разберётесь.');
process.exit(ok ? 0 : 1);
