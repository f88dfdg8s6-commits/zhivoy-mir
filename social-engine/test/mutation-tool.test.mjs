// Независимый аудит, T1–T3: сам инструмент мутационных испытаний проверяется обычными тестами — без запуска мутантов.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {join} from 'node:path';
import {ROOT} from './helpers.mjs';
import {META, classify, failuresOf, functionAt, prepare, prepareAll, targetOf, testFiles} from '../mutation/lib.mjs';
import {MUTANTS} from '../mutation/mutants.mjs';

const read = f => readFileSync(join(ROOT, f), 'utf8');
const all = prepareAll(MUTANTS, read), named = s => all.find(p => p.description.includes(s));

test('T1: у каждого мутанта ровно одно место, он что-то меняет, а итоговые модули не повторяются', () => {
  assert.ok(all.length > 450, `${all.length}`);
  assert.deepEqual(all.filter(p => p.status && p.status !== 'EQUIVALENT').map(p => `№${p.id} ${p.description}: ${p.status} — ${p.reason}`), []);
  assert.equal(new Set(all.map(p => p.hash)).size, all.length);
  assert.equal(new Set(all.map(p => p.description)).size, all.length, 'названия не повторяются');
  for (const p of all) assert.ok(p.function && p.matches >= 1, p.description);
});
test('T1: контролёр и анкета — разные мутанты в разных функциях', () => {
  const control = named('Строгий режим не требует вердикта контролёра'), card = named('недостающие поля не перечисляются');
  assert.equal(control.function, 't_commit_turn'); assert.match(control.text, /if \(false\) fail\('VERIFICATION_INCOMPLETE'/);
  assert.notEqual(card.function, control.function); assert.notEqual(card.hash, control.hash); assert.match(control.target, /строгий режим/);
});
test('T1: неоднозначный фрагмент, дубль, пустая замена и устаревший фрагмент не засчитываются', () => {
  const src = 'export function a() {\n  if (x) y();\n}\nexport function b() {\n  if (x) y();\n}\n', P = (...m) => prepare(['м', 'f.js', ...m], src).status;
  assert.equal(P('if (x)', 'if (false)'), 'AMBIGUOUS'); assert.equal(P('if (x)', 'if (false)', {in: 'b'}), null); assert.equal(P('if (z)', ''), 'NOT_EXECUTED');
  assert.equal(P('if (x)', 'if (x)', {in: 'a'}), 'NO_CHANGE'); assert.equal(P('if (x)', 'if (!x)', {in: 'a', equivalent: 'потому что'}), 'EQUIVALENT');
  assert.match(prepare(['м', 'f.js', 'if (x)', 'if (false)', {in: 'b'}], src).text, /a\(\) \{\n  if \(x\)[^]*b\(\) \{\n  if \(false\)/);
  assert.deepEqual(prepareAll([['1', 'f.js', 'if (x)', 'if (0)', {in: 'a'}], ['2', 'f.js', 'a() {\n  if (x)', 'a() {\n  if (0)']], () => src).map(p => p.status), [null, 'DUPLICATE']);
  assert.equal(functionAt(src, src.lastIndexOf('if')), 'b');
});
const tap = (name, body) => `not ok 1 - ${name}\n  ---\n${body}\n  ...\n`;
const fail = {
  assertion: tap('36-35 обещание', "  failureType: 'testCodeFailure'\n  error: 'не то число'\n  code: 'ERR_ASSERTION'\n  name: 'AssertionError'"),
  domain: tap('36-35 обещание', "  failureType: 'testCodeFailure'\n  error: 'Обязательство не найдено'\n  code: 'ERR_TEST_FAILURE'\n  name: 'EngineError'"),
  reference: tap('36-35 обещание', "  failureType: 'testCodeFailure'\n  error: 'periods is not defined'\n  code: 'ERR_TEST_FAILURE'\n  name: 'ReferenceError'"),
  wrapped: tap('36-35 обещание', "  failureType: 'testCodeFailure'\n  error: 'ожидался FORBIDDEN, получен undefined: periods is not defined'\n  code: 'ERR_ASSERTION'\n  name: 'AssertionError'"),
  disk: tap('36-35 обещание', "  failureType: 'testCodeFailure'\n  error: 'ENOSPC: no space left on device'\n  code: 'ERR_TEST_FAILURE'\n  name: 'Error'")
};
test('T2: поломка самого кода, нехватка места, тайм-аут и обрыв — не обнаружение', () => {
  const p = {description: 'v3.6 D: что-то', target: null}, C = (out, o = {}) => classify(p, {failures: failuresOf(out, 'test/lite-v36-obligations.test.mjs'), complete: false, ...o}).status;
  assert.equal(C(fail.assertion), 'KILLED_BY_TARGET_ASSERTION'); assert.equal(C(fail.domain), 'KILLED_BY_TARGET_ASSERTION');
  assert.equal(C(fail.reference), 'INVALID_RUNTIME'); assert.equal(C(fail.wrapped), 'INVALID_RUNTIME'); assert.equal(C(fail.disk), 'INFRASTRUCTURE_ERROR');
  assert.equal(C('', {timedOut: true}), 'TIMEOUT'); assert.equal(C(''), 'INFRASTRUCTURE_ERROR'); assert.equal(C('', {complete: true}), 'SURVIVED');
  assert.equal(C(fail.reference + fail.assertion), 'KILLED_BY_TARGET_ASSERTION', 'настоящая проверка важнее технического падения рядом');
});
test('T2: поймал чужой тест — так и записано', () => {
  const f = failuresOf(fail.assertion, 'test/lite-v36-obligations.test.mjs');
  assert.equal(classify({description: 'помощь', target: 'lite-v36-deeds'}, {failures: f, complete: false}).status, 'KILLED_BY_OTHER_ASSERTION');
  const r = classify({description: 'обещание', target: '36-35'}, {failures: f, complete: false});
  assert.deepEqual([r.proof, r.by], ['named', 'assertion']); assert.equal(classify({description: 'v3.6 D: что-то', target: null}, {failures: [{test: 'x', file: 'test/lite-v36-obligations.test.mjs', kind: 'domain', error: ''}], complete: false}).proof, 'file', 'подошёл файл — это не названная проверка');
  assert.deepEqual([r.status, r.failed, r.reason], ['KILLED_BY_TARGET_ASSERTION', '36-35 обещание', 'не то число']);
});
test('T3: испытания идут по тем же файлам, что npm test, — все до одного; заявленная цель каждого мутанта существует', () => {
  const files = testFiles(ROOT), pkg = JSON.parse(read('package.json')).scripts.test;
  assert.deepEqual(files, readdirSync(join(ROOT, 'test')).filter(f => f.endsWith('.test.mjs')).sort().map(f => `test/${f}`));
  assert.match(pkg, /--test test\/\*\.test\.mjs$/); assert.ok(files.includes('test/mcp-schemas.test.mjs')); assert.deepEqual([...META], ['test/mutation-tool.test.mjs']);
  const text = files.map(f => `${f}\n${read(f)}`).join('\n');
  assert.deepEqual(all.filter(p => p.target && !text.includes(p.target)).map(p => `${p.description}: ${p.target}`), []);
  for (const p of all) { const t = targetOf(p); assert.ok(t.test || files.some(f => t.files.test(f)), p.description); }
});
