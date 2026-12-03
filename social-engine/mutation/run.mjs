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
  ['Гипотеза подтверждается одной лишь высокой уверенностью', 'src/cognition/mind.js', 'if (h.credence >= T && proven)', 'if (h.credence >= 0.5)'],
  ['Подтверждение без прямого наблюдения или улики', 'src/cognition/mind.js', 'const proven = S.agents.length >= 2 && S.firsthand;', 'const proven = S.agents.length >= 2;'],
  ['Подтверждение без независимых источников', 'src/cognition/mind.js', 'const proven = S.agents.length >= 2 && S.firsthand;', 'const proven = S.firsthand;'],
  ['Обыск находит улики в любом месте', 'src/cognition/investigate.js', '.filter(e => e.place === place)) {', '.filter(e => true)) {'],
  ['Расследуют все, независимо от личности', 'src/cognition/investigate.js', 'const best = ranked.find(r => r.interest >= r.threshold &&', 'const best = ranked.find(r => true &&'],
  ['Старые сведения не пересматриваются', 'src/cognition/mind.js', 'm.reliability = round(m.reliability * 0.5, 3);', ''],
  ['Опровергающие сведения не учитываются', 'src/cognition/mind.js', 'L: this.prior(npcId, h) + S.total - C.total,', 'L: this.prior(npcId, h) + S.total,'],
  ['Скрытые намерения видны рассказчику', 'src/engine.js', "i.status === 'active' && i.disclosure !== 'hidden'\n", "i.status === 'active'\n"],
  ['Скрытая часть хода выдаётся всем', 'src/engine.js', "full === 'hidden' ? t.consequences : {...t.consequences, hidden: undefined}", 't.consequences'],
  ['Отчёт о времени раскрывает деятельность NPC', 'src/engine.js', "if (!CAPS[principal.role].includes('read.hidden')) return", 'if (false) return'],
  ['Расспрошенный выдаёт всё, даже покрывая близкого', 'src/cognition/investigate.js', 'if (willing < 0.3 || protects)', 'if (false)'],
  // Исправления раздела 14: происхождение сведений, повторная интерпретация, пересмотр убеждений.
  ['Независимость считается по рассказчикам, а не по первоисточникам', 'src/cognition/mind.js', 'const roots = this.prov(m.id).roots;', "const roots = ['teller:' + m.source];"],
  ['Первоисточник учитывается при каждом пересказе', 'src/cognition/mind.js', 'const fresh = roots.filter(r => !covered.has(r));', 'const fresh = roots;'],
  ['Повторы слуха сохраняются как новые сведения', 'src/cognition/mind.js', 'const covering = same.find(m => roots.every(x => this.prov(m.id).roots.includes(x)));', 'const covering = null;'],
  ['Нет защиты от круговой передачи', 'src/cognition/mind.js', 'if (chain.includes(npcId)) {', 'if (false) {'],
  ['Сведение учитывается и «за» альтернативу, и «против» гипотезы', 'src/cognition/mind.js', 'con.filter(x => live(x) && !elsewhere.has(x[0].id))', 'con.filter(x => live(x))'],
  ['Отказ информатора от своих слов не учитывается', 'src/cognition/mind.js', 'const live = ([m]) => !withdrawn.has(m.id);', 'const live = () => true;'],
  ['Одно расхождение порождает дубликат группы гипотез', 'src/cognition/mind.js', 'if (this.competing(npcId, o.claim, m.claim)) continue;', ''],
  ['Служебная цепочка попадает в субъективную память NPC', 'src/cognition/mind.js', 'circumstances, reliability: r, base_reliability: r, notes: [], also_heard_from: []};', 'circumstances, reliability: r, base_reliability: r, notes: [], also_heard_from: [], chain};'],
  ['Исправление интерпретации не заменяет факты', 'src/engine.js', "acts: input.acts, facts: input.facts, by: principal.id, needs_review: true", 'acts: input.acts, by: principal.id, needs_review: true'],
  ['Шлюз теряет исправленные факты', 'src/gateway.js', "{universe_id, turn_id, acts, facts: facts ?? []}", '{universe_id, turn_id, acts, facts: []}'],
  ['Контролёр проверяет только акты', 'src/gateway.js', 'acts: current.acts, facts: current.facts, context', 'acts: current.acts, facts: [], context'],
  ['Утверждение устаревшей интерпретации принимается', 'src/engine.js', 'if (input.interpretation_hash && input.interpretation_hash !== interpretationHash(t))', 'if (false)'],
  ['Скрытое действие можно приписать другому', 'src/engine.js', "f.mode === 'covert' && f.proposition.subject !== actorId", 'false'],
  ['Подтверждённое убеждение не пересматривается', 'src/cognition/mind.js', "} else if (h.status === 'confirmed') {", "} else if (false) {"],
  ['Опровергнутая гипотеза не открывается вновь', 'src/cognition/mind.js', "} else if (h.status === 'refuted') {", "} else if (false) {"],
  ['Расследование не возобновляется', 'src/cognition/mind.js', 'i.reopen_requested = {tick: this.tick, reason: `гипотеза ${h.id}: ${reason}`};', ''],
  ['Последствия подтверждения начисляются повторно', 'src/cognition/mind.js', "if (this.applied(key)) { this.log({type: 'consequences_already_applied'", "if (false) { this.log({type: 'consequences_already_applied'"],
  ['Пересмотр убеждения откатывает отношения', 'src/cognition/mind.js', "this.log({type: 'belief_revised', npc: npcId, hypothesis: h.id, from});",
    "this.log({type: 'belief_revised', npc: npcId, hypothesis: h.id, from}); if (this.accused(h)) { addDelta(this.deltas, npcId, this.accused(h), 'trust', 34); addDelta(this.deltas, npcId, this.accused(h), 'resentment', -30); }"],
  ['Пересмотр убеждения отменяет решения', 'src/cognition/mind.js', "this.log({type: 'belief_revised', npc: npcId, hypothesis: h.id, from});",
    "this.log({type: 'belief_revised', npc: npcId, hypothesis: h.id, from}); for (const d of this.state.decisions) if (d.basis === 'investigation:' + h.id) d.status = 'revoked';"],
  ['Происхождение не восстанавливается из журнала', 'src/cognition/mind.js', "for (const key of ['memories', 'roots', 'hypotheses']) Object.assign(cg.provenance[key], patch.provenance?.[key] ?? {});", ''],
  // Смена позиции информатора.
  ['Возврат информатора к прежнему показанию игнорируется', 'src/cognition/mind.js', 'const changed = !!last && propKey(last.claim) !== key && same.some(m => m.source === source);', 'const changed = false;'],
  ['Последней позицией считается первое показание', 'src/cognition/mind.js', 'const last = stance.at(-1);', 'const last = stance[0];'],
  ['Колеблющемуся информатору доверяют как прежде', 'src/cognition/mind.js', 'const factor = round(INCONSISTENT ** (switches - 1), 6);', 'const factor = 1;'],
  ['Смена позиции создаёт новый независимый источник', 'src/cognition/mind.js', '    if (changed) {\n',
    "    if (changed) {\n      this.work.provenance.memories[id].roots = ['claim:' + source + ':' + id]; this.work.provenance.roots['claim:' + source + ':' + id] = {kind: 'claim', agent: source + '#' + id};\n"],
  ['Персонаж «знает» глубину цепочки собеседника', 'src/cognition/mind.js', "informant_basis: informantBasis,", "informant_basis: chain.length > 1 ? 'chain:' + chain.join('>') : informantBasis,"]
];

function runTests(dir) {
  const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--test', ...['fighter', 'rules', 'security', 'social', 'mcp', 'gateway', 'cognition', 'cognition-integrity', 'cognition-stance', 'artistic'].map(f => `test/${f}.test.mjs`)],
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
