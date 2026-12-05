// Самостоятельная социальная жизнь NPC между ходами (статьи 3, 6, 9, 11, 28, 29).
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {op, rev} from './helpers.mjs';
import {advance, importLite, liteScenario, liteSetup, scene} from './lite-helpers.mjs';
import {socialLife} from '../src/lite/life.js';
import {relation} from '../src/social/state.js';
import {Mind, applyCognition} from '../src/cognition/mind.js';

const state = (ctx, u) => ctx.engine.store.universe(u).state;
const npcEvents = (st, kind) => st.social_log.filter(s => s.kind === kind);

function trip(ctx, u, sc, hours = 24 * 21) {
  scene(ctx, u, sc.scenes.road);
  return advance(ctx, u, hours);
}

test('NPC знакомятся, ссорятся и влюбляются между собой без игрока', () => {
  const ctx = liteSetup();
  const sc = liteScenario();
  const u = importLite(ctx, sc);
  const before = structuredClone(state(ctx, u).relations);
  const r = trip(ctx, u, sc);
  const st = state(ctx, u);
  assert.equal(st.clock.social_hours, 24 * 21);
  assert.equal(r.game_time.date, '19 декабря 2026');
  assert.ok(npcEvents(st, 'npc_met').length > 0, 'новые знакомства между NPC');
  assert.ok(npcEvents(st, 'npc_bonding').length > 0, 'сближение');
  assert.ok(npcEvents(st, 'npc_quarrel').some(e => [e.from, e.to].includes('timur') && [e.from, e.to].includes('kirill')), 'старая вражда Кирилла и Тимура продолжается');
  const couples = st.bonds.filter(b => b.kind === 'couple' && b.status === 'active');
  assert.ok(couples.length >= 1, 'сложилась пара');
  for (const b of couples) {
    // Пара — только при взаимности, и только между NPC.
    for (const [x, y] of [[b.a, b.b], [b.b, b.a]]) {
      assert.ok(st.relations[x][y].attraction >= 60 && st.relations[x][y].sympathy >= 55, `${x}→${y}`);
      assert.equal(st.characters[x].kind, 'npc');
    }
  }
  // Никто не состоит в двух парах сразу.
  const ids = couples.flatMap(b => [b.a, b.b]);
  assert.equal(new Set(ids).size, ids.length);
  // Отношения между NPC действительно изменились — не только журнал событий.
  assert.notDeepEqual(st.relations.alla?.gleb, before.alla?.gleb);
  // Скрытая жизнь не раскрывается рассказчику в отчёте о времени.
  assert.equal(r.life, undefined);
  assert.ok(!JSON.stringify(r).includes('npc_couple'));
  // Владелец (read.hidden) видит детали.
  const ctx2 = liteSetup();
  const u2 = importLite(ctx2, liteScenario());
  scene(ctx2, u2, sc.scenes.road, 'owner');
  const r2 = advance(ctx2, u2, 24 * 21, 'owner');
  assert.ok(r2.life.events.length > 0);
  assert.deepEqual(state(ctx2, u2).bonds, st.bonds, 'жизнь NPC воспроизводима при том же ключе вселенной и тех же шагах');
  for (const key of ['relations', 'social_log', 'intentions', 'decisions', 'cognition']) assert.deepEqual(state(ctx2, u2)[key], st[key], `воспроизводимо: ${key}`);
});

test('отношения NPC к игроку живут и без игрока, но влечение к нему само не возникает', () => {
  const ctx = liteSetup();
  const sc = liteScenario();
  const u = importLite(ctx, sc);
  const st0 = state(ctx, u);
  const ids = Object.keys(st0.characters).filter(id => id !== 'player');
  const before = Object.fromEntries(ids.map(id => [id, relation(st0, id, 'player')]));
  const playerBefore = structuredClone(st0.relations.player ?? null);
  trip(ctx, u, sc, 24 * 60);
  const st = state(ctx, u);
  const after = Object.fromEntries(ids.map(id => [id, relation(st, id, 'player')]));
  // Отсутствие игрока не замораживает отношения к нему.
  assert.ok(ids.some(id => JSON.stringify(after[id]) !== JSON.stringify(before[id])), 'отношения к игроку изменились');
  for (const id of ids) {
    // Влечение к игроку только угасает или остаётся: само собой не растёт.
    assert.ok(after[id].attraction <= before[id].attraction, `${id}: влечение к игроку выросло без игры`);
    // Рост симпатии или доверия — только из сведений: отзывов других NPC об игроке.
    if (after[id].sympathy > before[id].sympathy || after[id].trust > before[id].trust)
      assert.ok(st.social_log.some(e => e.kind === 'npc_opinion' && e.to === id && e.about === 'player' && e.tone === 'good'), `${id}: симпатия к игроку выросла без основания`);
  }
  // Изменения залогированы с основаниями (скрыто).
  assert.ok(st.social_log.some(e => e.kind === 'npc_reflection' && e.to === 'player' && e.reasons.length > 0));
  // Чувства и решения игрока не моделируются: его отношения к NPC не меняются, пар с ним не возникает.
  assert.deepEqual(st.relations.player ?? null, playerBefore);
  assert.ok(!st.bonds.some(b => b.a === 'player' || b.b === 'player'));
  assert.ok(!st.social_log.some(e => ['npc_met', 'npc_bonding', 'npc_couple', 'npc_confession', 'npc_flirt'].includes(e.kind) && [e.from, e.to].includes('player')));
});

test('обращение NPC к игроку только из уже сложившихся отношений', () => {
  const ctx = liteSetup();
  const sc = liteScenario();
  const u = importLite(ctx, sc);
  const r = trip(ctx, u, sc);
  const st = state(ctx, u);
  const contacts = st.intentions.filter(i => i.kind === 'contact_player');
  assert.ok(contacts.length > 0, 'кто-то из знакомых пишет или зовёт');
  const known = new Set(sc.characters.filter(c => c.relations?.player).map(c => c.id));
  for (const c of contacts) {
    assert.ok(known.has(c.npc), `${c.npc} обращается к игроку без прежних отношений`);
    assert.ok(['message', 'call', 'invite', 'confront', 'apologize', 'reconcile', 'confess', 'end_relationship'].includes(c.mode), c.mode);
    assert.ok(c.basis && typeof c.basis.sympathy === 'number', 'основание — сохранённые отношения');
  }
  // Незнакомые игроку (Нина, Лера, Павел) не обращаются к нему: игрока нет рядом, сведений о нём у них нет.
  for (const id of ['nina', 'lera', 'pavel']) assert.ok(!contacts.some(c => c.npc === id), id);
  // Рассказчик узнаёт об обращениях, а не о скрытой жизни.
  assert.deepEqual(r.incoming_contacts.map(c => c.intention_id).sort(), contacts.map(c => c.id).sort());
  // Основание обращения (чувства NPC) рассказчику не выдаётся.
  assert.ok(!JSON.stringify(r).includes('basis') && !JSON.stringify(ctx.narrator('get_turn_context', {universe_id: u})).includes('basis')
    && !JSON.stringify(ctx.narrator('get_turn_context', {universe_id: u, detail: 'full'})).includes('basis'));
  // Решение «не общаться» блокирует обращения.
  const ctx2 = liteSetup();
  const u2 = importLite(ctx2, sc);
  const st2 = state(ctx2, u2);
  const decided = socialLife({state: {...st2, decisions: Object.keys(st2.characters).map(n => ({status: 'active', npc: n, subject: 'player', kind: 'no_contact'}))},
    hours: 24 * 21, seed: ctx2.engine.store.seed(u2)});
  assert.equal(decided.intentions.length, 0);
  // Показанное обращение закрывается рассказчиком.
  const first = contacts[0];
  ctx.narrator('mark_contact', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), intention_id: first.id, outcome: 'delivered'});
  assert.equal(state(ctx, u).intentions.find(i => i.id === first.id).status, 'done');
});

test('NPC без социального склада сам не заводит знакомств и романов', () => {
  const ctx = liteSetup();
  const sc = liteScenario();
  for (const c of sc.characters) if (c.personality) delete c.personality.social;
  const u = importLite(ctx, sc);
  const r = trip(ctx, u, sc);
  const st = state(ctx, u);
  assert.equal(st.bonds.length, 0);
  assert.ok(!st.social_log.some(e => e.kind.startsWith('npc_') && e.kind !== 'npc_conflict'));
  assert.equal(st.intentions.filter(i => i.kind === 'contact_player').length, 0);
  assert.deepEqual(r.incoming_contacts, []);
});

test('жизнь NPC воспроизводима и не стирает обиды', () => {
  const ctx = liteSetup();
  const sc = liteScenario();
  const u = importLite(ctx, sc);
  const st = state(ctx, u);
  const a = socialLife({state: st, hours: 72, seed: ctx.engine.store.seed(u)});
  const b = socialLife({state: structuredClone(st), hours: 72, seed: ctx.engine.store.seed(u)});
  assert.equal(a.hash, b.hash);
  trip(ctx, u, sc, 24 * 30);
  const after = state(ctx, u);
  // Давняя обида Кирилла на Тимура не исчезает сама собой.
  assert.ok(after.relations.kirill.timur.resentment >= 25);
});

test('пара складывается только при взаимности: безответная влюблённость остаётся безответной', () => {
  const ctx = liteSetup();
  const u = importLite(ctx);
  const st = structuredClone(state(ctx, u));
  const full = (npc, subject, over) => ({...relation(st, npc, subject), ...over});
  // Алла давно и сильно влюблена в Глеба; Глеб к ней тепло относится, но влечения нет и ориентация этому не способствует.
  st.relations.alla = {...st.relations.alla, gleb: full('alla', 'gleb', {attraction: 95, sympathy: 95, trust: 90})};
  st.relations.gleb = {...st.relations.gleb, alla: full('gleb', 'alla', {attraction: 0, sympathy: 95, trust: 90})};
  st.characters.gleb = {...st.characters.gleb, personality: {...st.characters.gleb.personality, social: {...st.characters.gleb.personality.social, interested_in: []}}};
  const life = socialLife({state: st, hours: 24 * 30, seed: ctx.engine.store.seed(u)});
  assert.ok(!life.bonds.some(b => [b.a, b.b].includes('alla') && [b.a, b.b].includes('gleb')), 'безответное чувство не превращается в пару');
  assert.ok(!life.social_events.some(e => e.kind === 'npc_couple' && [e.from, e.to].includes('gleb') && [e.from, e.to].includes('alla')));
  // Влечение Глеба к Алле не появляется без интереса с его стороны.
  assert.ok(!life.relation_deltas.some(d => d.npc === 'gleb' && d.subject === 'alla' && (d.delta.attraction ?? 0) > 0));
});

// ---------- Отношения к игроку: те же правила, что между NPC ----------
function isolated(keep) {
  const ctx = liteSetup();
  const u = importLite(ctx);
  const st = structuredClone(state(ctx, u));
  for (const c of Object.values(st.characters)) if (c.personality && !keep.includes(c.id)) c.personality = {...c.personality, social: null};
  return {st, seed: ctx.engine.store.seed(u)};
}
const setRel = (st, a, b, over) => { st.relations[a] = {...st.relations[a], [b]: {...relation(st, a, b), ...over}}; };
const tuneP = (st, id, key, over) => {
  const p = st.characters[id].personality;
  st.characters[id] = {...st.characters[id], personality: {...p, [key]: Array.isArray(over) ? over : {...p[key], ...over}}};
};
const sum = (life, npc, subject, dim) => life.relation_deltas.filter(d => d.npc === npc && d.subject === subject).reduce((s, d) => s + (d.delta[dim] ?? 0), 0);

test('без встреч интерес к игроку постепенно угасает, а скучающий NPC сам пишет или звонит', () => {
  const {st, seed} = isolated(['alla']);
  setRel(st, 'alla', 'player', {attraction: 40, sympathy: 75, trust: 70});
  const life = socialLife({state: st, hours: 24 * 30, seed});
  assert.ok(sum(life, 'alla', 'player', 'attraction') < 0, 'интерес угасает');
  assert.equal(sum(life, 'alla', 'player', 'sympathy'), 0, 'симпатия сама не растёт и не исчезает');
  assert.ok(life.social_events.some(e => e.kind === 'npc_reflection' && e.from === 'alla' && e.reasons.includes('интерес угасает без встреч')));
  // Скучает и обращается сама — без всякого хода игрока (в разных прогонах — по-разному).
  const modes = ['a', 'b', 'c', 'd', 'e', 'f'].flatMap(k => socialLife({state: st, hours: 24 * 30, seed: seed + k}).intentions.filter(i => i.npc === 'alla').map(i => i.mode));
  assert.ok(modes.length > 0 && modes.every(m => ['call', 'invite', 'message'].includes(m)), modes.join());
});

test('обиды на игрока переосмысляются по характеру: отходчивый смягчается, злопамятный ожесточается', () => {
  const {st, seed} = isolated(['alla', 'kirill']);
  setRel(st, 'alla', 'player', {resentment: 40, irritation: 30, sympathy: 45});
  setRel(st, 'kirill', 'player', {resentment: 40, irritation: 30});
  const life = socialLife({state: st, hours: 24 * 30, seed});
  assert.ok(sum(life, 'alla', 'player', 'resentment') < 0, 'Алла (прощает легко) смягчилась');
  assert.ok(sum(life, 'kirill', 'player', 'resentment') >= 0, 'Кирилл (злопамятен) не смягчается');
  // Непрощаемый поступок (permanent_on) не смягчается даже у отходчивого.
  const unforgivable = structuredClone(st);
  tuneP(unforgivable, 'alla', 'grudge', {permanent_on: ['betray']});
  unforgivable.history.alla = {player: {interactions: [{npc: 'alla', subject: 'player', acts: ['betray'], reaction: 'hurt', turn_seq: 1, scene_seq: 1}], boundary: {}, repairs: []}};
  assert.ok(sum(socialLife({state: unforgivable, hours: 24 * 30, seed}), 'alla', 'player', 'resentment') >= 0);
  // Смягчение не отменяет принятых решений: примирение не наступает само.
  const decided = structuredClone(st);
  decided.decisions = [{id: 'd1', npc: 'alla', subject: 'player', kind: 'no_contact', scope: 'durable', status: 'active', reopen: {permanent: false, min_amends_scenes: 2, max_resentment: 36, min_trust: 22}}];
  const l2 = socialLife({state: decided, hours: 24 * 30, seed});
  assert.ok(!l2.intentions.some(i => i.npc === 'alla'), 'решение «не общаться» держится');
  assert.ok(!(l2.decisions_revoked ?? []).length);
});

test('злопамятный NPC сам укрепляет решение и сообщает о разрыве; отходчивый может первым мириться', () => {
  const {st, seed} = isolated(['kirill']);
  setRel(st, 'kirill', 'player', {resentment: 70, irritation: 40, sympathy: 30});
  tuneP(st, 'kirill', 'attachments', [...(st.characters.kirill.personality.attachments ?? []), {to: 'player', strength: 0.5}]);
  const life = socialLife({state: st, hours: 24 * 3, seed});
  const d = life.decisions_created.find(x => x.npc === 'kirill' && x.subject === 'player');
  assert.equal(d?.kind, 'relationship_ended', 'решение принято самим NPC');
  assert.ok(d.reopen && typeof d.reopen.permanent === 'boolean', 'пересмотр — по личности, как у решений в сценах');
  assert.deepEqual(life.intentions.filter(i => i.npc === 'kirill').map(i => i.mode), ['end_relationship']);
  // Отходчивая Алла, переосмыслив ссору, может сама сделать шаг к примирению (не обязательно).
  const {st: s2, seed: seed2} = isolated(['alla']);
  setRel(s2, 'alla', 'player', {resentment: 45, irritation: 40, sympathy: 50});
  tuneP(s2, 'alla', 'temperament', {assertiveness: 0.9});
  const modes = Array.from({length: 12}, (_, k) => socialLife({state: s2, hours: 24 * 14, seed: seed2 + k}).intentions.filter(i => i.npc === 'alla').map(i => i.mode)).flat();
  assert.ok(modes.includes('reconcile'), modes.join());
  assert.ok(modes.every(m => ['reconcile', 'confront', 'message', 'invite', 'call'].includes(m)));
});

test('сожалеющий NPC сам извиняется перед игроком; решение за игрока не принимается', () => {
  const {st, seed} = isolated(['alla']);
  st.intentions = [{id: 'i1', npc: 'alla', kind: 'reconcile', about: 'player', priority: 3, status: 'active', disclosure: 'on_encounter', origin: 'revision:h1'}];
  const lives = Array.from({length: 6}, (_, k) => socialLife({state: st, hours: 24 * 3, seed: seed + k}));
  assert.ok(lives.some(l => l.intentions.some(i => i.npc === 'alla' && i.mode === 'apologize')));
  for (const l of lives) {
    assert.ok(!l.relation_deltas.some(d => d.npc === 'player'), 'чувства игрока не изменяются');
    assert.ok(!l.bonds.some(b => [b.a, b.b].includes('player')), 'согласие игрока не предполагается');
  }
});

test('с незнакомым игроком — только обыденный разговор и только при подтверждённом совместном присутствии', () => {
  const {st, seed} = isolated(['lera']);
  const together = structuredClone(st);
  together.scene = {...together.scene, present: [{id: 'player', distance: 'near'}, {id: 'lera', distance: 'near'}]};
  // Шанс заговорить считается за время, проведённое рядом (за период), а не за вызов: берём двое суток вместе.
  const near = Array.from({length: 12}, (_, k) => socialLife({state: together, hours: 48, seed: seed + k}).intentions.filter(i => i.npc === 'lera'));
  assert.ok(near.some(x => x.length), 'Лера может заговорить первой');
  for (const x of near) for (const i of x) { assert.equal(i.mode, 'small_talk'); assert.equal(i.disclosure, 'on_encounter'); }
  const apart = structuredClone(st);
  apart.scene = {...apart.scene, present: [{id: 'player', distance: 'near'}]};
  for (let k = 0; k < 12; k++) assert.deepEqual(socialLife({state: apart, hours: 48, seed: seed + k}).intentions.filter(i => i.npc === 'lera'), [], 'вдали незнакомые не обращаются');
});

test('отзывы других NPC меняют отношение к игроку в меру доверия к рассказчику; влечения отзывы не создают', () => {
  const run = trustInGleb => {
    const {st, seed} = isolated(['alla', 'gleb']);
    setRel(st, 'gleb', 'player', {resentment: 60, dislike: 50, sympathy: 10});
    setRel(st, 'alla', 'gleb', {trust: trustInGleb});
    return socialLife({state: st, hours: 24 * 20, seed});
  };
  const trusted = run(95), distrusted = run(0);
  assert.ok(trusted.social_events.some(e => e.kind === 'npc_opinion' && e.from === 'gleb' && e.to === 'alla' && e.about === 'player' && e.tone === 'bad'));
  assert.ok(sum(trusted, 'alla', 'player', 'dislike') > 0, 'Алла поверила Глебу');
  assert.ok(sum(distrusted, 'alla', 'player', 'dislike') < sum(trusted, 'alla', 'player', 'dislike'), 'словам того, кому не доверяют, верят меньше');
  for (const l of [trusted, distrusted]) assert.ok(!l.relation_deltas.some(d => d.subject === 'player' && (d.delta.attraction ?? 0) > 0));
});

test('ревность к игроку — по тем же правилам: из слуха, а не из скрытых поступков игрока', () => {
  const {st, seed} = isolated(['alla']);
  setRel(st, 'alla', 'player', {attraction: 75, sympathy: 70, trust: 50});
  setRel(st, 'alla', 'zoya', {trust: 80});
  // Скрытый поступок игрока, о котором Алла не знает, ни на что не влияет.
  st.world.facts.push({id: 'w1', proposition: {subject: 'player', predicate: 'romance', value: 'lera'}, source: 'turn:t0'});
  const quiet = socialLife({state: st, hours: 24, seed});
  assert.ok(!quiet.social_events.some(e => e.kind === 'npc_jealousy'));
  const m = new Mind(st);
  m.remember('alla', {kind: 'statement', claim: {subject: 'player', predicate: 'romance', value: 'lera'}, source: 'zoya', reliability: 0.8, circumstances: 'Зоя рассказала'});
  applyCognition(st, m.patch());
  const life = socialLife({state: st, hours: 24, seed});
  const j = life.social_events.find(e => e.kind === 'npc_jealousy' && e.from === 'alla');
  assert.ok(j && j.to === 'player' && j.about === 'lera' && !j.couple);
  assert.ok(sum(life, 'alla', 'player', 'irritation') > 0);
  assert.ok(!life.relation_deltas.some(d => d.npc === 'player'));
});

test('три недели без игрока: тоска, охлаждение, переосмысление ссор и собственная инициатива примирения (через движок)', () => {
  const ctx = liteSetup();
  const sc = liteScenario();
  const ch = id => sc.characters.find(c => c.id === id);
  // Перед отъездом игрок поссорился с Глебом (отходчив) и с Кириллом (злопамятен); Алла к нему неравнодушна.
  ch('gleb').relations.player = {...ch('gleb').relations.player, resentment: 40, irritation: 35, sympathy: 55};
  ch('kirill').relations.player = {...ch('kirill').relations.player, resentment: 45, irritation: 30};
  const summary = [];
  for (const id of ['trip-a', 'trip-b', 'trip-c', 'trip-d']) {
    const u = importLite(ctx, sc, {id});
    const st0 = structuredClone(state(ctx, u));
    scene(ctx, u, sc.scenes.road);
    const seen = [];
    for (let day = 0; day < 21; day++) {
      const r = advance(ctx, u, 24);
      // Рассказчик показывает пришедшие сообщения; ответ игрока — дело игрока (здесь он в дороге и не отвечает).
      for (const c of r.incoming_contacts) {
        seen.push(c);
        ctx.narrator('mark_contact', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), intention_id: c.intention_id, outcome: 'delivered'});
      }
    }
    const st = state(ctx, u);
    const was = (n) => relation(st0, n, 'player'), now = (n) => relation(st, n, 'player');
    assert.ok(now('alla').attraction < was('alla').attraction, `${id}: интерес Аллы остывает без встреч`);
    // Отходчивый Глеб может смягчиться, но не обязан (в отдельной вселенной может и не успеть); ожесточаться ему не свойственно.
    assert.ok(now('gleb').resentment <= was('gleb').resentment, `${id}: обида Глеба не растёт`);
    assert.ok(now('kirill').resentment >= was('kirill').resentment, `${id}: Кирилл не прощает сам собой`);
    for (const n of Object.keys(st.characters).filter(x => x !== 'player')) assert.ok(now(n).attraction <= was(n).attraction, `${id}: ${n} — влечение к игроку выросло само`);
    assert.deepEqual(st.relations.player ?? null, st0.relations.player ?? null, 'чувства игрока не тронуты');
    assert.ok(!st.bonds.some(b => [b.a, b.b].includes('player')));
    assert.ok(seen.length > 0, `${id}: кто-то сам выходит на связь`);
    for (const c of seen) assert.ok(c.hint && !('basis' in c), 'рассказчику — что делает NPC, без причин');
    summary.push({id, glebSoftened: now('gleb').resentment < was('gleb').resentment, glebReconciles: seen.some(c => c.from === 'gleb' && c.mode === 'reconcile'), modes: [...new Set(seen.map(c => c.mode))].sort()});
  }
  // Инициатива примирения возможна, но не обязательна: исход — вероятность из характера и обстоятельств.
  assert.ok(summary.some(s => s.glebSoftened), JSON.stringify(summary));
  assert.ok(summary.some(s => s.glebReconciles), JSON.stringify(summary));
  assert.ok(summary.every(s => !s.modes.includes('small_talk')), 'незнакомцы не пишут отсутствующему игроку');
});

test('нет гарантированных исходов: ни любви, ни примирения, ни прощения', () => {
  // Отходчивая Алла после ссоры: в одних прогонах сама мирится, в других — нет; обида не обнуляется сама.
  const {st, seed} = isolated(['alla']);
  setRel(st, 'alla', 'player', {resentment: 45, irritation: 40, sympathy: 50});
  tuneP(st, 'alla', 'temperament', {assertiveness: 0.9});
  const runs = Array.from({length: 24}, (_, k) => socialLife({state: st, hours: 24 * 14, seed: seed + ':g' + k}));
  const reconciles = runs.filter(l => l.intentions.some(i => i.mode === 'reconcile')).length;
  assert.ok(reconciles > 0 && reconciles < runs.length, `примирение в ${reconciles} из ${runs.length}`);
  assert.ok(runs.every(l => 45 + sum(l, 'alla', 'player', 'resentment') > 0), 'полного прощения «со временем» нет');
  // Взаимная симпатия между NPC не обязательно ведёт к паре; признание может быть отвергнуто.
  const {st: s2, seed: seed2} = isolated(['gleb', 'lera']);
  setRel(s2, 'gleb', 'lera', {sympathy: 80, attraction: 70, trust: 70});
  setRel(s2, 'lera', 'gleb', {sympathy: 80, attraction: 50, trust: 70});
  const pairs = Array.from({length: 12}, (_, k) => socialLife({state: s2, hours: 24 * 7, seed: seed2 + ':c' + k}));
  assert.ok(pairs.some(l => l.social_events.some(e => e.kind === 'npc_rejected')), 'отказ возможен');
  assert.ok(pairs.some(l => !l.bonds.some(b => b.status === 'active')), 'пара не гарантирована');
  // Признание игроку — только попытка: ни пары, ни изменения чувств игрока.
  const {st: s3, seed: seed3} = isolated(['lera']);
  setRel(s3, 'lera', 'player', {sympathy: 80, attraction: 80, trust: 70});
  const conf = Array.from({length: 12}, (_, k) => socialLife({state: s3, hours: 24 * 7, seed: seed3 + ':p' + k}));
  assert.ok(conf.some(l => l.intentions.some(i => i.mode === 'confess')));
  for (const l of conf) { assert.ok(!l.bonds.length); assert.ok(!l.relation_deltas.some(d => d.npc === 'player')); }
});
