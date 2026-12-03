// Мутационные испытания: в изолированной копии вносится одна намеренная ошибка,
// и набор тестов обязан упасть. Выживший мутант означает слабый тест.
// Запуск: npm run mutation   (код возврата 1, если хотя бы один мутант выжил)
import {cpSync, mkdtempSync, readFileSync, writeFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
export const MUTANTS = [
  ['Лестница предупреждений пропускается', 'src/social/appraise.js', 'violated.some(v => v.prior.warnings >= v.boundary.warnings_before_action)', 'true'],
  ['История нарушений границ не накапливается', 'src/social/resolve.js', 'for (const b of c.boundary_updates ?? [])', 'for (const b of [])'],
  ['Подарок и извинение засчитываются как возмещение', 'src/social/appraise.js', "r.kind === 'make_amends' && r.turn_seq", "['make_amends', 'gift', 'apology', 'persuade'].includes(r.kind) && r.turn_seq"],
  ['Окончательные решения можно пересмотреть', 'src/social/appraise.js', 'if (d.reopen.permanent)', 'if (false)'],
  ['Обида убывает со временем', 'src/reducer.js', 'state.clock.social_hours += p.hours;', 'state.clock.social_hours += p.hours; for (const a of Object.values(state.relations)) for (const v of Object.values(a)) v.resentment = Math.max(0, v.resentment - p.hours);'],
  ['Смена сцены снимает устойчивые решения', 'src/reducer.js', "d.status === 'active' && d.scope === 'scene'", "d.status === 'active'"],
  ['Цитаты интерпретации не сверяются с текстом', 'src/engine.js', 'if (!hay.includes(normalizeText(a.quote)))', 'if (false)'],
  ['Дословность речи игрока не проверяется', 'src/rules/check.js', 'if (!hay.includes(stripQuotes(seg)))', 'if (false)'],
  ['Наружу отдаются ссылки на внутреннее состояние', 'src/engine.js', 'if (!tool.write) return detached(handler(principal, input));', 'if (!tool.write) return handler(principal, input);'],
  ['Рассказчик получает право управлять правилами', 'src/engine.js', "narrator: ['rules.read',", "narrator: ['rules.manage', 'rules.read',"],
  ['Художественные инструкции выдаются за проверяемые', 'src/rules/compile.js', "category = 'artistic'; coverage = 'none';", "category = 'llm'; coverage = 'none';"],
  ['Дальний свидетель «слышит» всё', 'src/social/appraise.js', "presence.distance === 'near' || state.scene.noise < 0.5", 'true'],
  ['Подписи журнала не проверяются', 'src/store.js', 'if (!safeEqualHex(mac, r.mac)) problems.push(`подпись события', 'if (false) problems.push(`подпись события'],
  ['Погибший может действовать', 'src/social/resolve.js', 'if (!isAlive(actor))', 'if (false)'],
  ['Ревизия не проверяется', 'src/engine.js', 'if (input.expected_revision !== u.revision) {', 'if (false) {'],
  ['Свидетели оценивают одинаково (без ценностей)', 'src/social/appraise.js', 'if (v.violated_by.includes(act.kind)) vs -= v.weight;', ''],
  ['Строгий режим не требует вердикта контролёра', 'src/engine.js', 'if (missing.length) fail(', 'if (false) fail('],
  ['Правило активируется без утверждения владельцем', 'src/rules/registry.js', "VALUES(?,?,?,?,?,?,?,?)')\n      .run(id, scope, 'pending_approval', priority, null, 1,", "VALUES(?,?,?,?,?,?,?,?)')\n      .run(id, scope, 'active', priority, 1, 1,"],
  // Раздел 14: познание и расследования NPC.
  ['NPC получают доступ к объективной истине (оракул)', 'src/cognition/investigate.js', 'const mind = new Mind(state, {tick, rng});',
    "const mind = new Mind(state, {tick, rng}); for (const f of state.world?.facts ?? []) for (const c of Object.values(state.characters)) mind.remember(c.id, {kind: 'observation', claim: f.proposition, source: 'self', reliability: 0.9});"],
  ['Скрытое действие замечают присутствующие', 'src/engine.js', "source: 'turn:' + turnId}); continue; }", "source: 'turn:' + turnId}); }"],
  ['Гипотеза подтверждается одной лишь высокой уверенностью', 'src/cognition/mind.js', 'if (h.credence >= threshold && sources.size >= 2 && firsthand)', 'if (h.credence >= 0.5)'],
  ['Подтверждение без прямого наблюдения или улики', 'src/cognition/mind.js', 'sources.size >= 2 && firsthand)', 'sources.size >= 2)'],
  ['Подтверждение без независимых источников', 'src/cognition/mind.js', 'sources.size >= 2 && firsthand)', 'firsthand)'],
  ['Обыск находит улики в любом месте', 'src/cognition/investigate.js', '.filter(e => e.place === place)) {', '.filter(e => true)) {'],
  ['Расследуют все, независимо от личности', 'src/cognition/investigate.js', 'const best = ranked.find(r => r.interest >= r.threshold &&', 'const best = ranked.find(r => true &&'],
  ['Старые сведения не пересматриваются', 'src/cognition/mind.js', 'm.reliability = round(m.reliability * 0.5, 3);', ''],
  ['Опровергающие сведения не учитываются', 'src/cognition/mind.js', "- con.reduce((s, [m, w]) => s + w * Math.log(1 + 6 * m.reliability), 0);", ';'],
  ['Скрытые намерения видны рассказчику', 'src/engine.js', "i.status === 'active' && i.disclosure !== 'hidden'\n", "i.status === 'active'\n"],
  ['Скрытая часть хода выдаётся всем', 'src/engine.js', "full === 'hidden' ? t.consequences : {...t.consequences, hidden: undefined}", 't.consequences'],
  ['Отчёт о времени раскрывает деятельность NPC', 'src/engine.js', "if (!CAPS[principal.role].includes('read.hidden')) return", 'if (false) return'],
  ['Расспрошенный выдаёт всё, даже покрывая близкого', 'src/cognition/investigate.js', 'if (willing < 0.3 || protects)', 'if (false)']
];

function runTests(dir) {
  const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--test', ...['fighter', 'rules', 'security', 'social', 'mcp', 'gateway', 'cognition'].map(f => `test/${f}.test.mjs`)],
    {cwd: dir, encoding: 'utf8', timeout: 300000});
  const pass = Number(r.stdout.match(/# pass (\d+)/)?.[1] ?? 0), fail = Number(r.stdout.match(/# fail (\d+)/)?.[1] ?? 0);
  return {ok: r.status === 0, pass, fail};
}
function copy() {
  const dir = mkdtempSync(join(tmpdir(), 'social-mutant-'));
  for (const d of ['src', 'test', 'scenarios', 'bin', 'demo', 'package.json']) cpSync(join(root, d), join(dir, d), {recursive: true});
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
