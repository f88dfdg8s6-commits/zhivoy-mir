// Мутационные испытания: в изолированной копии вносится одна намеренная ошибка, и проверка поведения обязана её заметить.
// Технически сломанный мутант (не разбирается, падает на несуществующем имени) доказательством не считается — см. lib.mjs.
//
//   npm run mutation                     все мутанты
//   MUTATION_ONLY=«v3.6 C1:»             только с этим началом названия; MUTATION_IDS=16,245 — только эти номера
//   MUTATION_JOBS=N                      сколько испытывать одновременно (по умолчанию половина ядер)
//   MUTATION_REPORT=mutation/report.json куда записать протокол каждого мутанта (по умолчанию не пишется)
//   MUTATION_HINTS=<прошлый протокол>    сначала проверка, поймавшая мутанта в прошлый раз (итог тот же, только быстрее)
//
// Порядок: сначала файлы, которые обязаны поймать (target), затем остальные — до первого содержательного падения. Если ничего
// не упало, пройден весь набор: SURVIVED. Файлы тестов — содержимое test/, отдельного списка нет (кроме META — см. lib.mjs).
// Код возврата 0 — только если каждый мутант пойман содержательно либо объявлен равнозначным.
import {spawn} from 'node:child_process';
import {cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {availableParallelism, tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {CLASSES, KILLED, META, classify, failuresOf, isTarget, prepareAll, targetOf, testFiles} from './lib.mjs';
import {MUTANTS} from './mutants.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..'), env = process.env;
const FILES = testFiles(root).filter(f => !META.has(f)), sources = new Map(FILES.map(f => [f, readFileSync(join(root, f), 'utf8')]));
const NODE = ['--disable-warning=ExperimentalWarning', '--test', '--test-concurrency=1', '--test-reporter=tap'];
const TIMEOUT_MS = 300_000, stops = new Set();
// Прогон оборвали — дочерние процессы останавливаются вместе с ним.
for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(s, () => { for (const stop of stops) stop(); process.exit(130); });

// Временные базы тестов живут внутри копии и удаляются вместе с ней. Правила набора — как в npm test.
const envFor = dir => { const tmp = join(dir, '.tmp'); mkdirSync(tmp, {recursive: true}); return {...env, SOCIAL_LITE_RULES: 'lite-3.3', TMPDIR: tmp, TMP: tmp, TEMP: tmp}; };
const PARTS = ['src', 'test', 'scenarios', 'bin', 'demo', 'constitution', 'mutation', 'examples', 'docs', 'deploy', 'tools', 'package.json'];
function copy() {
  const dir = mkdtempSync(join(tmpdir(), 'social-mutant-'));
  for (const d of PARTS) cpSync(join(root, d), join(dir, d), {recursive: true, filter: f => !/report[^/]*\.json$/.test(f)});
  return dir;
}
function node(dir, args, onOut = () => false) {
  return new Promise(done => {
    const child = spawn(process.execPath, args, {cwd: dir, env: envFor(dir), detached: true}); // своя группа: останавливаются и файлы тестов
    const stop = () => { try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); } };
    stops.add(stop);
    let out = '', timedOut = false, early = false;
    const timer = setTimeout(() => { timedOut = true; stop(); }, TIMEOUT_MS);
    child.stdout.on('data', d => { out += d; if (!early && onOut(out)) { early = true; stop(); } });
    child.stderr.on('data', d => { out += d; });
    child.on('close', code => { clearTimeout(timer); stops.delete(stop); done({out, code, timedOut, early}); });
  });
}
/** Файлы по одному: известно, где упало, и дальше первого содержательного падения идти незачем. */
async function hunt(dir, p, files, first = []) {
  const failures = [], started = Date.now();
  // Сначала только сама проверка, которая обязана поймать (или поймала в прошлый раз): поймала — значит, поймает и весь набор.
  for (const {file, test} of first) {
    const r = await node(dir, [...NODE, `--test-name-pattern=${escape(test)}`, file]), found = failuresOf(r.out, file);
    if (found.some(f => ['assertion', 'domain'].includes(f.kind))) return {failures: found, complete: false};
  }
  for (const file of files) {
    const good = fs => fs.some(f => ['assertion', 'domain'].includes(f.kind) && isTarget(p, f));
    const r = await node(dir, [...NODE, file], out => /^\s*not ok /m.test(out) && good(failuresOf(out, file)));
    failures.push(...failuresOf(r.out, file));
    if (r.timedOut || Date.now() - started > TIMEOUT_MS * 2) return {failures, timedOut: true, complete: false};
    if (r.code !== 0 && !r.early && !failures.length) failures.push({test: file, file, code: null, kind: /is not defined|Error/.test(r.out) ? 'technical' : 'infrastructure', error: r.out.slice(-300)});
    if (failures.some(f => ['assertion', 'domain'].includes(f.kind))) return {failures, complete: false};
    if (failures.length >= 12) return {failures, complete: false}; // ломается всё подряд, и ни одна проверка поведения не высказалась
  }
  return {failures, complete: true};
}

const hints = new Map(env.MUTATION_HINTS ? JSON.parse(readFileSync(env.MUTATION_HINTS, 'utf8')).mutants.filter(m => KILLED.has(m.status)).map(m => [m.description, m]) : []);
const escape = s => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
const ids = env.MUTATION_IDS ? new Set(env.MUTATION_IDS.split(',').map(Number)) : null;
const cache = new Map(), read = f => { if (!cache.has(f)) cache.set(f, readFileSync(join(root, f), 'utf8')); return cache.get(f); };
const ALL = prepareAll(MUTANTS, read), picked = ALL.filter(p => (!env.MUTATION_ONLY || p.description.startsWith(env.MUTATION_ONLY)) && (!ids || ids.has(p.id)));

const jobs = Math.max(1, Number(env.MUTATION_JOBS ?? Math.floor(availableParallelism() / 2))), t0 = Date.now();
if (env.MUTATION_BASELINE !== '0') {
  const dir = copy(), r = await node(dir, [...NODE.filter(x => !x.startsWith('--test-conc')), ...FILES]);
  rmSync(dir, {recursive: true, force: true});
  console.log(`Базовый прогон: ${FILES.length} файлов, ${r.out.match(/# pass (\d+)/)?.[1]} пройдено, ${r.out.match(/# fail (\d+)/)?.[1]} упало`);
  if (r.code !== 0) { console.error('Базовый прогон должен быть зелёным.', failuresOf(r.out).slice(0, 5)); process.exit(2); }
}
const jsonCheck = text => { try { JSON.parse(text); return {code: 0}; } catch (e) { return {code: 1, out: String(e)}; } };
async function trial(p) {
  if (p.status) return p;
  const dir = copy(), started = Date.now();
  try {
    writeFileSync(join(dir, p.file), p.text);
    const syntax = p.file.endsWith('.json') ? jsonCheck(p.text) : await node(dir, ['--check', p.file]);
    if (syntax.code !== 0) return {...p, status: 'INVALID_SYNTAX', reason: syntax.out.match(/SyntaxError: .*/)?.[0] ?? syntax.out.slice(0, 200)};
    const t = targetOf(p), near = FILES.filter(f => (t.test ? f.includes(t.test) || sources.get(f).includes(t.test) : t.files.test(f))), hint = hints.get(p.description), known = hint && sources.has(hint.failed_file) ? hint.failed_file : null;
    const order = [...new Set([...(known && near.includes(known) ? [known] : []), ...near, ...(known ? [known] : []), ...FILES])];
    const first = [...(known && isTarget(p, {file: known, test: hint.failed}) ? [{file: known, test: hint.failed}] : []), ...(t.test && !FILES.some(f => f.includes(t.test)) ? near.map(file => ({file, test: t.test})) : [])];
    return {...p, ...classify(p, await hunt(dir, p, order, first)), ms: Date.now() - started};
  } catch (e) { return {...p, status: 'INFRASTRUCTURE_ERROR', reason: String(e?.message ?? e)}; } finally { rmSync(dir, {recursive: true, force: true, maxRetries: 10, retryDelay: 200}); }
}
const rows = [], queue = [...picked];
await Promise.all(Array.from({length: jobs}, async () => {
  for (let p; (p = queue.shift());) {
    const {text, ...r} = await trial(p); rows.push(r);
    console.log(`${KILLED.has(r.status) ? '✓' : r.status === 'EQUIVALENT' ? '=' : '✗'} №${r.id} ${r.description}: ${r.status}${r.failed ? ` — «${r.failed.slice(0, 90)}»` : r.reason ? ` — ${r.reason.slice(0, 160)}` : ''}`);
  }
}));
const n = Object.fromEntries(CLASSES.map(c => [c, rows.filter(r => r.status === c).length]).filter(([, x]) => x)), killed = rows.filter(r => KILLED.has(r.status)).length;
const summary = {total: rows.length, unique: new Set(rows.map(r => r.hash).filter(Boolean)).size, killed, ...n, proof: Object.fromEntries(['named', 'file', 'other'].map(k => [k, rows.filter(r => r.proof === k).length])), by: Object.fromEntries(['assertion', 'domain'].map(k => [k, rows.filter(r => r.by === k).length])), seconds: Math.round((Date.now() - t0) / 1000), jobs, files: FILES.length};
if (env.MUTATION_REPORT) writeFileSync(resolve(env.MUTATION_REPORT), JSON.stringify({summary, mutants: rows.sort((a, b) => a.id - b.id)}, null, 1) + '\n');
console.log('\n' + JSON.stringify(summary));
process.exit(rows.every(r => KILLED.has(r.status) || r.status === 'EQUIVALENT') ? 0 : 1);
