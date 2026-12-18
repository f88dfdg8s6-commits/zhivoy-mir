// Общий помощник: вызов MCP Social Engine по HTTP. Только чтение токена из окружения; токен никуда не пишется.
export const URL_ = process.env.SE_URL ?? 'http://127.0.0.1:8787/mcp';
export function token() {
  const t = process.env.SE_NARRATOR_TOKEN;
  if (!t) { console.error('Задайте токен рассказчика шлюза: set SE_NARRATOR_TOKEN=... (Windows) или export SE_NARRATOR_TOKEN=...'); process.exit(2); }
  return t.trim();
}
let id = 0;
export async function rpc(method, params = {}) {
  const res = await fetch(URL_, {method: 'POST', headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + token()},
    body: JSON.stringify({jsonrpc: '2.0', id: ++id, method, params})});
  if (!res.ok) throw new Error(`HTTP ${res.status} от ${URL_}`);
  const j = await res.json();
  if (j.error) throw new Error(`${method}: ${JSON.stringify(j.error)}`);
  return j.result;
}
export async function tool(name, args = {}) {
  const r = await rpc('tools/call', {name, arguments: args});
  const text = r.content?.map(c => c.text).join('\n') ?? '';
  if (r.isError) { const e = new Error(`${name}: ${text}`); e.structured = r.structuredContent; throw e; }
  return r.structuredContent ?? JSON.parse(text);
}
