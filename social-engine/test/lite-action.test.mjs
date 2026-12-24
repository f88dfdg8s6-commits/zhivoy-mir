// v3.2: от реакции к действию — целевые инварианты (быстрые, без HTTP; сквозная приёмка — lite-v32.test.mjs).
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {op, rev} from './helpers.mjs';
import {liteScenario, liteSetup, liteTurn, scene} from './lite-helpers.mjs';

const sc = liteScenario();
const PLAYER = sc.characters.find(c => c.id === 'player');
const HARBOR = {...sc.scenes.evening, id: 's-harbor', exits: ['дверь на улицу'],
  present: [{id: 'player', distance: 'near'}, {id: 'gleb', distance: 'near', role: 'staff'}, {id: 'lera', distance: 'near', role: 'staff'}, {id: 'timur', distance: 'far'}]};
const CAUTIOUS = {volatility: 0.3, patience: 0.6, assertiveness: 0.15, warmth: 0.5, impulsivity: 0.3};
function person(id, name, temperament, {tend = {}, conflict_tolerance = 0.4, values} = {}) {
  const base = sc.characters.find(c => c.id === 'gleb').personality;
  const p = {...structuredClone(base), temperament, conflict_tolerance, attachments: [], fears: [], goal_triggers: [{on: 'humiliated_publicly', intention: 'avoid', weight: 0.9}],
    values: values ?? [{id: 'respect', weight: 0.5, violated_by: ['insult'], upheld_by: []}],
    boundaries: [{id: 'body', acts: ['strike'], severity: 4, warnings_before_action: 1}], reaction_tendencies: {...base.reaction_tendencies, withdraw: 0.8, confront: 0.1, ...tend}};
  delete p.social;
  return {id, name, kind: 'npc', gender: 'ж', public_description: name, personality: p, relations: {}};
}
function lite(id, characters, opts = {}) {
  const ctx = liteSetup();
  ctx.owner('import_universe', {operation_id: op(), universe: {...sc.universe, universe_id: id, sandbox: true}, characters: characters ?? sc.characters, canon: characters ? [] : sc.canon});
  if (opts.scene) scene(ctx, id, opts.scene);
  return ctx;
}
const clockMs = (ctx, u) => ctx.owner('get_turn_context', {universe_id: u}).clock.social_ms ?? 0;
const insults = ['«Придурок»', '«Урод»', '«Тупица»', '«Клоун»', '«Неудачник»', '«Ничтожество»'];
const insultTurn = (ctx, u, i, target, d = 5) => liteTurn(ctx, u, {turn_id: `i${i}`, player_text: insults[i % insults.length],
  acts: [{kind: 'insult', target, quote: insults[i % insults.length].replace(/[«»]/g, '')}], duration_seconds: d});

test('v3.2 акты: заказ и личная просьба в одной реплике получают раздельные исходы; согласие на одно — не согласие на другое', () => {
  const ctx = lite('va-1', null, {scene: HARBOR});
  const {res} = liteTurn(ctx, 'va-1', {turn_id: 't1', player_text: '«Глеб, налей пива. И дай свой номер, а?»',
    acts: [{kind: 'request', target: 'gleb', quote: 'налей пива'}, {kind: 'ask_personal', target: 'gleb', quote: 'дай свой номер'}], duration_seconds: 6});
  const ans = res.consequences.reactions.filter(r => r.role === 'answer');
  assert.deepEqual(ans.map(a => [a.act, a.reaction]), [['request', 'grant'], ['ask_personal', 'decline']]);
  assert.ok(!res.consequences.reactions.some(r => r.npc === 'gleb' && r.role === 'target'), 'ответ целиком выражен исходами просьб — без слитой общей реакции');
  const hist = ctx.owner('get_history', {universe_id: 'va-1'}).events.find(e => e.type === 'turn_resolved').payload.consequences.interactions[0];
  assert.deepEqual(hist.answers, [{act: 'request', outcome: 'granted'}, {act: 'ask_personal', outcome: 'declined'}]);
  // Грубая жалоба: вопрос и оскорбление — два акта, оба исхода есть.
  const r2 = liteTurn(ctx, 'va-1', {turn_id: 't2', player_text: '«Сколько можно копаться, придурок!»',
    acts: [{kind: 'request', target: 'gleb', quote: 'Сколько можно копаться'}, {kind: 'insult', target: 'gleb', quote: 'придурок'}], duration_seconds: 3}).res;
  const g = r2.consequences.reactions.filter(r => r.npc === 'gleb');
  assert.deepEqual(g.map(r => r.role).sort(), ['answer', 'target']);
  assert.equal(g.filter(r => r.role === 'answer').length, 1, 'эффект просьбы не дублируется');
});

test('v3.2 повторы: история враждебности в сцене не теряется, проигнорированные ответы считаются', () => {
  const ctx = lite('va-2', null, {scene: HARBOR});
  const seen = [];
  for (let i = 0; i < 4; i++) {
    insultTurn(ctx, 'va-2', i, 'gleb');
    const d = ctx.owner('get_turn', {universe_id: 'va-2', turn_id: `i${i}`}).consequences.diagnostics.find(x => x.npc === 'gleb');
    seen.push(d.repeats.hostile);
  }
  assert.deepEqual(seen, [0, 1, 2, 3]);
  const ints = ctx.owner('get_turn', {universe_id: 'va-2', turn_id: 'i3'}).consequences.diagnostics[0];
  assert.ok(Object.values(ints.repeats.tried).reduce((a, b) => a + b, 0) === 3);
  // Давление растёт с повтором (при одинаковом акте).
  const ratios = [0, 1, 2, 3].map(i => ctx.owner('get_turn', {universe_id: 'va-2', turn_id: `i${i}`}).consequences.diagnostics[0].ratio);
  for (let i = 1; i < ratios.length; i++) assert.ok(ratios[i] > ratios[i - 1], `давление растёт: ${ratios}`);
});

test('v3.2 обслуживание: персонал, прекративший обслуживание, не обслуживает по простой просьбе и не уходит со смены', () => {
  // Вторая личность — очень услужливая (сотрудничество 95): её готовность помочь после оскорблений остаётся высокой,
  // поэтому отказ держится только на принятом решении, а не на текущем настроении.
  for (const coop of [null, 95]) {
  const staff = person('s', 'Софья Осторожная', CAUTIOUS);
  if (coop) staff.personality.stranger_baseline = {...staff.personality.stranger_baseline, cooperation: coop};
  const S = {id: 's-shop', title: 'Лавка', publicness: 'public', noise: 0.2, location: 'Посёлок Тихая гавань, лавка', exits: ['дверь'],
    present: [{id: 'player', distance: 'near'}, {id: 's', distance: 'near', role: 'staff'}]};
  const u = coop ? 'va-3b' : 'va-3';
  const ctx = lite(u, [PLAYER, staff], {scene: S});
  let stopAt = -1;
  for (let i = 0; i < 6 && stopAt < 0; i++) {
    const {res} = insultTurn(ctx, u, i, 's');
    if (res.consequences.actions?.some(a => a.kind === 'stop_service')) stopAt = i;
  }
  assert.ok(stopAt >= 0, 'у осторожного персонала при повторных оскорблениях наступает прекращение обслуживания');
  const c = ctx.narrator('get_turn_context', {universe_id: u});
  assert.ok(c.scene.present.some(p => p.id === 's'), 'персонал не покидает рабочее место без выхода с правом');
  for (const [k, text] of [['r1', 'Дайте хлеба'], ['r2', 'Ну пожалуйста, дайте хлеба']]) {
    const {res} = liteTurn(ctx, u, {turn_id: k, player_text: `«${text}»`, acts: [{kind: 'request', target: 's', quote: text}], duration_seconds: 3});
    assert.equal(res.consequences.reactions.find(r => r.role === 'answer').reaction, 'decline', `${k}: обслуживание не возвращается простой просьбой`);
  }
    if (coop) {
      const ans = ctx.owner('get_turn', {universe_id: u, turn_id: 'r2'}).consequences.reactions.find(r => r.role === 'answer');
      assert.ok(ans.reasons.some(x => x.startsWith('ранее принятое решение')), 'отказ обоснован решением');
      assert.ok(!ans.reasons.some(x => x.startsWith('готовность помочь')), 'а не текущей готовностью');
    }
  }
});

test('v3.2 уход: ушедший не в сцене, не отвечает и не говорит; в той же сцене — только явное возвращение; в следующей сцене уход помнится', () => {
  const g = person('g', 'Галина Осторожная', CAUTIOUS);
  const b = person('b', 'Борис Прохожий', {volatility: 0.2, patience: 0.85, assertiveness: 0.4, warmth: 0.6, impulsivity: 0.2}, {values: [{id: 'fun', weight: 0.5, violated_by: ['spit'], upheld_by: []}]});
  const S = {id: 's-park', title: 'Сквер', publicness: 'public', noise: 0.2, location: 'Посёлок Тихая гавань, сквер', exits: ['аллея'],
    present: [{id: 'player', distance: 'near'}, {id: 'g', distance: 'near'}, {id: 'b', distance: 'far'}]};
  const ctx = lite('va-4', [PLAYER, g, b], {scene: S});
  let left = false;
  for (let i = 0; i < 6 && !left; i++) left = !!insultTurn(ctx, 'va-4', i, 'g').res.consequences.actions?.some(a => a.kind === 'leave_scene' && a.npc === 'g');
  assert.ok(left);
  const intentionsBefore = ctx.owner('get_history', {universe_id: 'va-4'}).events.filter(e => e.type === 'turn_resolved').flatMap(e => e.payload.consequences.intentions).filter(i => i.npc === 'g');
  assert.ok(intentionsBefore.length > 0, 'у персонажа возникло намерение (публичное унижение → избегать)');
  const live = ctx.owner('get_character', {universe_id: 'va-4', character_id: 'g'}).intentions; // только активные
  for (const i of intentionsBefore) assert.ok(live.some(x => x.kind === i.kind && x.about === i.about), `намерение ${i.kind} не закрыто уходом`);
  assert.throws(() => ctx.narrator('submit_action', {operation_id: op(), universe_id: 'va-4', expected_revision: rev(ctx, 'va-4'), turn_id: 'x1', actor_id: 'player', duration_seconds: 2,
    player_text: '«Галина, стой!»', acts: [{kind: 'request', target: 'g', quote: 'Галина, стой'}]}), e => e.code === 'TARGET_NOT_PRESENT');
  const res = ctx.narrator('submit_action', {operation_id: op(), universe_id: 'va-4', expected_revision: rev(ctx, 'va-4'), turn_id: 'x2', actor_id: 'player', duration_seconds: 2,
    player_text: 'Я смотрю ей вслед.', acts: []});
  const tc = ctx.narrator('get_turn_context', {universe_id: 'va-4'});
  const bad = ctx.narrator('submit_narration', {operation_id: op(), universe_id: 'va-4', expected_revision: rev(ctx, 'va-4'), turn_id: 'x2', commit: true, reaction_spans: {},
    narration: [tc.presentation.heading, tc.presentation.stamp, '*Ты смотришь ей вслед.*', '**Галина:**', '— Я передумала.'].join('\n\n')});
  assert.ok(bad.violations.some(v => v.invariant === 'absent_npc_silent'));
  assert.equal(res.narration_requirements.absent.includes('Галина Осторожная'), true);
  ctx.owner('commit_turn', {operation_id: op(), universe_id: 'va-4', expected_revision: rev(ctx, 'va-4'), turn_id: 'x2', fallback: true});
  assert.throws(() => scene(ctx, 'va-4', S), e => e.code === 'NPC_DEPARTED');
  // Следующая сцена: персонаж появляется — это новое событие; уход и его причина помнятся, решения в силе.
  const r = scene(ctx, 'va-4', {...S, id: 's-park-2'});
  assert.deepEqual(r.returned, [{npc: 'g', reason: 'появляется в новой сцене', via: 'scene_change'}]);
  const dep = ctx.narrator('get_turn_context', {universe_id: 'va-4'}).departures.find(d => d.npc === 'g');
  assert.ok(dep, 'уход помнится и в следующей сцене');
  assert.equal(dep.because_of, 'player');
  assert.equal(dep.status, 'returned');
  const after = ctx.owner('get_character', {universe_id: 'va-4', character_id: 'g'});
  for (const i of intentionsBefore) assert.ok(after.intentions.some(x => x.kind === i.kind && x.about === i.about), 'новая сцена намерений не отменяет');
  assert.ok(after.relations.player.resentment > 0, 'и обиды тоже');
});

test('v3.2 помощь и свидетели: позвать на помощь — только попытка и только при заданной помощи; не расслышавший не знает слов', () => {
  const t = person('t', 'Тарас Цель', {volatility: 0.2, patience: 0.85, assertiveness: 0.4, warmth: 0.6, impulsivity: 0.2}, {conflict_tolerance: 0.8});
  const near = person('n', 'Нина Рядом', CAUTIOUS, {values: [{id: 'respect', weight: 0.9, violated_by: ['insult'], upheld_by: []}]});
  near.personality.attachments = [{to: 't', kind: 'друг', strength: 0.7}];
  const far = person('f', 'Фёдор Дальний', CAUTIOUS, {values: [{id: 'respect', weight: 0.9, violated_by: ['insult'], upheld_by: []}]});
  const S = help => ({id: 's-c', title: 'Бар', publicness: 'public', noise: 0.8, location: 'Посёлок Тихая гавань, бар «Якорь»', ...(help ? {help: [{label: 'хозяин по телефону'}]} : {}),
    present: [{id: 'player', distance: 'near'}, {id: 't', distance: 'near'}, {id: 'n', distance: 'near'}, {id: 'f', distance: 'far'}]});
  let calls = 0;
  for (const help of [true, false]) for (const k of [1, 2, 3, 4]) {
    const u = `va-5-${help}-${k}`;
    const ctx = lite(u, [PLAYER, t, near, far], {scene: S(help)});
    for (let i = 0; i < 3; i++) {
      const {res} = insultTurn(ctx, u, i, 't');
      const acts = res.consequences.actions ?? [];
      for (const a of acts.filter(x => x.kind === 'call_for_help')) { assert.ok(help); assert.equal(a.outcome, 'attempted'); calls++; }
    }
    const fk = ctx.owner('get_character', {universe_id: u, character_id: 'f'}).knowledge;
    assert.ok(!fk.some(k => k.kind === 'observation' && /Придурок|Урод|Тупица/.test(k.content)), 'дальний свидетель не знает дословных слов');
    const nk = ctx.owner('get_character', {universe_id: u, character_id: 'n'}).knowledge;
    assert.ok(nk.some(k => k.kind === 'observation' && /Придурок/.test(k.content)), 'ближний свидетель слышал');
    const log = ctx.owner('get_history', {universe_id: u}).events.filter(e => e.type === 'turn_committed').length;
    assert.equal(log, 3);
  }
  assert.ok(calls > 0, 'при заданной помощи вызов помощи хоть раз встречается в группе');
});

test('v3.2 время: короткие ходы считаются точно, повтор, отказ, отзыв, «перепиши» и резервный текст не удваивают время', () => {
  const ctx = lite('va-6', null, {scene: HARBOR});
  const u = 'va-6';
  const t0 = clockMs(ctx, u);
  liteTurn(ctx, u, {turn_id: 'a', player_text: '«Привет»', acts: [{kind: 'greet', target: 'gleb', quote: 'Привет'}], duration_seconds: 1});
  assert.equal(clockMs(ctx, u) - t0, 1000);
  liteTurn(ctx, u, {turn_id: 'b', player_text: 'Я жду.', duration_seconds: 59});
  assert.equal(clockMs(ctx, u) - t0, 60_000);
  // Без duration_seconds ход Lite не принимается: время не подставляется по умолчанию.
  assert.throws(() => ctx.narrator('submit_action', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 'c', actor_id: 'player', player_text: 'Я жду.', acts: []}),
    e => e.code === 'INVALID_INPUT');
  // Отозванный ход — ноль.
  ctx.narrator('submit_action', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 'w', actor_id: 'player', player_text: 'Я жду.', acts: [], duration_seconds: 600});
  assert.throws(() => ctx.owner('withdraw_action', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 'w'}), e => e.code === 'INTERPRETATION_SEALED');
  // (в обычном режиме реакции рассчитаны сразу — такой ход можно только завершить; завершаем резервным текстом: время один раз)
  const fb = {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 'w', fallback: true};
  ctx.owner('commit_turn', fb);
  assert.equal(clockMs(ctx, u) - t0, 660_000);
  const again = ctx.owner('commit_turn', fb); // сетевой повтор того же operation_id
  assert.equal(again.replayed, true);
  assert.equal(clockMs(ctx, u) - t0, 660_000);
  // Отклонённая попытка не тратит времени; принятая — ровно длительность хода.
  const r = ctx.narrator('submit_action', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 'd', actor_id: 'player', player_text: 'Я жду.', acts: [], duration_seconds: 5});
  const bad = ctx.narrator('submit_narration', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 'd', narration: 'нет оформления', reaction_spans: {}, commit: true});
  assert.equal(bad.committed, false);
  assert.equal(clockMs(ctx, u) - t0, 660_000);
  const tc = ctx.narrator('get_turn_context', {universe_id: u});
  const stamp = tc.presentation.stamp;
  const good = {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 'd', commit: true, reaction_spans: {},
    narration: [tc.presentation.heading, stamp, '*Ты ждёшь.*'].join('\n\n')};
  assert.equal(ctx.narrator('submit_narration', good).committed, true);
  void r;
  assert.equal(clockMs(ctx, u) - t0, 665_000);
  // «Перепиши»: время не меняется; строка оформления — время начала хода.
  const rw = ctx.narrator('rewrite_narration', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 'd', reaction_spans: {},
    narration: [tc.presentation.heading, stamp, '*Ты молча ждёшь у стойки.*'].join('\n\n')});
  assert.equal(rw.rewritten, true, JSON.stringify(rw.violations));
  assert.equal(clockMs(ctx, u) - t0, 665_000);
  // Строгий режим: ход, отозванный до расчёта реакций, времени не тратит.
  const sctx = liteSetup();
  sctx.owner('import_universe', {operation_id: op(), universe: {...sc.universe, universe_id: 'va-6s', mode: 'strict', sandbox: true}, characters: sc.characters, canon: sc.canon});
  scene(sctx, 'va-6s', HARBOR);
  const s0 = clockMs(sctx, 'va-6s');
  sctx.narrator('submit_action', {operation_id: op(), universe_id: 'va-6s', expected_revision: rev(sctx, 'va-6s'), turn_id: 'w', actor_id: 'player', player_text: 'Я жду.', acts: [], duration_seconds: 900});
  sctx.owner('withdraw_action', {operation_id: op(), universe_id: 'va-6s', expected_revision: rev(sctx, 'va-6s'), turn_id: 'w'});
  assert.equal(clockMs(sctx, 'va-6s'), s0);
  // Ручная перемотка с точностью до секунды.
  ctx.narrator('advance_time', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), hours: 1 / 3600});
  assert.equal(clockMs(ctx, u) - t0, 666_000);
  assert.equal(ctx.owner('verify_integrity', {universe_id: u}).replay_matches_snapshot, true);
});
