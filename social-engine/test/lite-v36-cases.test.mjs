// Независимый аудит: обязательные списки случаев, которых не было в первых регрессиях (C1, C2, C3, D1, D2, D3, A3, B1, §12).
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {SECRET, op, rev, throwsCode} from './helpers.mjs';
import {liteNarration, liteSetup, reattach} from './lite-helpers.mjs';
import {act, diff, home, play, rel, set, state, wait, world, yard} from './lite-v36-helpers.mjs';
import {town} from './lite-v36-town.mjs';
import {SocialEngine} from '../src/engine.js';
import {whereabouts} from '../src/lite/whereabouts.js';
import {statedDelay} from '../src/lite/obligations.js';

const call = (ctx, tool, u, input) => ctx.narrator(tool, {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), ...input});
const outcome = (ctx, u, turn_id, quote, o) => call(ctx, 'record_outcome', u, {turn_id, quote, ...o});
const scene = (ctx, u, id, present, extra = {}) => call(ctx, 'set_scene', u, {scene: {id, title: 'Двор', publicness: 'public', noise: 0.2, location: 'Двор', place_id: 'yard',
  present: [{id: 'player', distance: 'near', ...(extra.concealed ? {concealed: true} : {})}, ...present.map(p => (typeof p === 'string' ? {id: p, distance: 'near'} : p))]}, ...(extra.travel ? {travel_minutes: extra.travel} : {})});
const reopen = ctx => { ctx.engine.close(); ctx.engine = SocialEngine.open(ctx.path, {secret: SECRET}); reattach(ctx); };
const H = 3_600_000;

// ---------- C1: физическая возможность видеть ----------
test('C1: кто мог видеть — по месту, часам, сну, работе и сцене игрока', () => {
  const ctx = liteSetup(), u = town(ctx, 'c1cases', {places: list => list.map(P => P.id === 'bar' ? {...P, associated_npcs: [{id: 'gleb', role: 'works', when: ['16:00-23:00']}, {id: 'lera', role: 'frequents', when: ['18:00-21:00']},
    {id: 'alla', role: 'frequents', when: ['18:00-21:00']}, {id: 'timur', role: 'frequents', when: ['18:00-21:00']}, {id: 'stas', role: 'frequents', when: ['10:00-12:00']}, {id: 'nina', role: 'frequents', when: ['18:00-18:20']}, {id: 'kirill', role: 'frequents', when: ['20:50-22:00']}]}
    : P.id === 'flat_alla' ? {...P, associated_npcs: [...P.associated_npcs, {id: 'pavel', role: 'lives', rest: '18:00-23:00'}]} : P.id === 'flat_pavel' ? {...P, associated_npcs: []} : {...P, associated_npcs: (P.associated_npcs ?? []).filter(a => a.role === 'lives')})});
  const st = state(ctx, u), day = 3 * 24 * H, W = whereabouts(st, day, day + 24 * H), at = h => day + h * H;
  const see = (o, place, a, b, pair = ['lera', 'alla']) => W.couldSee(o, place, at(a), at(b), pair);
  assert.equal(see('timur', 'bar', 19, 20), 1, 'в том же месте в то же время');
  assert.equal(see('gleb', 'bar', 19, 20), 0.5, 'на работе внимание занято, но не отсутствует');
  assert.equal(see('vera', 'bar', 19, 20), 0, 'в другом здании');
  assert.equal(see('pavel', 'flat_alla', 19, 20, ['alla', 'vera']), 0, 'рядом, но спит');
  assert.equal(see('stas', 'bar', 19, 20), 0, 'в той же локации, но в другое время');
  assert.equal(see('nina', 'bar', 19, 20), 0, 'ушёл до начала');
  assert.equal(see('kirill', 'bar', 19, 20), 0, 'пришёл после окончания');
  assert.ok(see('nina', 'bar', 18, 20) > 0, 'застал начало');
  assert.equal(see('timur', null, 19, 20), 0, 'место неизвестно — очевидцев нет');
  st.life = {...st.life, spans: {...st.life?.spans, timur: [[at(18.9), at(20.1)]]}};
  assert.equal(whereabouts(st, day, day + 24 * H).couldSee('timur', 'bar', at(19), at(20), ['lera', 'alla']), 0, 'был в сцене игрока');
});
test('C1: слышал, но не видел; видел, но не слышал; узнал от другого — разные сведения', () => {
  const ctx = liteSetup(), u = world(ctx, 'c1h', {keep: ['nina', 'vera', 'gleb']});
  yard(ctx, u, ['nina', {id: 'vera', distance: 'far'}], {noise: 0.5});
  play(ctx, u, [act('small_talk', 'nina', 'шепчу ей: сейф открыт', {volume: 'whisper'}), act('help', 'nina', 'доношу сумки Нины до двери', {outcome: 'succeeded'})]);
  const mine = who => state(ctx, u).cognition.memories.filter(m => m.npc === who);
  assert.ok(mine('vera').some(m => m.claim.predicate === 'did' && m.kind === 'observation'), 'издалека видно дело рук');
  assert.ok(!mine('vera').some(m => JSON.stringify(m.claim).includes('сейф')), 'шёпот издалека не слышен');
  assert.equal(mine('gleb').length, 0, 'кого нет, тот не знает');
  home(ctx, u); for (let i = 0; i < 40 && !mine('gleb').some(m => m.claim.predicate === 'did'); i++) wait(ctx, u, 24);
  const told = mine('gleb').find(m => m.claim.predicate === 'did');
  assert.ok(told, 'слух дошёл'); assert.equal(told.kind, 'statement'); assert.notEqual(told.source, 'self');
  assert.ok(['nina', 'vera'].includes(told.source), 'и известно, от кого');
});

// ---------- C2: перезапуск, повтор запроса, сцена, обе стороны ----------
const LOVE = {trust: 80, sympathy: 80, respect: 60, cooperation: 70, romance: 85, love: 80, attachment: 75, attraction: 85};
const lover = {player: c => { c.age = 30; }, alla: c => { c.age = 33; Object.assign(c.personality.social, {attracted_to: [...c.personality.social.interested_in], desire: 0.9, needs_bond: 0.4, romance_openness: 0.8});
  c.personality.temperament.volatility = 0; c.personality.temperament.warmth = 0.6; c.relations = {...c.relations, player: LOVE}; }};
const ask = (step, q) => act('propose_closeness', 'alla', q, {closeness: {step}}), stop = q => act('withdraw_consent', 'alla', q);
const room = (ctx, u, id) => call(ctx, 'set_scene', u, {scene: {id, title: 'У себя', publicness: 'private', noise: 0.1, location: 'Комната', place_id: 'room', present: [{id: 'player', distance: 'near'}, {id: 'alla', distance: 'near'}]}});
const couple = id => { const ctx = liteSetup(), u = world(ctx, id, {keep: ['alla'], patch: lover}); room(ctx, u, 'al'); return {ctx, u, log: () => (state(ctx, u).closeness ?? []).map(c => `${c.step}:${c.status}`)}; };
test('C2: отзыв переживает перезапуск; повтор того же запроса ничего не меняет', () => {
  const x = couple('c2r');
  play(x.ctx, x.u, [ask('date', 'Пойдём завтра на свидание')]);
  const input = {operation_id: 'stop-once', universe_id: x.u, expected_revision: rev(x.ctx, x.u), turn_id: 'stop1', actor_id: 'player', duration_seconds: 5, player_text: 'Нет, я передумал', acts: [stop('Нет, я передумал')]};
  const first = x.ctx.narrator('submit_action', input), r = rev(x.ctx, x.u);
  assert.deepEqual(x.ctx.narrator('submit_action', input), {...first, replayed: true}, 'тот же ответ');
  assert.equal(rev(x.ctx, x.u), r);
  x.ctx.narrator('submit_narration', {operation_id: op(), universe_id: x.u, expected_revision: rev(x.ctx, x.u), turn_id: 'stop1', ...liteNarration(x.ctx, x.u, first), commit: true});
  assert.deepEqual(x.log(), ['date:withdrawn']);
  reopen(x.ctx);
  assert.deepEqual(x.log(), ['date:withdrawn']);
  assert.equal(x.ctx.owner('verify_integrity', {universe_id: x.u}).ok, true);
});
test('C2: согласие на свидание не разрешает следующих шагов, а физическое согласие не переходит в другую сцену', () => {
  const x = couple('c2s');
  play(x.ctx, x.u, [ask('date', 'Пойдём завтра на свидание')]);
  const st = state(x.ctx, x.u), t = play(x.ctx, x.u, [], {text: 'Молчу.', lines: ['*Вечер.*']});
  assert.ok(!st.closeness.some(c => c.step !== 'date'), 'других шагов не появилось');
  play(x.ctx, x.u, [ask('intimacy', 'Останься со мной')]);
  const c = state(x.ctx, x.u).closeness.find(q => q.step === 'intimacy');
  if (c.status === 'accepted') {
    room(x.ctx, x.u, 'other-scene');
    const n = play(x.ctx, x.u, [], {text: 'Молчу.', lines: ['*Ночь прошла вместе.*']});
    throwsCode(() => outcome(x.ctx, x.u, n.turn_id, 'Ночь прошла вместе', {closeness_id: c.id, outcome: 'happened'}), 'CONSENT_REQUIRED');
  } else assert.fail(`при таких чувствах Алла согласна, а не ${c.status}`);
  void t;
});
test('C2: NPC отзывает своё согласие сам, когда отношения испортились; состоявшимся это не становится', () => {
  const ctx = liteSetup(), feel = {trust: 70, sympathy: 75, romance: 70, attachment: 50}, grown = age => c => { c.age = age; Object.assign(c.personality.social, {attracted_to: [...c.personality.social.interested_in], desire: 0.5, needs_bond: 0.5}); };
  const u = world(ctx, 'c2n', {keep: ['alla', 'gleb'], patch: {alla: c => { grown(33)(c); c.relations = {...c.relations, gleb: {...feel, resentment: 60, irritation: 60}}; }, gleb: c => { grown(36)(c); c.relations = {...c.relations, alla: feel}; }}});
  const s = structuredClone(state(ctx, u)); s.closeness = [{id: 'x1', from: 'gleb', to: 'alla', step: 'date', status: 'accepted', at_ms: 0, scene_seq: 0, turn_id: null}];
  return import('../src/lite/time.js').then(({advanceLite}) => import('../src/reducer.js').then(({reduce}) => {
    advanceLite({state: s, hours: 24, seed: 'x', emit: (type, payload) => reduce(s, {type, payload}), wait: true});
    const c = s.closeness.find(q => q.id === 'x1');
    assert.equal(c.status, 'withdrawn'); assert.equal(c.by, 'alla');
  }));
});

// ---------- C3: другие признаки ----------
test('C3: план, внешность, факт и цель записываются тому, о ком сказано; слова персонажа — не факт мира', () => {
  const ctx = liteSetup(), u = world(ctx, 'c3o', {keep: ['nina', 'vera']}); yard(ctx, u, ['nina', 'vera']);
  const t = play(ctx, u, [], {text: 'Молчу.', lines: ['*Нина уезжает к сестре на три дня. На Нине синяя куртка. Нина работает врачом.*', '**Вера:**', '— Нина работает пекарем.']}).turn_id;
  const plan = (npc, quote) => call(ctx, 'record_plan', u, {npc, turn_id: t, quote, plan: {away: true, lasts_minutes: 4320}});
  throwsCode(() => plan('vera', 'Нина уезжает к сестре на три дня'), 'ABOUT_SOMEONE_ELSE'); plan('nina', 'Нина уезжает к сестре на три дня');
  const wear = who => call(ctx, 'record_appearance', u, {character_id: who, turn_id: t, quote: 'На Нине синяя куртка', change: {kind: 'add', feature: {id: 'coat', kind: 'clothes', label: 'синяя куртка', salience: 0.5}}});
  throwsCode(() => wear('vera'), 'ABOUT_SOMEONE_ELSE');
  const fact = (id, quote, subject) => call(ctx, 'record_canon', u, {turn_id: t, quote, entry: {id, text: 'профессия', kind: 'fact', about: [subject], proposition: {subject, predicate: 'job', value: 'врач'}}});
  throwsCode(() => fact('f1', 'Нина работает врачом', 'vera'), 'ABOUT_SOMEONE_ELSE');
  throwsCode(() => fact('f2', 'Нина работает пекарем', 'nina'), 'CLAIM_NOT_FACT');
  fact('f3', 'Нина работает врачом', 'nina');
});

// ---------- D1 ----------
const crane = (id, more = []) => { const ctx = liteSetup(), u = world(ctx, id, {keep: ['nina', 'vera']}); yard(ctx, u, ['nina', 'vera']);
  play(ctx, u, [act('promise', 'nina', 'Нина, обещаю, починю кран', {promise: {kind: 'do', what: 'починить кран'}}), ...more]); return {ctx, u}; };
const keep = (q, id, who = 'nina') => act('keep_promise', who, q, {obligation_id: id, outcome: 'succeeded'});
test('D1: одно действие, исполнившее два настоящих обещания, засчитано каждому один раз; обещания разным людям — разные', () => {
  const {ctx, u} = crane('d1two', [act('promise', 'vera', 'Вера, обещаю, починю кран', {promise: {kind: 'do', what: 'починить кран'}})]);
  assert.equal(state(ctx, u).obligations.length, 2);
  const b = [rel(ctx, u, 'nina'), rel(ctx, u, 'vera')], q = 'закручиваю новый кран, вода не течёт';
  play(ctx, u, [keep(q, 'o1'), keep(q, 'o2', 'vera'), keep(q, 'o1'), keep(q, 'o2', 'vera')]);
  assert.deepEqual(state(ctx, u).obligations.map(o => o.status), ['fulfilled', 'fulfilled']);
  const single = crane('d1two'); play(single.ctx, single.u, [keep(q, 'o1')]);
  assert.equal(rel(ctx, u, 'nina').trust - b[0].trust, rel(single.ctx, single.u, 'nina').trust - 35);
  assert.ok(rel(ctx, u, 'vera').trust > b[1].trust);
});
test('D1: чужое обещание другой человек не исполняет; после перезапуска исполненное остаётся исполненным', () => {
  const {ctx, u} = crane('d1who');
  throwsCode(() => play(ctx, u, [act('keep_promise', 'nina', 'чиню кран', {obligation_id: 'o1', outcome: 'succeeded'})], {actor: 'vera'}), 'INVALID_INPUT');
  play(ctx, u, [keep('закручиваю новый кран', 'o1')]); reopen(ctx);
  const b = rel(ctx, u, 'nina');
  assert.throws(() => play(ctx, u, [keep('закручиваю новый кран', 'o1')])); assert.deepEqual(rel(ctx, u, 'nina'), b);
});
test('D1: комплименты, признания, помощь, защита и спасение не накручиваются копиями в сообщении и переоткрытием сцены', () => {
  for (const [kind, q, extra] of [['compliment', 'ты замечательная'], ['confess_feelings', 'ты мне нравишься'], ['help', 'доношу сумки до двери', {outcome: 'succeeded'}], ['defend', 'закрываю её собой', {outcome: 'succeeded'}], ['rescue', 'вытаскиваю из-под балки', {outcome: 'succeeded'}], ['make_amends', 'возвращаю сломанное починенным']]) {
    const go = (id, n, scenes) => { const ctx = liteSetup(), u = world(ctx, id, {keep: ['nina']}); let b; for (let i = 0; i < scenes; i++) { yard(ctx, u, ['nina'], {id: `s${i}`}); b ??= rel(ctx, u, 'nina'); play(ctx, u, Array.from({length: n}, () => act(kind, 'nina', q, extra))); } return diff(b, rel(ctx, u, 'nina')); };
    const one = go(`d1-${kind}`, 1, 1), copies = go(`d1-${kind}`, 20, 1), scenes = go(`d1-${kind}`, 1, 6);
    for (const d of ['trust', 'sympathy', 'respect']) { assert.ok(copies[d] <= Math.max(one[d], 0) + 0.01, `${kind}.${d}: 20 копий ${copies[d]} против ${one[d]}`); assert.ok(scenes[d] <= Math.max(one[d], 0) * 2.6 + 0.5, `${kind}.${d}: шесть переоткрытий ${scenes[d]} против ${one[d]}`); }
  }
});

// ---------- D2: доставка ----------
const errand = (id, keepers = ['nina', 'vera', 'gleb']) => { const ctx = liteSetup(), u = world(ctx, id, {keep: keepers}); yard(ctx, u, ['nina']);
  play(ctx, u, [act('promise', 'nina', 'Обещаю, передам Вере, что ключ у Нины', {promise: {kind: 'deliver', recipient: 'vera', what: 'что ключ у Нины', message: {subject: 'nina', predicate: 'has', value: 'ключ'}}})]);
  return {ctx, u, o: () => state(ctx, u).obligations[0], heard: () => state(ctx, u).cognition.memories.filter(m => m.npc === 'vera' && m.claim.predicate === 'has')}; };
const deliver = (q = 'Вера, ключ у Нины', extra = {}) => act('deliver_message', 'vera', q, {obligation_id: 'o1', ...extra});
test('D2: доставлено лично — Вера знает, Нина ещё нет; повторная доставка — отказ', () => {
  const x = errand('d2ok');
  assert.throws(() => play(x.ctx, x.u, [deliver()]), 'Веры здесь нет');
  scene(x.ctx, x.u, 'v', ['vera']); const b = rel(x.ctx, x.u, 'nina'); play(x.ctx, x.u, [deliver()]);
  assert.equal(x.o().status, 'fulfilled'); assert.equal(x.o().creditor_knows, false); assert.equal(x.heard().length, 1);
  assert.deepEqual(rel(x.ctx, x.u, 'nina'), b, 'Нина не знает — её отношение прежнее');
  assert.throws(() => play(x.ctx, x.u, [deliver()])); assert.equal(x.heard().length, 1);
});
test('D2: искажённое поручение исполнено лишь отчасти, и Вера знает то, что ей сказали на самом деле', () => {
  const x = errand('d2bad'); scene(x.ctx, x.u, 'v', ['vera']);
  play(x.ctx, x.u, [deliver('Вера, ключ у Глеба', {promise: {kind: 'deliver', recipient: 'vera', message: {subject: 'gleb', predicate: 'has', value: 'ключ'}}})]);
  assert.equal(x.o().status, 'partial'); assert.deepEqual(x.heard().map(m => m.claim.subject), ['gleb']);
});
test('D2: слова «я передал» и уверенность Нины доставкой не становятся; без сознания получатель не слышит', () => {
  const x = errand('d2lie');
  play(x.ctx, x.u, [act('small_talk', 'nina', 'Я всё передал Вере')]); assert.equal(x.o().status, 'open'); assert.equal(x.heard().length, 0);
  x.ctx.owner('set_character_status', {operation_id: op(), universe_id: x.u, expected_revision: rev(x.ctx, x.u), character_id: 'vera', status: 'unconscious', reason: 'обморок'});
  scene(x.ctx, x.u, 'v', ['vera']); assert.throws(() => play(x.ctx, x.u, [deliver()])); assert.equal(x.heard().length, 0);
});

// ---------- D3: возвращение ----------
test('D3: срок понимается по словам: «через», «в течение», «за»', () => {
  assert.deepEqual(['вернусь через полчаса', 'вернусь в течение получаса', 'вернусь в течение часа', 'вернусь через полтора часа', 'вернусь скоро'].map(statedDelay), [30, 30, 60, 90, null]);
});
const back = (id, hours, extra = {}) => { const ctx = liteSetup(), u = world(ctx, id, {keep: ['nina']}); yard(ctx, u, ['nina']); play(ctx, u, [act('promise', 'nina', 'Вернусь через полчаса', {promise: {kind: 'return', due_in_minutes: 30}})]);
  const b = rel(ctx, u, 'nina'); home(ctx, u); wait(ctx, u, hours); scene(ctx, u, 'back', [{id: 'nina', distance: extra.distance ?? 'near'}], extra); play(ctx, u, [], {text: 'Стою молча.'}); return {ctx, u, b, o: state(ctx, u).obligations[0], a: rel(ctx, u, 'nina')}; };
test('D3: раньше срока, вовремя, поздно, в другой части двора — оценка по тому, что увидено', () => {
  const early = back('d3e', 0.2), ok = back('d3o', 0.5), late = back('d3l', 30), far = back('d3f', 0.5, {distance: 'far'});
  for (const [k, x] of Object.entries({early, ok, far})) { assert.equal(x.o.status, 'fulfilled', k); assert.equal(x.o.creditor_knows, true, k); assert.ok(x.a.trust > x.b.trust, k); }
  assert.equal(late.o.status, 'fulfilled_late'); assert.ok(late.a.trust < ok.a.trust);
});
test('D3: слова «я вернулся вовремя» без возвращения ничего не исполняют', () => {
  const ctx = liteSetup(), u = world(ctx, 'd3say', {keep: ['nina']}); yard(ctx, u, ['nina']); play(ctx, u, [act('promise', 'nina', 'Вернусь через полчаса', {promise: {kind: 'return', due_in_minutes: 30}})]);
  play(ctx, u, [act('small_talk', 'nina', 'Я уже вернулся')]); assert.equal(state(ctx, u).obligations[0].status, 'open');
});

// ---------- A3: порядок, шёпот, скрытое ----------
test('A3: удар по Нине при собеседнице Вере: в любом порядке актов Вера — очевидец ровно один раз', () => {
  const run = (id, order) => { const ctx = liteSetup(), u = world(ctx, id, {keep: ['nina', 'vera']}); yard(ctx, u, ['nina', 'vera']); play(ctx, u, order([act('strike', 'nina', 'бью Нину по лицу'), act('greet', 'vera', 'Доброе утро, Вера')]));
    return state(ctx, u).cognition.memories.filter(m => m.npc === 'vera' && m.claim.predicate === 'did').map(m => [m.kind, m.claim.value]); };
  const a = run('a3x', x => x), b = run('a3x', x => x.reverse()); assert.equal(a.length, 1); assert.deepEqual(a, b);
});

// ---------- B1 ----------
test('B1: никто не помогает — усердный справляется сам или бросает дело; ни ложной помощи, ни ложной памяти', () => {
  for (const [id, diligence] of [['b1own', 0.9], ['b1lazy', 0.1]]) {
    const ctx = liteSetup(), aim = {stages: [{id: 'p', label: 'починить насос', requires: [{kind: 'help', who: 'vera', label: 'помочь починить насос'}]}], outcome: {subject: 'gleb', predicate: 'repaired', value: 'насос'}};
    const u = world(ctx, id, {keep: ['gleb', 'vera'], patch: {gleb: c => { c.personality.cognition.diligence = diligence; c.personality.goals = [{id: 'pump', text: 'Починить насос', priority: 5, aim}]; }, vera: c => { c.personality.temperament.warmth = 0; c.relations = {...c.relations, gleb: {trust: 10, sympathy: 5, dislike: 80, resentment: 80}}; }}});
    home(ctx, u); wait(ctx, u, 24 * 40);
    const st = state(ctx, u), g = st.goals.gleb.find(x => x.id === 'pump');
    assert.ok(!(st.deeds ?? []).some(d => d.actor === 'vera'), 'Вера ничего не делала');
    if (id === 'b1own') { assert.equal(g.status, 'achieved'); assert.equal(g.progress.done['p:0'].by, 'gleb'); } else { assert.notEqual(g.status, 'achieved'); assert.ok(!st.cognition.memories.some(m => m.claim.predicate === 'repaired')); }
  }
});

// ---------- §12: изоляция ----------
test('изоляция: недоступный NPC факт не меняет ни его решений, ни чувств — парные миры', () => {
  const run = secret => { const ctx = liteSetup(), u = world(ctx, 'iso', {keep: ['nina', 'vera', 'gleb']}); home(ctx, u);
    ctx.owner('add_world_fact', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), fact_id: 'w1', proposition: {subject: 'player', predicate: 'did', value: secret, severity: 5}});
    play(ctx, u, [], {text: secret === 'ограбил кассу' ? 'Прячу деньги под половицу.' : 'Прячу письма под половицу.'}); wait(ctx, u, 24 * 14);
    const s = state(ctx, u); return {relations: s.relations, decisions: s.decisions, log: s.social_log, mem: s.cognition.memories, goals: s.goals}; };
  assert.deepEqual(run('ограбил кассу'), run('купил хлеб'));
});
test('происхождение: у каждого воспоминания есть источник, а пять пересказов одной лжи — одно основание', async () => {
  const ctx = liteSetup(), u = town(ctx, 'prov'); home(ctx, u); wait(ctx, u, 24 * 40);
  const s = state(ctx, u); assert.ok(s.cognition.memories.length > 10);
  for (const m of s.cognition.memories) { assert.ok(m.source, m.id); assert.equal(m.kind === 'statement', m.source !== 'self', `${m.id}: ${m.kind} от ${m.source}`); assert.ok(m.circumstances, m.id); }
  const {Mind} = await import('../src/cognition/mind.js'), claim = {subject: 'gleb', predicate: 'did', value: 'кража', severity: 3};
  const root = {id: 'r', npc: 'stas', kind: 'observation', claim, source: 'self', reliability: 0.9, circumstances: 'сказал'}, many = tellers => { const c = structuredClone(s); c.cognition.memories = [root, ...(tellers.includes('stas') ? [] : tellers.map((t, i) => ({...root, id: `r${i}`, npc: t})))]; const m = new Mind(c, {tick: c.clock.tick_seq});
    const heard = ['alla', 'lera', 'nina', 'timur', 'vera'].map((t, i) => { const own = tellers.includes('stas') ? m.remember(t, {kind: 'statement', claim, source: 'stas', relay: root, reliability: 0.7, circumstances: 'от Стаса'}) : c.cognition.memories.find(q => q.npc === tellers[i]);
      return m.remember('zoya', {kind: 'statement', claim, source: t, relay: own, reliability: 0.7, circumstances: `от ${t}`}); }); return m.strength(m.memoriesOf('zoya').filter(q => q.claim.value === 'кража').map(q => [q, 1])).total + 0 * heard.length; };
  const common = many(['stas']), independent = many(['alla', 'lera', 'nina', 'timur', 'vera']);
  assert.ok(common < independent * 0.6, `общий источник ${common} против независимых ${independent}`);
});
void set;

test('исход видит только тот, кто в сознании: видевшая попытку Вера без сознания о спасении не узнаёт', () => {
  const run = asleep => {
    const ctx = liteSetup(), u = world(ctx, 'blackout', {keep: ['nina', 'vera']}); yard(ctx, u, ['nina', 'vera']);
    play(ctx, u, [act('help', 'nina', 'пытаюсь донести сумки Нины до двери', {outcome: 'attempted'})]);
    if (asleep) ctx.owner('set_character_status', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), character_id: 'vera', status: 'unconscious', reason: 'обморок'});
    const t = play(ctx, u, [], {text: 'Молчу.', lines: ['*Сумки Нины стоят у двери.*']}), d = state(ctx, u).deeds[0].id;
    if (asleep === 'awake later') ctx.owner('set_character_status', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), character_id: 'vera', status: 'alive', reason: 'очнулась'});
    ctx.narrator('record_outcome', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: t.turn_id, quote: 'Сумки Нины стоят у двери', deed_id: d, outcome: 'succeeded'});
    return state(ctx, u).deeds[0].appraisals.vera.outcome;
  };
  assert.equal(run(false), 'succeeded'); assert.equal(run(true), 'attempted'); assert.equal(run('awake later'), 'attempted', 'очнулась после — и «видела» то, что было без неё');
});
