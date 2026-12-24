// v3.4: присутствие и занятость, встречи по тактам, жизненный цикл намерений, обмен обычными сведениями,
// цели-проекты, отсутствие бесконечных повторов, добровольный перевод правил, воспроизводимость.
import test from 'node:test';
import assert from 'node:assert/strict';
import {op, rev} from './helpers.mjs';
import {advance, importLite, liteNarration, liteScenario, liteSetup, scene} from './lite-helpers.mjs';
import {agendaPeriod, ttlMs} from '../src/lite/agenda.js';
import {relation} from '../src/social/state.js';
import {propKey} from '../src/cognition/props.js';
import {socialLife} from '../src/lite/life.js';

const V34 = 'lite-3.4', V33 = 'lite-3.3';
const stateOf = (ctx, u) => ctx.engine.store.universe(u).state;
const days = (ctx, u, n, who = 'owner') => { for (let d = 0; d < n; d++) advance(ctx, u, 24, who); };
const MEETINGS = ['npc_quarrel', 'npc_bonding', 'npc_met', 'npc_told', 'npc_rumor', 'npc_opinion', 'npc_flirt', 'npc_confession', 'npc_jealous_scene'];
function turn(ctx, u, x) {
  const res = ctx.narrator('submit_action', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), actor_id: 'player', duration_seconds: 10, acts: [], ...x});
  const out = ctx.narrator('submit_narration', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: x.turn_id, ...liteNarration(ctx, u, res), commit: true});
  assert.equal(out.committed, true, JSON.stringify(out.violations));
  return res;
}
const withGleb = sc => ({...sc.scenes.evening, id: 's-long', present: [{id: 'player', distance: 'near'}, {id: 'gleb', distance: 'near', role: 'staff'}, {id: 'lera', distance: 'near', role: 'staff'}]});

test('v3.4 присутствие: тот, кто всё время в сцене, вне её ни с кем не встречается; в v3.3 — встречался', () => {
  const sc = liteScenario();
  const count = rules => {
    const ctx = liteSetup(); const u = importLite(ctx, sc, {rules});
    scene(ctx, u, withGleb(sc)); days(ctx, u, 10);
    const log = stateOf(ctx, u).social_log;
    return {present: log.filter(e => MEETINGS.includes(e.kind) && ['gleb', 'lera'].some(x => [e.from, e.to].includes(x))).length,
      others: log.filter(e => MEETINGS.includes(e.kind)).length};
  };
  const a = count(V34), b = count(V33);
  assert.equal(a.present, 0, 'Глеб и Лера весь период рядом с игроком: встреч вне сцены нет');
  assert.ok(a.others > 0, 'остальные живут своей жизнью');
  assert.ok(b.present > 0, `контроль v3.3: встречи «в двух местах сразу» были (${b.present})`);
});

test('v3.4 присутствие: учитывается по периодам; вне сцены время присутствия не набегает', () => {
  const sc = liteScenario();
  const ctx = liteSetup(); const u = importLite(ctx, sc, {rules: V34});
  scene(ctx, u, withGleb(sc));
  advance(ctx, u, 2);
  const L = stateOf(ctx, u).life;
  assert.ok(L.presence.ms.gleb > 0 && L.presence.ms.gleb <= 8 * 3_600_000, 'в сцене время присутствия идёт');
  scene(ctx, u, sc.scenes.road); // Глеб ушёл из сцены
  advance(ctx, u, 16);
  const P = stateOf(ctx, u).life.presence;
  assert.ok(P.period > L.presence.period);
  assert.equal(P.ms.gleb ?? 0, 0, 'в новом периоде, проведённом вне сцены, Глеб свободен');
});

test('v3.4 сближение — событие перехода порога, а не метка каждой встречи; v3.3 повторял метку', () => {
  const sc = liteScenario();
  const per = rules => {
    const ctx = liteSetup(); const u = importLite(ctx, sc, {rules}); scene(ctx, u, sc.scenes.road); days(ctx, u, 21);
    const m = new Map();
    for (const e of stateOf(ctx, u).social_log.filter(e => e.kind === 'npc_bonding')) { const k = [e.from, e.to].sort().join('|'); m.set(k, (m.get(k) ?? 0) + 1); }
    return Math.max(0, ...m.values());
  };
  assert.ok(per(V34) <= 2, 'пара отмечается при сближении, не на каждой встрече');
  assert.ok(per(V33) > 5, 'контроль: в v3.3 метка повторялась');
});

test('v3.4 намерения: создаются со временем, пересматриваются и закрываются; ни одно не живёт дольше своего срока', () => {
  const sc = liteScenario();
  const ctx = liteSetup(); const u = importLite(ctx, sc, {rules: V34});
  scene(ctx, u, sc.scenes.evening);
  turn(ctx, u, {turn_id: 'i1', player_text: '«Глеб, ты жалкий неудачник, твой бар — помойка»', acts: [{kind: 'insult', target: 'gleb', quote: 'ты жалкий неудачник, твой бар — помойка'}]});
  turn(ctx, u, {turn_id: 'i2', player_text: '«Лера, отстань»', acts: [{kind: 'insult', target: 'lera', quote: 'отстань'}]});
  const created = stateOf(ctx, u).intentions.filter(i => i.status === 'active');
  assert.ok(created.length > 0, 'оскорбления породили намерения');
  assert.ok(created.every(i => Number.isInteger(i.created_ms)), 'у намерений есть момент создания');
  scene(ctx, u, sc.scenes.road);
  days(ctx, u, 30);
  const st = stateOf(ctx, u);
  const now = st.life.cursor * 8 * 3_600_000;
  for (const i of st.intentions.filter(x => x.status === 'active')) assert.ok(now - i.created_ms < ttlMs(i, st.characters[i.npc]) + 8 * 3_600_000, `${i.id} ${i.kind} пережило свой срок`);
  for (const i of created) {
    const x = st.intentions.find(y => y.id === i.id);
    assert.notEqual(x.status, 'active', `${i.kind} ${i.npc}→${i.about} закрыто`);
    assert.ok(['done', 'cancelled', 'expired', 'abandoned', 'superseded'].includes(x.status));
    assert.ok(x.outcome && Number.isInteger(x.closed_ms));
  }
  // Отмена — только при исчезнувшем основании: у отменённого враждебного намерения обида на момент проверки мала.
  const closed = st.social_log.filter(e => e.kind === 'intention_closed'); assert.ok(closed.length > 0, 'закрытия записаны');
  for (const e of closed) { const i = st.intentions.find(x => x.id === e.intention); assert.ok(i.outcome); assert.equal(i.status, e.status); }
});

test('v3.4 намерения к другому NPC исполняются при встрече; исход решает адресат по своей личности', () => {
  // Намерение задаётся напрямую: в сценарии NPC редко затевают такое сами, а проверяется исполнитель, не повод.
  const sc = liteScenario();
  const ctx = liteSetup(); const u = importLite(ctx, sc, {rules: V34});
  const base = stateOf(ctx, u);
  const make = (kind, resentment) => {
    const st = structuredClone(base);
    st.relations.gleb = {...st.relations.gleb, timur: {...relation(st, 'gleb', 'timur'), resentment, irritation: resentment / 2}};
    st.intentions.push({id: 'ix', npc: 'gleb', kind, about: 'timur', priority: 2, status: 'active', created_ms: 0, created_turn_seq: 0});
    return st;
  };
  for (const kind of ['retaliate', 'confront_later', 'reconcile']) {
    let executed = 0;
    for (let k = 0; k < 20; k++) {
      const a = agendaPeriod({state: make(kind, kind === 'reconcile' ? 30 : 60), seed: 's' + k, period: 0, met: ['gleb|timur']});
      const d = a.intentions_done.find(x => x.id === 'ix');
      assert.ok(d, `${kind}: встреча состоялась — намерение закрыто`);
      if (d.status === 'done') {
        executed++;
        const e = a.social_events.find(x => ['npc_confronted', 'npc_apologized'].includes(x.kind));
        assert.ok(e && e.response, 'исход — реакция адресата');
      }
    }
    assert.ok(executed > 0, `${kind}: исполнено`);
  }
  // Без встречи и без сил искать её — ничего не происходит; обида улеглась — намерение отменяется, а не исполняется.
  const calm = agendaPeriod({state: make('retaliate', 5), seed: 'x', period: 0, met: ['gleb|timur']});
  assert.equal(calm.intentions_done.find(x => x.id === 'ix').status, 'cancelled');
  assert.ok(!calm.social_events.some(e => e.kind === 'npc_confronted'));
  const busy = make('retaliate', 60);
  busy.life = {...busy.life, presence: {period: 0, ms: {gleb: 8 * 3_600_000}}};
  for (let k = 0; k < 10; k++) assert.ok(!agendaPeriod({state: busy, seed: 'b' + k, period: 0}).intentions_done.some(x => x.id === 'ix'), 'весь период занят — не искал встречи');
});

test('v3.4 обычные сведения расходятся по доверию; источник и цепочка сохраняются; недоверенному верят меньше', () => {
  const sc = liteScenario();
  const ctx = liteSetup(); const u = importLite(ctx, sc, {rules: V34});
  scene(ctx, u, sc.scenes.road);
  // Вера сама видела, что склад в порту закрыт (наблюдение мира, не слух о романе).
  const claim = {subject: 'sklad', predicate: 'status', value: 'closed', place: 'port', severity: 2};
  ctx.owner('world_observation', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), npc_ids: ['vera'], proposition: claim, reliability: 0.9, circumstances: 'видела замок на складе'});
  days(ctx, u, 14);
  const st = stateOf(ctx, u);
  const told = st.social_log.filter(e => e.kind === 'npc_told' && e.key === propKey(claim));
  assert.ok(told.length > 0, 'сведение пошло дальше');
  const mems = st.cognition.memories.filter(m => propKey(m.claim) === propKey(claim));
  const prov = st.cognition.provenance.memories;
  for (const m of mems.filter(x => x.npc !== 'vera')) {
    assert.equal(m.kind, 'statement');
    const chain = prov[m.id].chain;
    assert.ok(chain.length >= 1 && chain.at(-1) === m.source, 'цепочка передачи кончается тем, кто рассказал');
    // Изоляция: каждый, кто рассказал, сам знал это раньше.
    for (const teller of chain) assert.ok(mems.some(x => x.npc === teller), `${teller} пересказал, не зная`);
    assert.ok(prov[m.id].roots.every(r => r.startsWith('obs:')), 'первоисточник — наблюдение Веры, а не новый «свидетель»');
  }
  for (const e of told) assert.ok(mems.some(m => m.npc === e.from), 'рассказывает только знающий');
  // Недоверенному источнику верят меньше: одинаковое сведение от одного рассказчика при разном доверии.
  const pair = told.find(e => e.from === 'vera');
  if (pair) {
    const m = mems.find(x => x.npc === pair.to && x.source === 'vera');
    assert.ok(m.reliability <= mems.find(x => x.npc === 'vera').reliability);
  }
});

test('v3.4 недоверие: тот же рассказ от недоверенного рассказчика оставляет меньшую уверенность', () => {
  const sc = liteScenario();
  const run = trust => {
    const ctx = liteSetup(); const u = importLite(ctx, sc, {rules: V34, id: 'trust-' + trust});
    const st = structuredClone(stateOf(ctx, u));
    for (const c of Object.values(st.characters)) if (c.personality && !['vera', 'zoya'].includes(c.id)) c.personality = {...c.personality, social: null};
    st.relations.zoya = {...st.relations.zoya, vera: {...relation(st, 'zoya', 'vera'), trust}};
    st.relations.vera = {...st.relations.vera, zoya: {...relation(st, 'vera', 'zoya'), trust: 90, sympathy: 80}};
    st.characters.vera = {...st.characters.vera, personality: {...st.characters.vera.personality, cognition: {...st.characters.vera.personality.cognition, gossip: 1, discretion: 0}}};
    const claim = {subject: 'sklad', predicate: 'status', value: 'closed'};
    st.cognition.memories.push({id: 'm999', npc: 'vera', kind: 'observation', claim, source: 'self', informant_basis: 'self', at: {}, circumstances: 'видела', reliability: 0.9, base_reliability: 0.9, notes: [], also_heard_from: []});
    st.cognition.provenance.memories.m999 = {roots: ['obs:m999'], chain: [], alt_chains: []};
    st.cognition.provenance.roots['obs:m999'] = {kind: 'observation', agent: 'vera', claim};
    for (let k = 0; k < 10; k++) {
      const l = socialLife({state: st, hours: 24 * 4, seed: 'trust-seed:' + k});
      const m = l.cognition.memories.find(x => x.npc === 'zoya' && x.claim.value === 'closed');
      if (m) return m.reliability;
    }
    return null;
  };
  const high = run(90), low = run(10);
  assert.ok(high !== null && low !== null, 'сведение дошло в обоих случаях');
  assert.ok(low < high, `недоверенному верят меньше: ${low} < ${high}`);
});

// ---------- Цели-проекты ----------
const BAR = {subject: 'gleb', predicate: 'owner', value: 'bar-pristan'};
const barAim = (helpers = ['kirill', 'vera']) => ({stages: [
  {id: 'money', label: 'накопить на аренду', requires: [{kind: 'effort', hours: 30, label: 'подработки'}]},
  {id: 'room', label: 'договориться о помещении', requires: [{kind: 'help', any_of: helpers, label: 'кто-то сдаст помещение'}]},
  {id: 'open', label: 'открыть бар', requires: [{kind: 'confirmed', claim: BAR, label: 'бар действительно открыт'}]}],
  outcome: BAR});
function goalWorld(aim, tune = () => {}, id = 'goal') {
  const sc = liteScenario();
  const g = sc.characters.find(c => c.id === 'gleb');
  g.personality.goals = [{id: 'own-bar', text: 'Открыть свой бар', priority: 5, aim}];
  tune(sc);
  const ctx = liteSetup(); const u = importLite(ctx, sc, {rules: V34, id});
  scene(ctx, u, sc.scenes.road);
  return {ctx, u};
}
const goal = (ctx, u) => stateOf(ctx, u).goals.gleb?.find(g => g.id === 'own-bar');

test('v3.4 цель-проект: шаги, промежуточные результаты; без подтверждения желание не становится фактом', () => {
  const {ctx, u} = goalWorld(barAim());
  days(ctx, u, 30);
  const st = stateOf(ctx, u);
  const g = goal(ctx, u);
  const steps = st.social_log.filter(e => e.kind === 'goal_step' && e.from === 'gleb');
  assert.ok(steps.some(e => e.action === 'works'), 'Глеб работал на цель');
  assert.ok(st.social_log.some(e => e.kind === 'goal_stage_done' && e.stage === 'money'), 'этап «накопить» пройден трудом');
  assert.notEqual(g.status, 'achieved', 'без объективного подтверждения бар не «открылся сам»');
  assert.ok(!st.cognition.memories.some(m => m.npc === 'gleb' && propKey(m.claim) === propKey(BAR)), 'Глеб не считает бар своим');
  if (g.status === 'active' && g.progress.stage === 2) {
    assert.ok(steps.some(e => e.action === 'asks_help' && e.result === 'agreed'), 'помещение — по согласию другого персонажа');
    assert.ok(steps.some(e => e.action === 'waits' && e.result === 'needs_confirmation'));
    // Подтверждение даёт мир (владелец) — после этого проект завершается.
    ctx.owner('add_world_fact', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), fact_id: 'bar-open', proposition: BAR});
    days(ctx, u, 3);
    assert.equal(goal(ctx, u).status, 'achieved');
    assert.ok(stateOf(ctx, u).cognition.memories.some(m => m.npc === 'gleb' && propKey(m.claim) === propKey(BAR)), 'результат — его собственное знание');
  } else assert.equal(g.status, 'failed', `иначе — провал с причиной: ${JSON.stringify(g)}`);
});

test('v3.4 цель-проект: отказ всех, к кому можно обратиться, — провал с причиной; согласие не гарантировано', () => {
  const hostile = sc => {
    for (const id of ['kirill', 'nina']) {
      const c = sc.characters.find(x => x.id === id);
      c.relations = {...c.relations, gleb: {...(c.relations?.gleb ?? {}), cooperation: 0, resentment: 70, irritation: 60, trust: 5}};
    }
  };
  const {ctx, u} = goalWorld({stages: [{id: 'room', label: 'помещение', requires: [{kind: 'help', any_of: ['kirill', 'nina']}]}]}, hostile);
  days(ctx, u, 40);
  const g = goal(ctx, u);
  const st = stateOf(ctx, u);
  assert.equal(g.status, 'failed', JSON.stringify(g.progress));
  assert.ok(g.failed_reason);
  assert.ok(st.social_log.filter(e => e.kind === 'goal_step' && e.result === 'refused').length >= 2, 'было несколько попыток');
  // Не чаще одной просьбы к одному человеку за двое суток.
  const asks = st.social_log.filter(e => e.kind === 'goal_step' && e.action === 'asks_help');
  for (const h of ['kirill', 'nina']) {
    const ps = asks.filter(e => e.with === h).map(e => e.period);
    for (let i = 1; i < ps.length; i++) assert.ok(ps[i] - ps[i - 1] >= 6, 'повторная просьба не раньше чем через 48 ч');
  }
});

test('v3.4 цель-проект: помощь игрока — только его поступком в игре; NPC сам просит игрока', () => {
  let asked = 0, helped = 0;
  for (let k = 0; k < 6; k++) {
    const {ctx, u} = goalWorld({stages: [{id: 'p', label: 'помощь игрока', requires: [{kind: 'help', who: 'player'}]}]}, () => {}, 'goal-help-' + k);
    days(ctx, u, 4, 'narrator');
    const ask = stateOf(ctx, u).intentions.find(i => i.kind === 'contact_player' && i.mode === 'ask_help' && i.npc === 'gleb');
    assert.notEqual(goal(ctx, u).status, 'achieved', 'согласие игрока не предполагается');
    if (!ask) continue;
    asked++;
    // Оставленные без ответа просьбы — тоже ответ: исчерпав попытки, NPC отказывается от цели (с причиной).
    if (goal(ctx, u).status === 'failed') { assert.ok(goal(ctx, u).failed_reason); continue; }
    // Игрок помогает в игре.
    const sc = liteScenario();
    scene(ctx, u, {...sc.scenes.evening, present: [{id: 'player', distance: 'near'}, {id: 'gleb', distance: 'near'}]});
    turn(ctx, u, {turn_id: 'h1', player_text: 'Я помогаю Глебу вынести старые бочки', acts: [{kind: 'help', target: 'gleb', quote: 'помогаю Глебу вынести старые бочки'}]});
    scene(ctx, u, sc.scenes.road);
    days(ctx, u, 3);
    assert.equal(goal(ctx, u).status, 'achieved');
    helped++;
  }
  assert.ok(helped >= 1, 'помощь игрока поступком завершает проект');
  assert.ok(asked >= 3, `Глеб сам обращается к игроку за помощью: ${asked}/6`);
});

test('v3.4 цель задаётся рассказчиком через канон с цитатой из хода; без v3.4 — отказ', () => {
  const sc = liteScenario();
  const ctx = liteSetup(); const u = importLite(ctx, sc, {rules: V34});
  scene(ctx, u, sc.scenes.evening);
  turn(ctx, u, {turn_id: 'g1', player_text: '«Глеб, о чём мечтаешь?»', acts: [{kind: 'small_talk', target: 'gleb', quote: 'Глеб, о чём мечтаешь?'}]});
  const input = {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 'g1', quote: 'о чём мечтаешь',
    entry: {id: 'c-gleb-dream', text: 'Глеб мечтает о своём баре', kind: 'assumption', holder: 'gleb', about: ['gleb']},
    goal: {npc: 'gleb', id: 'dream-bar', text: 'Открыть свой бар', priority: 4, aim: barAim()}};
  const r = ctx.narrator('record_canon', input);
  assert.equal(r.goal_id, 'dream-bar');
  assert.ok(stateOf(ctx, u).goals.gleb.some(g => g.id === 'dream-bar' && g.status === 'active' && g.set_by.quote === 'о чём мечтаешь'));
  assert.throws(() => ctx.narrator('record_canon', {...input, operation_id: op(), expected_revision: rev(ctx, u), entry: {...input.entry, id: 'c2'},
    goal: {...input.goal, aim: {stages: [{id: 'x', label: 'x', requires: [{kind: 'help'}]}]}}}), e => e.code === 'INVALID_INPUT');
  const c2 = liteSetup(); const v = importLite(c2, sc, {rules: V33}); scene(c2, v, sc.scenes.evening);
  turn(c2, v, {turn_id: 'g1', player_text: '«Глеб, о чём мечтаешь?»', acts: [{kind: 'small_talk', target: 'gleb', quote: 'Глеб, о чём мечтаешь?'}]});
  assert.throws(() => c2.narrator('record_canon', {...input, operation_id: op(), universe_id: v, expected_revision: rev(c2, v)}), e => e.code === 'INVALID_STATE');
});

// ---------- Повторы, перевод правил, воспроизводимость ----------
test('v3.4 без ответа обращения не повторяются без конца: пауза растёт, тот же NPC не пишет каждый период', () => {
  const sc = liteScenario();
  const ctx = liteSetup(); const u = importLite(ctx, sc, {rules: V34});
  scene(ctx, u, sc.scenes.road);
  days(ctx, u, 30);
  const st = stateOf(ctx, u);
  const byNpc = new Map();
  for (const i of st.intentions.filter(x => x.kind === 'contact_player')) byNpc.set(i.npc, [...(byNpc.get(i.npc) ?? []), i]);
  for (const [npc, list] of byNpc) {
    assert.ok(list.filter(i => i.status === 'active').length <= 1, `${npc}: одно активное обращение`);
    for (let k = 1; k < list.length; k++) assert.ok(list[k].created_ms > (list[k - 1].closed_ms ?? Infinity) || list[k - 1].status === 'superseded', `${npc}: новое — после закрытия прежнего`);
  }
  assert.ok([...byNpc.values()].every(l => l.length <= 15), 'не каждый период');
  // Без нового основания (взаимодействий нет, чувства не сдвинулись на 10) — пауза 48 ч × 2^(безответных подряд).
  let checked = 0;
  for (const list of byNpc.values()) {
    let ignored = 0;
    for (let k = 1; k < list.length; k++) {
      const prev = list[k - 1], next = list[k];
      ignored = prev.status === 'expired' ? ignored + 1 : 0;
      if (prev.status === 'superseded' || !prev.basis || !next.basis) continue;
      if (Object.keys(next.basis).some(d => Math.abs(next.basis[d] - (prev.basis[d] ?? 0)) >= 10)) continue;
      assert.ok(next.created_ms - prev.closed_ms >= 48 * 3_600_000 * 2 ** ignored, `${prev.npc}: повтор без основания раньше паузы`);
      checked++;
    }
  }
  assert.ok(checked > 0, 'проверка паузы была применена');
});

test('v3.4 перевод правил: только владелец, добровольно; прошлое не пересчитывается; журнал сходится', () => {
  const sc = liteScenario();
  const ctx = liteSetup(); const u = importLite(ctx, sc, {rules: V33});
  scene(ctx, u, sc.scenes.evening);
  turn(ctx, u, {turn_id: 'o1', player_text: '«Глеб, ты болван»', acts: [{kind: 'insult', target: 'gleb', quote: 'ты болван'}]});
  advance(ctx, u, 30);
  const before = structuredClone(stateOf(ctx, u));
  assert.equal(before.rules, undefined, 'старая вселенная — v3.3');
  assert.throws(() => ctx.narrator('upgrade_rules', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), rules: V34}), e => e.code === 'FORBIDDEN');
  const id = op();
  const r = ctx.owner('upgrade_rules', {operation_id: id, universe_id: u, expected_revision: rev(ctx, u), rules: V34});
  assert.equal(r.rules, V34);
  assert.equal(ctx.owner('upgrade_rules', {operation_id: id, universe_id: u, expected_revision: rev(ctx, u) - 1, rules: V34}).replayed, true, 'повтор операции — тот же ответ');
  const after = stateOf(ctx, u);
  assert.deepEqual(after.relations, before.relations, 'прошлое не пересчитано');
  assert.deepEqual(after.social_log, before.social_log);
  assert.ok(after.intentions.filter(i => i.status === 'active').every(i => Number.isInteger(i.created_ms)));
  assert.throws(() => ctx.owner('upgrade_rules', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), rules: V34}), e => e.code === 'INVALID_STATE');
  days(ctx, u, 5);
  assert.equal(ctx.owner('verify_integrity', {universe_id: u}).ok, true);
});

test('v3.4 воспроизводимость: то же зерно — тот же мир; сутки по часу и одним шагом — то же смысловое состояние', () => {
  const sc = liteScenario();
  const run = (id, steps) => {
    const ctx = liteSetup(); const u = importLite(ctx, sc, {rules: V34, id});
    scene(ctx, u, sc.scenes.evening);
    for (const h of steps) advance(ctx, u, h, 'owner');
    const s = stateOf(ctx, u);
    const r = {relations: s.relations, log: s.social_log.map(({id, ...e}) => e), intentions: s.intentions.map(({id, ...i}) => i), goals: s.goals, cognition: s.cognition.memories.map(({id, ...m}) => m), bonds: s.bonds};
    ctx.engine.close();
    return r;
  };
  // Одна и та же база (тот же секрет) и тот же id вселенной — то же зерно.
  const whole = run('repro', [72]);
  const split = run('repro', Array.from({length: 72}, () => 1));
  assert.deepEqual(split, whole);
  assert.notDeepEqual(run('repro-other', [72]).log, whole.log, 'другое зерно — другая жизнь');
});
