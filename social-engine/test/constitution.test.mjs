// Конституция «Живой мир»: дословный текст, роль автора, приоритет над правилами владельцев, честный реестр исполнения.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {join} from 'node:path';
import {ROOT, op, rev} from './helpers.mjs';
import {CONSTITUTION_TEXT, adopt, importLite, liteSetup} from './lite-helpers.mjs';
import {parseConstitution} from '../src/constitution/text.js';
import {LEVELS} from '../src/constitution/store.js';
import {MUTANTS} from '../mutation/mutants.mjs';
import {hashOf} from '../src/util.js';

const expectCode = (fn, code) => assert.throws(fn, e => e.code === code, `ожидалась ошибка ${code}`);

test('конституция: 30 статей разобраны без потерь, текст совпадает побайтно', () => {
  const c = parseConstitution(CONSTITUTION_TEXT);
  assert.equal(c.articles.length, 30);
  assert.deepEqual(c.articles.map(a => a.number), Array.from({length: 30}, (_, i) => i + 1));
  assert.equal(c.articles[0].title, 'РОЛЬ МАСТЕРА');
  assert.equal(c.articles[29].title, 'ПОЛНОТА ДЕЙСТВИЙ И РЕПЛИК ИГРОКА — НЕ СРЕЗАЙ МОЮ АКТЁРСКУЮ ИГРУ');
  assert.equal(c.principle.title, 'ГЛАВНЫЙ ПРИНЦИП ВСЕЙ ИГРЫ');
  const ctx = liteSetup();
  const got = ctx.narrator('get_constitution', {});
  assert.equal(got.articles.length, 30);
  // Текст каждой статьи выдаётся дословно, как его записал автор.
  for (const a of got.articles) assert.ok(CONSTITUTION_TEXT.includes(a.text), a.id);
  assert.equal(got.articles.find(a => a.id === 'K13').text, c.articles[12].text);
  expectCode(() => liteSetup({adopt: false}).author('propose_constitution', {operation_id: op(), text: 'Текст без единой статьи.'}), 'INVALID_CONSTITUTION');
});

test('конституцию меняет только автор; владелец и рассказчик не могут', () => {
  const ctx = liteSetup({adopt: false});
  for (const who of ['owner', 'narrator', 'controller', 'server', 'player']) {
    expectCode(() => ctx[who]('propose_constitution', {operation_id: op(), text: CONSTITUTION_TEXT}), 'FORBIDDEN');
  }
  // Без принятой конституции вселенную «Живой мир Lite» создать нельзя.
  expectCode(() => ctx.owner('create_universe', {operation_id: op(), universe_id: 'x', title: 'X', mode: 'standard', profile: 'lite', calendar: {start: '2026-11-28T19:42'}}), 'CONSTITUTION_NOT_ADOPTED');
  const p = ctx.author('propose_constitution', {operation_id: op(), text: CONSTITUTION_TEXT});
  expectCode(() => ctx.owner('approve_constitution', {operation_id: op(), version: p.version, hash: p.hash}), 'FORBIDDEN');
  expectCode(() => ctx.author('approve_constitution', {operation_id: op(), version: p.version, hash: '0'.repeat(64)}), 'INTERPRETATION_MISMATCH');
  ctx.author('approve_constitution', {operation_id: op(), version: p.version, hash: p.hash});
  // Поправка: изменённые статьи перечисляются; запись реестра исполнения для них перестаёт действовать.
  const amended = CONSTITUTION_TEXT.replace('Не жди, пока я сам попрошу', 'Не дожидайся, пока я сам попрошу');
  const p2 = ctx.author('propose_constitution', {operation_id: op(), text: amended, note: 'уточнение статьи 16'});
  assert.deepEqual(p2.changed_articles, ['K16']);
  assert.equal(ctx.narrator('get_constitution', {}).version, 1, 'до утверждения действует прежняя редакция');
  ctx.author('approve_constitution', {operation_id: op(), version: p2.version, hash: p2.hash});
  const k16 = ctx.narrator('get_constitution_coverage', {article_id: 'K16'}).articles[0];
  assert.equal(k16.enforcement_review_required, true);
  assert.equal(k16.level, 'instruction');
  const h = ctx.owner('get_constitution_history', {});
  assert.deepEqual(h.log.map(l => [l.action, l.principal]), [['constitution_proposed', 'author'], ['constitution_adopted', 'author'], ['constitution_proposed', 'author'], ['constitution_adopted', 'author']]);
  assert.ok(ctx.owner('verify_integrity', {universe_id: importLite(ctx)}).rules.ok, 'журнал поправок подписан');
});

test('правило владельца, противоречащее конституции, не утверждается', () => {
  const ctx = liteSetup();
  const forbid = ctx.owner('propose_rule', {operation_id: op(), scope: 'global', text: 'Запрещено слово «трахаться».'});
  assert.equal(forbid.interpretation.analysis.constitution_conflicts[0].article, 'K13');
  const e = assert.throws(() => ctx.owner('approve_rule', {operation_id: op(), rule_id: forbid.rule_id, version: 1, interpretation_hash: forbid.interpretation.interpretation_hash, acknowledge_conflicts: true}),
    err => err.code === 'CONSTITUTION_CONFLICT' && err.details.constitution_conflicts[0].article === 'K13');
  void e;
  const q = ctx.owner('propose_rule', {operation_id: op(), scope: 'global', text: 'Каждый ответ должен заканчиваться вопросом к игроку.'});
  expectCode(() => ctx.owner('approve_rule', {operation_id: op(), rule_id: q.rule_id, version: 1, interpretation_hash: q.interpretation.interpretation_hash}), 'CONSTITUTION_CONFLICT');
  // Уточнение, не ослабляющее конституцию, утверждается.
  const ok = ctx.owner('propose_rule', {operation_id: op(), scope: 'global', text: 'Запрещено слово «нежный момент».'});
  assert.equal(ctx.owner('approve_rule', {operation_id: op(), rule_id: ok.rule_id, version: 1, interpretation_hash: ok.interpretation.interpretation_hash}).status, 'active');
});

test('глобальное правило, противоречащее новой редакции, приостанавливается со ссылкой на статью, не удаляется', () => {
  const ctx = liteSetup({adopt: false});
  const r = ctx.owner('propose_rule', {operation_id: op(), scope: 'global', text: 'Запрещено слово «трахаться».'});
  ctx.owner('approve_rule', {operation_id: op(), rule_id: r.rule_id, version: 1, interpretation_hash: r.interpretation.interpretation_hash});
  const res = adopt(ctx);
  assert.deepEqual(res.rules_suspended.map(x => [x.rule_id, x.conflicts[0].article]), [[r.rule_id, 'K13']]);
  const hist = ctx.owner('get_rule', {rule_id: r.rule_id});
  assert.equal(hist.rule.status, 'suspended');
  assert.equal(hist.versions[0].text, 'Запрещено слово «трахаться».', 'оригинальный текст сохранён');
  const log = hist.log.find(l => l.action === 'suspended_by_constitution');
  assert.equal(log.details.conflicts[0].article, 'K13');
  assert.match(log.details.conflicts[0].reason, /статья 13/);
  assert.ok(!ctx.owner('get_active_rules', {universe_id: importLite(ctx)}).rules.some(x => x.id === r.rule_id), 'приостановленное правило не действует');
  expectCode(() => ctx.owner('set_rule_status', {operation_id: op(), rule_id: r.rule_id, action: 'enable'}), 'SUSPENDED_BY_CONSTITUTION');
  // Обход через архив и восстановление не включает правило.
  ctx.owner('set_rule_status', {operation_id: op(), rule_id: r.rule_id, action: 'archive'});
  ctx.owner('set_rule_status', {operation_id: op(), rule_id: r.rule_id, action: 'restore'});
  expectCode(() => ctx.owner('set_rule_status', {operation_id: op(), rule_id: r.rule_id, action: 'enable'}), 'CONSTITUTION_CONFLICT');
  // Если автор убирает разрешение из статьи 13, правило больше не противоречит и восстанавливается при следующей поправке.
  const ctx2 = liteSetup({adopt: false});
  const r2 = ctx2.owner('propose_rule', {operation_id: op(), scope: 'global', text: 'Запрещено слово «трахаться».'});
  ctx2.owner('approve_rule', {operation_id: op(), rule_id: r2.rule_id, version: 1, interpretation_hash: r2.interpretation.interpretation_hash});
  adopt(ctx2);
  const res2 = adopt(ctx2, CONSTITUTION_TEXT.replace('«переспать», «трахаться», «потрахаться»', '«переспать», «потрахаться»'));
  assert.deepEqual(res2.rules_restored, [{rule_id: r2.rule_id}]);
  assert.equal(ctx2.owner('get_rule', {rule_id: r2.rule_id}).rule.status, 'active');
});

const testTitles = file => [...readFileSync(join(ROOT, 'test', file), 'utf8').matchAll(/^test\('([^']+)'/gm)].map(m => m[1]);

test('реестр исполнения: 30 записей, тесты существуют, уровни честные', () => {
  const reg = JSON.parse(readFileSync(join(ROOT, 'constitution', 'enforcement.json'), 'utf8'));
  const c = parseConstitution(CONSTITUTION_TEXT);
  assert.equal(Object.keys(reg.articles).length, 30);
  const mutantNames = new Set(MUTANTS.map(m => m[0]));
  const files = new Set(readdirSync(join(ROOT, 'test')));
  for (const a of c.articles) {
    const e = reg.articles[a.id];
    assert.ok(e, a.id);
    assert.equal(e.text_hash, hashOf(a.text), `${a.id}: запись привязана к действующей редакции`);
    assert.ok(Object.keys(LEVELS).includes(e.level), a.id);
    for (const f of ['components', 'code', 'controller', 'narrator', 'tests', 'mutants', 'limits', 'status']) assert.ok(f in e, `${a.id}.${f}`);
    assert.ok(e.limits.length > 0, `${a.id}: ограничения названы`);
    for (const t of e.tests) {
      assert.ok(files.has(t.file), `${a.id}: нет файла ${t.file}`);
      assert.ok(testTitles(t.file).some(x => x.startsWith(t.title)), `${a.id}: нет теста «${t.title}» в ${t.file}`);
    }
    for (const m of e.mutants) assert.ok(mutantNames.has(m), `${a.id}: нет мутанта «${m}»`);
    // Честность уровня: «кодом» можно назвать только то, что описано, проверено тестом и мутантом.
    if (e.level === 'code' || e.level === 'code_partial') {
      assert.ok(e.code.length > 0 && e.tests.length > 0 && e.mutants.length > 0, `${a.id}: уровень ${e.level} без кода, тестов или мутантов`);
    }
    if (e.level === 'controller') assert.ok(e.controller.length > 0, `${a.id}: нет вопроса контролёру`);
    if (e.level === 'instruction') assert.equal(e.controller, '', `${a.id}: инструкция не выдаётся за проверку`);
    assert.ok(e.narrator.length > 0, `${a.id}: нет обязанности рассказчика`);
  }
  // Ни одна статья не объявлена целиком исполненной кодом: в обычном MCP это было бы неправдой.
  assert.equal(Object.values(reg.articles).filter(e => e.level === 'code').length, 0);
});

test('контекст хода содержит все 30 статей с уровнем исполнения', () => {
  const ctx = liteSetup();
  const u = importLite(ctx);
  ctx.narrator('set_scene', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u),
    scene: {id: 's1', publicness: 'public', noise: 0.2, location: 'Бар «Якорь»', present: [{id: 'player', distance: 'near'}, {id: 'gleb', distance: 'near'}]}});
  // v3.3: компактный контекст (по умолчанию) — уровень каждой статьи; полный (detail=full) — ещё и пояснение для рассказчика.
  const tc = ctx.narrator('get_turn_context', {universe_id: u});
  const full = ctx.narrator('get_turn_context', {universe_id: u, detail: 'full'});
  assert.equal(tc.constitution.articles.length, 30);
  assert.equal(full.constitution.articles.length, 30);
  for (const a of full.constitution.articles) {
    assert.ok(a.level && a.narrator, a.id);
    assert.ok(Object.keys(LEVELS).includes(a.level));
    assert.equal(tc.constitution.articles.find(x => x.id === a.id).level, a.level, `${a.id}: краткий уровень совпадает с полным`);
  }
  assert.equal(tc.constitution.levels.instruction, LEVELS.instruction);
  assert.equal(full.constitution.levels.instruction, LEVELS.instruction);
  // Ход записывает редакцию конституции, при которой он сыгран; непроверенные статьи перечисляются честно.
  const res = ctx.narrator('submit_action', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 't1', actor_id: 'player', duration_seconds: 0,
    player_text: '«Привет», — киваю я Глебу.', acts: [{kind: 'greet', target: 'gleb', quote: 'Привет'}]});
  const out = ctx.narrator('submit_narration', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 't1',
    narration: `${tc.presentation.heading}\n\n${tc.presentation.stamp}\n\n**Ты:**\n\n— Привет.\n\n*Глеб ${res.consequences.reactions[0].label}.*`,
    reaction_spans: {[res.consequences.reactions[0].id]: `Глеб ${res.consequences.reactions[0].label}.`}, commit: true});
  assert.equal(out.committed, true);
  assert.equal(out.constitution_unverified.length, 30, 'в обычном режиме ни одна статья не проверена целиком');
  assert.ok(out.constitution_unverified.some(x => x.article === 'K22' && x.level === 'instruction'));
  const t = ctx.owner('get_turn', {universe_id: u, turn_id: 't1'});
  assert.equal(t.final.unverified.llm_checks.filter(x => x.startsWith('constitution:')).length, t.checklist.filter(x => x.kind === 'constitution').length);
});

test('docs/CONSTITUTION.md собран из текста и реестра и не расходится с ними', async () => {
  const {renderConstitutionDoc} = await import('../constitution/render-doc.mjs');
  assert.equal(readFileSync(join(ROOT, 'docs', 'CONSTITUTION.md'), 'utf8'), renderConstitutionDoc());
});

test('реестр 3.6: все 30 статей, существующие тесты и мутанты; ни одна не объявлена обеспеченной целиком', async () => {
  const {V36, CATS, renderRegistry} = await import('../constitution/registry-v36.mjs'), {readdirSync, readFileSync} = await import('node:fs'), {join} = await import('node:path'), {ROOT} = await import('./helpers.mjs');
  const text = readdirSync(join(ROOT, 'test')).filter(f => f.endsWith('.test.mjs')).map(f => readFileSync(join(ROOT, 'test', f), 'utf8')).join('\n'), names = new Set(MUTANTS.map(m => m[0])); let file = '';
  assert.equal(Object.keys(V36).length, 30);
  for (const [k, v] of Object.entries(V36)) {
    assert.ok(v.cat.length && v.cat.every(c => CATS[c]) && !v.cat.includes('server') && v.holes, k);
    for (const t of [...v.tests, ...v.chains]) assert.ok(text.includes(`test('${t}`) || text.includes(`test(\`${t}`), `${k}: теста «${t}» нет`);
    for (const f of v.fn.split(/[;,]\s*/).filter(x => x !== '—')) { // «файл.функция» или файл целиком; после запятой — функция того же файла
      const [mod, name] = f.includes('.') ? f.split('.') : /\//.test(f) ? [f, null] : [null, f], src = mod ? (file = readFileSync(join(ROOT, 'src', `${mod}.js`), 'utf8')) : file;
      if (name) assert.ok(new RegExp(`(function|const) ${name}\\b|^  ${name}\\(`, 'm').test(src), `${k}: функции ${f} нет`);
    }
    for (const m of v.mutants) assert.ok(names.has(m), `${k}: мутанта «${m}» нет`);
  }
  assert.equal(readFileSync(join(ROOT, 'docs', 'REGISTRY_V36.md'), 'utf8'), renderRegistry(), 'docs/REGISTRY_V36.md собран заново');
});
