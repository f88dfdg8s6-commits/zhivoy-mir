// v3.6: опасные события и смерть. Опасность — из зарегистрированного насилия, исход — от сервера, рассказчик только описывает.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {op, rev} from './helpers.mjs';
import {liteSetup, liteNarration} from './lite-helpers.mjs';
import {act, home, play, rel, state, wait, world, yard} from './lite-v36-helpers.mjs';
import {absMs} from '../src/lite/rules.js';
import {sceneStep} from '../src/lite/scene.js';
import {FATE, FORCE, HOURLY, LIMIT, applyPerils, comesToAid, grounds, harmAt, knowsFate, turnPerils} from '../src/lite/peril.js';

const HOUR = 3_600_000, seed = 'проба';
const setup = (id, o = {}) => { const ctx = liteSetup(), u = world(ctx, id, {keep: ['nina', 'vera', 'timur'], ...o}); yard(ctx, u, ['nina', 'vera']); return {ctx, u}; };
const strike = (state, from, to, n = 1, extra = {}) => turnPerils({state, seed, turnId: 't', actorId: from, acts: Array.from({length: n}, () => act('strike', to, state.characters[from].armed === 'firearm' ? 'стреляю' : 'бью')), reactions: [], observers: ['player', 'nina', 'vera'], ...extra});
const fell = p => Object.values(p?.statuses ?? {})[0];
/** Состояние, где id уже лежит: событие происшествия применено обычным путём. */
const down = (ctx, u, id, harm, status, place_id = 'yard') => ctx.engine.store && (s => { applyPerils(s, {records: [{id: 'x1', attacker: 'timur', target: id, at_ms: 0}], bodies: {[id]: {harm, at_ms: s.life ? s.clock.social_ms : 0, place_id, peril: 'x1', aided: false}}, statuses: {[id]: status}}); return s; })(structuredClone(state(ctx, u)));
const submit = (ctx, u, acts, o = {}) => ctx.narrator('submit_action', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: `p${op()}`.slice(0, 20), actor_id: 'player', duration_seconds: 5, player_text: acts.map(a => a.quote).join('. '), acts, ...o});
/** Бить, пока не упадёт: исход считает сервер. */
const beat = (ctx, u, who = 'nina', status = 'unconscious', max = 40) => { for (let i = 0; i < max; i++) { if (state(ctx, u).characters[who].status !== 'alive' || state(ctx, u).characters.player.status !== 'alive') break;
  if (!state(ctx, u).scene.present.some(p => p.id === who)) yard(ctx, u, [who, 'vera'], {id: `y${i}`}); play(ctx, u, [act('strike', who, `Бью ${who === 'nina' ? 'Нину' : state(ctx, u).characters[who].name} кулаком в ${i}-й раз`)]); } return state(ctx, u).characters[who].status; };

test('равенство: один и тот же удар по игроку и по NPC — одинаковый исход', () => {
  const {ctx, u} = setup('eq'), s = state(ctx, u);
  s.intentions.push({id: 'r1', npc: 'nina', kind: 'retaliate', about: 'player', status: 'active'});
  const tally = (from, to) => { const n = {hurt: 0, unconscious: 0, dead: 0}; for (let i = 0; i < 400; i++) { const p = turnPerils({state: s, seed: `z${i}`, turnId: 't', actorId: from, acts: Array.from({length: 5}, () => act('strike', to, 'бью')), reactions: [], observers: []}); n[p.records.at(-1).result]++; } return n; };
  const a = tally('player', 'nina'), b = tally('nina', 'player');
  assert.ok(a.unconscious > 100 && b.unconscious > 100, JSON.stringify([a, b])); assert.ok(Math.abs(a.unconscious - b.unconscious) < 60, JSON.stringify([a, b]));
});
test('иммунитета нет: вооружённый NPC с поводом может убить игрока; один удар кулаком не убивает никого', () => {
  const {ctx, u} = setup('kill', {patch: {nina: c => { c.armed = 'firearm'; c.personality.restraint.physical = 0.1; }}}), s = state(ctx, u);
  s.intentions.push({id: 'r1', npc: 'nina', kind: 'retaliate', about: 'player', status: 'active'});
  let dead = 0; for (let i = 0; i < 200; i++) dead += fell(strike(s, 'nina', 'player', 1, {seed: `k${i}`})) === 'dead' ? 1 : 0;
  assert.ok(dead > 20 && dead < 150, String(dead));
  for (let i = 0; i < 200; i++) assert.equal(fell(strike(s, 'player', 'vera', 1, {seed: `k${i}`})), undefined);
  assert.ok(FORCE.strike[1] < LIMIT.OUT);
});
test('повод: нападение NPC без записанного основания телесного исхода не имеет, сколько бы раз рассказчик его ни повторил', () => {
  const {ctx, u} = setup('noground'); assert.equal(grounds(state(ctx, u), 'nina', 'player'), null);
  for (let i = 0; i < 6; i++) play(ctx, u, [act('strike', 'player', 'Нина бьёт Максима ножом в сердце')], {actor: 'nina'});
  assert.equal(state(ctx, u).characters.player.status, 'alive'); assert.equal((state(ctx, u).perils ?? []).length, 0);
  assert.ok(Object.values(state(ctx, u).turns).at(-1).consequences.perils.unfounded.length);
});
test('повод: собственное решение NPC мстить или отбиваться — основание', () => {
  const {ctx, u} = setup('ground'), s = state(ctx, u);
  s.intentions.push({id: 'r1', npc: 'nina', kind: 'retaliate', about: 'player', status: 'active'});
  assert.equal(grounds(s, 'nina', 'player'), 'retaliation'); assert.equal(strike(s, 'nina', 'player').records.length, 1);
  s.intentions.at(-1).status = 'done'; assert.equal(grounds(s, 'nina', 'player'), null);
});
test('отпор: NPC бьёт в ответ своим решением, и игрок может проиграть драку', () => {
  const {ctx, u} = setup('resist'), s = structuredClone(state(ctx, u)); let lost = 0;
  for (let i = 0; i < 60; i++) { const q = structuredClone(s); for (let k = 0; k < 12 && q.characters.player.status === 'alive' && q.characters.nina.status === 'alive'; k++)
    applyPerils(q, turnPerils({state: q, seed: `f${i}`, turnId: 't', actorId: 'player', acts: [act('strike', 'nina', 'бью')], reactions: [{npc: 'nina', subject: 'player', reaction: 'physical_resistance'}], observers: []}));
    lost += q.characters.player.status !== 'alive' ? 1 : 0; }
  assert.ok(lost > 5 && lost < 55, String(lost));
});
test('оружие: слова о ноже ножа не создают; рассказчик не вводит вооружённого по ходу сцены', () => {
  const {ctx, u} = setup('arm'), s = state(ctx, u), p = turnPerils({state: s, seed, turnId: 't', actorId: 'player', acts: [act('strike', 'nina', 'бью её ножом')], reactions: [], observers: []});
  assert.equal(p.records[0].force, 'strike'); s.characters.player.armed = 'blade';
  assert.equal(turnPerils({state: s, seed, turnId: 't', actorId: 'player', acts: [act('strike', 'nina', 'бью её ножом')], reactions: [], observers: []}).records[0].force, 'blade');
  assert.equal(turnPerils({state: s, seed, turnId: 't', actorId: 'player', acts: [act('strike', 'nina', 'бью её кулаком')], reactions: [], observers: []}).records[0].force, 'strike');
  const c = structuredClone(state(ctx, u).characters.nina); delete c.initial_relations; delete c.status;
  assert.throws(() => ctx.narrator('introduce_character', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), character: {id: 'killer', name: 'Чужак', kind: 'npc', gender: 'м', armed: 'firearm', personality: {...c.personality, attachments: []}}}), e => /armed/.test(e.message));
});
test('исход не перебросить: другой id хода даёт тот же результат', () => {
  const {ctx, u} = setup('reroll'), s = state(ctx, u), of = turnId => turnPerils({state: s, seed, turnId, actorId: 'player', acts: [act('strike', 'nina', 'бью')], reactions: [], observers: []}).records[0].dealt;
  assert.equal(of('t1'), of('t2')); s.perils = [{}]; assert.notEqual(of('t1'), turnPerils({state: {...s, perils: []}, seed, turnId: 't1', actorId: 'player', acts: [act('strike', 'nina', 'бью')], reactions: [], observers: []}).records[0].dealt);
});
test('целиком: побои через MCP доводят до беспамятства; лежащий не действует, а очевидец знает', () => {
  const {ctx, u} = setup('mcp'); const st = beat(ctx, u); const s = state(ctx, u);
  const lying = ['nina', 'player'].find(x => s.characters[x].status !== 'alive'); assert.ok(lying, st);
  assert.ok(s.perils.length >= 3); assert.ok(s.bodies[lying].harm >= LIMIT.OUT);
  if (lying === 'player') assert.throws(() => play(ctx, u, [act('small_talk', 'vera', 'Привет')]), e => e.code === 'ACTOR_NOT_ALIVE');
  else assert.throws(() => play(ctx, u, [act('small_talk', 'nina', 'Привет')]), e => e.code === 'TARGET_NOT_ALIVE');
  const saw = s.perils.at(-1).observers.filter(x => x !== 'player' && x !== lying && s.characters[x].status === 'alive'); for (const o of saw) assert.ok(knowsFate(s, o, lying), o);
  assert.ok(!knowsFate(s, 'timur', lying), 'отсутствующий узнал сам собой'); assert.equal(ctx.owner('verify_integrity', {universe_id: u}).ok, true);
});
test('сознание и смерть: беспамятство проходит со временем, критическое без помощи — нет, с помощью — да', () => {
  const b = {harm: 70, at_ms: 0, aided: false};
  assert.equal(harmAt(b, 10 * HOUR), 70 - 10 * HOURLY.HEAL); assert.equal(harmAt({...b, harm: 85}, 10 * HOUR), 85 + 10 * HOURLY.WORSE); assert.equal(harmAt({...b, harm: 85, aided: true}, 10 * HOUR), 75);
  assert.equal(harmAt({...b, harm: LIMIT.CRITICAL}, HOUR), LIMIT.CRITICAL + HOURLY.WORSE);
});
/** Мир, где player лежит после происшествия: событие записано в журнал настоящим движком. */
function lying(id, harm, status, {place = 'yard', keep, patch} = {}) {
  const ctx = liteSetup(), u = world(ctx, id, {keep: keep ?? ['nina', 'vera'], patch}); if (place === 'yard') yard(ctx, u, []); else home(ctx, u);
  ctx.engine.mutate({id: 'owner', role: 'owner', universes: '*'}, {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u)}, (s, emit) => { emit('peril_period', {period: 0, perils: {origin: 'проба', perils: {records: [{id: 'x1', attacker: 'timur', target: 'player', kind: 'strike', force: 'strike', at_ms: 0, observers: []}], bodies: {player: {harm, at_ms: absMs(s), place_id: place, peril: 'x1', aided: false}}, statuses: {player: status}}}}); return {}; });
  return {ctx, u};
}
test('помощь может не прийти: в запертой комнате раненый умирает, и никто об этом не знает', () => {
  const {ctx, u} = lying('alone', 81, 'unconscious', {place: 'room', keep: ['nina', 'vera', 'zoya', 'timur', 'stas']}); wait(ctx, u, 72); const s = state(ctx, u);
  assert.equal(s.characters.player.status, 'dead'); assert.deepEqual(s.social_log.filter(e => ['npc_aided', 'npc_found'].includes(e.kind)), [], 'помог тот, кто не приходил'); assert.ok(!['nina', 'vera', 'zoya', 'timur', 'stas'].some(x => knowsFate(s, x, 'player')));
  const n = s.social_log.length; wait(ctx, u, 24 * 30); assert.ok(state(ctx, u).social_log.length > n + 20, `мир остановился: ${state(ctx, u).social_log.length - n}`); assert.equal(state(ctx, u).characters.player.status, 'dead');
  assert.equal(ctx.owner('verify_integrity', {universe_id: u}).ok, true);
});
test('спасение сменой сцены невозможно: лежащий не оказывается в другом месте, пока не придёт в себя', () => {
  const {ctx, u} = lying('move', 62, 'unconscious', {place: 'room'}); assert.throws(() => yard(ctx, u, ['nina'], {id: 'hospital'}), e => e.code === 'CANNOT_MOVE');
  wait(ctx, u, 48); yard(ctx, u, ['nina'], {id: 'later'}); assert.equal(state(ctx, u).scene.place_id, 'yard');
});
test('лёгкое беспамятство проходит само: человек приходит в себя, и это записывает сервер', () => {
  const {ctx, u} = lying('wake', 62, 'unconscious', {place: 'room'}); assert.equal(state(ctx, u).characters.player.status, 'unconscious');
  wait(ctx, u, 24 * 2); const s = state(ctx, u); assert.equal(s.characters.player.status, 'alive'); assert.ok(s.social_log.some(e => e.kind === 'came_round' && e.from === 'player'));
  play(ctx, u, [], {text: 'Поднимаюсь и осматриваюсь.'});
});
test('нашли: тело во дворе обнаруживает тот, кто там бывает; узнают только нашедшие и те, кому рассказали', () => {
  const {ctx, u} = lying('found', 100, 'dead', {keep: ['nina', 'vera', 'zoya', 'timur', 'stas']}); wait(ctx, u, 24 * 6); const s = state(ctx, u), found = s.social_log.filter(e => e.kind === 'npc_found').map(e => e.from);
  const know = ['nina', 'vera', 'zoya', 'timur', 'stas'].filter(x => knowsFate(s, x, 'player'));
  for (const x of know) if (!found.includes(x)) assert.ok(s.cognition.memories.some(m => m.npc === x && m.kind === 'statement' && m.claim.value === FATE.dead && m.source), `${x} знает без источника`);
  for (const x of know) assert.ok(!s.intentions.some(i => i.npc === x && i.about === 'player' && i.kind === 'contact_player' && i.created_ms > s.cognition.memories.find(m => m.npc === x && m.claim.value === FATE.dead)?.at_ms));
  assert.equal(new Set(found).size, found.length, 'одно тело находят один раз');
});
test('помогут или нет — по отношению: ненавидящий проходит мимо, решение одно на происшествие', () => {
  const {ctx, u} = setup('aid'), s = state(ctx, u), share = r => { s.relations.nina.player = {...rel(ctx, u, 'nina'), ...r}; let n = 0; for (let i = 0; i < 300; i++) n += comesToAid(s, 'z', 'nina', 'player', `x${i}`) ? 1 : 0; return n; };
  s.relations.nina ??= {}; const warm = share({sympathy: 90, resentment: 0, dislike: 0}), hate = share({sympathy: 5, resentment: 80, dislike: 70});
  assert.equal(hate, 0); assert.ok(warm > 100); assert.equal(comesToAid(s, 'z', 'nina', 'player', 'x1'), comesToAid(s, 'z', 'nina', 'player', 'x1'));
});
test('спасение словами: рассказчик не вылечит лежащего ходом за NPC, если тот решил не помогать', () => {
  const {ctx, u} = setup('saved'), s = down(ctx, u, 'player', 85, 'unconscious'); s.relations.nina = {player: {...rel(ctx, u, 'nina'), resentment: 90, dislike: 90}};
  const saved = who => turnPerils({state: s, seed, turnId: 't', actorId: who, acts: [act('rescue', 'player', 'перевязывает его', {outcome: 'succeeded'})], reactions: [], observers: []});
  assert.equal(saved('nina'), null); s.relations.nina.player = {...s.relations.nina.player, resentment: 0, dislike: 0, sympathy: 100}; s.characters.nina.personality.temperament.warmth = 1;
  assert.ok(['a', 'b', 'c', 'd', 'e', 'f'].some(z => turnPerils({state: s, seed: z, turnId: 't', actorId: 'nina', acts: [act('rescue', 'player', 'перевязывает его', {outcome: 'succeeded'})], reactions: [], observers: []})?.bodies.player.aided));
});
test('горе по отношению: близкий винит убийцу сильнее, чем чужой', () => {
  const {ctx, u} = setup('grief'), s = state(ctx, u); s.characters.vera.personality.attachments = [{to: 'nina', kind: 'подруга', strength: 0.9}];
  s.bodies = {nina: {harm: 79, at_ms: s.clock.social_ms ?? 0, place_id: 'yard', peril: 'x0', aided: false}};
  // Последний удар наносит игрок; итог проверяется на настоящем ходе ниже по той же функции.
  return import('../src/lite/peril.js').then(({shaken}) => { const near = {}, far = {}; shaken(s, 'vera', 'nina', 'player', near); s.characters.vera.personality.attachments = []; s.relations.vera = {...s.relations.vera, nina: {...rel(ctx, u, 'vera', 'nina'), sympathy: 30}}; shaken(s, 'vera', 'nina', 'player', far);
    assert.ok(near['vera→player'].delta.resentment > far['vera→player'].delta.resentment + 20); });
});
const tell = (ctx, u, acts, line) => { const res = submit(ctx, u, acts), id = res.turn_id, nar = liteNarration(ctx, u, res, {extra: [`*${line}*`]});
  return ctx.narrator('submit_narration', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: id, ...nar, commit: true}); };
test('рассказчик не убивает и не лишает сознания своими словами', () => {
  for (const [i, [line, code]] of [['Вера Лисицына умирает у забора.', 'death_unbacked'], ['Вера Лисицына теряет сознание.', 'faint_unbacked'], ['Ты погибаешь на месте.', 'death_unbacked'], ['Вера Лисицына словно мертва от скуки.', null], ['Вера Лисицына убита горем.', null], ['Отец Веры умер десять лет назад.', null], ['Вера Лисицына молчит о том, что брат погиб.', null], ['Отец умер, когда ты был мал.', null], ['Вера Лисицына медленно оседает и умирает.', 'death_unbacked'], ['Умирает Вера.', 'death_unbacked']].entries()) {
    const {ctx, u} = setup(`words${i}`), out = tell(ctx, u, [act('small_talk', 'nina', 'Говорю о погоде')], line);
    assert.equal(!!out.committed, code === null, line + JSON.stringify(out.violations ?? [])); if (code) assert.ok(out.violations.some(v => v.invariant === code), JSON.stringify(out.violations));
  }
});
test('рассказчик не отменяет исход: мёртвый не говорит и не оживает; смерть не вернуть и повторным происшествием', () => {
  const {ctx, u} = setup('undone'); ctx.owner('set_character_status', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), character_id: 'nina', status: 'dead', reason: 'исход'});
  assert.ok(knowsFate(state(ctx, u), 'vera', 'nina'), 'стоявшая рядом ничего не заметила'); assert.ok(!knowsFate(state(ctx, u), 'timur', 'nina'), 'отсутствующий узнал сам собой');
  const name = state(ctx, u).characters.nina.name, out = tell(ctx, u, [act('small_talk', 'vera', 'Говорю о погоде')], `${name} открывает глаза.`);
  assert.ok(!out.committed && out.violations.some(v => v.invariant === 'outcome_undone'), JSON.stringify(out));
  const s = structuredClone(state(ctx, u)); applyPerils(s, {records: [], bodies: {}, statuses: {nina: 'alive'}}); assert.equal(s.characters.nina.status, 'dead');
  assert.throws(() => ctx.narrator('set_character_status', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), character_id: 'nina', status: 'alive', reason: 'чудо'}), e => e.code === 'FORBIDDEN');
});
test('к лежащему не обращаются как ни в чём не бывало, и прошлогодний обморок — не известие о новом', () => {
  const {ctx, u} = lying('corpse', 100, 'dead', {keep: ['nina', 'vera']}); yard(ctx, u, ['nina', 'vera'], {id: 'yard2'}); const beside = state(ctx, u), from = state(ctx, u).social_log.length;
  wait(ctx, u, 24); const s = state(ctx, u); assert.ok(!s.social_log.slice(from).some(e => e.where === 'scene' && e.to === 'player' || ['told_player', 'player_overheard', 'npc_offered_aid'].includes(e.kind)));
  // Три часа рядом с телом: живому за это время говорят и предлагают, мёртвому — ни разу.
  const spoken = status => { let n = 0; for (let i = 0; i < 6; i++) { const q = structuredClone(beside); q.characters.player.status = status; q.relations.nina ??= {}; q.relations.nina.player = {...rel(ctx, u, 'nina'), trust: 90, sympathy: 90, resentment: 0};
    q.intentions.push({id: 'say', npc: 'nina', kind: 'contact_player', about: 'player', status: 'active', mode: 'visit', created_ms: 0});
    n += sceneStep({state: q, seed: `d${i}`, toMs: absMs(q) + 3 * HOUR, mode: 'turn'}).initiatives.filter(a => a.kind === 'approach').length; } return n; };
  assert.ok(spoken('alive') > 0, 'проверка пустая'); assert.equal(spoken('dead'), 0);
  assert.ok(knowsFate(s, 'nina', 'player')); s.bodies.player.slot = 'другой день'; assert.ok(!knowsFate(s, 'nina', 'player'));
});
test('вдовство: смерть размыкает пару для того, кто о ней знает; кто не знает — ждёт', async () => {
  const {partnerOf} = await import('../src/lite/hearts.js'), {ctx, u} = setup('widow'), s = structuredClone(state(ctx, u));
  s.bonds = [{kind: 'couple', a: 'nina', b: 'vera', status: 'active'}]; s.characters.nina.personality.attachments = []; s.characters.vera.personality.attachments = []; s.characters.nina.status = 'dead'; s.bodies = {nina: {slot: 'вечер'}};
  assert.equal(partnerOf(s, 'vera')?.id, 'nina'); s.cognition.memories.push({npc: 'vera', claim: {subject: 'nina', predicate: 'status', value: FATE.dead, slot: 'вечер'}}); assert.equal(partnerOf(s, 'vera'), null);
});
