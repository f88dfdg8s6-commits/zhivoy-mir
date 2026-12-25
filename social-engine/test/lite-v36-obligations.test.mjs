// v3.6, группа D: обязательства. Обещание, просьба, намерение и предположение — разные вещи; исполняет только событие.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {op, rev} from './helpers.mjs';
import {liteSetup} from './lite-helpers.mjs';
import {act, all, deedMemories, diff, home, play, rel, set, state, wait, world, yard} from './lite-v36-helpers.mjs';
import {commitmentForm, commitmentProblems, statedDelay} from '../src/lite/obligations.js';

const KEEP = ['vera', 'gleb', 'alla', 'timur', 'nina', 'stas'];
const rejects = (f, code, re) => assert.throws(f, e => e.code === code && (!re || re.test(e.message)));
const RETURN = (target, extra = {}) => act('promise', target, 'Вернусь через полчаса', {promise: {kind: 'return', due_in_minutes: 30}, ...extra});
const obl = (ctx, u) => state(ctx, u).obligations ?? [];
const history = (ctx, u, type) => ctx.owner('get_history', {universe_id: u, limit: 500}).events.filter(e => e.type === type);
const set2 = (ctx, u, present, id = 's2') => yard(ctx, u, present, {id});

test('36-30 D-01: «вернусь через полчаса» под видом просьбы, намерения или болтовни отклоняется с подсказкой, что это обещание', () => {
  const ctx = liteSetup(), u = world(ctx, 'd01', {keep: KEEP});
  yard(ctx, u, ['nina']);
  for (const kind of ['request', 'small_talk', 'state_intention', 'state_assumption'])
    rejects(() => play(ctx, u, [act(kind, 'nina', 'Вернусь через полчаса')]), 'COMMITMENT_MISMATCH', /обещание/);
  assert.equal(obl(ctx, u).length, 0);
  play(ctx, u, [RETURN('nina')]);
  const [o] = obl(ctx, u);
  assert.deepEqual([o.from, o.to, o.kind, o.status, o.due_ms - o.made_ms, o.quote], ['player', 'nina', 'return', 'open', 30 * 60_000, 'Вернусь через полчаса']);
  assert.ok(o.turn_id && o.known_to.includes('nina'));
});

test('36-31 структурная проверка: что она видит и о чём молчит (обычная просьба, вопрос, шутка, чужие слова не становятся обещанием)', () => {
  for (const q of ['Вернусь через полчаса', 'Обещаю, починю', 'Клянусь, не опоздаю', 'Завтра верну деньги']) assert.equal(commitmentForm(q), 'promise', q);
  for (const q of ['Наверное, приду', 'Может, зайду вечером', 'Скорее всего, успею']) assert.equal(commitmentForm(q), 'assumption', q);
  for (const q of ['Собираюсь вернуться к вечеру', 'Хочу помочь тебе', 'Постараюсь успеть']) assert.equal(commitmentForm(q), 'intention', q);
  for (const q of ['Принеси чаю, пожалуйста', 'Можно я зайду?', 'Подожди, я вернусь', 'Он обещал прийти', 'Дождь пойдёт', 'Ну ты даёшь']) assert.equal(commitmentForm(q), null, q);
  for (const k of ['request', 'small_talk']) for (const q of ['Принеси чаю, пожалуйста', 'Собираюсь к морю', 'Наверное, будет дождь']) assert.deepEqual(commitmentProblems({kind: k, quote: q}), [], q);
  assert.deepEqual(['через полчаса', 'через час', 'через 20 минут', 'минут через десять', 'через два дня', 'скоро'].map(statedDelay), [30, 60, 20, 10, 2880, null]);
});

test('36-32 предположение и намерение, выданные за обещание, отклоняются; сами по себе обязательства не создают', () => {
  const ctx = liteSetup(), u = world(ctx, 'd-int', {keep: KEEP});
  yard(ctx, u, ['nina']);
  const b = rel(ctx, u, 'nina');
  rejects(() => play(ctx, u, [act('promise', 'nina', 'Наверное, приду вечером', {promise: {kind: 'return'}})]), 'COMMITMENT_MISMATCH', /предположение/);
  rejects(() => play(ctx, u, [act('promise', 'nina', 'Собираюсь помочь тебе', {promise: {kind: 'do'}})]), 'COMMITMENT_MISMATCH', /намерение/);
  play(ctx, u, [act('state_intention', 'nina', 'Собираюсь помочь тебе с крышей'), act('state_assumption', 'nina', 'Наверное, приду вечером')]);
  assert.equal(obl(ctx, u).length, 0);
  home(ctx, u); wait(ctx, u, 72);
  assert.ok(rel(ctx, u, 'nina').trust >= b.trust, 'за неисполненное намерение наказали как за обещание');
});

test('36-33 срок не придумывается: не назван — нет срока и просрочки; названный обязателен', () => {
  const ctx = liteSetup(), u = world(ctx, 'd-due', {keep: KEEP});
  yard(ctx, u, ['nina']);
  rejects(() => play(ctx, u, [act('promise', 'nina', 'Починю тебе кран', {promise: {kind: 'do', due_in_minutes: 60}})]), 'COMMITMENT_MISMATCH', /не назван/);
  rejects(() => play(ctx, u, [act('promise', 'nina', 'Вернусь через полчаса', {promise: {kind: 'return'}})]), 'COMMITMENT_MISMATCH', /30/);
  rejects(() => play(ctx, u, [act('promise', 'nina', 'Если успею, зайду', {promise: {kind: 'return'}})]), 'COMMITMENT_MISMATCH', /услови/);
  play(ctx, u, [act('promise', 'nina', 'Починю тебе кран', {promise: {kind: 'do'}})]);
  assert.equal(obl(ctx, u)[0].due_ms, null);
  home(ctx, u); wait(ctx, u, 24 * 10);
  assert.equal(obl(ctx, u)[0].status, 'open', 'просрочено без срока');
});

test('36-34 переопределение разбора — только с обоснованием и записью в журнал', () => {
  const ctx = liteSetup(), u = world(ctx, 'd-ovr', {keep: KEEP});
  yard(ctx, u, ['nina']);
  const joke = extra => act('small_talk', 'nina', 'Вернусь через полчаса', extra);
  rejects(() => play(ctx, u, [joke({interpretation_override: {reason: 'шутка'}})]), 'INVALID_INPUT');
  play(ctx, u, [joke({interpretation_override: {reason: 'цитирует фразу из фильма, ни к кому не обращаясь'}})]);
  assert.equal(obl(ctx, u).length, 0);
  const e = history(ctx, u, 'interpretation_overridden');
  assert.equal(e.length, 1);
  assert.deepEqual([e[0].payload.items[0].detected, e[0].payload.items[0].kind], [['promise'], 'small_talk']);
  assert.match(e[0].payload.items[0].reason, /фильма/);
});

test('36-35 D-01: обещание само по себе доверия не добавляет, и повтор обещания второго обязательства не создаёт', () => {
  const ctx = liteSetup(), u = world(ctx, 'd-farm', {keep: KEEP});
  yard(ctx, u, ['nina']);
  const b = rel(ctx, u, 'nina');
  for (let i = 0; i < 3; i++) play(ctx, u, [RETURN('nina')]);
  assert.deepEqual(diff(b, rel(ctx, u, 'nina')), diff(b, b));
  assert.equal(obl(ctx, u).length, 1);
});

test('36-36 вернулся вовремя — исполнено; опоздал — исполнено с опозданием; не уходил — исполнять нечего', () => {
  const ctx = liteSetup();
  const run = (id, minutes) => {
    const u = world(ctx, id, {keep: KEEP}); yard(ctx, u, ['nina']); play(ctx, u, [RETURN('nina')]);
    const b = rel(ctx, u, 'nina');
    if (minutes) { home(ctx, u); wait(ctx, u, minutes / 60); set2(ctx, u, ['nina']); } else wait(ctx, u, 2);
    return {o: obl(ctx, u)[0], d: diff(b, rel(ctx, u, 'nina'))};
  };
  const ok = run('r-ok', 25), late = run('r-late', 90), stay = run('r-stay', 0);
  assert.equal(ok.o.status, 'fulfilled'); assert.ok(ok.d.trust > 0);
  assert.equal(late.o.status, 'fulfilled_late'); assert.ok(late.o.history.some(h => h.status === 'overdue'));
  assert.ok(late.d.trust >= 0 && late.d.trust < ok.d.trust, 'опоздание оценено выше исполнения в срок');
  assert.equal(stay.o.status, 'cancelled');
});

test('36-37 D-03: вернулся ровно в срок — не просрочено при любом порядке обработки; просрочка отмечена моментом срока и один раз', () => {
  const ctx = liteSetup();
  for (const travel of [false, true]) {
    const u = world(ctx, `edge-${travel}`, {keep: KEEP});
    yard(ctx, u, ['nina']); play(ctx, u, [RETURN('nina')], {seconds: 0});
    home(ctx, u);
    if (travel) { wait(ctx, u, 20 / 60); yard(ctx, u, ['nina'], {id: 's2', travel: 10}); } else { wait(ctx, u, 0.5); set2(ctx, u, ['nina']); }
    const o = obl(ctx, u)[0];
    assert.equal(o.status, 'fulfilled', JSON.stringify(o.history));
    assert.ok(!o.history.some(h => h.status === 'overdue'));
  }
  // Последняя минута — ещё в срок: и у точного срока, и у конца запаса приблизительного; минутой позже — уже нет.
  for (const [id, quote, minutes, status] of [['x0', 'Вернусь ровно через полчаса', 30, 'fulfilled'], ['x1', 'Вернусь через полчаса', 36, 'fulfilled'], ['x2', 'Вернусь ровно через полчаса', 31, 'fulfilled_late'], ['x3', 'Вернусь через полчаса', 37, 'fulfilled_late']]) {
    const u = world(ctx, `edge-${id}`, {keep: KEEP});
    yard(ctx, u, ['nina']); play(ctx, u, [act('promise', 'nina', quote, {promise: {kind: 'return', due_in_minutes: 30}})], {seconds: 0});
    home(ctx, u); wait(ctx, u, minutes / 60); set2(ctx, u, ['nina']);
    assert.equal(obl(ctx, u)[0].status, status, `${id}: ${JSON.stringify(obl(ctx, u)[0])}`);
  }
  const a = world(ctx, 'step-a', {keep: KEEP}), b = world(ctx, 'step-b', {keep: KEEP});
  for (const u of [a, b]) { yard(ctx, u, ['nina']); play(ctx, u, [RETURN('nina')]); home(ctx, u); }
  wait(ctx, a, 24);
  for (let i = 0; i < 24; i++) wait(ctx, b, 1);
  const pick = u => obl(ctx, u)[0].history.filter(h => h.status === 'overdue' && !h.note);
  assert.equal(pick(a).length, 1); assert.deepEqual(pick(a), pick(b));
  assert.equal(pick(a)[0].at_ms, obl(ctx, a)[0].due_ms + obl(ctx, a)[0].window_ms); // «через полчаса» — примерный срок: просрочка с конца его окна
  assert.equal(rel(ctx, a, 'nina').trust, rel(ctx, b, 'nina').trust, 'итог зависит от нарезки времени');
});

test('36-38 D-02: слово «сделал» обещания не исполняет; исполняет подтверждённое действие', () => {
  const ctx = liteSetup(), u = world(ctx, 'd-do', {keep: KEEP});
  yard(ctx, u, ['nina']);
  play(ctx, u, [act('promise', 'nina', 'Починю тебе кран', {promise: {kind: 'do', what: 'починить кран'}})]);
  const id = obl(ctx, u)[0].id, b = rel(ctx, u, 'nina');
  rejects(() => play(ctx, u, [act('keep_promise', 'nina', 'Я всё сделал')], {text: '— Я всё сделал.'}), 'INVALID_INPUT', /obligation_id/);
  rejects(() => play(ctx, u, [act('keep_promise', 'nina', 'Я всё сделал', {obligation_id: id})], {text: '— Я всё сделал.'}), 'INVALID_INPUT', /outcome/);
  rejects(() => play(ctx, u, [act('keep_promise', 'nina', 'Я всё сделал', {obligation_id: id, outcome: 'succeeded'})], {text: '— Я всё сделал.'}), 'DEED_NOT_CONFIRMED');
  play(ctx, u, [act('small_talk', 'nina', 'Я всё сделал')], {text: '— Я всё сделал.'});
  assert.equal(obl(ctx, u)[0].status, 'open');
  play(ctx, u, [act('keep_promise', 'nina', 'закручиваю новый кран', {obligation_id: id, outcome: 'attempted'})]);
  assert.equal(obl(ctx, u)[0].status, 'open');
  play(ctx, u, [act('keep_promise', 'nina', 'закручиваю новый кран, вода не течёт', {obligation_id: id, outcome: 'succeeded'})]);
  assert.equal(obl(ctx, u)[0].status, 'fulfilled');
  assert.ok(rel(ctx, u, 'nina').trust - b.trust > 1);
  rejects(() => play(ctx, u, [act('keep_promise', 'nina', 'закручиваю ещё раз', {obligation_id: id, outcome: 'succeeded'})]), 'INVALID_STATE');
});

test('36-39 частичное исполнение и подтверждение исхода сохранённым ходом', () => {
  const ctx = liteSetup(), u = world(ctx, 'd-part', {keep: KEEP});
  yard(ctx, u, ['nina']);
  play(ctx, u, [act('promise', 'nina', 'Починю тебе кран', {promise: {kind: 'do', what: 'починить кран'}})]);
  const id = obl(ctx, u)[0].id;
  const t0 = rel(ctx, u, 'nina').trust;
  play(ctx, u, [act('keep_promise', 'nina', 'меняю прокладку, но кран ещё капает', {obligation_id: id, outcome: 'partial'})]);
  const t1 = rel(ctx, u, 'nina').trust;
  assert.equal(obl(ctx, u)[0].status, 'partial');
  const t = play(ctx, u, [act('small_talk', 'nina', 'смотрю на кран')], {lines: ['*Кран больше не капает.*']});
  const rec = (quote, extra = {}) => ctx.narrator('record_outcome', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), obligation_id: id, outcome: 'fulfilled', turn_id: t.turn_id, quote, ...extra});
  rejects(() => rec('Кран починен'), 'QUOTE_NOT_IN_SOURCE');
  rejects(() => rec('Кран больше не капает', {deed_id: 'x'}), 'INVALID_INPUT');
  rec('Кран больше не капает');
  assert.equal(obl(ctx, u)[0].status, 'fulfilled');
  const t2 = rel(ctx, u, 'nina').trust;
  assert.ok(t1 > t0 && t2 > t1);
});

test('36-40 перенос срока — только с согласия ждущего; согласие зависит от характера и прежних переносов', () => {
  const ctx = liteSetup();
  const run = (id, f) => {
    const u = world(ctx, id, {keep: KEEP, patch: {nina: f}});
    yard(ctx, u, ['nina']); play(ctx, u, [RETURN('nina')]);
    play(ctx, u, [act('reschedule_promise', 'nina', 'Давай лучше через два часа', {obligation_id: 'o1', promise: {kind: 'return', due_in_minutes: 120}})]);
    return obl(ctx, u)[0];
  };
  const kind = run('rs1', all(set('relations.player', {trust: 80}), set('personality.temperament.patience', 0.9)));
  const cold = run('rs2', all(set('relations.player', {trust: 10, resentment: 60}), set('personality.temperament.patience', 0.1)));
  assert.equal(kind.due_ms - cold.due_ms > 60 * 60_000, true);
  assert.ok(kind.history.some(h => h.note === 'rescheduled') && cold.history.some(h => h.note === 'reschedule_refused'));
});

test('36-41 D-02: объективная причина, о которой сказали, доверия не снижает; без объяснения — снижает один раз; враньём прослывшему верят меньше', () => {
  const ctx = liteSetup();
  const patch = {nina: all(set('relations.player', {trust: 60, sympathy: 50}), set('personality.temperament.patience', 0.2))};
  const run = (id, mode) => {
    const u = world(ctx, id, {keep: KEEP, patch});
    yard(ctx, u, ['nina']); play(ctx, u, [RETURN('nina')]); home(ctx, u); wait(ctx, u, 9);
    const b = rel(ctx, u, 'nina');
    if (mode === 'told') { yard(ctx, u, ['nina'], {id: 'q'}); return {u, b}; }
    wait(ctx, u, 24 * 6);
    return {u, b, a: rel(ctx, u, 'nina'), o: obl(ctx, u)[0]};
  };
  const silent = run('ex-silent');
  assert.ok(silent.o.stage === 'gave_up' && silent.a.trust < silent.b.trust);
  assert.equal(silent.o.history.filter(h => h.note === 'gave_up').length, 1);
  const t = silent.a.trust; wait(ctx, silent.u, 24 * 6);
  assert.ok(rel(ctx, silent.u, 'nina').trust >= t - 0.01, 'доверие падает снова и снова за одно и то же');
  // Объяснил при встрече: снятое из-за незнания причины возвращается.
  yard(ctx, silent.u, ['nina'], {id: 'later'});
  assert.equal(obl(ctx, silent.u)[0].status, 'fulfilled_late');
  const u = world(ctx, 'ex-do', {keep: KEEP, patch});
  yard(ctx, u, ['nina']);
  play(ctx, u, [act('promise', 'nina', 'Завтра верну деньги', {promise: {kind: 'do', what: 'вернуть деньги', due_in_minutes: 1440}})]);
  play(ctx, u, [act('explain_delay', 'nina', 'банк закрыт, деньги не выдали', {obligation_id: 'o1', circumstances: {quote: 'банк закрыт', unable: true}})]);
  const b = rel(ctx, u, 'nina').trust;
  home(ctx, u); wait(ctx, u, 24 * 8);
  const o = obl(ctx, u)[0];
  assert.equal(o.status, 'overdue'); assert.ok(o.excuse.believed);
  assert.ok(rel(ctx, u, 'nina').trust >= b - 0.01, 'наказан за объективную причину, которой поверили');
});

test('36-42 объяснение задним числом возвращает доверие, снятое из-за незнания причины', () => {
  const ctx = liteSetup(), u = world(ctx, 'ex-back', {keep: KEEP, patch: {nina: all(set('relations.player', {trust: 60, sympathy: 50}), set('personality.temperament.patience', 0.2))}});
  yard(ctx, u, ['nina']);
  play(ctx, u, [act('promise', 'nina', 'Завтра верну деньги', {promise: {kind: 'do', what: 'вернуть деньги', due_in_minutes: 1440}})]);
  home(ctx, u); wait(ctx, u, 24 * 7);
  assert.equal(obl(ctx, u)[0].stage, 'gave_up');
  yard(ctx, u, ['nina'], {id: 'z'});
  const b = rel(ctx, u, 'nina').trust;
  play(ctx, u, [act('explain_delay', 'nina', 'лежал в больнице', {obligation_id: 'o1', circumstances: {quote: 'лежал в больнице', unable: true}})]);
  assert.ok(rel(ctx, u, 'nina').trust > b);
});

test('36-43 ждущий по характеру тревожится, напоминает или молчит; напоминание одно, а не каждый период', () => {
  const ctx = liteSetup();
  const run = (id, f) => {
    const u = world(ctx, id, {keep: KEEP, patch: {nina: f}});
    yard(ctx, u, ['nina']); play(ctx, u, [RETURN('nina')]); home(ctx, u); wait(ctx, u, 48);
    return state(ctx, u).intentions.filter(i => i.npc === 'nina' && ['worry', 'remind'].includes(i.mode)).map(i => i.mode);
  };
  const T = (w, a, s) => all(set('personality.temperament.warmth', w), set('personality.temperament.assertiveness', a), set('personality.temperament.patience', 0.9), set('relations.player', {sympathy: s, trust: 50}));
  assert.deepEqual(run('w1', T(0.9, 0.3, 80)), ['worry']);
  assert.deepEqual(run('w2', T(0.3, 0.8, 40)), ['remind']);
  assert.deepEqual(run('w3', T(0.3, 0.2, 40)), []);
});

test('36-44 «передай Вере»: пока не передано — Вера не знает; передал — знает от посыльного, и просивший узнаёт об этом не сразу', () => {
  const ctx = liteSetup();
  let delivered = 0;
  for (let i = 0; i < 5; i++) {
    const u = world(ctx, `msg-${i}`, {keep: KEEP, patch: {gleb: set('relations.player', {trust: 70, sympathy: 70, cooperation: 80})}});
    yard(ctx, u, ['gleb']);
    const message = {subject: 'player', predicate: 'plan', value: 'уезжает в пятницу'};
    play(ctx, u, [act('request', 'gleb', 'Передай Вере, что я уезжаю в пятницу', {promise: {kind: 'deliver', recipient: 'vera', message}})]);
    const [o] = obl(ctx, u);
    assert.deepEqual([o.from, o.to, o.recipient, o.status], ['gleb', 'player', 'vera', 'open']);
    const knows = () => state(ctx, u).cognition.memories.filter(m => m.npc === 'vera' && m.claim.value === 'уезжает в пятницу');
    assert.equal(knows().length, 0, 'узнала до передачи');
    home(ctx, u); wait(ctx, u, 72);
    const now = obl(ctx, u)[0];
    if (now.status === 'open') { assert.equal(knows().length, 0); continue; }
    delivered++;
    assert.equal(knows()[0].source, 'gleb');
    const view = ctx.narrator('get_turn_context', {universe_id: u}).obligations.find(x => x.id === o.id);
    assert.equal(view.status, 'open'); assert.match(view.status_text, /неизвестен/);
    set2(ctx, u, ['gleb']);
    assert.match(ctx.narrator('get_turn_context', {universe_id: u}).obligations.find(x => x.id === o.id).status, /fulfilled/);
  }
  assert.ok(delivered > 0, 'ни одно поручение не исполнено');
});

test('36-45 отказ в просьбе передать обязательства не создаёт', () => {
  const ctx = liteSetup(), u = world(ctx, 'msg-no', {keep: KEEP, patch: {gleb: set('relations.player', {trust: 5, sympathy: 5, cooperation: 5, resentment: 60})}});
  yard(ctx, u, ['gleb']);
  play(ctx, u, [act('request', 'gleb', 'Передай Вере привет', {promise: {kind: 'deliver', recipient: 'vera', what: 'привет'}})]);
  assert.equal(obl(ctx, u).length, 0);
});

test('36-46 обещание NPC другому NPC живёт по тем же правилам: нарушено — теряет доверие только тот, кому обещали', () => {
  const ctx = liteSetup(), u = world(ctx, 'npcnpc', {keep: KEEP, patch: {nina: set('personality.temperament.patience', 0.2)}});
  yard(ctx, u, ['nina', 'timur']);
  play(ctx, u, [act('promise', 'nina', 'Нина, завтра верну инструменты', {promise: {kind: 'do', what: 'вернуть инструменты', due_in_minutes: 1440}})], {actor: 'timur'});
  const b = rel(ctx, u, 'nina', 'timur').trust, pb = rel(ctx, u, 'nina').trust;
  home(ctx, u); wait(ctx, u, 24 * 6);
  assert.equal(obl(ctx, u)[0].stage, 'gave_up');
  const st = state(ctx, u), ev = history(ctx, u, 'mutual_period').flatMap(e => e.payload.mutual.relation_deltas);
  assert.ok(ev.some(d => d.npc === 'nina' && d.subject === 'timur' && d.delta.trust < 0));
  assert.ok(!ev.some(d => d.npc === 'nina' && d.subject === 'player' && d.delta.trust < 0), `${pb}`);
  assert.ok(!ctx.narrator('get_turn_context', {universe_id: u}).obligations.length, 'рассказчик видит чужое обещание');
  assert.ok(st.obligations[0].known_to.includes('timur') && b !== undefined);
});

test('36-47 прежние правила: обещание работает как раньше, новых сущностей нет', () => {
  const ctx = liteSetup(), u = world(ctx, 'd-old', {keep: KEEP, rules: 'lite-3.5'});
  yard(ctx, u, ['nina']);
  const b = rel(ctx, u, 'nina');
  play(ctx, u, [act('request', 'nina', 'Вернусь через полчаса')]);
  play(ctx, u, [act('promise', 'nina', 'Обещаю зайти')]);
  assert.equal(rel(ctx, u, 'nina').cooperation, b.cooperation + 2);
  rejects(() => play(ctx, u, [RETURN('nina')]), 'INVALID_INPUT', /lite-3\.6/);
  rejects(() => ctx.narrator('record_outcome', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), obligation_id: 'o1', outcome: 'fulfilled', turn_id: 't1', quote: 'x'}), 'INVALID_INPUT', /lite-3\.6/);
  home(ctx, u); wait(ctx, u, 24);
  assert.ok(!('obligations' in state(ctx, u)) && !history(ctx, u, 'mutual_period').length && !history(ctx, u, 'obligations_updated').length);
});
