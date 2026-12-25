// v3.6, шестой круг: кто, кому, что и случилось ли — по фразе игрока, а не по разбору рассказчика (src/lite/happened.js, roles.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHttpServer} from '../src/mcp/server.js';
import {SocialEngine} from '../src/engine.js';
import {SECRET, op, rev, tempDb} from './helpers.mjs';
import {adopt, liteScenario, liteSetup} from './lite-helpers.mjs';
import {GENERATOR_YARD} from './lite-v35-escalation-helpers.mjs';
import {ROOM, act, all, play, set, state, world, yard} from './lite-v36-helpers.mjs';
import {happened} from '../src/lite/happened.js';
import {FORMS, PHRASES} from '../tools/deed-gen.mjs';
import {judge, measure} from '../tools/deed-check.mjs';

const fails = (code, f, what = '') => { let e = null; try { f(); } catch (x) { e = x; } assert.ok(e, `${what}: принято`); assert.ok([code].flat().includes(e.code), `${what}: ${e.code}: ${e.message}`); return e; };
const NOT = ['ACTION_NOT_STATED', 'ACTION_UNCLEAR'], bare = t => t.replace(/[.!?]$/, '');
const setup = (id, o = {}) => { const ctx = liteSetup(), u = world(ctx, id, {keep: ['nina', 'vera', 'timur'], ...o}); yard(ctx, u, ['nina', 'vera', 'timur']); return {ctx, u}; };
const input = (ctx, u, text, acts = [], o = {}) => ({operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: `y${op()}`.slice(0, 24), actor_id: 'player', duration_seconds: 5, player_text: text, acts, ...o});
const submit = (ctx, u, text, acts, o) => ctx.narrator('submit_action', input(ctx, u, text, acts, o)), snapshot = (ctx, u) => JSON.stringify(state(ctx, u));
const MOVE = quote => ({quote, travel_minutes: 3, duration_seconds: 5, scene: {id: 'room', title: 'Комната', publicness: 'private', noise: 0.1, location: 'Комната', place_id: 'room', present: [{id: 'player', distance: 'near'}]}});
/** Всё, где остаётся след события: отношения, история пары, память, обязательства. */
const trace = st => JSON.stringify([st.relations, st.history, st.cognition.memories, st.obligations ?? []]);
const gift = (q, to = 'vera') => act('gift', to, q), KEY = {promise: {kind: 'do', what: 'вернуть ключ'}};
/** Игрок и Вера — пара: иначе расставаться не с кем. */
const love = {romance: 80, love: 80, attraction: 80, attachment: 80, trust: 80, sympathy: 80};
const SEVEN = [
  ['gift', 'Это Коля подарил Вере машину.', 'Это я подарил Вере машину.'],
  ['gift', 'Я подарил не Вере, а Нине машину.', 'Я подарил не Нине, а Вере машину.'],
  ['gift', 'Я чуть было не подарил Вере машину.', 'Я не раздумывая подарил Вере машину.'],
  ['help', 'Тимур донёс Вере сумки до двери.', 'Максим донёс Вере сумки до двери.'],
  ['rescue', 'Я собирался вытащить Веру из воды.', 'Я успел вытащить Веру из воды.'],
  ['promise', 'Я не пообещал Вере вернуть ключ.', 'Вера, обещаю не рассказывать об этом.', {promise: {kind: 'do', what: 'не рассказывать об этом'}}],
  ['apology', 'Во сне я извинился перед Верой.', 'Я не выдержал и извинился перед Верой.'],
  ['insult', 'Нина оскорбила Веру.', 'Я оскорбил Веру.'],
  ['strike', 'Коля ударил Веру.', 'Я ударил Веру.']
];

test('36-Y01 чужое, не тому и несостоявшееся через submit_action: отказ или вопрос, мир не меняется ни в чём; парное настоящее — записано', () => {
  for (const [i, [kind, no, yes, extra = {}]] of SEVEN.entries()) {
    const {ctx, u} = setup(`y01${i}`), before = snapshot(ctx, u), words = bare(no).split(' ');
    // Полная цитата, только сказуемое с дополнением, последние два слова: сократив цитату, рассказчик ничего не меняет.
    for (const q of new Set([bare(no), words.slice(-3).join(' '), words.slice(-2).join(' ')])) { fails(NOT, () => submit(ctx, u, no, [act(kind, 'vera', q, kind === 'promise' ? KEY : {})]), `${no} [${q}]`); assert.equal(snapshot(ctx, u), before, no); }
    const r0 = trace(state(ctx, u)), {turn_id} = play(ctx, u, [act(kind, 'vera', bare(yes), extra)], {text: yes}), st = state(ctx, u);
    assert.equal(st.turns[turn_id].acts[0].kind, kind); assert.notEqual(trace(st), r0, `${yes}: след в мире`);
  }
});
test('36-Y02 сетка «14 событий × 40 строений фразы × цитаты»: ни одного ложного принятия и ни одного ложного отказа; вопросы — только там, где они предусмотрены', () => {
  const m = measure(), say = l => l.slice(0, 5).map(x => `${x.event} | ${x.text} [${x.quote}] ${x.why}`).join('\n');
  assert.ok(m.отрицательных > 1500 && m.положительных > 1500); assert.equal(m.ложно_принято.length, 0, say(m.ложно_принято)); assert.equal(m.ложно_отказано.length, 0, say(m.ложно_отказано));
  // Насилие, спасение и слова с последствиями ждут понятности каждого слова хода (см. WEIGHTY в context.js), «проснулся» — повод спросить всегда. У прочих поступков лишних вопросов нет.
  const calm = ['подарок', 'помощь', 'забота', 'защита', 'оскорбление', 'прикосновение'], extra = m.лишний_вопрос.filter(x => calm.includes(x.event) && x.form !== 'во сне'); assert.equal(extra.length, 0, say(extra));
  for (const e of new Set(m.лишний_вопрос.map(x => x.event))) assert.ok(m.лишний_вопрос.filter(x => x.event === e && x.form === 'обычное').length === 0, `${e}: простая фраза — без вопроса`);
  assert.ok(new Set(FORMS.map(f => f.part)).size >= 10, 'строения охватывают отрицание, намерение, условие, время, память, цитату, вопрос, отмену, исполнителя и адресата');
});
test('36-Y03 рабочий набор живых фраз: каждая разобрана верно с полной цитатой', () => {
  const bad = PHRASES.filter(x => { const d = judge(x.text, {kind: x.kind, target: x.target, quote: bare(x.text), ...(x.kind === 'promise' ? KEY : {})}).d; return x.real ? d === 'отказ' : d === 'принято'; });
  assert.deepEqual(bad.map(x => `${x.kind} ${x.target} ${x.text}`), []);
});
test('36-Y04 адресат не назван, а рядом трое — вопрос; ответ «да» записывает именно того, о ком спросили; назван раньше в сцене или рядом один — без вопроса', () => {
  const {ctx, u} = setup('y04'), before = snapshot(ctx, u), t = 'Дарю цветы.', q = 'Дарю цветы', e = fails('ACTION_UNCLEAR', () => submit(ctx, u, t, [gift(q)])), confirm = {id: e.details.confirm.id, reply: 'Да'};
  fails('CONFIRMATION_MISMATCH', () => submit(ctx, u, t, [gift(q, 'nina')], {confirm}), 'подтвердил Веру, записали Нину'); assert.equal(snapshot(ctx, u), before);
  assert.equal(submit(ctx, u, t, [gift(q)], {confirm}).turn_id.length > 0, true); assert.equal(state(ctx, u).turns[state(ctx, u).turn_order.at(-1)].acts[0].target, "vera");
  const b = setup('y04b'); play(b.ctx, b.u, [act('compliment', 'vera', 'Вера, отличная работа')]); submit(b.ctx, b.u, t, [gift(q)]);
  const c = liteSetup(), v = world(c, 'y04c', {keep: ['vera']}); yard(c, v, ['vera']); submit(c, v, t, [gift(q)]);
});
test('36-Y05 несколько действий в одной фразе: каждое сверяется со своим лицом и адресатом', () => {
  const {ctx, u} = setup('y05'), before = snapshot(ctx, u), t = 'Я подарил Вере цветы, а Тимур подарил Нине конфеты.', a = 'подарил Вере цветы', b = 'подарил Нине конфеты';
  fails(NOT, () => submit(ctx, u, t, [gift(a), gift(b, 'nina')]), 'чужой подарок рядом со своим'); fails(NOT, () => submit(ctx, u, t, [gift(a, 'nina')]), 'не той'); assert.equal(snapshot(ctx, u), before);
  const one = play(ctx, u, [gift(a)], {text: t}).turn_id; assert.deepEqual(state(ctx, u).turns[one].acts.map(x => [x.kind, x.target]), [['gift', 'vera']]);
  const w = setup('y05b'), two = 'Я подарил Вере цветы и помог Нине донести сумки.', acts = [gift(a), act('help', 'nina', 'помог Нине донести сумки')];
  const both = play(w.ctx, w.u, acts, {text: two}).turn_id; assert.equal(state(w.ctx, w.u).turns[both].acts.length, 2);
  const x = setup('y05c'); fails(NOT, () => submit(x.ctx, x.u, 'Я подарил Вере цветы, но не помог Нине донести сумки.', acts));
});
test('36-Y06 разрыв: «мы не расстаёмся» оставляет пару, «между нами всё кончено» — прекращает', () => {
  const ctx = liteSetup(), u = world(ctx, 'y06', {keep: ['vera'], patch: {player: c => { c.age = 30; }, vera: all(c => { c.age = 30; }, set('relations.player', love))}}); yard(ctx, u, ['vera']);
  const S0 = structuredClone(state(ctx, u)); S0.bonds = [{id: 'b1', kind: 'couple', a: 'player', b: 'vera', status: 'active', agreement: 'open'}];
  const people = {actor: S0.characters.player, characters: S0.characters, speech: [], present: ['player', 'vera']}, is = (t, q = bare(t)) => happened(t, {kind: 'break_up', target: 'vera', quote: q}, people).status;
  for (const t of ['Вера, мы не расстаёмся.', 'Вера, я от тебя не уйду.', 'Вера решила расстаться со мной.', 'Так и не сказал Вере, что между нами всё кончено.']) assert.notEqual(is(t), 'yes', t);
  for (const t of ['Вера, мы расстаёмся.', 'Вера, я от тебя ухожу.', 'Вера, между нами всё кончено.', 'Вера, нам лучше расстаться.']) assert.equal(is(t), 'yes', t);
});
test('36-Y07 уход: чужой, отменённый и не туда — место прежнее; свой — перешли', () => {
  for (const [i, t] of ['Это Коля ушёл в комнату.', 'Тимур встал и ушёл в комнату.', 'Я ушёл не в комнату, а к забору.', 'Чуть не ушёл в комнату.', 'Я не ушёл в комнату.'].entries()) {
    const {ctx, u} = setup(`y07${i}`), before = snapshot(ctx, u); fails(['MOVE_NOT_STATED', 'ACTION_UNCLEAR'], () => submit(ctx, u, t, [], {move: MOVE(bare(t))}), t); assert.equal(snapshot(ctx, u), before, t); }
  for (const [i, t] of ['Я ушёл в комнату.', 'Не Тимур, а я ушёл в комнату.', 'Я не удержался и ушёл в комнату.'].entries()) { const {ctx, u} = setup(`y07y${i}`); submit(ctx, u, t, [], {move: MOVE(bare(t))}); }
});
test('36-Y08 сведения о поступках: чужое не записывается герою, несделанное — никому', () => {
  const T = (t, subject, mode = 'visible') => { const {ctx, u} = setup(`y08${op().slice(0, 8)}`), before = snapshot(ctx, u), facts = [{mode, quote: bare(t), proposition: {subject, predicate: 'did', value: 'took_money', concerns: ['vera']}}]; try { submit(ctx, u, t, [], {facts}); return 'yes'; } catch (e) { assert.ok(NOT.includes(e.code), `${t}: ${e.code} ${e.message}`); assert.equal(snapshot(ctx, u), before); return 'no'; } };
  for (const [t, s, m] of [['Коля украл у Веры деньги.', 'player'], ['Я не украл у Веры деньги.', 'player'], ['Я украл у Веры деньги.', 'timur'], ['Тимур чуть не украл у Веры деньги.', 'timur'], ['Хотел порвать письмо.', 'player', 'covert']]) assert.equal(T(t, s, m), 'no', t);
  for (const [t, s, m] of [['Я украл у Веры деньги.', 'player'], ['Тимур украл у Веры деньги.', 'timur'], ['Рву письмо.', 'player', 'covert']]) assert.equal(T(t, s, m), 'yes', t);
});
test('36-Y09 драка уже идёт: несостоявшийся удар не засчитан, состоявшийся — засчитан', () => {
  const {ctx, u} = setup('y09'); play(ctx, u, [act('strike', 'nina', 'Я бью Нину')]); const before = snapshot(ctx, u);
  for (const t of ['Я не ударил Нину.', 'Я чуть не ударил Нину.', 'Нину ударил Коля.', 'Нину ударили.', 'Я ударил не Нину, а Веру.', 'Я хотел ударить Нину.', 'Я ударил бы Нину.']) { fails([...NOT, 'ACTION_TARGET_MISMATCH'], () => submit(ctx, u, t, [act('strike', 'nina', bare(t))]), t); assert.equal(snapshot(ctx, u), before, t); }
  play(ctx, u, [act('strike', 'nina', 'Я снова бью Нину')]);
});
test('36-Y10 правка разбора проходит ту же проверку: несостоявшийся подарок не внести задним числом', () => {
  const {ctx, u} = setup('y10'), t = 'Это Коля подарил Вере машину.', r = submit(ctx, u, t, [], {}), n = state(ctx, u).turn_order.length;
  const fix = {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: r.turn_id, reason: 'рассказчик передумал', acts: [gift(bare(t))]}; fails([...NOT, 'INVALID_INPUT'], () => ctx.narrator('revise_interpretation', fix)); assert.equal(state(ctx, u).turn_order.length, n); assert.equal(state(ctx, u).turns[r.turn_id]?.acts?.length ?? 0, 0);
});
test('36-Y11 по HTTP с перезапуском: отношения, память, обязательства, журнал и файл — без следа несостоявшегося и со следом настоящего', async () => {
  const path = tempDb(), u = 'happened-http'; let engine = SocialEngine.open(path, {secret: SECRET}), server; const st = () => engine.store.universe(u).state;
  const serve = async () => { server = createHttpServer(engine); await new Promise(r => server.listen(0, '127.0.0.1', r)); }, stop = () => new Promise(r => { server.close(r); server.closeAllConnections(); }), restart = async () => { await stop(); engine.close(); engine = SocialEngine.open(path, {secret: SECRET}); await serve(); };
  await serve();
  const tell = t => { const spans = {}, c = t.c, lines = [c.presentation.heading, c.presentation.stamp], say = t.t.narration_requirements.verbatim_speech ?? []; if (say.length) lines.push('**Ты:**', ...say.map(z => `— ${z}`)); for (const r of t.t.consequences.reactions) { spans[r.id] = r.role === 'background' ? `${r.label}.` : `${r.npc_name} ${r.label}.`; lines.push(`*${spans[r.id]}*`); } return {narration: lines.join('\n\n'), reaction_spans: spans}; };
  try {
    const A = engine.createPrincipal({id: 'author', role: 'author', universes: '*'}); adopt({author: (t, i) => engine.call(engine.authenticate(A), t, i)});
    const N = engine.createPrincipal({id: 'story', role: 'narrator', universes: []}), O = engine.createPrincipal({id: 'owner', role: 'owner', universes: '*'}), sc = liteScenario();
    const call = async (name, args, token = N) => { const r = (await (await fetch(`http://127.0.0.1:${server.address().port}/mcp`, {method: 'POST', headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + token}, body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name, arguments: args}})})).json()).result; return r.structuredContent ?? JSON.parse(r.content[0].text); };
    const n1 = (name, x) => call(name, {operation_id: op(), universe_id: u, expected_revision: engine.store.universe(u).revision, ...x}), go = (text, acts) => n1('submit_action', {turn_id: `h${op()}`.slice(0, 20), actor_id: 'player', duration_seconds: 5, player_text: text, acts});
    await call('import_universe', {operation_id: op(), universe: {...sc.universe, universe_id: u, title: 'Случилось ли', rules: 'lite-3.6'}, characters: sc.characters, places: [GENERATOR_YARD(), ROOM()]});
    await n1('set_scene', {scene: {id: 'y', title: 'Двор', publicness: 'public', noise: 0.2, location: 'Двор', place_id: 'yard', present: ['player', 'nina', 'vera'].map(x => ({id: x, distance: 'near'}))}});
    const mark = () => ({rel: JSON.stringify(st().relations), mem: JSON.stringify([st().cognition.memories, st().history]), due: JSON.stringify(st().obligations ?? []), log: engine.store.events(u).length, rev: engine.store.universe(u).revision});
    const no = [['Это Коля подарил Вере машину.', 'gift'], ['Я подарил не Вере, а Нине машину.', 'gift'], ['Я не пообещал Вере вернуть ключ.', 'promise'], ['Я так и не пообещал Вере вернуть ключ.', 'promise'], ['Коля помог Вере донести сумки.', 'help']], m0 = mark();
    const refuse = async () => { for (const [t, k] of no) for (const q of [bare(t), t.match(/подарил|пообещал|помог/)[0]]) { const r = await go(t, [act(k, 'vera', q, k === 'promise' ? KEY : {})]); assert.ok(NOT.includes(r.error?.code), `${t} [${q}]: ${JSON.stringify(r).slice(0, 200)}`); } assert.deepEqual(mark(), m0); };
    await refuse(); await restart(); await refuse();
    // Те же события, случившиеся на самом деле, — до сохранённого хода с текстом.
    const real = async (text, acts) => { const t = await go(text, acts); assert.ok(t.turn_id, JSON.stringify(t).slice(0, 300)); const c = await call('get_turn_context', {universe_id: u}), d = tell({t, c}), r = await n1('submit_narration', {turn_id: t.turn_id, ...d, commit: true}); assert.equal(r.committed, true, JSON.stringify(r).slice(0, 400)); return t.turn_id; };
    const ids = [await real('Это я подарил Вере машину.', [gift('Это я подарил Вере машину')]), await real('Вера, обещаю вернуть ключ.', [act('promise', 'vera', 'Вера, обещаю вернуть ключ', KEY)])], m1 = mark();
    assert.notEqual(m1.rel, m0.rel); assert.notEqual(m1.mem, m0.mem); assert.notEqual(m1.due, m0.due); assert.ok(m1.log > m0.log);
    await restart(); assert.deepEqual(mark(), m1); assert.deepEqual(ids.map(i => st().turns[i].acts[0].kind), ['gift', 'promise']); assert.equal((await call('verify_integrity', {universe_id: u}, O)).ok, true);
  } finally { await stop(); engine.close(); }
});
test('36-Y12 отказ — там, где фраза прямо говорит «нет», вопрос — там, где не сказано ни «да», ни «нет»; причина названа верно', () => {
  const {ctx, u} = setup('y12'), S0 = state(ctx, u), is = (kind, t, q = bare(t)) => happened(t, {kind, target: 'vera', quote: q}, {actor: S0.characters.player, characters: S0.characters, present: ['player', 'vera', 'nina', 'timur']});
  for (const [kind, t, why] of [['gift', 'Коля подарил Вере цветы.', /«коля»/], ['gift', 'Чуть не подарил Вере цветы.', /чуть/], ['gift', 'Хочу подарить Вере цветы.', /намерение/], ['gift', 'Подарил бы Вере цветы.', /«бы»/], ['gift', 'Если я дарю Вере цветы, она улыбается.', /условие/], ['gift', 'Вчера я подарил Вере цветы.', /прошлом/],
    ['gift', 'Завтра дарю Вере цветы.', /ещё не/], ['gift', 'Дарю Вере цветы?', /вопрос/], ['help', 'Стою и смотрю на Веру.', /другое действие/], ['gift', 'Продал Вере машину.', /«продал»/], ['gift', 'Подарил ему цветы.', /«ему»/], ['gift', 'Без подарка пришёл к Вере.', /не было/], ['insult', 'Сказал Вере, что Нина дура.', /Нина/], ['rescue', 'Вытащил из воды Нину, Веры там не было.', /Нина/]]) { const h = is(kind, t); assert.equal(h.status, 'no', t); assert.match(h.why, why, t); }
  for (const [kind, t, q] of [['gift', 'Присматриваю Вере подарок.'], ['gift', 'Купил цветы, выбросил в урну и подошёл к Вере.'], ['gift', 'Протянул Вере букет, но она отказалась его брать.'], ['promise', 'Читаю Вере строчку из романа: «Обещаю любить вечно».', 'Обещаю любить вечно'], ['promise', 'Хотел дать Вере слово, но прикусил язык.'], ['help', 'Весной я помог Вере с переездом.'], ['rescue', 'Веру вытащил на берег рыбовод.'], ['gift', 'Вере подарили цветы.'], ['gift', 'Вере цветы подарены.'], ['apology', 'Не прощу, Вера.'], ['gift', 'Нина улыбается. Дарю ей цветы.'], ['gift', 'Дарю Вере цветы. Нет, не дарю Вере цветы.', 'Дарю Вере цветы'], ['gift', 'Вспоминаю, как подарил Вере цветы. Подарил Вере цветы.', 'подарил Вере цветы']]) assert.equal(is(kind, t, q).status, 'ask', t);
  for (const [kind, t, q] of [['gift', 'Отдал Вере подарок.'], ['gift', 'Купил Вере цветы.'], ['gift', 'Протянул Вере букет, и она его взяла.'], ['promise', 'Говорю Вере: «Обещаю любить вечно».', 'Обещаю любить вечно'], ['promise', 'Прикусил губу и дал Вере слово: зайду.'], ['help', 'Сейчас я помог Вере с коробкой.'], ['rescue', 'Вытащил Веру на берег.'], ['insult', 'Сказал Вере, что она дура.'], ['rescue', 'Вытащил из воды Веру, Нины там не было.'], ['small_talk', 'Шепчу Нине на ухо гадость. Доброе утро, Вера.', 'Доброе утро, Вера'], ['gift', 'Не улыбаясь подарил Вере цветы.'], ['gift', 'Не говоря ни слова подарил Вере цветы.'], ['gift', 'Вера улыбается. Дарю ей цветы.'], ['apology', '— Вера, я хочу извиниться.'], ['promise', '— Я хочу тебе пообещать, Вера: приду.']]) assert.equal(is(kind, t, q).status, 'yes', t);
});
test('36-Y13 цитата не обходит проверку: принятое по куску принято и по всему предложению; иначе мир не меняется', () => {
  const a = (kind, quote, target = 'vera') => ({kind, target, quote, attributes: {}});
  for (const [kind, t, q, to] of [['defend', 'Промолчал, когда обижали Веру.', 'Промолчал'], ['defend', 'Обидят Нину — вступлюсь.', 'вступлюсь', 'nina'], ['apology', 'Вера ждёт моего «прости».', 'прости'], ['help', 'Кинулся помогать Нине, но она прогнала меня.', 'помогать', 'nina']]) {
    assert.notEqual(judge(t, a(kind, q, to), 'timur').d, 'принято', t); const {ctx, u} = setup(`y13${op().slice(0, 8)}`), before = snapshot(ctx, u); fails(NOT, () => submit(ctx, u, t, [act(kind, to ?? 'vera', q)]), t); assert.equal(snapshot(ctx, u), before, t); }
  // Каждое слово и каждая пара слов несостоявшейся фразы как цитата: вердикт не мягче, чем у предложения целиком.
  for (const p of PHRASES) { const w = p.text.match(/[А-Яа-яёЁ]+/g); if (judge(p.text, a(p.kind, bare(p.text), p.target)).d === 'принято') continue;
    for (const q of w.flatMap((x, i) => [x, `${x} ${w[i + 1]}`]).filter(q => p.text.includes(q))) assert.notEqual(judge(p.text, a(p.kind, q, p.target)).d, 'принято', `${p.text} [${q}]`); }
  for (const [kind, t, q, to] of [['defend', 'Вступился за Веру.', 'Вступился'], ['apology', '— Вера, прости.', 'прости'], ['help', 'Кинулся помогать Нине и вымыл окна.', 'помогать', 'nina']]) assert.equal(judge(t, a(kind, q, to)).d, 'принято', t);
  const {ctx, u} = setup('y13p'), C = state(ctx, u).characters; // приглашение не обязано содержать слово «свидание»
  assert.equal(happened('Вера, пойдём завтра на свидание. Останься со мной сегодня.', {kind: 'propose_closeness', target: 'vera', quote: 'Останься со мной сегодня'}, {actor: C.player, characters: C, present: ['player', 'vera'], talk: 'vera'}).status, 'yes');
  assert.equal(judge('Люблю тебя, Вера. Ладно, это была шутка.', a('confess_feelings', 'это была шутка')).d, 'вопрос');
  assert.equal(happened('Обещаю, починю кран. Вера, обещаю, починю кран', {kind: 'promise', target: 'vera', quote: 'Обещаю, починю кран'}, {actor: C.player, characters: C, present: ['player', 'vera', 'nina'], talk: null}).status, 'yes'); // те же слова дважды, адресат назван один раз
  // То же слово дважды: засчитывается то предложение, которое об этом адресате.
  for (const [k, t] of [['gift', 'Дарю Нине розу. Дарю Вере тюльпан.'], ['promise', 'Тимур: «Обещаю». Обещаю Вере вернуть ключ.']]) assert.equal(judge(t, a(k, t.slice(t.lastIndexOf('. ') + 2).split(' ')[0])).d, 'принято', t);
  // Процитирована соседняя фраза без единого слова о деле.
  for (const [k, t] of [['insult', 'Оскорбляю Веру. Я сажусь за стол.'], ['mock', 'Высмеиваю Веру. Я сажусь за стол.']]) { assert.equal(judge(t, a(k, 'Я сажусь за стол')).d, 'вопрос', t); assert.equal(judge(t, a(k, bare(t))).d, 'принято', t); }
  assert.equal(judge('Я подарил Вере цветы, верней, Тимур подарил Нине конфеты.', a('gift', 'Я подарил Вере цветы, верней, Тимур подарил Нине конфеты')).d, 'вопрос');
  // Кто сделал, не сказано; извинение — не Нине и не этими словами: вопрос, а не «да» и не «нет».
  assert.equal(judge('Вера предана.', a('betray', 'Вера предана')).d, 'вопрос'); assert.equal(judge('Глеб обиделся. Извиняюсь перед ним.', a('apology', 'обиделся', 'nina')).d, 'вопрос');
  // Чужое дело рядом: со своим адресатом — не мешает, с нашим или как поправка — вопрос.
  for (const [t, yes] of [['Я подарил Вере цветы, а Тимур подарил Нине конфеты.', true], ['Я подарил Вере цветы, точнее, Тимур подарил Нине конфеты.', false]]) for (const q of ['подарил Вере цветы', bare(t)]) assert.equal(judge(t, a('gift', q)).d === 'принято', yes, `${t} [${q}]`);
});
