// v3.4, этап 0: информационная изоляция речи.
//  1) тихая речь учитывает адресата, громкость, расстояние, шум и естественное подслушивание;
//  2) мысли, личные заметки, скрытые (covert) действия и непроизнесённое не становятся речью и сведениями окружающих.
import test from 'node:test';
import assert from 'node:assert/strict';
import {op, rev} from './helpers.mjs';
import {importLite, liteNarration, liteScenario, liteSetup, scene} from './lite-helpers.mjs';
import {EAVESDROP, audible} from '../src/social/appraise.js';
import {seededRandom} from '../src/util.js';

const stateOf = (ctx, u) => ctx.engine.store.universe(u).state;
const submit = (ctx, u, x) => ctx.narrator('submit_action', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), actor_id: 'player', duration_seconds: 5, acts: [], ...x});
const finish = (ctx, u, turn_id, res) => ctx.narrator('submit_narration', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id, ...liteNarration(ctx, u, res), commit: true});
const evening = (ctx, u) => scene(ctx, u, liteScenario().scenes.evening); // игрок, Глеб и Лера рядом, Тимур далеко; шум 0.4

test('v3.4 конфиденциальность: личная заметка covert не попадает в speech_segments и в требование дословной речи', () => {
  const ctx = liteSetup(); const u = importLite(ctx); evening(ctx, u);
  const text = 'Я незаметно черкаю в блокноте: «Глеб врёт про долги».\n— Налей ещё пива, Глеб.';
  const res = submit(ctx, u, {turn_id: 't1', player_text: text, acts: [{kind: 'request', target: 'gleb', quote: 'Налей ещё пива, Глеб'}],
    facts: [{mode: 'covert', quote: 'черкаю в блокноте: «Глеб врёт про долги»', proposition: {subject: 'player', predicate: 'did', value: 'note-about-gleb'}}]});
  assert.ok(!res.speech_segments.some(x => x.includes('врёт')), 'заметка не речь');
  assert.ok(res.speech_segments.some(x => x.includes('Налей')), 'настоящая реплика остаётся речью');
  assert.ok(!res.narration_requirements.verbatim_speech.some(x => x.includes('врёт')));
  const out = finish(ctx, u, 't1', res);
  assert.equal(out.committed, true);
  // Никто из присутствующих не получил сведения о заметке.
  const s = stateOf(ctx, u);
  assert.ok(!s.cognition.memories.some(m => m.claim.value === 'note-about-gleb'));
  assert.ok(!Object.values(s.knowledge).flat().some(k => k.content.includes('врёт')));
});

test('v3.4 конфиденциальность: мысли (unspoken) не речь; акт на мысли отклоняется; исправление делает текст непроизнесённым', () => {
  const ctx = liteSetup(); const u = importLite(ctx); evening(ctx, u);
  const text = '«Ну и рожа у тебя, Глеб», — думаю я, а вслух говорю: «Добрый вечер».';
  assert.throws(() => submit(ctx, u, {turn_id: 'tx', player_text: text, unspoken: ['Ну и рожа у тебя, Глеб'],
    acts: [{kind: 'insult', target: 'gleb', quote: 'Ну и рожа у тебя, Глеб'}]}), e => e.code === 'INVALID_INPUT');
  assert.throws(() => submit(ctx, u, {turn_id: 'tx', player_text: text, unspoken: ['этого нет в тексте']}), e => e.code === 'QUOTE_NOT_IN_SOURCE');
  const res = submit(ctx, u, {turn_id: 't2', player_text: text, unspoken: ['Ну и рожа у тебя, Глеб'], acts: [{kind: 'greet', target: 'gleb', quote: 'Добрый вечер'}]});
  assert.deepEqual(res.speech_segments, ['Добрый вечер']);
  assert.equal(finish(ctx, u, 't2', res).committed, true);
  assert.deepEqual(stateOf(ctx, u).turns.t2.unspoken, ['Ну и рожа у тебя, Глеб']);
  // Строгий режим: исправление интерпретации, объявившее фрагмент скрытым, убирает его из речи.
  const c2 = liteSetup(); const sc = liteScenario();
  const v = importLite(c2, {...sc, universe: {...sc.universe, mode: 'strict'}}); evening(c2, v);
  const t = '«Завтра вскрою кассу», — шепчу себе под нос.';
  const r = c2.narrator('submit_action', {operation_id: op(), universe_id: v, expected_revision: rev(c2, v), turn_id: 's1', actor_id: 'player', duration_seconds: 3, player_text: t, acts: []});
  assert.deepEqual(r.speech_segments, ['Завтра вскрою кассу']);
  c2.narrator('revise_interpretation', {operation_id: op(), universe_id: v, expected_revision: rev(c2, v), turn_id: 's1', acts: [],
    facts: [{mode: 'covert', quote: 'Завтра вскрою кассу', proposition: {subject: 'player', predicate: 'did', value: 'plan'}}]});
  assert.deepEqual(stateOf(c2, v).turns.s1.speech, []);
});

test('v3.4 конфиденциальность: шёпот адресату — далеко не слышно никогда, рядом лишь случайное подслушивание', () => {
  const st = {scene: {noise: 0.4}};
  const near = {id: 'lera', distance: 'near'}, far = {id: 'timur', distance: 'far'}, to = {id: 'gleb', distance: 'near'};
  const curious = {personality: {cognition: {curiosity: 1}}}, dull = {personality: {cognition: {curiosity: 0}}};
  const rate = (volume, presence, witness, n = 4000) => { const rng = seededRandom('eaves-' + volume + presence.id + JSON.stringify(witness));
    let k = 0; for (let i = 0; i < n; i++) if (audible({state: st, presence, volume, addressee: 'gleb', rng, witness})) k++; return k / n; };
  assert.equal(rate('whisper', to, dull), 1, 'адресат рядом слышит');
  assert.equal(rate('whisper', far, curious), 0, 'далеко шёпот не слышен');
  assert.equal(rate('quiet', far, curious), 0);
  const w = rate('whisper', near, curious), q = rate('quiet', near, curious), wd = rate('whisper', near, dull);
  assert.ok(Math.abs(w - EAVESDROP.whisper * 0.6) < 0.025, `шёпот рядом подслушан с вероятностью ~${EAVESDROP.whisper * 0.6}: ${w}`);
  assert.ok(q > w && w > wd && wd > 0, 'тихая речь слышнее шёпота; внимательный слышит чаще невнимательного');
  assert.equal(rate('whisper', near, curious, 200) < 1, true);
  assert.ok(rate('normal', far, dull) === 1 && audible({state: {scene: {noise: 0.6}}, presence: far, volume: 'normal'}) === false, 'обычная речь — прежнее правило');
  assert.equal(audible({state: {scene: {noise: 0}}, presence: near, volume: 'whisper', addressee: 'gleb', rng: () => 0.99, witness: curious}), false);
});

test('v3.4 конфиденциальность: шёпот в игре — сведения и реакции только у адресата и случайно расслышавших', () => {
  let overheard = 0, total = 0;
  for (let n = 0; n < 12; n++) {
    const ctx = liteSetup(); const u = importLite(ctx, liteScenario(), {id: `whisper-${n}`, sandbox: true}); evening(ctx, u);
    const text = 'Наклоняюсь к Глебу и шепчу: «Касса гостиницы ночью без присмотра».';
    const res = submit(ctx, u, {turn_id: 'w1', player_text: text, acts: [{kind: 'small_talk', target: 'gleb', quote: 'Касса гостиницы ночью без присмотра', volume: 'whisper'}],
      facts: [{mode: 'said', quote: 'Касса гостиницы ночью без присмотра', to: 'gleb', volume: 'whisper', proposition: {subject: 'kassa', predicate: 'status', value: 'unguarded', place: 'gostinitsa'}}]});
    assert.equal(finish(ctx, u, 'w1', res).committed, true);
    const s = stateOf(ctx, u);
    const knows = id => s.cognition.memories.some(m => m.npc === id && m.claim.value === 'unguarded');
    assert.equal(knows('gleb'), true, 'адресат услышал');
    assert.equal(knows('timur'), false, 'Тимур далеко — не слышал');
    const lera = res.consequences.reactions.find(r => r.npc === 'lera');
    const leraHeard = (s.knowledge.lera ?? []).some(k => k.content.includes('Касса'));
    if (lera) assert.equal(lera.perceived.includes('small_talk'), leraHeard, 'реакция и знание свидетеля согласованы');
    // Не расслышав, Лера знает лишь, что говорили тихо: без содержания и без домысла о ссоре.
    if (!leraHeard) assert.ok((s.knowledge.lera ?? []).every(k => !k.acts.includes('provoke')));
    total++; if (knows('lera')) overheard++;
  }
  assert.ok(overheard < total / 2, `шёпот подслушивают редко: ${overheard}/${total}`);
});

test('v3.4 конфиденциальность: шёпот тому, кто далеко, и тихая речь без адресата отклоняются', () => {
  const ctx = liteSetup(); const u = importLite(ctx); evening(ctx, u);
  assert.throws(() => submit(ctx, u, {turn_id: 'f1', player_text: 'Шепчу Тимуру: «привет»', acts: [{kind: 'greet', target: 'timur', quote: 'привет', volume: 'whisper'}]}),
    e => e.code === 'INVALID_INPUT');
  assert.throws(() => submit(ctx, u, {turn_id: 'f1', player_text: 'Шепчу: «касса пустая»',
    facts: [{mode: 'said', quote: 'касса пустая', volume: 'whisper', proposition: {subject: 'kassa', predicate: 'status', value: 'empty'}}]}), e => e.code === 'INVALID_INPUT');
  assert.throws(() => submit(ctx, u, {turn_id: 'f1', player_text: 'Прячу нож',
    facts: [{mode: 'covert', quote: 'Прячу нож', to: 'gleb', proposition: {subject: 'player', predicate: 'did', value: 'hide-knife'}}]}), e => e.code === 'INVALID_INPUT');
});
