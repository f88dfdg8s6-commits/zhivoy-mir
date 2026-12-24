// Разбор мутанта и результата прогона — без запуска тестов, поэтому проверяется обычными тестами (test/mutation-tool.test.mjs).
//
// Мутант: [описание, файл, фрагмент, замена, {in, target, equivalent}].
//   in         — имя функции, внутри которой лежит фрагмент: обязательно, если он встречается в файле не один раз;
//   target     — часть имени файла теста или названия проверки, которая обязана его поймать (без неё — по группе названия);
//   equivalent — почему замена не меняет поведения: такой мутант не испытывается и в пойманные не идёт.
import {createHash} from 'node:crypto';
import {readdirSync} from 'node:fs';
import {join} from 'node:path';

export const CLASSES = ['KILLED_BY_TARGET_ASSERTION', 'KILLED_BY_OTHER_ASSERTION', 'SURVIVED', 'INVALID_SYNTAX', 'INVALID_RUNTIME', 'DUPLICATE', 'NO_CHANGE', 'AMBIGUOUS', 'TIMEOUT', 'INFRASTRUCTURE_ERROR', 'EQUIVALENT', 'NOT_EXECUTED'];
export const KILLED = new Set(['KILLED_BY_TARGET_ASSERTION', 'KILLED_BY_OTHER_ASSERTION']);

/** Единственный список тестов — каталог test/: тот же, что запускает npm test. Новый файл не выпадет незаметно. */
export const testFiles = root => readdirSync(join(root, 'test')).filter(f => f.endsWith('.test.mjs')).sort().map(f => `test/${f}`);

/** Проверка самого списка мутантов: в копии с мутантом фрагмент уже изменён, она падает всегда и ничего о поведении не говорит. */
export const META = new Set(['test/mutation-tool.test.mjs']);

/** Функция (или константа верхнего уровня), внутри которой лежит позиция. */
export function functionAt(src, pos) {
  const lines = src.slice(0, pos).split('\n');
  lines[lines.length - 1] += src.slice(pos).split('\n')[0];
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = lines[i].match(/^(?:export )?(?:default )?(?:async )?function\*? (\w+)/) ?? lines[i].match(/^(?:export )?(?:const|let|class) (\w+)/) ?? lines[i].match(/^  (?:static |async )*(\w+)\s*\([^;]*\)\s*\{/);
    if (m && !['if', 'for', 'while', 'switch', 'return', 'catch'].includes(m[1])) return m[1];
  }
  return '(модуль)';
}
const positions = (src, find) => { const out = []; for (let i = src.indexOf(find); i >= 0; i = src.indexOf(find, i + 1)) out.push(i); return out; };

/** Готовит изменённый модуль; место выбирается однозначно, иначе мутант не засчитывается. */
export function prepare([name, file, find, replace, o = {}], src) {
  const all = positions(src, find), fits = o.in ? all.filter(p => functionAt(src, p) === o.in) : all;
  const r = {description: name, file, original: find, changed: replace, matches: all.length, function: fits.length === 1 ? functionAt(src, fits[0]) : null, target: o.target ?? null};
  if (o.equivalent) return {...r, status: 'EQUIVALENT', reason: o.equivalent};
  if (!all.length) return {...r, status: 'NOT_EXECUTED', reason: 'фрагмент не найден: код изменился, мутант устарел'};
  if (fits.length !== 1) return {...r, status: 'AMBIGUOUS', reason: `подходящих мест: ${fits.length} из ${all.length} — уточните фрагмент или in (${all.map(p => functionAt(src, p)).join(', ')})`};
  const text = src.slice(0, fits[0]) + replace + src.slice(fits[0] + find.length), hash = createHash('sha256').update(`${file}\n${text}`).digest('hex');
  return text === src ? {...r, hash, status: 'NO_CHANGE', reason: 'замена ничего не изменила'} : {...r, hash, text, status: null};
}
/** Все мутанты разом; одинаковый итоговый модуль — дубль первого. */
export function prepareAll(list, read) {
  const seen = new Map();
  return list.map((m, id) => {
    const p = {id, ...prepare(m, read(m[1]))};
    if (p.hash && seen.has(p.hash)) return {...p, status: 'DUPLICATE', reason: `тот же модуль, что у №${seen.get(p.hash)}`};
    if (p.hash) seen.set(p.hash, id);
    return p;
  });
}

// ---------- какие тесты обязаны поймать ----------
const GROUPS = [
  [/^v3\.6 (A|B2)/, /lite-v36-(deeds|audit|cases|chains|mutual)/], [/^v3\.6 (B|S)/, /lite-v36-(mutual|social|audit|cases|chains)/], [/^v3\.6 (C|R2)/, /lite-v36-(romance|audit|cases|chains|social)/],
  [/^v3\.6 D/, /lite-v36-(obligations|audit|cases|chains)/], [/^v3\.6 R1/, /lite-v36-narrator/], [/^v3\.6 E/, /lite-v36-(places|cases)/], [/^v3\.6 F/, /lite-v36-(places|social|compat|cases)/], [/^v3\.6 X/, /lite-v36-(privacy|compat|deeds)/], [/^v3\.6 /, /lite-v36/], [/^v3\.5/, /lite-v35/], [/^v3\.4/, /lite-v34|lite-universes/], [/^v3\.3/, /lite-memory|lite-v32|lite-action/], [/^v3\.2/, /lite-v32|lite-action/],
  [/^(V3|v3)[: ]/, /lite-(time|emotion|honesty)/], [/^(Lite|lite)/, /lite-/], [/.*/, /./]
];
export function targetOf(p) {
  if (p.target) return {test: p.target, files: null};
  return {test: null, files: GROUPS.find(([re]) => re.test(p.description))[1]};
}
export const isTarget = (p, f) => { const t = targetOf(p); return t.test ? `${f.file ?? ''} ${f.test}`.includes(t.test) : t.files.test(f.file ?? ''); };

// ---------- чем кончился прогон ----------
const TECHNICAL = /is not defined|is not a function|is not iterable|Cannot read propert|Cannot set propert|Cannot access|Cannot convert|Unexpected (token|identifier|end|string|number)|SyntaxError|ReferenceError|TypeError|RangeError|does not provide an export|Maximum call stack|out of memory/;
const INFRA = /ENOENT|ENOSPC|EADDRINUSE|EMFILE|ECONNREFUSED|database is locked|disk I\/O/;
/** Падения из вывода TAP: [{test, error, code, kind: 'assertion'|'domain'|'technical'|'infrastructure'}]. */
export function failuresOf(tap, file) {
  const out = [], lines = tap.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^(\s*)not ok \d+ - (.*)$/);
    if (!m) continue;
    const block = []; let closed = false;
    for (let j = i + 1; j < lines.length; j++) { if (/^\s*\.\.\.\s*$/.test(lines[j]) && lines[j].indexOf('.') === m[1].length + 2) { closed = true; break; } block.push(lines[j]); }
    if (!closed) continue; // блок ещё не дописан
    const body = block.join('\n'), code = body.match(/^\s*code: '?([\w.]+)'?/m)?.[1] ?? null, name = body.match(/^\s*name: '?(\w+)'?/m)?.[1] ?? null;
    if (/failureType: 'subtestsFailed'/.test(body)) continue;
    const text = (body.match(/error: \|-\n([\s\S]*?)\n\s*(?:code|name|stack|expected|actual|operator):/)?.[1] ?? body.match(/error: (.*)/)?.[1] ?? '').split('\n').map(x => x.trim()).filter(Boolean).join(' ').replace(/^['"]|['"]$/g, '');
    const kind = INFRA.test(text) ? 'infrastructure' : /^(ReferenceError|TypeError|SyntaxError|RangeError)$/.test(name ?? '') || (TECHNICAL.test(text) && !/^Missing expected (exception|rejection)/.test(text)) || /failureType: 'uncaughtException'/.test(body) ? 'technical' : code === 'ERR_ASSERTION' ? 'assertion' : 'domain';
    out.push({test: m[2].trim(), file, code, kind, error: text.slice(0, 400)});
  }
  return out;
}
/** Содержательное обнаружение — проверка поведения не сошлась или движок отказал своим кодом; поломка самого кода им не считается. */
export function classify(p, {failures, timedOut = false, complete}) {
  const real = failures.filter(f => ['assertion', 'domain'].includes(f.kind)), mine = real.filter(f => isTarget(p, f)), hit = mine.find(f => f.kind === 'assertion') ?? mine[0] ?? real[0];
  // proof — чем именно пойман: названной заранее проверкой (named), любой проверкой подходящего файла (file) или посторонней (other);
  // by — несошедшимся утверждением (assertion) или отказом движка (domain). «Файл подошёл» — слабее, чем «упала названная проверка».
  if (hit) return {status: isTarget(p, hit) ? 'KILLED_BY_TARGET_ASSERTION' : 'KILLED_BY_OTHER_ASSERTION', proof: !isTarget(p, hit) ? 'other' : targetOf(p).test ? 'named' : 'file', by: hit.kind, failed: hit.test, failed_file: hit.file, reason: hit.error};
  const bad = failures[0];
  if (bad) return {status: bad.kind === 'infrastructure' ? 'INFRASTRUCTURE_ERROR' : 'INVALID_RUNTIME', failed: bad.test, failed_file: bad.file, reason: bad.error};
  if (timedOut) return {status: 'TIMEOUT', reason: 'прогон не уложился в срок: обнаружением не считается'};
  return complete ? {status: 'SURVIVED', reason: 'весь набор прошёл'} : {status: 'INFRASTRUCTURE_ERROR', reason: 'прогон оборвался без результата'};
}
