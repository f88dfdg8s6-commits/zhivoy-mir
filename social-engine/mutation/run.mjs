// Мутационные испытания: в изолированной копии вносится одна намеренная ошибка,
// и набор тестов обязан упасть. Выживший мутант означает слабый тест.
// Запуск: npm run mutation   (код возврата 1, если хотя бы один мутант выжил)
import {cpSync, mkdtempSync, readFileSync, writeFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
import {MUTANTS} from './mutants.mjs';
export {MUTANTS};

function runTests(dir) {
  const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--test', ...['fighter', 'rules', 'security', 'social', 'mcp', 'gateway', 'cognition', 'cognition-integrity', 'cognition-stance', 'artistic', 'constitution', 'lite-presentation', 'lite-life', 'lite-jealousy', 'lite-canon', 'lite-acceptance', 'lite-time', 'lite-emotion', 'lite-honesty'].map(f => `test/${f}.test.mjs`)],
    {cwd: dir, encoding: 'utf8', timeout: 300000});
  const pass = Number(r.stdout.match(/# pass (\d+)/)?.[1] ?? 0), fail = Number(r.stdout.match(/# fail (\d+)/)?.[1] ?? 0);
  return {ok: r.status === 0, pass, fail};
}
function copy() {
  const dir = mkdtempSync(join(tmpdir(), 'social-mutant-'));
  for (const d of ['src', 'test', 'scenarios', 'bin', 'demo', 'constitution', 'mutation', 'examples', 'docs', 'package.json']) cpSync(join(root, d), join(dir, d), {recursive: true});
  return dir;
}

const base = copy();
const baseline = runTests(base);
rmSync(base, {recursive: true, force: true});
console.log(`Базовый прогон: ${baseline.pass} пройдено, ${baseline.fail} упало`);
if (!baseline.ok) { console.error('Базовый прогон должен быть зелёным.'); process.exit(2); }
let survived = 0;
const rows = [];
for (const [name, file, find, replace] of MUTANTS) {
  const dir = copy();
  const path = join(dir, file);
  const src = readFileSync(path, 'utf8');
  if (!src.includes(find)) { rows.push([name, 'НЕ ПРИМЕНЁН (шаблон не найден)']); survived++; rmSync(dir, {recursive: true, force: true}); continue; }
  writeFileSync(path, src.replace(find, replace));
  const r = runTests(dir);
  rmSync(dir, {recursive: true, force: true});
  if (r.ok) survived++;
  rows.push([name, r.ok ? 'ВЫЖИЛ' : `обнаружен (упало тестов: ${r.fail})`]);
  console.log(`${r.ok ? '✗' : '✓'} ${name}: ${rows.at(-1)[1]}`);
}
console.log(`\nОбнаружено мутантов: ${MUTANTS.length - survived}/${MUTANTS.length}`);
process.exit(survived ? 1 : 0);
