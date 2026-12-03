// Самостоятельная социальная жизнь NPC между ходами (статьи 3, 6, 9, 11, 28, 29).
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {op, rev} from './helpers.mjs';
import {advance, importLite, liteScenario, liteSetup, scene} from './lite-helpers.mjs';
import {socialLife} from '../src/lite/life.js';
import {relation} from '../src/social/state.js';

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
});

test('к игроку не возникает притяжения само собой', () => {
  const ctx = liteSetup();
  const sc = liteScenario();
  const u = importLite(ctx, sc);
  const rel = () => Object.fromEntries(Object.keys(state(ctx, u).characters).filter(id => id !== 'player')
    .map(id => [id, ctx.engine.store.universe(u).state.relations[id]?.player ?? null]));
  const before = rel();
  trip(ctx, u, sc, 24 * 60);
  const st = state(ctx, u);
  for (const [id, r] of Object.entries(rel())) {
    assert.deepEqual(r, before[id], `${id}: отношение к игроку изменила не игра, а «жизнь»`);
  }
  assert.ok(!st.bonds.some(b => b.a === 'player' || b.b === 'player'));
  assert.ok(!st.social_log.some(e => ['npc_met', 'npc_bonding', 'npc_couple'].includes(e.kind) && [e.from, e.to].includes('player')));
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
    assert.ok(['message', 'invite', 'confront'].includes(c.mode));
    assert.ok(c.basis && typeof c.basis.sympathy === 'number', 'основание — сохранённые отношения');
  }
  // Незнакомые игроку (Нина, Лера, Павел) не обращаются к нему.
  for (const id of ['nina', 'lera', 'pavel']) assert.ok(!contacts.some(c => c.npc === id), id);
  // Рассказчик узнаёт об обращениях, а не о скрытой жизни.
  assert.deepEqual(r.incoming_contacts.map(c => c.intention_id).sort(), contacts.map(c => c.id).sort());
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
