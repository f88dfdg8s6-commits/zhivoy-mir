// Вопросы повторного аудита: движок не знает, что игрок — главный герой. Здесь то, что движок считает сам. Бой, имущество и
// сознательное предательство он не моделирует — см. docs/AUDIT_V36.md, «Вопросы повторного аудита».
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {op, rev} from './helpers.mjs';
import {FATE} from '../src/lite/peril.js';
import {liteSetup} from './lite-helpers.mjs';
import {WHOM, act, home, play, rel, state, wait, world, yard} from './lite-v36-helpers.mjs';
import {decide} from '../src/lite/hearts.js';

const npcs = s => Object.values(s.characters).filter(c => c.kind === 'npc').map(c => c.id);
test('ненависть: преданная и избитая за год без встреч не прощает и решения не меняет', () => {
  const ctx = liteSetup(), u = world(ctx, 'hate', {keep: ['nina', 'vera']}); yard(ctx, u, ['nina', 'vera']);
  play(ctx, u, [act('betray', 'nina', 'сдаю Нину хозяину')]); play(ctx, u, [act('strike', 'nina', 'бью Нину по лицу')]); home(ctx, u);
  const before = rel(ctx, u, 'nina').resentment; wait(ctx, u, 24 * 180); wait(ctx, u, 24 * 185);
  assert.ok(before >= 30 && rel(ctx, u, 'nina').resentment >= before, `${before} → ${rel(ctx, u, 'nina').resentment}`);
  assert.ok(state(ctx, u).decisions.some(d => d.npc === 'nina' && d.subject === 'player' && d.kind === 'no_contact'));
});
test('соперник: при тех же чувствах к игроку женщина, которая любит другого, отказывает', () => {
  const adult = c => { c.age = 30; c.gender = 'male'; }, ctx = liteSetup();
  const u = world(ctx, 'rival', {keep: ['nina', 'gleb'], patch: {player: adult, gleb: adult, nina: c => { c.age = 30; c.personality.attachments = []; Object.assign(c.personality.social, {romance_openness: 0.7, desire: 0.7, interested_in: ['male'], attracted_to: ['male']}); }}});
  const share = taken => { const s = structuredClone(state(ctx, u)), love = {romance: 80, love: 80, attachment: 80, trust: 80, sympathy: 85};
    s.relations.nina = {player: {...rel(ctx, u, 'nina'), romance: 35, attraction: 30, attachment: 30, love: 10, trust: 60, sympathy: 65}, gleb: {...rel(ctx, u, 'nina', 'gleb'), ...(taken ? love : {})}};
    if (taken) (s.bonds ??= []).push({id: 'b1', kind: 'couple', a: 'gleb', b: 'nina', status: 'active', since_tick: 0, since_period: 0});
    let yes = 0; for (let i = 0; i < 200; i++) yes += decide({state: s, seed: `c${i}`, npc: s.characters.nina, from: 'player', step: 'date'}).answer === 'accepted' ? 1 : 0; return yes / 200; };
  assert.ok(share(false) > 0.9); assert.equal(share(true), 0);
});
test('одиночество: обидев всех, игрок остаётся один — никто не идёт мириться и не пишет по-дружески; остаются только претензии', () => {
  const ctx = liteSetup(), u = world(ctx, 'alone', {}), all = npcs(state(ctx, u));
  for (const id of all) { yard(ctx, u, [id], {id: `y-${id}`}); for (const a of [act('betray', id, `сдаю ${WHOM[id]?.[0] ?? 'тебя'} хозяину`), act('strike', id, 'бью по лицу')]) play(ctx, u, [a]); }
  home(ctx, u); const n = state(ctx, u).social_log.length; wait(ctx, u, 24 * 60); const s = state(ctx, u), l = s.social_log.slice(n).filter(e => e.kind === 'npc_contacts_player');
  assert.equal(all.length, 10); assert.ok(all.every(id => rel(ctx, u, id).trust < 10));
  assert.deepEqual(l.filter(e => e.mode !== 'confront'), [], 'обидчику дарят прощение');
  assert.ok(s.social_log.slice(n).some(e => e.from !== 'player' && e.to !== 'player'), 'между собой они живут дальше');
});
test('секрет: доверенное знакомой расходится без ведома игрока', () => {
  const ctx = liteSetup(); let leaked = 0;
  for (let i = 0; i < 4; i++) { const u = world(ctx, `sec${i}`, {}); yard(ctx, u, ['nina']);
    ctx.owner('world_observation', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), npc_ids: ['nina'], proposition: {subject: 'player', predicate: 'did', value: 'украл кассу', concerns: ['player']}});
    home(ctx, u); wait(ctx, u, 24 * 45); leaked += state(ctx, u).cognition.memories.some(m => m.claim.value === 'украл кассу' && m.npc !== 'nina') ? 1 : 0; }
  assert.ok(leaked > 0);
});
test('помощь не пришла: обещанное игроку NPC само собой не исполняется и помощью не становится', () => {
  const ctx = liteSetup(), u = world(ctx, 'nohelp', {keep: ['nina', 'vera']}); yard(ctx, u, ['nina', 'vera']);
  play(ctx, u, [act('promise', 'player', 'Максим, обещаю, завтра починю тебе кран', {promise: {kind: 'do', what: 'починить кран', due_in_minutes: 1440}})], {actor: 'nina'});
  const o = () => state(ctx, u).obligations.find(x => x.from === 'nina' && x.to === 'player'); assert.ok(o()); home(ctx, u); wait(ctx, u, 24 * 14);
  assert.ok(!o().status.startsWith('fulfilled'), o().status); assert.ok(['overdue', 'broken'].includes(o().status), o().status);
  assert.ok(!(state(ctx, u).deeds ?? []).some(d => d.actor === 'nina' && d.beneficiary === 'player'));
});
test('смерть игрока: мир живёт дальше, знающие о ней мёртвому не пишут, действовать он не может, рассказчик его не оживит', () => {
  const ctx = liteSetup(), u = world(ctx, 'dead', {}); yard(ctx, u, ['nina', 'vera']);
  const status = (who, st) => who('set_character_status', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), character_id: 'player', status: st, reason: 'исход сцены'});
  status(ctx.owner, 'dead'); const n = state(ctx, u).social_log.length; wait(ctx, u, 24 * 30); const l = state(ctx, u).social_log.slice(n);
  assert.ok(l.length > 100);
  // О смерти узнают, увидев или услышав; кто не знает, может написать — и это не всеведение, а его отсутствие.
  const s = state(ctx, u), knew = x => s.cognition.memories.find(m => m.npc === x && m.claim.subject === 'player' && m.claim.value === FATE.dead);
  assert.ok(knew('nina') && knew('vera'), 'бывшие рядом не заметили');
  for (const e of l.filter(q => q.to === 'player')) { const m = knew(e.from); assert.ok(!m || (e.period ?? Infinity) * 8 * 3_600_000 <= m.at_ms + 8 * 3_600_000 || m.at_ms === undefined, `${e.from} знает и всё равно пишет`); }
  assert.ok(!l.some(e => e.to === 'player' && ['nina', 'vera'].includes(e.from) && e.period > l.find(q => q.kind === 'npc_found')?.period), 'очевидцы пишут мёртвому');
  assert.throws(() => play(ctx, u, [act('small_talk', 'nina', 'Привет')]), e => e.code === 'ACTOR_NOT_ALIVE'); assert.throws(() => status(ctx.narrator, 'alive'), e => e.code === 'FORBIDDEN');
});
