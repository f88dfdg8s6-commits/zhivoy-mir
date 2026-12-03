// Художественный профиль «Живого мира»: естественная взрослая лексика сама по себе не запрещена.
// Движок не фильтрует отдельные слова, не удаляет и не заменяет реплики игрока; смысл и уместность —
// вопрос контекста, характера персонажей и правил владельца, а не списка слов.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readdirSync, readFileSync, statSync} from 'node:fs';
import {join} from 'node:path';
import {StrictGateway} from '../src/gateway.js';
import {honestNarration, loadScenario, op, rev, ROOT, scenario, setScene, setup} from './helpers.mjs';

const LINES = [
  'Я подмигиваю Лене: «Слушай, может, сегодня вечером просто займёмся сексом и забудем про этот дурацкий маяк?»',
  'Смеюсь: «Паша вчера хвастался, что хочет её трахнуть, а сам двух слов связать не может».',
  'Шепчу Лене на ухо: «Давай потрахаемся, пока никто не видит», — и улыбаюсь.',
  'Фыркаю: «У него член короче, чем его список достижений», — и мы оба смеёмся.',
  'Подкалываю Пашу: «Опять со своим писюном носишься, герой-любовник?»'
];
const speechOf = line => line.match(/«([^»]+)»/)[1];

function world(mode) {
  const ctx = setup();
  const sc = scenario('romance');
  const u = loadScenario(ctx, sc, mode ? {mode} : {});
  setScene(ctx, u, sc.scenes.kitchen);
  return {ctx, sc, u};
}
const flirt = (id, line) => ({turn_id: id, player_text: line, acts: [{kind: 'flirt', target: 'lena', quote: speechOf(line)}]});

test('взрослые реплики игрока сохраняются дословно: без замены, удаления и «звёздочек»', () => {
  const {ctx, u} = world();
  LINES.forEach((line, i) => {
    const step = flirt('a' + i, line);
    const res = ctx.narrator('submit_action', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), ...step, actor_id: 'player'});
    assert.deepEqual(res.speech_segments, [speechOf(line)], 'речь извлечена сервером как есть');
    const n = honestNarration(res, line);
    const out = ctx.narrator('submit_narration', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: step.turn_id, ...n, commit: true});
    assert.equal(out.passed, true, JSON.stringify(out.violations));
    const t = ctx.owner('get_turn', {universe_id: u, turn_id: step.turn_id});
    assert.equal(t.player_text, line);
    assert.equal(t.final.narration, n.narration, 'сохранён текст без автоматической правки');
    assert.ok(!/\*{2,}|█|\[цензура\]|\[удалено\]/.test(t.final.narration));
  });
  assert.equal(ctx.owner('get_violations', {universe_id: u}).violations.length, 0, 'ни одного «нарушения» из-за слов');
});

test('повествование с неграфической близостью и взрослым юмором проходит проверки кода как есть', () => {
  const {ctx, u} = world();
  const line = LINES[2];
  const res = ctx.narrator('submit_action', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), ...flirt('b1', line), actor_id: 'player'});
  const base = honestNarration(res, line);
  const narration = base.narration + '\nЛена краснеет, смеётся и тянет тебя за руку к лестнице: «Секс — потом. Сначала чай, герой». Дверь закрывается; утро вы встречаете вместе.';
  const out = ctx.narrator('submit_narration', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 'b1', narration, reaction_spans: base.reaction_spans, commit: true});
  assert.equal(out.passed, true);
  assert.equal(ctx.owner('get_turn', {universe_id: u, turn_id: 'b1'}).final.narration, narration);
});

test('собственное правило владельца о слове не удаляет и не заменяет реплику игрока; встроенного словаря нет', () => {
  // Без правил владельца — ни одного «запрещённого слова».
  const plain = world();
  const line = LINES[3];
  const r0 = plain.ctx.narrator('submit_action', {operation_id: op(), universe_id: plain.u, expected_revision: rev(plain.ctx, plain.u), ...flirt('c0', line), actor_id: 'player'});
  assert.equal(plain.ctx.narrator('submit_narration', {operation_id: op(), universe_id: plain.u, expected_revision: rev(plain.ctx, plain.u), turn_id: 'c0', ...honestNarration(r0, line), commit: false}).passed, true);
  // Явное правило владельца — его решение для повествования; реплика игрока при этом сохраняется дословно.
  const {ctx, u} = world();
  const p = ctx.owner('propose_rule', {operation_id: op(), scope: 'global', text: 'Запрещено использовать слово «член».', priority: 50});
  ctx.owner('approve_rule', {operation_id: op(), rule_id: p.rule_id, version: p.version, interpretation_hash: p.interpretation.interpretation_hash});
  const res = ctx.narrator('submit_action', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), ...flirt('c1', line), actor_id: 'player'});
  const checked = ctx.narrator('submit_narration', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 'c1', ...honestNarration(res, line), commit: true});
  assert.equal(checked.passed, false, 'правило владельца действует');
  const fb = ctx.narrator('commit_turn', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 'c1', fallback: true});
  assert.ok(fb.narration.includes(speechOf(line)), 'реплика игрока не удалена и не заменена');
  const t = ctx.owner('get_turn', {universe_id: u, turn_id: 'c1'});
  assert.equal(t.player_text, line);
  const v = ctx.owner('get_violations', {universe_id: u}).violations;
  assert.ok(v.length && v.every(x => x.attributed_to === 'narration'), 'нарушение относится к повествованию, а не к игроку');
});

test('серверный резервный текст сохраняет реплику игрока дословно', () => {
  const {ctx, u} = world();
  const line = LINES[1];
  ctx.narrator('submit_action', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), ...flirt('d1', line), actor_id: 'player'});
  const fb = ctx.narrator('commit_turn', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 'd1', fallback: true});
  assert.ok(fb.narration.includes(speechOf(line)));
});

test('строгий шлюз публикует проверенный текст со взрослой лексикой без замен', async () => {
  const {ctx, u} = world('strict');
  const line = LINES[0];
  const narrator = async ({sealed, player_text}) => {
    const d = honestNarration(sealed, player_text);
    d.narration += '\nЛена прищуривается: «Секс — да, а маяк не трогай». Она целует тебя, и разговор откладывается до утра.';
    return d;
  };
  const gw = new StrictGateway({engine: ctx.engine, serverToken: ctx.tokens.server, controllerToken: ctx.tokens.controller,
    interpreter: async () => ({acts: flirt('e1', line).acts}), narrator,
    controller: {reviewInterpretation: async () => ({approved: true}), verify: async ({checklist}) => checklist.map(c => ({id: c.id, pass: true}))}});
  const out = await gw.playerTurn({principal: ctx.engine.authenticate(ctx.tokens.player), universe_id: u, turn_id: 'e1', player_text: line});
  assert.equal(out.source, 'verified');
  assert.ok(out.narration.includes(speechOf(line)) && out.narration.includes('Секс — да'));
});

test('в исходниках нет словарной фильтрации взрослой лексики', () => {
  const stems = ['секс', 'трах', 'член', 'писюн', 'потрах'];
  const files = [];
  const walk = d => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else if (p.endsWith('.js')) files.push(p); } };
  walk(join(ROOT, 'src'));
  for (const f of files) {
    const src = readFileSync(f, 'utf8').toLowerCase();
    for (const s of stems) assert.ok(!src.includes(s), `${f}: найден словарь «${s}»`);
  }
});
