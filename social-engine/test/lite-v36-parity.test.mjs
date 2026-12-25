// Независимый аудит, §16: одинаковые поступки игрока и NPC при одинаковых обстоятельствах; пассивная «броня» игрока.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {liteSetup} from './lite-helpers.mjs';
import {act, play, set, state, wait, world, yard} from './lite-v36-helpers.mjs';
import {CASES, consentShare, measure} from '../tools/parity.mjs';
import {run} from '../tools/social-sim.mjs';

for (const name of Object.keys(CASES)) test(`равноправие: ${name} — одинаковые последствия, кто бы ни был исполнителем`, () => {
  // Отклик на флирт отчасти случаен для каждой пары: три мира сравнивать точно нельзя, поэтому миров больше, а раздражение — с допуском.
  const flirt = name === 'флирт', p = measure(name, 'player', flirt ? 40 : 3), n = measure(name, 'gleb', flirt ? 40 : 3);
  if (flirt) { assert.ok(Math.abs(p.irritation - n.irritation) < 0.3, `${p.irritation} и ${n.irritation}`); p.irritation = n.irritation; }
  assert.deepEqual(p, n);
  if (name !== 'флирт') assert.ok(Object.values(p).some(v => v !== 0), 'поступок вообще что-то меняет'); // отклик на флирт у трети пар нулевой
});
test('равноправие: на приглашение, поцелуй и пару решают чувства и границы, а не то, игрок ли зовёт', () => {
  const warm = {romance: 45, attraction: 40, attachment: 40, love: 20, trust: 60, sympathy: 65}, cold = {romance: 5, attraction: 0, attachment: 5, love: 0, trust: 50, sympathy: 50};
  for (const step of ['date', 'kiss', 'relationship']) {
    const p = consentShare(step, 'player', warm), n = consentShare(step, 'gleb', warm);
    assert.ok(Math.abs(p - n) < 0.12, `${step}: игроку «да» в ${p}, NPC — в ${n}`);
    assert.equal(consentShare(step, 'player', cold), 0, `${step}: без чувств согласия нет`); assert.equal(consentShare(step, 'gleb', cold), 0);
  }
  const p = consentShare('date', 'player', {romance: 22, attraction: 15, sympathy: 55}), n = consentShare('date', 'gleb', {romance: 22, attraction: 15, sympathy: 55});
  assert.ok(p > 0.05 && p < 0.95 && Math.abs(p - n) < 0.12, `на границе: ${p} и ${n}`);
});
test('броня: обида на игрока без новых событий не проходит за месяц, а решение не общаться остаётся в силе', () => {
  const ctx = liteSetup(), u = world(ctx, 'arm', {keep: ['nina'], patch: {nina: set('relations.player', {trust: 40, sympathy: 40})}}); yard(ctx, u, ['nina']);
  play(ctx, u, [act('strike', 'nina', 'бью Нину по лицу'), act('spit', 'nina', 'плюю на неё')]);
  const r = () => state(ctx, u).relations.nina.player, before = {...r()}, dec = () => state(ctx, u).decisions.filter(d => d.npc === 'nina' && d.subject === 'player' && d.active !== false).length;
  const had = dec(); assert.ok(before.resentment >= 20 && had > 0);
  ctx.narrator('set_scene', {operation_id: 'arm-room', universe_id: u, expected_revision: ctx.engine.store.universe(u).revision, scene: {id: 'alone', title: 'У себя', publicness: 'private', noise: 0.1, location: 'Комната игрока', place_id: 'room', present: [{id: 'player', distance: 'near'}]}});
  wait(ctx, u, 24 * 30);
  assert.ok(r().resentment >= before.resentment * 0.8, `обида держится: ${before.resentment} → ${r().resentment}`);
  assert.ok(r().trust <= before.trust + 1, 'доверие само не вернулось');
  assert.equal(dec(), had);
});
test('броня: игрок не центр мира — без него NPC живут друг с другом, и пары возникают не ради него', async () => {
  const r = await run({profile: 'isolated', seed: 0, days: 45}), e = r.snapshots.at(-1).events;
  assert.ok(e.among_npcs > 100);
  assert.equal(e.npc_contacts_player ?? 0, 0, 'незнакомому игроку никто не пишет');
});
