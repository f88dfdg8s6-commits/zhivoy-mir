// Сводка прогонов tools/cast-sim.mjs (docs/AUDIT_V36.md, «Дружба и чувства»). Ничего не считает заново.
//   node tools/cast-table.mjs --dir <каталог> --prefix b --cast random
// Имя файла: <сборка>-<набор>-<номер>.json — вывод одного запуска cast-sim.
import {readFileSync, readdirSync, statSync} from 'node:fs';
import {join} from 'node:path';

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i < 0 ? d : process.argv[i + 1]; };
const dir = arg('dir'), prefix = arg('prefix', 'b'), cast = arg('cast', 'random');
if (!dir) { console.error('нужен --dir'); process.exit(2); }
const W = readdirSync(dir).filter(f => f.startsWith(`${prefix}-${cast}-`) && f.endsWith('.json') && statSync(join(dir, f)).size > 1000).map(f => JSON.parse(readFileSync(join(dir, f), 'utf8')));
const sorted = l => [...l].sort((a, b) => a - b), med = l => sorted(l)[l.length >> 1];
const kinds = (r, k) => r.log.filter(e => e.kind === k), key = e => [e.from, e.to].sort().join('+');
/** Одна пара — ровно одна строка. Порядок важен: сначала враждебность, потом знакомство, потом симпатия того, кому приятно меньше. */
export function tie(q) {
  const a = q.ab.f, b = q.ba.f, lo = Math.min(a.sympathy, b.sympathy), neg = Math.max(a.resentment, a.dislike, b.resentment, b.dislike);
  return neg >= 40 ? 'вражда или обида' : !Object.keys(q.n).length ? 'незнакомы' : lo >= 60 ? 'друзья' : lo >= 45 ? 'ровно' : 'прохладно';
}
console.log(`миров ${W.length}, суток ${W[0].days}`);
const couples = W.flatMap(r => kinds(r, 'npc_couple')), count = {}; for (const e of couples) count[key(e)] = (count[key(e)] ?? 0) + 1;
console.log(`пар ${couples.length} в ${W.filter(r => kinds(r, 'npc_couple').length).length} мирах; расставаний ${W.flatMap(r => kinds(r, 'npc_breakup')).length}; миров со свиданиями ${W.filter(r => kinds(r, 'npc_date').length).length}`);
console.log('кто:', Object.entries(count).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join('; ') || '—');
for (const [title, f] of [['открытость', 'openness'], ['общительность', 'sociability']]) {
  const T = {}; for (const r of W) { const pair = new Set(kinds(r, 'npc_couple').flatMap(e => [e.from, e.to])), date = new Set(kinds(r, 'npc_date').flatMap(e => [e.from, e.to]));
    for (const p of r.people) { const v = p[f], b = v === 0 ? 'ноль' : v < 1 / 3 ? 'низкая' : v < 2 / 3 ? 'средняя' : 'высокая', t = T[b] ??= [0, 0, 0]; t[0]++; t[1] += date.has(p.id) ? 1 : 0; t[2] += pair.has(p.id) ? 1 : 0; } }
  console.log(`${title} (людей / были на свидании / в паре):`, Object.entries(T).map(([k, v]) => `${k} ${v.join('/')}`).join(', '));
}
for (const start of [...new Set(W.map(r => r.start))]) for (const day of W[0].snapshots.map(s => s.day)) {
  const l = W.filter(r => r.start === start).map(r => r.snapshots.find(s => s.day === day).pairs);
  console.log(`${start}, день ${day}:`, [...['друзья', 'ровно', 'прохладно', 'вражда или обида', 'незнакомы'].map(k => [k, ps => ps.filter(q => tie(q) === k).length]), ['из них прекратили общение', ps => ps.filter(q => q.closed).length]]
    .map(([k, f]) => { const v = sorted(l.map(f)); return `${k} ${med(v)} (${v[0]}–${v.at(-1)})`; }).join(', '));
}
const last = W.map(r => r.snapshots.at(-1).pairs), per = sorted(last.map(ps => ps.reduce((n, q) => n + (q.n.npc_quarrel ?? 0), 0)));
console.log(`ссор на мир: ${med(per)} (${per[0]}–${per.at(-1)}); пар, где больше 30 ссор: ${last.flat().filter(q => (q.n.npc_quarrel ?? 0) > 30).length}`);
