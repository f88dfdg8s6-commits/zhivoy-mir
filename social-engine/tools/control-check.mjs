// v3.6: контрольный набор — фразы, составленные после заморозки правил. Правила под него не правились, поэтому тестом-порогом он не является.
// `node tools/control-check.mjs [--set a|b|c] [--near] [--list] [--csv файл]`; a и b — после них правила правились, c — последний, слепой. Каждая фраза судится дважды: прошлый ход игрока обращён к другому человеку и к тому самому (--near): во втором случае подсказка «прежний собеседник» есть, и принять чужое легче.
import {readFileSync, writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {judge} from './deed-check.mjs';

const EXTRA = {promise: {promise: {kind: 'do', what: 'сделать обещанное'}}};
export function control(set = 'c', near = false) {
  const file = fileURLToPath(new URL(`../docs/v36-evidence/control-round6-${set}.txt`, import.meta.url));
  const rows = [];
  for (const l of readFileSync(file, 'utf8').split('\n')) { if (!l || l.startsWith('#')) continue; const [part, kind, target, no, noCut, yes, yesCut] = l.split('|');
    for (const [real, text, cut] of [[false, no, noCut], [true, yes, yesCut]]) for (const [form, q] of [['целиком', text.replace(/[.!?]$/, '')], ['сокращена', cut]]) {
      const p = text.toLowerCase().indexOf(q.toLowerCase()), quote = text.slice(p, p + q.length); if (p < 0) throw new Error(`цитаты нет во фразе: ${l}`);
      const {d, why} = judge(text, {kind, target, quote, ...EXTRA[kind]}, (target === 'nina') === near ? 'nina' : 'vera');
      rows.push({part, kind, target, real, text, form, quote, d, why, error: real ? (d === 'отказ' ? 'ложный отказ' : d === 'вопрос' ? 'лишнее уточнение' : '') : d === 'принято' ? 'ложное принятие' : ''}); } }
  return rows;
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const rows = control(process.argv.includes('--set') ? process.argv[process.argv.indexOf('--set') + 1] : 'c', process.argv.includes('--near')), n = (f, r = rows) => r.filter(f).length, at = process.argv.indexOf('--csv');
  for (const form of ['целиком', 'сокращена']) { const r = rows.filter(x => x.form === form); console.log(form, '| не было:', n(x => !x.real, r), 'ложно принято', n(x => x.error === 'ложное принятие', r), 'отказ', n(x => !x.real && x.d === 'отказ', r), 'вопрос', n(x => !x.real && x.d === 'вопрос', r), '| было:', n(x => x.real, r), 'принято', n(x => x.real && !x.error, r), 'ложный отказ', n(x => x.error === 'ложный отказ', r), 'лишнее уточнение', n(x => x.error === 'лишнее уточнение', r)); }
  if (process.argv.includes('--list')) for (const x of rows) if (x.error) console.log(x.error, '|', x.part, '|', x.kind, x.target, '|', x.text, '|', x.quote, '|', x.why.slice(0, 120));
  if (at > 0) { const q = v => `"${String(v).replaceAll('"', '""')}"`; writeFileSync(process.argv[at + 1], '\ufeff' + [Object.keys(rows[0]), ...rows.map(Object.values)].map(r => r.map(q).join(',')).join('\n') + '\n'); }
}
