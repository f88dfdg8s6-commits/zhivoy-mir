// Независимый аудит, §16: одинаковые поступки игрока и NPC при одинаковых обстоятельствах; пассивная «броня» игрока.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {liteSetup} from './lite-helpers.mjs';
import {act, play, set, state, wait, world, yard} from './lite-v36-helpers.mjs';
import {CASES, measure} from '../tools/parity.mjs';
import {run} from '../tools/social-sim.mjs';

for (const name of Object.keys(CASES)) test(`равноправие: ${name} — одинаковые последствия, кто бы ни был исполнителем`, () => {
  const p = measure(name, 'player', 3), n = measure(name, 'gleb', 3);
  assert.deepEqual(p, n);
  if (name !== 'флирт') assert.ok(Object.values(p).some(v => v !== 0), 'поступок вообще что-то меняет'); // отклик на флирт у трети пар нулевой
});
test('броня: обида на игрока без новых событий не проходит за месяц, а решение не общаться остаётся в силе', () => {
  const ctx = liteSetup(), u = world(ctx, 'arm', {keep: ['nina'], patch: {nina: set('relations.player', {trust: 40, sympathy: 40})}}); yard(ctx, u, ['nina']);
  play(ctx, u, [act('strike', 'nina', 'бью её по лицу'), act('spit', 'nina', 'плюю на неё')]);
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
