// Независимый аудит 4e62b03: регрессионные тесты по идентификаторам замечаний (A1–A3, B1, C1–C3, D1–D3, R2).
// Каждый сценарий сначала воспроизводил дефект на прежнем коде: какие именно падали — docs/AUDIT_V36.md.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {op, rev, throwsCode} from './helpers.mjs';
import {liteSetup} from './lite-helpers.mjs';
import {act, deedMemories, diff, play, rel, state, wait, world, yard, home} from './lite-v36-helpers.mjs';
import {town} from './lite-v36-town.mjs';
import {courtshipPeriod} from '../src/lite/courtship.js';
import {emptyUniverse} from '../src/social/state.js';

const call = (ctx, tool, u, input) => ctx.narrator(tool, {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), ...input});
const scene = (ctx, u, id, present, {concealed = false, ...extra} = {}) => call(ctx, 'set_scene', u, {scene: {id, title: 'Двор', publicness: 'public', noise: 0.2, location: 'Двор', place_id: 'yard',
  present: [{id: 'player', distance: 'near', ...(concealed ? {concealed: true} : {})}, ...present.map(p => (typeof p === 'string' ? {id: p, distance: 'near'} : p))], ...extra}});
const outcome = (ctx, u, turn_id, quote, o) => call(ctx, 'record_outcome', u, {turn_id, quote, ...o});
const did = (st, npc) => st.cognition.memories.filter(m => m.npc === npc && m.claim.predicate === 'did' && m.claim.subject === 'player');

// ---------- A1: скрытый исполнитель ----------
test('A1: подтверждённый исход скрытой помощи не раскрывает исполнителя; обнаружен только результат', () => {
  const ctx = liteSetup(), u = world(ctx, 'a1', {keep: ['nina', 'vera']});
  scene(ctx, u, 'a', ['nina', 'vera'], {concealed: true});
  const before = rel(ctx, u, 'nina');
  play(ctx, u, [act('help', 'nina', 'незаметно доношу сумки Нины до двери', {outcome: 'attempted'})]);
  const d = state(ctx, u).deeds[0];
  assert.deepEqual(d.observers, []);
  const t = play(ctx, u, [], {text: 'Молчу и жду.', lines: ['*Сумки Нины стоят у двери.*']});
  outcome(ctx, u, t.turn_id, 'Сумки Нины стоят у двери', {deed_id: d.id, outcome: 'succeeded'});
  const st = state(ctx, u);
  for (const n of ['nina', 'vera']) assert.equal(did(st, n).length, 0, `${n} не знает, кто помог`);
  assert.deepEqual(diff(before, rel(ctx, u, 'nina')), diff(before, before), 'неизвестному не благодарны');
  assert.ok(!st.intentions.some(i => i.about === 'player' && i.deed_id), 'намерений в адрес неизвестного нет');
  const found = st.cognition.memories.filter(m => m.npc === 'nina' && m.claim.subject === '?' && m.claim.deed_id === undefined);
  assert.equal(found.length, 1, 'сам результат Нина обнаружила: кто-то помог');
  assert.equal(st.deeds[0].outcome, 'succeeded');
});
test('A1: отсутствовавший при поступке не получает личного наблюдения, даже если был при подтверждении', () => {
  const ctx = liteSetup(), u = world(ctx, 'a1b', {keep: ['nina', 'vera']});
  scene(ctx, u, 'a', ['nina']);
  play(ctx, u, [act('help', 'nina', 'пытаюсь донести сумки Нины до двери', {outcome: 'attempted'})]);
  const d = state(ctx, u).deeds[0];
  scene(ctx, u, 'b', ['nina', 'vera']);
  const t = play(ctx, u, [], {text: 'Молчу.', lines: ['*Во дворе дует ветер. Сумки Нины стоят у двери.*']});
  throwsCode(() => outcome(ctx, u, t.turn_id, 'Во дворе дует ветер', {deed_id: d.id, outcome: 'succeeded'}), 'EVIDENCE_UNRELATED');
  outcome(ctx, u, t.turn_id, 'Сумки Нины стоят у двери', {deed_id: d.id, outcome: 'succeeded'});
  const st = state(ctx, u);
  assert.equal(did(st, 'vera').length, 0, 'Вера самого поступка не видела');
  assert.ok(did(st, 'nina').some(m => m.claim.value.startsWith('помощь')), 'Нина видела, кто помогал, и узнала исход');
});
test('A1: автор установлен позже — последствия применяются один раз и только у того, кто узнал', () => {
  const ctx = liteSetup(), u = world(ctx, 'a1c', {keep: ['nina', 'vera'], patch: {nina: c => { c.relations = {...c.relations, player: {trust: 60, sympathy: 50, respect: 50}}; }}});
  scene(ctx, u, 'a', ['nina'], {concealed: true});
  play(ctx, u, [act('help', 'nina', 'незаметно доношу сумки Нины до двери', {outcome: 'succeeded'})]);
  assert.equal(did(state(ctx, u), 'nina').length, 0);
  scene(ctx, u, 'b', ['nina']);
  // Нина ещё ничего не нашла: чужая похвала самому себе ничего не стоит. Обнаружила результат — теперь ей есть что с ним связать.
  const t = play(ctx, u, [], {text: 'Молчу.', lines: ['*Нина видит свои сумки у двери.*']});
  outcome(ctx, u, t.turn_id, 'Нина видит свои сумки у двери', {deed_id: state(ctx, u).deeds[0].id, outcome: 'discovered'});
  assert.equal(did(state(ctx, u), 'nina').length, 0);
  assert.deepEqual(state(ctx, u).deeds[0].appraisals, {});
  const before = rel(ctx, u, 'nina'), v = state(ctx, u).deeds[0].value;
  const say = () => play(ctx, u, [act('small_talk', 'nina', '— Сумки донёс я.')], {text: '— Сумки донёс я.', facts: [{mode: 'said', quote: 'Сумки донёс я', proposition: {subject: 'player', predicate: 'did', value: v, good: true, concerns: ['nina'], severity: 2}}]});
  say();
  const once = rel(ctx, u, 'nina');
  assert.ok(once.trust > before.trust || once.sympathy > before.sympathy, 'поверила и оценила');
  assert.ok(state(ctx, u).deeds[0].appraisals.nina, 'оценка записана за этим поступком');
  say();
  const twice = rel(ctx, u, 'nina');
  assert.ok(Math.abs(twice.trust - once.trust) < 0.5, 'повтор признания второй раз не вознаграждается');
});

// ---------- C1: сквозь стены ----------
const pairOf = (id, places, start) => {
  const ctx = liteSetup(), love = o => c => { c.age = 30; c.personality.social.romance_openness = 0.9; c.personality.cognition.discretion = 0; c.relations = {...c.relations, [o]: {...(c.relations?.[o] ?? {}), sympathy: 70, trust: 60, respect: 60, attraction: 80, romance: 75}}; };
  const nosy = c => { c.personality.social.sociability = 1; };
  const patch = {gleb: love('lera'), lera: love('gleb'), ...Object.fromEntries(['nina', 'vera', 'zoya', 'alla', 'timur', 'stas'].map(x => [x, nosy]))};
  return {ctx, u: town(ctx, id, {patch, ...(places ? {places} : {}), ...(start ? {start} : {})})};
};
const eyes = (st, pair) => st.cognition.memories.filter(m => m.kind === 'observation' && ['flirted', 'romance'].includes(m.claim.predicate) && !pair.includes(m.npc));
test('C1: в мире без сведений о местах посторонний не становится очевидцем чужого флирта', () => {
  let flirts = 0;
  for (let i = 0; i < 8; i++) {
    const ctx = liteSetup(), love = o => c => { c.age = 30; c.personality.social.romance_openness = 0.9; c.personality.cognition.discretion = 0; c.relations = {...c.relations, [o]: {...(c.relations?.[o] ?? {}), sympathy: 70, trust: 60, attraction: 80, romance: 75}}; };
    const u = world(ctx, `c1-${i}`, {patch: {gleb: love('lera'), lera: love('gleb'), nina: c => { c.personality.cognition.suspicion = 1; c.personality.social.sociability = 1; }}});
    call(ctx, 'set_scene', u, {scene: {id: 'closed', title: 'Комната', publicness: 'private', noise: 0.1, location: 'Комната', place_id: 'room', present: ['player', 'nina', 'vera', 'zoya', 'alla', 'timur', 'stas'].map(id => ({id, distance: 'near'}))}});
    wait(ctx, u, 48);
    const st = state(ctx, u);
    flirts += st.social_log.filter(e => e.kind === 'npc_flirt').length;
    assert.deepEqual(eyes(st, ['gleb', 'lera']).map(m => `${m.npc}: ${m.circumstances}`), []);
  }
  assert.ok(flirts > 0, 'флирт между ними действительно был');
});
test('C1: где места известны, очевидец возможен — и только тот, кто был там же, не спал и не был в сцене игрока', () => {
  let seen = 0;
  // Глеб и Лера живут в одной квартире; Нина — сиделка там же, Вера и Тимур — в других домах, Стас спит в той же квартире.
  const flat = list => list.map(P => ({...P, associated_npcs: P.id === 'flat_gleb' ? [{id: 'gleb', role: 'lives', rest: '03:00-04:00'}, {id: 'lera', role: 'lives', rest: '03:00-04:00'}, {id: 'nina', role: 'lives', rest: '03:00-04:00'}, {id: 'stas', role: 'lives', rest: '04:00-03:59'}]
    : (P.associated_npcs ?? []).filter(a => !['gleb', 'lera', 'nina', 'stas'].includes(a.id))}));
  for (let i = 0; i < 10; i++) {
    const {ctx, u} = pairOf(`c1t-${i}`, flat);
    call(ctx, 'set_scene', u, {scene: {id: 'closed', title: 'Комната', publicness: 'private', noise: 0.1, location: 'Комната', place_id: 'room', present: [{id: 'player', distance: 'near'}]}});
    wait(ctx, u, 72);
    const st = state(ctx, u), list = eyes(st, ['gleb', 'lera']);
    assert.deepEqual([...new Set(list.map(m => m.npc))].filter(x => x !== 'nina'), [], 'никто, кроме бывшей там же Нины');
    seen += list.length;
  }
  assert.ok(seen > 0, 'свидетели не отключены: Нина что-то заметила');
});

// ---------- C2: согласие и отзыв ----------
const LOVE = {trust: 80, sympathy: 80, respect: 60, cooperation: 70, romance: 85, love: 80, attachment: 75, attraction: 85};
const lover = {player: c => { c.age = 30; }, alla: c => { c.age = 33; Object.assign(c.personality.social, {attracted_to: [...c.personality.social.interested_in], desire: 0.9, needs_bond: 0.4, romance_openness: 0.8});
  c.personality.temperament.volatility = 0; c.personality.temperament.warmth = 0.6; c.relations = {...c.relations, player: LOVE}; }};
const couple = id => { const ctx = liteSetup(), u = world(ctx, id, {keep: ['alla'], patch: lover});
  call(ctx, 'set_scene', u, {scene: {id: 'al', title: 'У себя', publicness: 'private', noise: 0.1, location: 'Комната', place_id: 'room', present: [{id: 'player', distance: 'near'}, {id: 'alla', distance: 'near'}]}});
  return {ctx, u, log: () => (state(ctx, u).closeness ?? []).map(c => `${c.step}:${c.status}`)}; };
const ask = (step, q) => act('propose_closeness', 'alla', q, {closeness: {step}}), stop = q => act('withdraw_consent', 'alla', q);
test('C2: предложение и отзыв в одном сообщении — действующего согласия не остаётся', () => {
  for (const [id, prior] of [['c2a', []], ['c2b', [ask('date', 'Пойдём завтра на свидание')]]]) {
    const {ctx, u, log} = couple(id);
    if (prior.length) { play(ctx, u, prior); assert.deepEqual(log(), ['date:accepted']); }
    play(ctx, u, [ask('date', 'Давай сходим на свидание'), stop('Передумал, отзываю согласие')]);
    assert.ok(!log().some(x => /accepted|proposed/.test(x)), log().join());
  }
});
test('C2: объятие и поцелуй не «случаются», если в том же сообщении их остановили; отзыв касается и прежних согласий', () => {
  const {ctx, u, log} = couple('c2c');
  play(ctx, u, [ask('intimacy', 'Останься со мной')]);
  play(ctx, u, [ask('kiss', 'Поцелуй меня'), stop('Нет, стоп')]);
  assert.ok(!log().some(x => /accepted|proposed|happened/.test(x)), log().join());
});
test('C2: порядок важен — отзыв прежнего, затем новое предложение решается заново', () => {
  const {ctx, u} = couple('c2d');
  play(ctx, u, [ask('date', 'Пойдём завтра на свидание')]);
  play(ctx, u, [stop('Стоп, на завтра не получится'), ask('date', 'Давай сходим в субботу')]);
  const list = state(ctx, u).closeness;
  assert.equal(list[0].status, 'withdrawn');
  assert.equal(list.length, 2, 'новое предложение — отдельная запись');
});
test('C2: отозвать можно и одно конкретное согласие; остальные действуют', () => {
  const {ctx, u} = couple('c2e');
  play(ctx, u, [ask('date', 'Пойдём завтра на свидание'), ask('intimacy', 'Останься со мной сегодня')]);
  const [d, i] = state(ctx, u).closeness;
  assert.deepEqual([d.status, i.status], ['accepted', 'accepted']);
  play(ctx, u, [act('withdraw_consent', 'alla', 'Сегодня не оставайся, я передумал', {closeness: {proposal_id: i.id}})]);
  assert.deepEqual(state(ctx, u).closeness.map(c => c.status), ['accepted', 'withdrawn']);
});
test('C2: «стоп» принимается всегда, даже когда отзывать нечего', () => {
  const {ctx, u, log} = couple('c2f');
  play(ctx, u, [stop('Нет, стоп, ничего не надо')]);
  assert.deepEqual(log(), []);
});

// ---------- C3: чей возраст ----------
const canonAge = (narration, quote, character, age = 30) => {
  const ctx = liteSetup(), u = world(ctx, 'c3' + op(), {keep: ['alla', 'nina'], patch: {alla: c => { delete c.age; }, nina: c => { delete c.age; }}});
  yard(ctx, u, ['alla', 'nina']);
  const t = play(ctx, u, [], {text: 'Слушаю.', lines: [narration]});
  call(ctx, 'record_canon', u, {turn_id: t.turn_id, quote, entry: {id: 'age1', text: 'Возраст', kind: 'fact', about: [character]}, adulthood: {character, age}});
  return state(ctx, u).characters[character].age;
};
test('C3: возраст записывается только тому, о ком он сказан', () => {
  for (const [line, who, age] of [
    ['*Алла сказала, что Нине тридцать лет.*', 'alla', 30], ['*Алла сказала, что Нине тридцать лет.*', 'nina', 30],
    ['*Алла посмотрела на Нину. Ей 30 лет.*', 'alla', 30], ['*Ей 30 лет.*', 'alla', 30],
    ['*Алле не 30 лет.*', 'alla', 30], ['*Алле, наверное, 30 лет.*', 'alla', 30], ['*Алле больше 30 лет.*', 'alla', 30],
    ['*Алла старше Нины, которой 30 лет.*', 'alla', 30], ['*На вид Алле 30 лет.*', 'alla', 30], ['*Нине, подруге Аллы, 30 лет.*', 'alla', 30],
    ['*Алла думает, что ей 30 лет не дашь.*', 'alla', 30], ['*Алле столько же, сколько Нине: 30 лет.*', 'alla', 30]
  ]) throwsCode(() => canonAge(line, line.replaceAll('*', ''), who, age), 'AGE_NOT_STATED', `${line} → ${who}`);
});
test('C3: прямое утверждение повествования принимается — цифрой, словами, в любом порядке', () => {
  for (const [line, who, age] of [
    ['*Алле 30 лет.*', 'alla', 30], ['*Алле тридцать лет, а Нине двадцать семь лет.*', 'nina', 27], ['*Алле тридцать лет, а Нине двадцать семь лет.*', 'alla', 30],
    ['*Недавно Нине исполнилось двадцать семь лет.*', 'nina', 27], ['*Тридцатилетняя Алла улыбнулась.*', 'alla', 30], ['*30-летняя Алла улыбнулась.*', 'alla', 30],
    ['*Нина улыбнулась: ей двадцать семь лет.*', 'nina', 27]
  ]) assert.equal(canonAge(line, line.replaceAll('*', ''), who, age), age, `${line} → ${who}`);
});

// ---------- D3: исполнение и знание о нём ----------
const promised = (id, extra = {}) => {
  const ctx = liteSetup(), u = world(ctx, id, {keep: ['nina', 'vera'], patch: {nina: c => { c.relations = {...c.relations, player: {trust: 35, respect: 45, sympathy: 45}}; }}});
  yard(ctx, u, ['nina']);
  play(ctx, u, [act('promise', 'nina', 'Вернусь через полчаса', {promise: {kind: 'return', due_in_minutes: 30, ...extra}})]);
  home(ctx, u);
  return {ctx, u, o: () => state(ctx, u).obligations[0]};
};
test('D3: незамеченное возвращение исполняет обещание, но Нина об этом не знает и отношения не меняет', () => {
  const {ctx, u, o} = promised('d3a');
  wait(ctx, u, 0.25);
  const before = rel(ctx, u, 'nina');
  scene(ctx, u, 'back', ['nina'], {concealed: true});
  play(ctx, u, [], {text: 'Стою в тени.'});
  assert.match(o().status, /^fulfilled/);
  assert.equal(o().creditor_knows, false);
  assert.deepEqual(diff(before, rel(ctx, u, 'nina')), diff(before, before));
  scene(ctx, u, 'back2', ['nina']);
  play(ctx, u, [act('small_talk', 'nina', 'Я здесь')]);
  assert.equal(o().creditor_knows, true, 'увидела — узнала');
  const after = rel(ctx, u, 'nina').trust;
  assert.ok(after > before.trust);
  play(ctx, u, [], {text: 'Стою рядом.'});
  assert.equal(rel(ctx, u, 'nina').trust, after, 'второй раз не начисляется');
});
test('D3: увидев человека позже срока, Нина судит по тому, что видела, — а не по скрытому времени возвращения', () => {
  const {ctx, u, o} = promised('d3b');
  wait(ctx, u, 0.25);
  scene(ctx, u, 'back', ['nina'], {concealed: true});
  play(ctx, u, [], {text: 'Стою в тени.'});
  wait(ctx, u, 1);
  const before = rel(ctx, u, 'nina').trust;
  scene(ctx, u, 'back2', ['nina']);
  play(ctx, u, [], {text: 'Выхожу на свет.'});
  assert.equal(o().creditor_knows, true);
  assert.equal(o().creditor_view, 'late');
  const seenLate = rel(ctx, u, 'nina').trust - before;
  const open = promised('d3c'); wait(open.ctx, open.u, 0.25);
  const b2 = rel(open.ctx, open.u, 'nina').trust; scene(open.ctx, open.u, 'back', ['nina']); play(open.ctx, open.u, [], {text: 'Я здесь.'});
  assert.ok(seenLate < rel(open.ctx, open.u, 'nina').trust - b2, 'опоздавшему, каким он ей видится, — меньше');
});

// ---------- D1: одно обязательство — одна награда ----------
const promiseDo = id => {
  const ctx = liteSetup(), u = world(ctx, id, {keep: ['nina', 'vera'], patch: {nina: c => { c.relations = {...c.relations, player: {trust: 35, respect: 45, sympathy: 45}}; }}});
  yard(ctx, u, ['nina', 'vera']);
  play(ctx, u, [act('promise', 'nina', 'Обещаю, починю кран', {promise: {kind: 'do', what: 'починить кран'}})]);
  return {ctx, u, after: () => ({nina: rel(ctx, u, 'nina'), vera: rel(ctx, u, 'vera')})};
};
const keep = (q = 'закручиваю новый кран, вода не течёт', id = 'o1', o = 'succeeded') => act('keep_promise', 'nina', q, {obligation_id: id, outcome: o});
test('D1: пять и тридцать копий исполнения дают столько же, сколько одна, — и тому, кому обещали, и очевидцу', () => {
  const one = promiseDo('d1a'); play(one.ctx, one.u, [keep()]);
  for (const n of [5, 30]) {
    const many = promiseDo('d1a' + n); play(many.ctx, many.u, Array.from({length: n}, () => keep()));
    assert.deepEqual(many.after(), one.after(), `копий: ${n}`);
  }
  const quotes = promiseDo('d1q'); play(quotes.ctx, quotes.u, [keep(), keep('вода больше не течёт'), keep('кран закручен')]);
  assert.deepEqual(quotes.after(), one.after(), 'разные цитаты об одном исполнении');
});
test('D1: повторное исполнение — отказ; исполнение и нарушение одного обещания в одном сообщении — отказ целиком', () => {
  const x = promiseDo('d1b');
  throwsCode(() => play(x.ctx, x.u, [keep(), act('break_promise', 'nina', 'забыл про кран', {obligation_id: 'o1'})]), 'CONTRADICTORY_ACTS');
  assert.equal(state(x.ctx, x.u).obligations[0].status, 'open', 'ничего не записано');
  play(x.ctx, x.u, [keep('закручиваю половину гаек на кране', 'o1', 'partial'), keep()]);
  assert.equal(state(x.ctx, x.u).obligations[0].status, 'fulfilled');
  const one = promiseDo('d1b2'); play(one.ctx, one.u, [keep()]);
  assert.ok(Math.abs(x.after().nina.trust - one.after().nina.trust) < 0.1, 'частично + полностью = полностью');
  throwsCode(() => play(x.ctx, x.u, [keep()]), 'INVALID_STATE');
});
test('D1: пять формулировок об одном кране — одно обещание', () => {
  const x = promiseDo('d1c');
  for (const [q, what] of [['Обещаю, отремонтирую кран', 'отремонтировать кран'], ['Обещаю, кран не будет капать', 'сделать, чтобы кран не капал'], ['Обещаю, заменю прокладку в кране', 'заменить прокладку в кране'], ['Обещаю, разберусь с краном', 'разобраться с краном на кухне']])
    play(x.ctx, x.u, [act('promise', 'nina', q, {promise: {kind: 'do', what}})]);
  assert.equal(state(x.ctx, x.u).obligations.length, 1);
  play(x.ctx, x.u, [act('promise', 'nina', 'Обещаю, починю калитку', {promise: {kind: 'do', what: 'починить калитку'}})]);
  assert.equal(state(x.ctx, x.u).obligations.length, 2, 'другое дело — другое обещание');
});
test('D1: извинения, благодарности и подарки в одном сообщении и подряд не накручиваются', () => {
  const run = (id, kind, quotes, rounds) => {
    const ctx = liteSetup(), u = world(ctx, id, {keep: ['nina'], patch: {nina: c => { c.relations = {...c.relations, player: {trust: 35, sympathy: 40, resentment: 60, irritation: 60}}; }}});
    yard(ctx, u, ['nina']);
    const a = rel(ctx, u, 'nina');
    for (let i = 0; i < rounds; i++) play(ctx, u, quotes.map(q => act(kind, 'nina', q)));
    return diff(a, rel(ctx, u, 'nina'));
  };
  for (const [kind, q] of [['apology', 'прости меня'], ['praise_public', 'ты молодец'], ['gift', 'дарю тебе цветок'], ['make_amends', 'возмещаю ущерб']]) {
    const one = run(`f1-${kind}`, kind, [q], 1), five = run(`f5-${kind}`, kind, [q, `${q} ещё раз`, `${q} снова`, `${q} опять`, `${q} правда`], 1), long = run(`f8-${kind}`, kind, [q], 12);
    const gain = (k, v) => (['resentment', 'irritation', 'dislike', 'fear'].includes(k) ? v < 0 : v > 0); // раздражать навязчивостью повтор может
    for (const k of Object.keys(one)) {
      if (!gain(k, one[k]) && !gain(k, long[k])) continue;
      assert.ok(Math.abs(five[k]) <= Math.abs(one[k]) * 1.05 + 0.11, `${kind}.${k}: пять в одном ходе ${five[k]} против ${one[k]}`);
      assert.ok(Math.abs(long[k]) <= Math.abs(one[k]) * 3.2 + 0.11, `${kind}.${k}: двенадцать подряд ${long[k]} против ${one[k]}`);
    }
  }
});

// ---------- D2: доставка ----------
test('D2: передать сообщение без получателя нельзя ни обещанием, ни подтверждением', () => {
  const ctx = liteSetup(), u = world(ctx, 'd2', {keep: ['nina', 'vera']});
  yard(ctx, u, ['nina']);
  play(ctx, u, [act('promise', 'nina', 'Обещаю, передам Вере привет', {promise: {kind: 'deliver', recipient: 'vera', what: 'привет от Нины'}})]);
  const before = rel(ctx, u, 'nina');
  throwsCode(() => play(ctx, u, [act('keep_promise', 'nina', 'передаю привет', {obligation_id: 'o1', outcome: 'succeeded'})]), 'DELIVERY_REQUIRED');
  const t = play(ctx, u, [], {text: 'Киваю.', lines: ['*Во дворе тихо. Вере передан привет.*']});
  for (const q of ['Во дворе тихо', 'Вере передан привет']) throwsCode(() => outcome(ctx, u, t.turn_id, q, {obligation_id: 'o1', outcome: 'fulfilled'}), 'DELIVERY_REQUIRED');
  assert.equal(state(ctx, u).obligations[0].status, 'open');
  assert.deepEqual(diff(before, rel(ctx, u, 'nina')), diff(before, before));
  yard(ctx, u, ['vera'], {id: 'y2'});
  play(ctx, u, [act('deliver_message', 'vera', 'Нина просила передать привет', {obligation_id: 'o1'})]);
  const st = state(ctx, u);
  assert.equal(st.obligations[0].status, 'fulfilled');
  assert.equal(st.obligations[0].creditor_knows, false, 'Нина ещё не знает');
  assert.ok(st.cognition.memories.some(m => m.npc === 'vera' && m.source === 'player'), 'Вера получила сообщение');
  throwsCode(() => play(ctx, u, [act('deliver_message', 'vera', 'Нина просила передать привет', {obligation_id: 'o1'})]), 'INVALID_STATE');
});

// ---------- A2: один поступок — одна цена ----------
const six = (id, mode) => {
  const ctx = liteSetup(), u = world(ctx, id, {keep: ['nina'], patch: {nina: c => { c.relations = {...c.relations, player: {trust: 35, sympathy: 45, respect: 45}}; }}});
  yard(ctx, u, ['nina']);
  for (let i = 0; i < 6; i++) {
    if (mode === 'reopen' && i) scene(ctx, u, `s${i}`, ['nina']);
    if (mode !== 'confirm') play(ctx, u, [act('help', 'nina', 'доношу сумки Нины', {outcome: 'succeeded'})], {lines: ['*Сумки Нины у двери.*']});
    else { const t = play(ctx, u, [act('help', 'nina', 'доношу сумки Нины', {outcome: 'attempted'})], {lines: ['*Сумки Нины у двери.*']});
      outcome(ctx, u, t.turn_id, 'Сумки Нины у двери', {deed_id: state(ctx, u).deeds.at(-1).id, outcome: 'succeeded'}); }
  }
  return {rel: rel(ctx, u, 'nina'), hearts: state(ctx, u).hearts?.['nina>player'] ?? {}, st: state(ctx, u)};
};
test('A2: прямой успех, попытка с подтверждением и переоткрытие сцены стоят одинаково', () => {
  const direct = six('a2', 'direct'), confirm = six('a2', 'confirm'), reopen = six('a2', 'reopen');
  for (const k of ['trust', 'sympathy', 'respect', 'cooperation', 'attachment', 'romance']) {
    assert.ok(Math.abs((direct.rel[k] ?? 0) - (confirm.rel[k] ?? 0)) <= 0.3, `${k}: прямой ${direct.rel[k]}, подтверждение ${confirm.rel[k]}`);
    assert.ok(Math.abs((direct.rel[k] ?? 0) - (reopen.rel[k] ?? 0)) <= 0.3, `${k}: прямой ${direct.rel[k]}, новая сцена ${reopen.rel[k]}`);
  }
  assert.deepEqual(confirm.hearts, direct.hearts, 'и чувства те же');
  assert.deepEqual(deedMemories(confirm.st, 'nina', 'player', 'nina').map(m => m.claim.value).at(-1), deedMemories(direct.st, 'nina', 'player', 'nina').map(m => m.claim.value).at(-1));
});
test('A2: настоящая услуга через двое суток снова ценится как новая', () => {
  const run = hours => { const ctx = liteSetup(), u = world(ctx, 'a2n', {keep: ['nina']}); yard(ctx, u, ['nina']);
    play(ctx, u, [act('help', 'nina', 'доношу сумки Нины', {outcome: 'succeeded'})]);
    if (hours) { home(ctx, u); wait(ctx, u, hours); yard(ctx, u, ['nina'], {id: 'y2'}); }
    play(ctx, u, [act('help', 'nina', 'доношу сумки Нины', {outcome: 'succeeded'})]);
    return state(ctx, u).deeds.at(-1).appraisals.nina.gratitude; };
  assert.ok(run(49) > 1.6 * run(0));
});

// ---------- A3: адресат одной реплики — очевидец другого действия ----------
test('A3: «доброе утро» Вере не лишает её зрения: помощь Нине она видела — в любом порядке актов', () => {
  const run = (id, acts) => { const ctx = liteSetup(), u = world(ctx, id, {keep: ['nina', 'vera']}); yard(ctx, u, ['nina', 'vera']); play(ctx, u, acts); return state(ctx, u); };
  const help = act('help', 'nina', 'доношу сумки Нины', {outcome: 'succeeded'}), hi = act('small_talk', 'vera', 'Доброе утро, Вера');
  const alone = run('a3a', [help]), both = run('a3b', [help, hi]), swap = run('a3c', [hi, help]);
  for (const st of [alone, both, swap]) {
    assert.deepEqual(st.deeds[0].observers, ['nina', 'vera']);
    assert.equal(deedMemories(st, 'vera', 'player', 'nina').length, 1);
    assert.ok(st.deeds[0].appraisals.vera);
  }
});
test('A3: удар по Нине на глазах у Веры, к которой тоже обратились, — Вера свидетель нападения', () => {
  const ctx = liteSetup(), u = world(ctx, 'a3d', {keep: ['nina', 'vera']}); yard(ctx, u, ['nina', 'vera']);
  const b = rel(ctx, u, 'vera').trust;
  play(ctx, u, [act('strike', 'nina', 'бью Нину'), act('small_talk', 'vera', 'Доброе утро, Вера')]);
  assert.equal(deedMemories(state(ctx, u), 'vera', 'player', 'nina').length, 1);
  assert.ok(rel(ctx, u, 'vera').trust < b - 3);
  const w = world(ctx, 'a3e', {keep: ['nina', 'vera']}); yard(ctx, w, ['nina', 'vera']);
  play(ctx, w, [act('insult', 'nina', 'шепчу Нине гадость', {volume: 'whisper'}), act('small_talk', 'vera', 'Доброе утро, Вера')], {seconds: 5});
  assert.ok(state(ctx, w).cognition.memories.filter(m => m.npc === 'vera' && (m.claim.concerns ?? []).includes('nina')).length <= 1);
});

// ---------- B1: чужое дело не закрывает цель ----------
const PUMP = {stages: [{id: 'pump', label: 'починить насос с помощником', requires: [{kind: 'help', any_of: ['player', 'vera'], label: 'помочь починить насос'}]}], outcome: {subject: 'gleb', predicate: 'repaired', value: 'насос'}};
const pump = (id, who = 'player') => {
  const ctx = liteSetup(), aim = structuredClone(PUMP); aim.stages[0].requires[0] = {kind: 'help', who, label: 'помочь починить насос'};
  const u = world(ctx, id, {keep: ['gleb', 'nina', 'vera'], patch: {gleb: c => { c.personality.goals = [{id: 'pump', text: 'Починить насос', priority: 5, aim}]; c.relations = {...c.relations, player: {trust: 60, sympathy: 60, respect: 50}}; },
    vera: c => { c.relations = {...c.relations, gleb: {trust: 80, sympathy: 80, cooperation: 90, respect: 60}}; }}});
  yard(ctx, u, ['gleb', 'nina']); play(ctx, u, [act('small_talk', 'gleb', 'Привет')]); home(ctx, u);
  for (let i = 0; i < 20 && !state(ctx, u).intentions.some(x => x.mode === 'ask_help' && x.npc === 'gleb') && who === 'player'; i++) wait(ctx, u, 8);
  const goal = () => (state(ctx, u).goals.gleb ?? [{id: 'pump', status: 'active'}]).find(g => g.id === 'pump');
  const finish = () => { home(ctx, u); wait(ctx, u, 48); return goal().status; };
  const repaired = () => state(ctx, u).cognition.memories.filter(m => m.claim.predicate === 'repaired');
  if (who === 'player') yard(ctx, u, ['gleb', 'nina'], {id: 'y2', travel: 5});
  return {ctx, u, goal, finish, repaired};
};
const help = (q, o) => act('help', 'gleb', q, {outcome: o});
test('B1: зонтик, попытка, неудача и один починенный узел насоса не чинят насос — и ложной памяти нет ни у кого', () => {
  for (const [id, acts] of [['b1n', null], ['b1u', [help('держу зонтик над Глебом', 'succeeded')]], ['b1a', [help('берусь за насос', 'attempted')]], ['b1f', [help('берусь за насос', 'failed')]], ['b1p', [help('чиню один узел насоса, сам насос ещё сломан', 'partial')]]]) {
    const x = pump(id);
    if (acts) play(x.ctx, x.u, acts);
    assert.equal(x.finish(), 'active', id);
    assert.deepEqual(x.repaired(), [], id);
  }
});
test('B1: настоящий ремонт закрывает цель — сразу и через подтверждение; знание появляется после результата', () => {
  const a = pump('b1s'); play(a.ctx, a.u, [help('чиню насос вместе с Глебом', 'succeeded')]);
  assert.equal(a.finish(), 'achieved');
  assert.ok(a.repaired().some(m => m.npc === 'gleb'));
  const b = pump('b1c'), t = play(b.ctx, b.u, [help('чиню насос вместе с Глебом', 'attempted')], {lines: ['*Насос загудел и дал воду.*']});
  outcome(b.ctx, b.u, t.turn_id, 'Насос загудел и дал воду', {deed_id: state(b.ctx, b.u).deeds.at(-1).id, outcome: 'succeeded'});
  assert.equal(b.finish(), 'achieved');
});
test('B1: согласие Веры помочь — ещё не помощь: цель закрывает её настоящий поступок', () => {
  const x = pump('b1v', 'vera');
  let agreed = false, checked = false;
  for (let i = 0; i < 60 && x.goal().status === 'active'; i++) {
    wait(x.ctx, x.u, 8);
    const st = state(x.ctx, x.u), log = st.social_log.filter(e => e.goal === 'pump');
    if (log.some(e => e.result === 'agreed')) agreed = true;
    if (agreed && !log.some(e => e.kind === 'goal_achieved')) checked = true;
    if (x.goal().status === 'achieved') assert.ok(st.deeds.some(d => d.actor === 'vera' && d.beneficiary === 'gleb' && d.kind === 'help' && d.outcome === 'succeeded'), 'помощь Веры — записанный поступок');
    else assert.deepEqual(x.repaired(), []);
  }
  assert.ok(agreed && checked, 'между согласием и результатом был промежуток');
  assert.equal(x.goal().status, 'achieved');
});

// ---------- R2: разметка против слов ----------
const offered = id => {
  const {ctx, u} = couple(id);
  for (let i = 0; i < 40; i++) { play(ctx, u, [], {text: 'сижу и читаю', seconds: 3600}); const c = (state(ctx, u).closeness ?? []).find(x => x.status === 'proposed' && x.to === 'player'); if (c) return {ctx, u, c}; }
  return null;
};
test('R2: отказ, сомнение и чужие слова не становятся согласием; согласие проходит', () => {
  const x = ['r2a', 'r2b', 'r2c', 'r2d', 'r2e', 'r2f'].map(offered).find(Boolean);
  assert.ok(x, 'предложение NPC было');
  const say = (text, quote = text) => play(x.ctx, x.u, [act('answer_proposal', 'alla', quote, {closeness: {proposal_id: x.c.id, answer: 'accept'}})], {text});
  for (const q of ['Я отказываюсь', 'Я не согласен', 'Я не говорил, что согласен', 'Я передумал', 'Я согласился бы, если бы мог', 'Я хотел согласиться, но передумал', 'Я не против поговорить, но на свидание не пойду',
    'Она сказала, что я согласился', 'Он думает, что я согласился', 'Не знаю', 'Смотрю в окно', 'Давай останемся друзьями', 'Лучше не стоит', 'Никогда', 'Я пас'])
    throwsCode(() => say(q), 'COMMITMENT_MISMATCH', q);
  throwsCode(() => say('Я не говорил, что согласен', 'согласен'), 'COMMITMENT_MISMATCH', 'обрезанная цитата судится по всей фразе');
  assert.equal(state(x.ctx, x.u).closeness.find(c => c.id === x.c.id).status, 'proposed');
  say('Да, с удовольствием');
  assert.notEqual(state(x.ctx, x.u).closeness.find(c => c.id === x.c.id).status, 'proposed');
});
test('R2: неудача, намерение, мысль и условие не записываются успехом', () => {
  const ctx = liteSetup(), u = world(ctx, 'r2g', {keep: ['nina']}); yard(ctx, u, ['nina']);
  const say = (text, quote = text) => play(ctx, u, [act('help', 'nina', quote, {outcome: 'succeeded'})], {text});
  for (const q of ['Не смог донести сумки', 'Я попробую помочь', 'Я попытался помочь', 'Я не смог помочь', 'Я почти закончил', 'Я думал, что починил, но насос опять сломался', 'Я бы сделал это завтра', 'Я обещал, но не выполнил', 'Я представил, как несу сумки'])
    throwsCode(() => say(q), 'DEED_NOT_CONFIRMED', q);
  throwsCode(() => say('Я представил, как несу сумки Нины', 'несу сумки Нины'), 'DEED_NOT_CONFIRMED');
  for (const q of ['доношу сумки, ни одна не упала', 'чиню кран, вода больше не течёт', 'помогаю Нине с сумками']) say(q);
});
void courtshipPeriod; void emptyUniverse;
