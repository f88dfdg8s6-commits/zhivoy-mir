// v3.6, группа B: взаимность и забота. Намерение может не возникнуть, не исполниться, потерять основание; счётчика добра нет.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {op, rev} from './helpers.mjs';
import {relation} from '../src/social/state.js';
import {agendaPeriod} from '../src/lite/agenda.js';
import {liteSetup} from './lite-helpers.mjs';
import {WHOM, act, all, home, play, rel, set, state, sure, wait, world, yard} from './lite-v36-helpers.mjs';

const KEEP = ['vera', 'gleb', 'alla', 'timur', 'nina', 'stas'];
const rejects = (f, code) => assert.throws(f, e => e.code === code);
const RESCUE = t => act('rescue', t, `вытаскиваю ${WHOM[t][0]} из горящей машины`, {outcome: 'succeeded'});
const WARM = all(set('relations.player', {trust: 60, sympathy: 60, cooperation: 70}), set('personality.temperament.warmth', 0.9));
const COLD = all(set('relations.player', {trust: 20, sympathy: 15, resentment: 60, dislike: 50}), set('personality.temperament.warmth', 0.1));
const contacts = (ctx, u, npc) => state(ctx, u).intentions.filter(i => i.npc === npc && i.kind === 'contact_player');
const SEEDS = 8;

test('36-60 B-01: благодарность возникает по характеру — тёплый друг чаще холодного врага; врагу она вообще не навязана', () => {
  const ctx = liteSetup();
  const count = f => { let n = 0; for (let i = 0; i < SEEDS; i++) { const u = world(ctx, `th-${f === WARM}-${i}`, {keep: KEEP, patch: {nina: f}}); yard(ctx, u, ['nina']); play(ctx, u, [RESCUE('nina')]); if (contacts(ctx, u, 'nina').some(x => x.mode === 'thank')) n++; } return n; };
  const warm = count(WARM), cold = count(COLD);
  assert.ok(warm >= SEEDS / 2, `${warm}/${SEEDS}`);
  assert.equal(cold, 0);
});

test('36-61 B-01: без поступка, за попытку и за грубость благодарности и ответного добра нет', () => {
  const ctx = liteSetup();
  for (let i = 0; i < 5; i++) for (const [k, a] of Object.entries({talk: act('small_talk', 'nina', 'болтаю о погоде'), strike: act('strike', 'nina', 'бью Нину по щеке'), gift: act('gift', 'nina', 'дарю яблоко')})) {
    const u = world(ctx, `no-${k}-${i}`, {keep: KEEP, patch: {nina: WARM}});
    yard(ctx, u, ['nina']); play(ctx, u, [a]); home(ctx, u); wait(ctx, u, 24);
    assert.ok(!contacts(ctx, u, 'nina').some(x => ['thank', 'offer_help'].includes(x.mode)), k);
  }
});

test('36-62 NPC благодарит NPC и отвечает добром: намерение, предложение и сама помощь — разные события; без денег и вещей', () => {
  const ctx = liteSetup();
  let thanked = 0, offered = 0, repaid = 0;
  for (let i = 0; i < SEEDS; i++) {
    const u = world(ctx, `nn-${i}`, {keep: KEEP, patch: {nina: all(set('personality.temperament.warmth', 0.95), set('relations.timur', {trust: 70, sympathy: 70, cooperation: 80}))}});
    yard(ctx, u, ['nina', 'timur']);
    play(ctx, u, [RESCUE('nina')], {actor: 'timur'});
    assert.ok(!state(ctx, u).social_log.some(e => ['npc_thanked', 'npc_repaid'].includes(e.kind)), 'исполнено в момент возникновения');
    home(ctx, u); wait(ctx, u, 24 * 6);
    const log = state(ctx, u).social_log, st = state(ctx, u);
    const has = k => log.filter(e => e.kind === k && e.from === 'nina' && e.to === 'timur');
    thanked += has('npc_thanked').length; offered += has('npc_offered_help').length; repaid += has('npc_repaid').length;
    assert.ok(has('npc_thanked').length <= 1 && has('npc_repaid').length <= 1, 'бесконечная благодарность');
    if (has('npc_repaid').length) {
      assert.equal(has('npc_offered_help').length, 1, 'ответила, не предложив: основание — не благодарность');
      assert.ok(has('npc_offered_help')[0].period <= has('npc_repaid')[0].period);
      // Помощь в ответ — в том же периоде, что и её запись, и удавшаяся: «собралась помочь» обещания не исполняет.
      const d = st.deeds.find(x => x.actor === 'nina' && x.kind === 'help' && x.period === has('npc_repaid')[0].period);
      assert.ok(d, 'запись об ответной помощи без самого поступка'); assert.equal(d.outcome, 'succeeded'); assert.equal(d.beneficiary, 'timur'); assert.equal(st.obligations.find(o => o.act === 'help').status, 'fulfilled');
    }
  }
  assert.ok(thanked > 0 && offered > 0 && repaid > 0, JSON.stringify({thanked, offered, repaid}));
  assert.ok(repaid <= offered);
});

test('36-63 B-02: новая тяжёлая обида лишает благодарность основания', () => {
  const ctx = liteSetup();
  let n = 0;
  for (let i = 0; i < SEEDS; i++) {
    const u = world(ctx, `lost-${i}`, {keep: KEEP, patch: {nina: WARM}});
    yard(ctx, u, ['nina']); play(ctx, u, [RESCUE('nina')]);
    if (!contacts(ctx, u, 'nina').some(x => x.mode === 'thank')) continue;
    n++;
    sure(ctx, {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: `x${i}`, actor_id: 'player', duration_seconds: 5, player_text: 'предаю её, выдаю письма, бью', acts: [act('betray', 'nina', 'предаю её'), act('strike', 'nina', 'бью'), act('insult', 'nina', 'выдаю письма')]}, {odd: true});
    ctx.narrator('commit_turn', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: `x${i}`, fallback: true});
    home(ctx, u); wait(ctx, u, 24 * 2);
    const c = contacts(ctx, u, 'nina').find(x => x.mode === 'thank');
    assert.equal(c.status, 'cancelled', c.outcome); assert.equal(c.contact_status, 'cancelled');
  }
  assert.ok(n > 0);
});

test('36-64 B-03: обращение к игроку — замысел, попытка, доставка, ответ; непоказанное истекает и след остаётся', () => {
  const ctx = liteSetup();
  let u, c;
  for (let i = 0; !c && i < 10; i++) { u = world(ctx, `ct-${i}`, {keep: KEEP, patch: {nina: WARM}}); yard(ctx, u, ['nina']); play(ctx, u, [RESCUE('nina')], {seconds: 0}); home(ctx, u); c = contacts(ctx, u, 'nina').find(x => x.mode === 'thank' && x.status === 'active'); }
  const mark = outcome => ctx.narrator('mark_contact', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), intention_id: c.id, outcome});
  const seen = () => ctx.narrator('get_turn_context', {universe_id: u});
  const inc = seen().incoming_contacts.find(x => x.intention_id === c.id);
  assert.equal(inc.status, 'planned'); assert.match(inc.regarding, /спасение/);
  rejects(() => mark('answered'), 'NOT_FOUND');
  mark('attempted');
  assert.equal(seen().incoming_contacts.find(x => x.intention_id === c.id)?.status, 'attempted', 'недоставленное пропало');
  mark('delivered'); mark('answered');
  const x = state(ctx, u).intentions.find(i => i.id === c.id);
  assert.deepEqual(x.contact_log.map(l => l.status), ['planned', 'attempted', 'delivered', 'answered']);
  const h = seen().contact_history.find(q => q.intention_id === c.id);
  assert.equal(h.status, 'answered'); assert.ok(!('basis' in h));
  rejects(() => mark('delivered'), 'NOT_FOUND');
  const u2 = world(ctx, 'ct-exp', {keep: KEEP, patch: {nina: WARM}});
  yard(ctx, u2, ['nina']); play(ctx, u2, [act('promise', 'nina', 'Вернусь через полчаса', {promise: {kind: 'return', due_in_minutes: 30}})]); home(ctx, u2); wait(ctx, u2, 24 * 6);
  const old = contacts(ctx, u2, 'nina').filter(i => ['worry', 'remind'].includes(i.mode));
  assert.equal(old.length, 1); assert.equal(old[0].contact_status, 'expired');
});

test('36-65 забота: близкий проведывает больного, если знает и свободен; чужой, не знающий и сам больной — нет', () => {
  const ctx = liteSetup();
  const ill = {subject: 'stas', predicate: 'unwell', value: 'слёг с температурой'};
  let visits = 0;
  for (let i = 0; i < SEEDS; i++) {
    const u = world(ctx, `ill-${i}`, {keep: KEEP, patch: {vera: set('personality.temperament.warmth', 0.9), timur: set('relations.stas', {sympathy: 20})}});
    ctx.owner('world_observation', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), npc_ids: ['vera', 'timur'], proposition: ill});
    wait(ctx, u, 120);
    const v = state(ctx, u).social_log.filter(e => e.kind === 'npc_visited' && e.to === 'stas');
    visits += v.filter(e => e.from === 'vera').length;
    assert.ok(!v.some(e => e.from === 'timur'), 'навестил тот, кому безразличен');
    for (const e of v) assert.ok(state(ctx, u).cognition.memories.some(m => m.npc === e.from && m.claim.predicate === 'unwell'), 'навестил, не зная о болезни');
    const own = v.filter(e => e.from === 'vera').map(e => e.period);
    for (let k = 1; k < own.length; k++) assert.ok(own[k] - own[k - 1] >= 6, `визиты каждый период: ${own}`);
  }
  assert.ok(visits > 0);
  const u = world(ctx, 'ill-none', {keep: KEEP}); wait(ctx, u, 72);
  assert.ok(!state(ctx, u).social_log.some(e => e.kind === 'npc_visited'));
});

test('36-65а забота держится на вестях: однажды простудившегося не навещают вечно; новая болезнь — новый повод', () => {
  const ctx = liteSetup(), news = (u, value) => ctx.owner('world_observation', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), npc_ids: ['vera'], proposition: {subject: 'stas', predicate: 'unwell', value}});
  let first = 0, second = 0;
  for (let i = 0; i < 6; i++) {
    const u = world(ctx, `ill-long-${i}`, {keep: KEEP, patch: {vera: set('personality.temperament.warmth', 0.9)}});
    const visits = () => state(ctx, u).social_log.filter(e => e.kind === 'npc_visited' && e.from === 'vera' && e.to === 'stas');
    const start = state(ctx, u).clock.social_hours, day = e => (e.period * 8 - 8 - start) / 24;
    news(u, 'простуда'); wait(ctx, u, 24 * 60);
    const a = visits(); first += a.length;
    assert.ok(a.length <= 8 && a.every(e => day(e) <= 18), `через месяц после простуды всё ещё навещает: ${a.map(day)}`);
    news(u, 'сломана рука'); wait(ctx, u, 24 * 12); second += visits().length - a.length;
  }
  assert.ok(first > 0 && second > 0, `${first}, ${second}`);
});

test('36-66 занятый в сцене игрока весь период не навещает и не исполняет обещанного где-то ещё', () => {
  const ctx = liteSetup();
  for (let i = 0; i < 5; i++) {
    const u = world(ctx, `busy-${i}`, {keep: KEEP, start: '2026-05-02T00:00', patch: {vera: all(set('personality.temperament.warmth', 1), set('personality.social.sociability', 1))}});
    ctx.owner('world_observation', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), npc_ids: ['vera'], proposition: {subject: 'stas', predicate: 'unwell', value: 'болен'}});
    ctx.narrator('set_scene', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), scene: {id: 'shift', title: 'Смена', publicness: 'public', noise: 0.2, location: 'Двор', place_id: 'yard', present: [{id: 'player', distance: 'near'}, {id: 'vera', distance: 'near', role: 'staff'}]}});
    wait(ctx, u, 24);
    assert.ok(!state(ctx, u).social_log.some(e => e.kind === 'npc_visited'));
  }
});

test('36-67 хорошая слава: благодарный рассказывает о человеке при встречах, один раз одному и тому же, и не самому герою', () => {
  const ctx = liteSetup();
  let praise = 0;
  for (let i = 0; i < SEEDS; i++) {
    const u = world(ctx, `pr-${i}`, {patch: {gleb: all(set('relations.player', {trust: 70, sympathy: 80, cooperation: 70}), set('personality.temperament.warmth', 0.9), set('personality.cognition.discretion', 0.1))}});
    yard(ctx, u, ['gleb']); play(ctx, u, [RESCUE('gleb')]); home(ctx, u); wait(ctx, u, 24 * 4);
    const t = state(ctx, u).social_log.filter(e => e.kind === 'npc_told' && e.from === 'gleb' && e.subject === 'player' && e.predicate === 'did');
    praise += t.filter(e => e.why === 'praise').length;
    assert.equal(new Set(t.map(e => `${e.to}|${e.key}`)).size, t.length, 'повторил тому же');
    assert.ok(!t.some(e => e.to === 'player'));
  }
  assert.ok(praise > 0);
});

test('36-68 помощь игрока не меняет чувств тех, кто о ней не узнал', () => {
  const ctx = liteSetup();
  for (let i = 0; i < 5; i++) {
    const u = world(ctx, `iso-${i}`, {keep: KEEP});
    yard(ctx, u, ['nina']); play(ctx, u, [RESCUE('nina')]); home(ctx, u); wait(ctx, u, 24);
    const st = state(ctx, u), id = st.deeds[0].id;
    const know = new Set(st.cognition.memories.filter(m => m.claim.deed_id === id).map(m => m.npc));
    for (const npc of Object.keys(st.deeds[0].appraisals)) assert.ok(know.has(npc), npc);
    for (const x of st.intentions.filter(q => q.deed_id === id)) assert.ok(know.has(x.npc), `${x.npc} действует по тому, чего не знает`);
  }
});

test('36-69 журнал воспроизводится: состояние пересчитывается из событий без расхождений', () => {
  const ctx = liteSetup(), u = world(ctx, 'replay');
  yard(ctx, u, ['nina', 'vera', 'gleb']);
  play(ctx, u, [RESCUE('nina'), act('promise', 'nina', 'Вернусь через полчаса', {promise: {kind: 'return', due_in_minutes: 30}}), act('refuse_help', 'gleb', 'отмахиваюсь от него')]);
  home(ctx, u); wait(ctx, u, 24 * 7); yard(ctx, u, ['nina'], {id: 'b'}); wait(ctx, u, 9);
  const v = ctx.owner('verify_integrity', {universe_id: u});
  assert.ok(v.ok && v.replay_matches_snapshot, JSON.stringify(v));
});

test('36-70 обида, переросшая благодарность, отменяет её и без решения о разрыве; слабая обида — нет', () => {
  const ctx = liteSetup(), u = world(ctx, 'outgrown', {keep: KEEP, patch: {nina: WARM}});
  home(ctx, u); wait(ctx, u, 9);
  const st = state(ctx, u);
  const close = resentment => {
    const s = structuredClone(st);
    s.deeds = [{id: 'x', actor: 'player', beneficiary: 'nina', kind: 'rescue', good: true, outcome: 'succeeded', weight: 5, appraisals: {nina: {gratitude: 0.6}}}];
    s.intentions.push({id: 'i-x', npc: 'nina', kind: 'contact_player', mode: 'thank', about: 'player', status: 'active', deed_id: 'x', disclosure: 'message', priority: 2, created_seq: 0, created_ms: (s.life.cursor + 1) * 8 * 3_600_000, basis: {}});
    (s.relations.nina ??= {}).player = {...relation(s, 'nina', 'player'), resentment};
    return agendaPeriod({state: s, seed: 's', period: s.life.cursor + 1}).intentions_done.find(d => d.id === 'i-x');
  };
  assert.equal(close(90)?.outcome, 'обида перевесила благодарность');
  assert.ok(!close(20) || close(20).status !== 'cancelled');
});
