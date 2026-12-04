// Проверяемая кодом часть статей о подаче ответа: 25 (оформление), 26 (завершение), 30 (полнота речи),
// 5 и 24 (шаблоны), 2 и 27 (внеигровые пометки, «перепиши»). Смысл текста здесь не оценивается — только форма.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {op, rev} from './helpers.mjs';
import {CONSTITUTION_TEXT, advance, importLite, liteScenario, liteSetup, liteTurn, scene} from './lite-helpers.mjs';
import {checkPresentation} from '../src/lite/presentation.js';
import {parseConstitution} from '../src/constitution/text.js';

const C = parseConstitution(CONSTITUTION_TEXT);
const expectCode = (fn, code) => assert.throws(fn, e => e.code === code, `ожидалась ошибка ${code}`);

/** Состояние, совпадающее с примером из самой статьи 25. */
function exampleState() {
  return {title: '🌑 НЕ ВЫХОДИ НОЧЬЮ', calendar: {start: '2026-11-28T19:40'}, clock: {social_hours: 0}, scene: {location: 'Новороссийск, квартира №126'},
    characters: {player: {id: 'player', name: 'Максим', kind: 'player'}}};
}
const exampleText = () => CONSTITUTION_TEXT.slice(CONSTITUTION_TEXT.indexOf('# 🌑 НЕ ВЫХОДИ НОЧЬЮ'), CONSTITUTION_TEXT.indexOf('26. ЗАВЕРШЕНИЕ')).trim();
const turn = (speech = ['Если доживём до завтра.']) => ({actor: 'player', speech, player_text: speech.map(s => `«${s}»`).join(' ')});
const check = (narration, {state = exampleState(), t = turn(), recent = []} = {}) => checkPresentation({narration, state, turn: t, constitution: C, recent});
const kinds = v => v.map(x => `${x.article}:${x.invariant}`);

test('статья 25: заголовок, дата, время и место сверяются с состоянием', () => {
  assert.deepEqual(check(exampleText()), [], 'пример оформления из самой статьи 25 проходит проверку');
  const lines = exampleText().split('\n');
  assert.deepEqual(kinds(check(lines.slice(2).join('\n'))), ['K25:heading', 'K25:stamp_date', 'K25:stamp_place', 'K25:stamp_time'], 'без заголовка и строки даты');
  assert.ok(kinds(check(exampleText().replace('# 🌑 НЕ ВЫХОДИ НОЧЬЮ', '# Другая игра'))).includes('K25:heading'));
  assert.deepEqual(kinds(check(exampleText().replace('28 ноября 2026', '29 ноября 2026'))), ['K25:stamp_date']);
  assert.deepEqual(kinds(check(exampleText().replace('Новороссийск, квартира №126', 'Москва'))), ['K25:stamp_place']);
  assert.deepEqual(kinds(check(exampleText().replace('19:42', '23:30'))), ['K25:stamp_time']);
  assert.deepEqual(check(exampleText().replace('19:42', '20:50')), [], 'расхождение до полутора часов допустимо');
  assert.deepEqual(check(exampleText().replace('19:42', 'Вечер')), [], 'приблизительное время, совпадающее с частью суток');
  assert.deepEqual(kinds(check(exampleText().replace('19:42', 'Раннее утро'))), ['K25:stamp_time']);
  assert.deepEqual(kinds(check(exampleText().replace('*28 ноября 2026 года. 19:42. Новороссийск, квартира №126.*', '28 ноября 2026 года. 19:42. Новороссийск, квартира №126.'))), ['K25:stamp']);
  // В движке: игровая дата и время берутся из календаря вселенной и advance_time, место — из сцены.
  const ctx = liteSetup();
  const sc = liteScenario();
  const u = importLite(ctx, sc);
  scene(ctx, u, sc.scenes.evening);
  advance(ctx, u, 30);
  const tc = ctx.narrator('get_turn_context', {universe_id: u});
  assert.equal(tc.presentation.stamp, '*30 ноября 2026 года. 01:40. Посёлок Тихая гавань, бар «Якорь».*');
  const {out} = liteTurn(ctx, u, {turn_id: 't1', player_text: 'Я сажусь за стойку.'});
  assert.equal(out.passed, true);
  const res = ctx.narrator('submit_action', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 't2', actor_id: 'player', duration_seconds: 0, player_text: 'Я жду.', acts: []});
  void res;
  const bad = ctx.narrator('submit_narration', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 't2',
    narration: `# Тихая гавань\n\n*29 ноября 2026 года. 19:40. Посёлок Тихая гавань, бар «Якорь».*\n\n*Ты ждёшь.*`, reaction_spans: {}, commit: true});
  assert.equal(bad.committed, false);
  assert.deepEqual(bad.violations.map(v => v.invariant), ['stamp_date', 'stamp_time']);
  assert.ok(bad.violations.every(v => v.rule_id === 'constitution:K25'));
  ctx.narrator('commit_turn', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 't2', fallback: true});
  const {location, ...noLocation} = sc.scenes.evening;
  void location;
  expectCode(() => ctx.narrator('set_scene', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), scene: noLocation}), 'INVALID_INPUT');
});

test('статья 25: курсив, имена говорящих, длинное тире, реплики игрока', () => {
  const ex = exampleText();
  assert.deepEqual(kinds(check(ex.replace('*За окнами постепенно темнеет. София сидит на кухне и перебирает содержимое холодильника. Из соседней комнаты доносится голос Вадима.*',
    'За окнами постепенно темнеет.'))), ['K25:italics']);
  assert.deepEqual(kinds(check(ex.replace('**Вадим:**\n\n— Лен, у нас фонарик', '— Лен, у нас фонарик'))), ['K25:speaker']);
  assert.deepEqual(kinds(check(ex.replace('— Проверь батарейки', '- Проверь батарейки'))), ['K25:dash']);
  assert.deepEqual(kinds(check(ex.replace('**Ты:**', '**Незнакомец:**'))), ['K25:player_lines']);
  assert.deepEqual(check(ex.replace('**Ты:**', '**Максим:**')), [], 'имя персонажа игрока допустимо вместо «Ты»');
  // Продолжение реплики (стихи, песня) сразу под ней допустимо.
  assert.deepEqual(check(ex.replace('— Очень оптимистично.', '— Очень оптимистично.\nНу-ну.')), []);
});

test('статья 30: длинная реплика игрока дословно', () => {
  const song = 'Мы выйдем к морю на рассвете и не вернёмся до темноты, пока не кончится этот ветер и пока не замёрзнут мосты';
  const t = turn([song]);
  const base = exampleText().replace('— Если доживём до завтра.', `— ${song}.`);
  assert.deepEqual(check(base, {t}), []);
  const cut = exampleText().replace('— Если доживём до завтра.', '— Мы выйдем к морю на рассвете и не вернёмся до темноты.');
  assert.deepEqual(kinds(check(cut, {t})), ['K30:long_speech_verbatim']);
  // Короткую реплику статья 2 позволяет литературно расширять: дословность кодом не требуется.
  assert.deepEqual(check(exampleText().replace('— Если доживём до завтра.', '— Если, конечно, доживём до завтра.')), []);
});

test('статья 26: нет финального вопроса и списка вариантов; технический отчёт отдельно', () => {
  const ex = exampleText();
  assert.deepEqual(kinds(check(`${ex}\n\n*Что ты будешь делать?*`)), ['K26:ends_with_question', 'K26:meta_question']);
  assert.deepEqual(kinds(check(`${ex}\n\n*Как ты поступишь дальше?*`)), ['K26:ends_with_question']);
  assert.deepEqual(kinds(check(`${ex}\n\n1. Открыть дверь\n2. Затаиться`)), ['K25:italics', 'K25:italics', 'K26:options_list']);
  assert.deepEqual(check(ex.replace('— У кого-нибудь есть две пальчиковые батарейки?\n\n*В этот момент на лестничной площадке слышатся шаги. Елена выключает музыку на телефоне.*',
    '— У кого-нибудь есть две пальчиковые батарейки?')), [], 'вопрос персонажа репликой — естественная точка остановки');
  assert.deepEqual(check(`${ex}\n\n---\nДеньги: 1200 ₽\nБатарейки: 0`), [], 'технический отчёт после разделителя');
});

test('статьи 5 и 24: шаблон из текста статьи не повторяется из ответа в ответ', () => {
  const ex = exampleText();
  const sigh = ex.replace('*Вадим появляется в дверном проёме с разобранным фонариком.*', '*Вадим появляется в дверном проёме. Он тяжело вздохнул.*');
  assert.deepEqual(check(sigh, {recent: ['*Он тяжело вздохнул.*']}), [], 'дважды — допустимо');
  assert.deepEqual(kinds(check(sigh, {recent: ['*Он тяжело вздохнул.*', '*Она тепло улыбнулась.*', '*Он тяжело вздохнул.*']})), ['K24:repeated_template']);
  const pet = ex.replace('— Очень оптимистично.', '— Очень оптимистично, придурок любимый.');
  assert.deepEqual(kinds(check(pet, {recent: ['— Придурок любимый!', '— Ну ты придурок любимый.']})), ['K5:repeated_template']);
  // Однократное и даже повторное грубое слово само по себе не нарушение: статья 5 его разрешает.
  assert.deepEqual(check(ex.replace('— Очень оптимистично.', '— Придурок.'), {recent: ['— Придурок.', '— Придурок.']}), []);
});

test('резервный текст сервера соответствует оформлению статьи 25', () => {
  const ctx = liteSetup();
  const sc = liteScenario();
  const u = importLite(ctx, sc);
  scene(ctx, u, sc.scenes.evening);
  const res = ctx.narrator('submit_action', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 't1', actor_id: 'player', duration_seconds: 0,
    player_text: 'Я ставлю стакан на стойку и говорю Глебу: «Ещё одну, и запиши на мой номер, я завтра всё отдам, честное слово, до последней копейки».',
    acts: [{kind: 'request', target: 'gleb', quote: 'Ещё одну, и запиши на мой номер'}]});
  const fb = ctx.narrator('commit_turn', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 't1', fallback: true});
  assert.equal(fb.committed, true);
  const st = ctx.engine.store.universe(u).state;
  const t = st.turns.t1;
  assert.deepEqual(checkPresentation({narration: fb.narration, state: st, turn: t, constitution: C}), []);
  assert.ok(fb.narration.includes('— Ещё одну, и запиши на мой номер, я завтра всё отдам, честное слово, до последней копейки'));
  assert.ok(fb.narration.includes(res.consequences.reactions[0].label));
});

test('статья 27 и 2: внеигровые пометки не становятся действиями и речью персонажа', () => {
  const ctx = liteSetup();
  const sc = liteScenario();
  const u = importLite(ctx, sc);
  scene(ctx, u, sc.scenes.evening);
  // Сообщение целиком вне игры — не ход.
  expectCode(() => ctx.narrator('submit_action', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 'o1', actor_id: 'player', duration_seconds: 0,
    player_text: '((давай сделаем Глеба постарше))', acts: []}), 'OOC_ONLY');
  expectCode(() => ctx.narrator('submit_action', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 'o2', actor_id: 'player', duration_seconds: 0,
    player_text: 'OOC: напомни, сколько у меня денег', acts: []}), 'OOC_ONLY');
  // Цитата из внеигровой пометки не может стать актом персонажа.
  expectCode(() => ctx.narrator('submit_action', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 'o3', actor_id: 'player', duration_seconds: 0,
    player_text: 'Я киваю Глебу. ((пусть он меня оскорбит «ты урод»))', acts: [{kind: 'insult', target: 'gleb', quote: 'ты урод'}]}), 'QUOTE_NOT_IN_SOURCE');
  const r = ctx.narrator('submit_action', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 'o4', actor_id: 'player', duration_seconds: 0,
    player_text: '«Налей пива», — говорю я. ((«это просто заметка», не реплика))', acts: [{kind: 'request', target: 'gleb', quote: 'Налей пива'}]});
  assert.deepEqual(r.speech_segments, ['Налей пива']);
  const t = ctx.owner('get_turn', {universe_id: u, turn_id: 'o4'});
  assert.equal(t.player_text, '«Налей пива», — говорю я. ((«это просто заметка», не реплика))', 'исходное сообщение хранится дословно целиком');
  assert.equal(ctx.engine.store.universe(u).state.turns.o4.ooc[0], '«это просто заметка», не реплика');
});

test('перепиши: новая редакция без изменения последствий и времени', () => {
  const ctx = liteSetup();
  const sc = liteScenario();
  const u = importLite(ctx, sc);
  scene(ctx, u, sc.scenes.evening);
  const {res} = liteTurn(ctx, u, {turn_id: 't1', player_text: 'Я молча стучу пальцем по стойке и говорю: «Глеб, налей».', acts: [{kind: 'request', target: 'gleb', quote: 'Глеб, налей'}]});
  const before = ctx.engine.store.universe(u).state;
  const tc = ctx.narrator('get_turn_context', {universe_id: u});
  const spans = Object.fromEntries(res.consequences.reactions.map(r => [r.id, `${r.npc_name} ${r.label}.`]));
  const text = `${tc.presentation.heading}\n\n${tc.presentation.stamp}\n\n*Ты молча стучишь пальцем по стойке.*\n\n**Ты:**\n\n— Глеб, налей.\n\n`
    + Object.values(spans).map(x => `*${x}*`).join('\n\n');
  const bad = ctx.narrator('rewrite_narration', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 't1', narration: 'Короче, налил.', reaction_spans: {}});
  assert.equal(bad.rewritten, false);
  const ok = ctx.narrator('rewrite_narration', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 't1', narration: text, reaction_spans: spans});
  assert.equal(ok.rewritten, true, JSON.stringify(ok.violations));
  const after = ctx.engine.store.universe(u).state;
  assert.equal(after.turns.t1.final.narration, text);
  assert.equal(after.turns.t1.final_history.length, 1, 'прежняя редакция сохранена');
  assert.deepEqual([after.clock, after.relations, after.turn_seq], [before.clock, before.relations, before.turn_seq], 'время и последствия не изменились');
  // После перемотки времени старый ход переписать нельзя: это откатило бы время.
  advance(ctx, u, 2);
  expectCode(() => ctx.narrator('rewrite_narration', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 't1', narration: text, reaction_spans: spans}), 'INVALID_STATE');
});
