// v3.4: инициатива NPC в сцене по игровому времени. Не по числу сообщений; не по желанию рассказчика;
// не пересчитывается при повторе повествования; обращённое к игроку при ожидании откладывается, а не теряется;
// ушедшие уходят и (по делу) возвращаются; рассказанное — из собственной памяти рассказчика, с основанием.
import test from 'node:test';
import assert from 'node:assert/strict';
import {op, rev, setup} from './helpers.mjs';
import {advance, importLite, liteNarration, liteScenario, liteSetup, scene} from './lite-helpers.mjs';
import {applyScene, sceneStep, turnCap} from '../src/lite/scene.js';
import {absMs} from '../src/lite/rules.js';
import {relation} from '../src/social/state.js';
import {SocialEngine} from '../src/engine.js';

const V34 = 'lite-3.4';
const stateOf = (ctx, u) => ctx.engine.store.universe(u).state;
const submit = (ctx, u, x) => ctx.narrator('submit_action', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), actor_id: 'player', acts: [], ...x});
const narrate = (ctx, u, turn_id, res, extra = {}) => ctx.narrator('submit_narration', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id, ...liteNarration(ctx, u, res), commit: true, ...extra});
function turn(ctx, u, x) { const res = submit(ctx, u, x); const out = narrate(ctx, u, x.turn_id, res); assert.equal(out.committed, true, JSON.stringify(out.violations)); return res; }
const WAREHOUSE = {subject: 'sklad', predicate: 'status', value: 'closed', place: 'port', severity: 3};
const sc0 = liteScenario();
const evening = {...sc0.scenes.evening, present: [{id: 'player', distance: 'near'}, {id: 'gleb', distance: 'near', role: 'staff'}, {id: 'lera', distance: 'near'}, {id: 'timur', distance: 'far'}]};
function world(k, {know = true} = {}) {
  const ctx = liteSetup(); const u = importLite(ctx, sc0, {rules: V34, id: `scene-${k}`});
  scene(ctx, u, evening);
  if (know) ctx.owner('world_observation', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), npc_ids: ['lera'], proposition: WAREHOUSE, reliability: 0.9, circumstances: 'видела замок на складе'});
  return {ctx, u};
}
/** Состояние с заданным намерением NPC к игроку (для проверки исполнителя, не повода). */
function withIntention(ctx, u, i) {
  const st = structuredClone(stateOf(ctx, u));
  st.intentions.push({id: 'ix', priority: 3, status: 'active', created_ms: absMs(st), created_turn_seq: st.turn_seq, ...i});
  return st;
}

test('v3.4 сцена: десять коротких ходов в пределах минуты не ускоряют жизнь; минута обрабатывается один раз', () => {
  const {ctx, u} = world(1);
  const before = stateOf(ctx, u).scene_life.cursor;
  for (let j = 0; j < 10; j++) turn(ctx, u, {turn_id: 's' + j, player_text: 'Я молчу.', duration_seconds: 5});
  const st = stateOf(ctx, u);
  assert.ok(st.scene_life.cursor - before <= 1, 'за 50 игровых секунд — не больше одной минуты сцены');
  const inits = st.turn_order.flatMap(t => st.turns[t].consequences.scene?.initiatives ?? []);
  assert.ok(inits.length <= 1);
  // Курсор — абсолютная минута: та же минута второй раз не обрабатывается.
  const mins = st.turn_order.map(t => st.turns[t].consequences.scene).map(s => [s.from, s.cursor]);
  for (let j = 1; j < mins.length; j++) assert.equal(mins[j][0], mins[j - 1][1]);
});

test('v3.4 сцена: частота — от игрового времени; час одним ходом и час двенадцатью ходами дают сопоставимое число инициатив', () => {
  let one = 0, many = 0;
  for (let k = 0; k < 8; k++) {
    const a = world('t1-' + k); turn(a.ctx, a.u, {turn_id: 'x', player_text: 'Я жду.', duration_seconds: 3600});
    one += stateOf(a.ctx, a.u).turns.x.consequences.scene.initiatives.length;
    const b = world('t1-' + k); for (let j = 0; j < 12; j++) turn(b.ctx, b.u, {turn_id: 'y' + j, player_text: 'Я жду.', duration_seconds: 300});
    const s = stateOf(b.ctx, b.u);
    many += s.turn_order.reduce((n, t) => n + (s.turns[t].consequences.scene?.initiatives.length ?? 0), 0);
  }
  assert.ok(one > 0 && many > 0);
  assert.ok(many <= one * 2 + 4 && one <= many * 2 + 4, `частота не зависит от числа сообщений: ${one} vs ${many}`);
});

test('v3.4 сцена: NPC сам говорит игроку то, что собирался; исход запечатан, изображение обязательно; повтор повествования не пересчитывает', () => {
  let fired = 0;
  for (let k = 0; k < 10; k++) {
    const {ctx, u} = world('ap-' + k, {know: false});
    const st = withIntention(ctx, u, {npc: 'lera', kind: 'contact_player', about: 'player', disclosure: 'message', mode: 'confront'});
    const s = sceneStep({state: st, seed: 'seed-' + k, toMs: absMs(st) + 30 * 60_000, mode: 'turn', cap: turnCap(30 * 60_000)});
    const a = s.initiatives.find(i => i.kind === 'approach' && i.npc === 'lera');
    if (a) {
      fired++;
      assert.equal(a.intention, 'ix');
      assert.deepEqual(s.effects.intentions_done.find(d => d.id === 'ix'), {id: 'ix', status: 'done', outcome: 'сказал(а) лично', reason: 'in_person'});
      assert.equal(s.initiatives.filter(i => i.intention === 'ix').length, 1, 'одно намерение — одно исполнение');
    }
    // Та же минута, то же зерно — тот же исход.
    assert.deepEqual(sceneStep({state: st, seed: 'seed-' + k, toMs: absMs(st) + 30 * 60_000, mode: 'turn', cap: turnCap(30 * 60_000)}), s);
    // При ожидании (игрок не действует) обращённое к игроку не исполняется и не отменяется.
    const w = sceneStep({state: st, seed: 'seed-' + k, toMs: absMs(st) + 3 * 3_600_000, mode: 'wait'});
    assert.ok(!w.initiatives.some(i => i.npc === 'lera' && ['approach', 'tell', 'confront'].includes(i.kind)));
    assert.ok(!w.effects.intentions_done.some(d => d.id === 'ix'));
    // Решение не иметь с игроком дела в этом ходе — не подходит.
    const n = sceneStep({state: st, seed: 'seed-' + k, toMs: absMs(st) + 30 * 60_000, mode: 'turn', noPlayer: new Set(['lera'])});
    assert.ok(!n.initiatives.some(i => i.npc === 'lera' && i.kind === 'approach'));
  }
  assert.ok(fired >= 6, `напористая Лера с претензией за полчаса обычно подходит: ${fired}/10`);
});

test('v3.4 сцена: лимит на ход — лишнее откладывается движком с причиной, основание сохраняется', () => {
  const {ctx, u} = world('cap', {know: false});
  const st = withIntention(ctx, u, {npc: 'lera', kind: 'contact_player', about: 'player', disclosure: 'message', mode: 'confront'});
  st.intentions.push({id: 'iy', npc: 'gleb', kind: 'contact_player', about: 'player', disclosure: 'message', mode: 'apologize', priority: 3, status: 'active', created_ms: absMs(st)});
  st.intentions.push({id: 'iz', npc: 'timur', kind: 'contact_player', about: 'player', disclosure: 'message', mode: 'message', priority: 3, status: 'active', created_ms: absMs(st)});
  let deferred = 0;
  for (let k = 0; k < 20; k++) {
    const s = sceneStep({state: st, seed: 'cap-' + k, toMs: absMs(st) + 4 * 3_600_000, mode: 'turn', cap: 1});
    assert.ok(s.initiatives.length <= 1);
    for (const d of s.deferred) { deferred++; assert.equal(d.reason, 'turn_cap'); if (d.kind === 'approach') assert.ok(!s.effects.intentions_done.some(x => x.id === (d.npc === 'gleb' ? 'iy' : d.npc === 'timur' ? 'iz' : 'ix'))); }
  }
  assert.ok(deferred > 0);
  assert.equal(turnCap(5_000), 2); assert.equal(turnCap(3_600_000), 4); assert.equal(turnCap(10 * 3_600_000), 6);
});

test('v3.4 сцена: NPC рассказывает игроку новость из своей памяти — с источником, основанием и носителем; второй раз то же не рассказывает', () => {
  let told = 0;
  for (let k = 0; k < 6; k++) {
    const {ctx, u} = world('tell-' + k);
    if (k % 2) scene(ctx, u, {...evening, present: [{id: 'player', distance: 'near'}, {id: 'lera', distance: 'near'}, {id: 'gleb', distance: 'far', role: 'staff'}]}); // наедине с Лерой
    for (let j = 0; j < 6; j++) {
      const res = turn(ctx, u, {turn_id: 't' + j, player_text: 'Я жду у стойки.', duration_seconds: 1200});
      for (const r of res.consequences.reactions.filter(x => x.role === 'initiative' || x.role === 'recap')) assert.ok(res.narration_requirements.reaction_spans.some(s => s.id === r.id && !s.optional), 'инициатива обязательна к изображению');
    }
    const st = stateOf(ctx, u);
    const ev = st.social_log.filter(e => e.kind === 'told_player' && e.key.startsWith('sklad|status|closed'));
    const heard = st.social_log.filter(e => ['told_player', 'player_overheard'].includes(e.kind) && e.key.startsWith('sklad|status|closed'));
    const tellers = heard.map(e => e.from);
    assert.equal(new Set(tellers).size, tellers.length, 'один и тот же игроку то же второй раз не рассказывает');
    for (const e of heard.filter(x => x.kind === 'player_overheard')) assert.ok(!ev.some(x => [e.from, e.also].includes(x.from) && st.social_log.indexOf(x) > st.social_log.indexOf(e)), 'кто видел, что игрок слышал, не пересказывает ему');
    const inits = st.turn_order.flatMap(t => st.turns[t].consequences.scene?.initiatives ?? []);
    for (const e of ev) {
      told++;
      const i = inits.find(x => x.kind === 'tell' && x.npc === e.from && x.reveal?.claim.subject === 'sklad');
      assert.equal(i.reveal.holder, e.from, 'носитель — тот, кто рассказал');
      assert.ok(st.cognition.memories.some(m => m.npc === e.from && m.claim.subject === 'sklad'), 'рассказывает только тот, кто знает');
      assert.equal(e.basis, e.from === 'lera' ? 'видел(а) сам(а)' : `слышал(а) от ${st.characters[i.reveal.holder === 'lera' ? 'lera' : st.cognition.memories.find(m => m.npc === e.from && m.claim.subject === 'sklad').source].name}`);
      assert.ok(i.reveal.text.includes('closed'));
    }
    // Разговор NPC — только с тем, кто в той же части сцены: Тимур поодаль, Лера рядом.
    assert.ok(!st.social_log.some(e => e.kind === 'npc_told' && e.where === 'scene' && [e.from, e.to].includes('timur') && [e.from, e.to].some(x => x !== 'timur' && x !== 'gleb' && x !== 'lera') ));
    assert.ok(!st.social_log.some(e => e.kind === 'npc_told' && e.where === 'scene' && ((e.from === 'lera' && e.to === 'timur') || (e.from === 'timur' && e.to === 'lera'))));
    // Никто, кроме Леры и тех, кому рассказали или кто расслышал, не узнал.
    for (const m of st.cognition.memories.filter(x => x.claim.subject === 'sklad' && x.npc !== 'lera')) {
      assert.ok(st.social_log.some(e => (e.kind === 'npc_told' && e.to === m.npc) || false) || m.circumstances.includes('слышал(а), как'), `${m.npc} узнал без основания`);
    }
  }
  assert.ok(told > 0, 'хотя бы в одном мире игроку рассказали сами');
});

test('v3.4 сцена: при ожидании не-персонал уходит по своим делам, персонал остаётся; сводка обязательна в следующем ходе', () => {
  let left = 0, recapChecked = 0;
  for (let k = 0; k < 6; k++) {
    const {ctx, u} = world('wait-' + k, {know: false});
    const r = ctx.narrator('advance_time', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), hours: 8});
    const st = stateOf(ctx, u);
    assert.ok(st.scene.present.some(p => p.id === 'gleb'), 'бармен (персонал) на месте');
    if (!st.scene.present.some(p => p.id === 'lera')) {
      left++;
      assert.ok(r.scene_recap.some(x => x.npc === 'lera' && x.what.includes('уходит')), 'рассказчик видит, что произошло');
      const d = st.departures.find(x => x.npc === 'lera');
      assert.equal(d.via, 'own_business');
      // Следующий ход: сводка — обязательные реакции; без их изображения ход не сохраняется.
      const res = submit(ctx, u, {turn_id: 'n1', player_text: 'Я оглядываюсь.', duration_seconds: 5});
      const recap = res.consequences.reactions.filter(x => x.role === 'recap');
      assert.ok(recap.length > 0);
      const bad = liteNarration(ctx, u, {...res, consequences: {...res.consequences, reactions: res.consequences.reactions.filter(x => x.role !== 'recap')}});
      const out = ctx.narrator('submit_narration', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 'n1', ...bad, commit: true});
      assert.equal(out.committed, false, 'сводку ожидания нельзя пропустить');
      assert.equal(narrate(ctx, u, 'n1', res).committed, true);
      assert.equal(stateOf(ctx, u).scene_life.recap.length, 0, 'изображённая сводка не повторяется');
      recapChecked++;
      // Ушедшую нельзя «вернуть» без причины тем же set_scene.
      assert.throws(() => scene(ctx, u, evening), e => e.code === 'NPC_DEPARTED');
    }
  }
  assert.ok(left >= 3, `за 8 часов большинство уходит по своим делам: ${left}/6`);
  assert.ok(recapChecked > 0);
});

test('v3.4 сцена: смена сцены сбрасывает сводку и отсчёт; дела к игроку возвращают ушедшего, но не по кругу', () => {
  // Исполнитель, не повод: намерение к игроку задано (как в проверках исполнителя выше); сцена идёт 24 ч по 30 минут.
  // Прежний вариант этой проверки ждал намерения от оскорбления и в этом мире не доходил до утверждений ни разу.
  let back = 0, again = 0;
  for (let k = 0; k < 12; k++) {
    const {ctx, u} = world('ret-' + k, {know: false});
    const st = withIntention(ctx, u, {npc: 'lera', kind: 'contact_player', about: 'player', disclosure: 'message', mode: 'confront'});
    let t = absMs(st), returns = 0, leaves = 0;
    for (let j = 0; j < 48; j++) {
      t += 30 * 60_000;
      const s = sceneStep({state: st, seed: 'seed-' + k, toMs: t, mode: 'wait'});
      returns += s.effects.actions.filter(a => a.kind === 'return_scene' && a.npc === 'lera').length;
      leaves += s.effects.actions.filter(a => a.kind === 'leave_scene' && a.npc === 'lera').length;
      applyScene(st, s);
    }
    assert.ok(returns <= 1, `возвращается не больше одного раза за сцену: ${returns}`);
    back += returns; if (leaves > 1) again++;
    ctx.engine.close();
  }
  assert.ok(back >= 6, `с делом к игроку ушедшая обычно возвращается: ${back}/12`);
  assert.ok(again >= 3, `проверка значима: вернувшаяся снова уходила (${again}/12)`);
  const {ctx, u} = world('reset', {know: false});
  advance(ctx, u, 8);
  scene(ctx, u, sc0.scenes.road);
  assert.deepEqual(stateOf(ctx, u).scene_life.recap, [], 'сводка прежней сцены к новой не относится');
});

test('v3.4 сцена: ожидание сутками одним шагом, по часу и по 5 минут — то же смысловое состояние', () => {
  const run = steps => {
    const ctx = liteSetup(); const u = importLite(ctx, sc0, {rules: V34, id: 'split'});
    scene(ctx, u, evening);
    ctx.owner('world_observation', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), npc_ids: ['lera'], proposition: WAREHOUSE, reliability: 0.9, circumstances: 'видела'});
    for (const h of steps) advance(ctx, u, h, 'owner');
    const s = stateOf(ctx, u);
    // Смысловое состояние: без ревизий, журнала операций и служебных номеров.
    const r = {present: s.scene.present, relations: s.relations, log: s.social_log.map(({id, ...e}) => e), intentions: s.intentions.map(({id, ...i}) => i),
      memories: s.cognition.memories.map(({id, ...m}) => m), departures: s.departures, recap: s.scene_life.recap, cursor: s.scene_life.cursor, goals: s.goals, bonds: s.bonds};
    ctx.engine.close();
    return r;
  };
  const whole = run([10]);
  assert.deepEqual(run([1, 1, 1, 1, 1, 1, 1, 1, 1, 1]), whole);
  assert.deepEqual(run(Array.from({length: 120}, () => 1 / 12)), whole);
});

test('v3.4 сцена: повтор операции не исполняет инициативы второй раз; перезапуск между расчётом и сохранением ничего не меняет', () => {
  const {ctx, u} = world('idem');
  const id = op();
  const input = {operation_id: id, universe_id: u, expected_revision: rev(ctx, u), turn_id: 'z1', actor_id: 'player', player_text: 'Я жду у стойки.', acts: [], duration_seconds: 3600};
  const a = ctx.narrator('submit_action', input);
  const b = ctx.narrator('submit_action', input);
  assert.deepEqual(b.consequences, a.consequences, 'повтор — из журнала, не пересчёт');
  // Неудачная попытка повествования не меняет запечатанное.
  const bad = ctx.narrator('submit_narration', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 'z1', narration: 'Ничего не происходит.', reaction_spans: {}, commit: true});
  if (a.consequences.reactions.length) assert.equal(bad.committed, false);
  assert.equal(stateOf(ctx, u).turns.z1.consequences.hash, a.consequences.hash);
  // «Перезапуск»: новая копия движка на той же базе.
  const path = ctx.path; ctx.engine.close();
  const engine = SocialEngine.open(path, {secret: 'test-secret-not-for-production-0123456789abcdef'});
  const narrator = (tool, x) => engine.call(engine.authenticate(ctx.tokens.narrator), tool, x);
  const re = {...ctx, engine, narrator, owner: (tool, x) => engine.call(engine.authenticate(ctx.tokens.owner), tool, x)};
  assert.equal(engine.store.universe(u).state.turns.z1.consequences.hash, a.consequences.hash);
  const n = liteNarration(re, u, a);
  const cid = op();
  const commitInput = {operation_id: cid, universe_id: u, expected_revision: engine.store.universe(u).revision, turn_id: 'z1', ...n, commit: true};
  const c1 = narrator('submit_narration', commitInput);
  assert.equal(c1.committed, true, JSON.stringify(c1.violations));
  const after = structuredClone(engine.store.universe(u).state);
  const c2 = narrator('submit_narration', commitInput);
  assert.equal(c2.replayed, true);
  assert.deepEqual(engine.store.universe(u).state, after, 'повтор сохранения не применяет инициативы дважды');
  const done = after.intentions.filter(i => i.status === 'done');
  assert.equal(new Set(done.map(i => i.id)).size, done.length);
  assert.equal(re.owner('verify_integrity', {universe_id: u}).ok, true);
  engine.close();
});

test('v3.4 сцена: v3.3-вселенная не получает инициатив; правила не меняются сами', () => {
  const ctx = liteSetup(); const u = importLite(ctx, sc0, {rules: 'lite-3.3', id: 'old'});
  scene(ctx, u, evening);
  const res = turn(ctx, u, {turn_id: 'q', player_text: 'Я жду.', duration_seconds: 3600});
  assert.equal(res.consequences.scene, undefined);
  advance(ctx, u, 8);
  const st = stateOf(ctx, u);
  assert.equal(st.scene_life, undefined);
  assert.equal(st.rules, undefined);
  void relation; void setup;
});

test('v3.4 may_tell: только своё знание, с основанием; возможность ≠ рассказанное; told фиксирует и исключает повтор', () => {
  const ctx = liteSetup(); const u = importLite(ctx, sc0, {rules: V34, id: 'maytell'});
  scene(ctx, u, {...evening, present: [{id: 'player', distance: 'near'}, {id: 'lera', distance: 'near'}, {id: 'gleb', distance: 'near', role: 'staff'}]});
  ctx.owner('world_observation', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), npc_ids: ['lera'], proposition: WAREHOUSE, reliability: 0.9, circumstances: 'видела'});
  const c = ctx.narrator('get_turn_context', {universe_id: u});
  const lera = c.present.find(p => p.id === 'lera'), gleb = c.present.find(p => p.id === 'gleb');
  const item = lera.may_tell?.find(x => x.text.includes('closed'));
  assert.ok(item, 'Лера может рассказать о складе');
  assert.equal(item.basis, 'видел(а) сам(а)');
  assert.ok(item.ref.startsWith('lera:'));
  assert.ok(!(gleb.may_tell ?? []).some(x => x.text.includes('closed')), 'Глеб этого не знает — и рассказать не может');
  assert.ok(!JSON.stringify(c).includes('obs:'), 'первоисточники и цепочки скрыты');
  // Без told — ничего не рассказано: возможность остаётся возможностью.
  const r1 = submit(ctx, u, {turn_id: 'm1', player_text: '«Лера, что нового?»', duration_seconds: 5, acts: [{kind: 'small_talk', target: 'lera', quote: 'Лера, что нового?'}]});
  assert.equal(narrate(ctx, u, 'm1', r1).committed, true);
  const told = s => s.social_log.filter(e => e.kind === 'told_player' && e.key.startsWith('sklad|'));
  const viaNarration = told(stateOf(ctx, u)).filter(e => e.via === 'narration');
  assert.equal(viaNarration.length, 0);
  // told: чужое (Глеб не знает) — отказ; своё — фиксируется.
  const r2 = submit(ctx, u, {turn_id: 'm2', player_text: '«А про порт что слышно?»', duration_seconds: 5, acts: [{kind: 'small_talk', target: 'lera', quote: 'А про порт что слышно?'}]});
  const current = ctx.narrator('get_turn_context', {universe_id: u}).present.find(p => p.id === 'lera').may_tell?.find(x => x.text.includes('closed'));
  if (!current) return; // Лера уже рассказала сама (инициатива) — повторить нельзя, это и проверено ниже
  assert.throws(() => narrate(ctx, u, 'm2', r2, {told: [current.ref.replace('lera', 'gleb')]}), e => e.code === 'INVALID_INPUT');
  assert.equal(narrate(ctx, u, 'm2', r2, {told: [current.ref]}).committed, true);
  const st = stateOf(ctx, u);
  assert.equal(told(st).length, 1);
  assert.equal(told(st)[0].basis, 'видел(а) сам(а)');
  assert.ok(!(ctx.narrator('get_turn_context', {universe_id: u}).present.find(p => p.id === 'lera').may_tell ?? []).some(x => x.text.includes('closed')), 'рассказанное второй раз не предлагается');
});

test('v3.4 контекст рассказчика остаётся компактным', () => {
  const {ctx, u} = world('ctxsize');
  advance(ctx, u, 30);
  scene(ctx, u, {...sc0.scenes.evening, id: 's-ctx', present: [{id: 'player', distance: 'near'}, {id: 'gleb', distance: 'near', role: 'staff'}, {id: 'lera', distance: 'near'}, {id: 'timur', distance: 'far'}]});
  const size = JSON.stringify(ctx.narrator('get_turn_context', {universe_id: u})).length;
  assert.ok(size < 16_000, `компактный контекст: ${size} символов`);
});
