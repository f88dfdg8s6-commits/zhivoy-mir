// Точные JSON-схемы MCP-инструментов — ровно то, что сервер отдаёт в tools/list для каждой роли.
// Для обновления внешнего шлюза Lite Cloud. Запуск: npm run schemas (перезаписывает файлы рядом).
// Проверка актуальности: test/mcp-schemas.test.mjs сравнивает эти файлы с живым ответом сервера.
import {writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {CAPS} from '../../src/engine.js';
import {INSTRUCTIONS, SERVER_INFO, handleRpc} from '../../src/mcp/server.js';

export const ROLES_EXPORTED = ['narrator', 'owner', 'player', 'controller', 'author'];
export function schemasFor(role) {
  const principal = Object.freeze({id: `schema-${role}`, role, universes: []});
  const tools = handleRpc(null, principal, {jsonrpc: '2.0', id: 1, method: 'tools/list'}).result.tools;
  return {server: SERVER_INFO, role, capabilities: CAPS[role], instructions: role === 'narrator' ? INSTRUCTIONS : undefined, tool_count: tools.length, tools};
}
export const render = role => JSON.stringify(schemasFor(role), null, 2) + '\n';

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dir = dirname(fileURLToPath(import.meta.url));
  for (const role of ROLES_EXPORTED) writeFileSync(join(dir, `${role}.tools.json`), render(role));
  console.log('Схемы записаны:', ROLES_EXPORTED.map(r => `${r}.tools.json`).join(', '));
}
