// Мутационные испытания: в изолированной копии вносится одна намеренная ошибка,
// и набор тестов обязан упасть. Выживший мутант означает слабый тест.
// Запуск: npm run mutation   (код возврата 1, если хотя бы один мутант выжил)
import {cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync} from 'node:fs';
import {availableParallelism, tmpdir} from 'node:os';
import {join, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn, spawnSync} from 'node:child_process';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
import {MUTANTS as ALL} from './mutants.mjs';
export {ALL as MUTANTS};
// MUTATION_ONLY=«v3.3:» — прогнать только мутанты с этим префиксом имени (для быстрой проверки новой части).
const MUTANTS = process.env.MUTATION_ONLY ? ALL.filter(m => m[0].startsWith(process.env.MUTATION_ONLY)) : ALL;

const TEST_FILES = ['fighter', 'rules', 'security', 'social', 'mcp', 'gateway', 'cognition', 'cognition-integrity', 'cognition-stance', 'artistic', 'constitution', 'lite-presentation', 'lite-life', 'lite-jealousy', 'lite-canon', 'lite-acceptance', 'lite-time', 'lite-emotion', 'lite-honesty', 'lite-action', 'lite-v32', 'lite-memory', 'lite-v34-privacy', 'lite-v34-life', 'lite-v34-scene', 'lite-v34-mcp', 'lite-universes', 'lite-v35-ambience', 'lite-v35-mcp', 'lite-v35-fixes', 'lite-v35-fixes-mcp', 'lite-v35-escalation', 'lite-v35-witness', 'lite-v35-hints',
  'lite-v36-deeds', 'lite-v36-mutual', 'lite-v36-obligations', 'lite-v36-privacy', 'lite-v36-compat', 'lite-v36-romance', 'lite-v36-places', 'lite-v36-social']
  // MUTATION_TESTS=«lite-v36» — только файлы тестов с этим префиксом: пойманный частью набора пойман и всем набором; выживших проверяйте полным набором.
  .filter(f => f.startsWith(process.env.MUTATION_TESTS ?? '')).map(f => `test/${f}.test.mjs`);
const ARGS = ['--disable-warning=ExperimentalWarning', '--test', ...TEST_FILES];
// Временные базы тестов каждого прогона живут внутри его копии и удаляются вместе с ней
// (иначе сотни тысяч каталогов social-engine-* остаются в общем /tmp и переполняют диск).
// Регрессионный набор v3.3 идёт на правилах v3.3 (как npm test); тесты v3.4 задают правила явно.
const envFor = dir => { const tmp = join(dir, '.tmp'); mkdirSync(tmp, {recursive: true}); return {...process.env, SOCIAL_LITE_RULES: 'lite-3.3', TMPDIR: tmp, TMP: tmp, TEMP: tmp}; };
function runTests(dir) {
  const r = spawnSync(process.execPath, ARGS, {cwd: dir, encoding: 'utf8', timeout: 300000, env: envFor(dir)});
  const pass = Number(r.stdout.match(/# pass (\d+)/)?.[1] ?? 0), fail = Number(r.stdout.match(/# fail (\d+)/)?.[1] ?? 0);
  return {ok: r.status === 0, pass, fail};
}
function copy() {
  const dir = mkdtempSync(join(tmpdir(), 'social-mutant-'));
  for (const d of ['src', 'test', 'scenarios', 'bin', 'demo', 'constitution', 'mutation', 'examples', 'docs', 'deploy', 'package.json']) cpSync(join(root, d), join(dir, d), {recursive: true});
  return dir;
}

const base = copy();
const baseline = runTests(base);
rmSync(base, {recursive: true, force: true});
console.log(`Базовый прогон: ${baseline.pass} пройдено, ${baseline.fail} упало`);
if (!baseline.ok) { console.error('Базовый прогон должен быть зелёным.'); process.exit(2); }
// MUTATION_JOBS=N — сколько мутантов испытывать одновременно (каждый в своей копии; процедура та же).
// Тайм-аут (300 с) — не обнаружение: такой мутант помечается отдельно и считается выжившим.
// Мутант пойман, как только упал хотя бы один тест: дальше прогон не нужен (критерий тот же — «упал хотя бы один»).
// Падение узнаётся по строке TAP «not ok» в начале строки (вывод самих тестов идёт комментариями «#»).
// MUTATION_FULL=1 — прежний режим: весь набор до конца и точное число упавших тестов.
const FAIL_FAST = process.env.MUTATION_FULL !== '1';
const NOT_OK = /^\s*not ok \d+ - (.*)$/m;
// MUTATION_HINTS=<журнал прошлого прогона> — сначала файл с тестом, который поймал мутанта в прошлый раз. Поймал — мутант
// пойман и всем набором (файл в него входит); не поймал или подсказки нет — обычный прогон всего набора.
const HINTS = new Map();
if (process.env.MUTATION_HINTS) {
  const sources = TEST_FILES.map(f => [f, readFileSync(join(root, f), 'utf8')]);
  for (const m of readFileSync(process.env.MUTATION_HINTS, 'utf8').matchAll(/^✓ (.+): обнаружен \(первым упал: «(.+)»\)$/gm)) {
    const hit = sources.filter(([, src]) => src.includes(m[2].slice(0, 60)));
    if (hit.length === 1) HINTS.set(m[1], hit[0][0]);
  }
}
// Прогон оборвали — дочерние прогоны останавливаются вместе с ним, а не продолжают занимать ядра.
const running = new Set();
for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(s, () => { for (const stop of running) stop(); process.exit(130); });
function runTestsAsync(dir, args = ARGS) {
  return new Promise(resolve => {
    // Своя группа процессов: остановка убивает и дочерние процессы файлов тестов, иначе они продолжают писать в копию.
    const child = spawn(process.execPath, args, {cwd: dir, env: envFor(dir), detached: true});
    const stop = () => { try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); } };
    running.add(stop);
    let out = '', timedOut = false, first = null;
    const timer = setTimeout(() => { timedOut = true; stop(); }, 300000);
    child.stdout.on('data', d => {
      out += d;
      if (FAIL_FAST && first === null) {
        const m = out.match(NOT_OK);
        if (m) { first = m[1].trim(); stop(); }
      }
    });
    child.on('close', code => {
      clearTimeout(timer); running.delete(stop);
      if (first !== null) return resolve({ok: false, timedOut: false, early: true, first, pass: 0, fail: 1});
      resolve({ok: code === 0, timedOut, pass: Number(out.match(/# pass (\d+)/)?.[1] ?? 0), fail: Number(out.match(/# fail (\d+)/)?.[1] ?? 0)});
    });
  });
}
let survived = 0;
const rows = new Array(MUTANTS.length);
async function trial(i) {
  const [name, file, find, replace] = MUTANTS[i];
  const dir = copy();
  const path = join(dir, file);
  const src = readFileSync(path, 'utf8');
  if (!src.includes(find)) { rows[i] = [name, 'НЕ ПРИМЕНЁН (шаблон не найден)']; survived++; console.log(`✗ ${name}: ${rows[i][1]}`); rmSync(dir, {recursive: true, force: true}); return; }
  writeFileSync(path, src.replace(find, replace));
  let r;
  try {
    const hint = HINTS.get(name);
    if (hint) r = await runTestsAsync(dir, [...ARGS.slice(0, 2), hint]);
    if (!r || r.ok || r.timedOut) r = await runTestsAsync(dir);
  } finally { rmSync(dir, {recursive: true, force: true, maxRetries: 10, retryDelay: 200}); } // копия удаляется и при сбое
  const caught = !r.ok && !r.timedOut && r.fail > 0;
  if (!caught) survived++;
  rows[i] = [name, r.timedOut ? 'ТАЙМ-АУТ (не считается обнаружением)' : caught ? (r.early ? `обнаружен (первым упал: «${r.first.slice(0, 80)}»)` : `обнаружен (упало тестов: ${r.fail})`) : 'ВЫЖИЛ'];
  console.log(`${caught ? '✓' : '✗'} ${name}: ${rows[i][1]}`);
}
// По умолчанию — по числу ядер (каждый мутант в своей копии; процедура и критерий те же).
const jobs = Math.max(1, Number(process.env.MUTATION_JOBS ?? Math.max(1, Math.floor(availableParallelism() / 2))));
const started = Date.now();
let next = 0;
await Promise.all(Array.from({length: jobs}, async () => { while (next < MUTANTS.length) await trial(next++); }));
console.log(`\nОбнаружено мутантов: ${MUTANTS.length - survived}/${MUTANTS.length} (режим: ${FAIL_FAST ? 'до первого падения' : 'полный'}, параллельно: ${jobs}, время: ${Math.round((Date.now() - started) / 1000)} с)`);
process.exit(survived ? 1 : 0);
