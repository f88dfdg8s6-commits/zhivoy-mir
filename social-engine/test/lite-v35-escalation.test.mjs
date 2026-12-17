// v3.5, правки Б: тяжёлая эскалация и свидетели (находки 17–18, docs/LITE_V35_FIX_PLAN.md, раздел Б).
// Только правила lite-3.5; lite-3.4 и lite-3.3 не меняются (35-73). Тесты проверяют запреты и монотонность,
// а не доли: коэффициенты реализации не подгоняются под числа в тестах.
// Зёрна — разные вселенные (зерно хода выводится из идентификатора вселенной). Пары профилей сравниваются на одних зёрнах.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {op, rev} from './helpers.mjs';
import {ACT, ALLOWED_A2, ALLOWED_A3, GENERATOR_YARD, PEACEFUL, SEQUENCES, WITNESS_ALLOWED, brawlScene, brief, hit, importWorld, runSequence} from './lite-v35-escalation-helpers.mjs';
import {liteScenario, liteSetup} from './lite-helpers.mjs';

const N = 24;
const BASE = JSON.parse(readFileSync(new URL('./fixtures/v35-escalation-baseline.json', import.meta.url), 'utf8'));

/** Тимур разных характеров: исходный (как в живой проверке), сдержанный и спокойный, горячий. */
const PROFILES = {
  base: {},
  calm: {temperament: {volatility: 0.2, patience: 0.8, assertiveness: 0.3, warmth: 0.6, impulsivity: 0.2}, restraint: 0.95},
  hot: {temperament: {volatility: 0.9, patience: 0.2, assertiveness: 0.9, warmth: 0.3, impulsivity: 0.9}, restraint: 0.2}
};

/** Один ход с заданными актами на N зёрнах; opts — сцена и характер Тимура. */
function oneTurn(acts, {prefix, timur, scene = {}} = {}) {
  const ctx = liteSetup();
  const out = [];
  for (let i = 0; i < N; i++) {
    const u = importWorld(ctx, `${prefix}-${i}`, {timur});
    brawlScene(ctx, u, scene);
    out.push(hit(ctx, u, 't1', acts));
  }
  return out;
}
const share = (runs, kinds) => runs.filter(h => kinds.has(h.target?.reaction)).length / runs.length;

test('35-65 удар: ни одной мирной реакции ни у одного характера, ни на одном зерне; только драка, зов на помощь или уход', () => {
  for (const [name, timur] of Object.entries(PROFILES)) {
    for (const h of oneTurn([ACT.strike], {prefix: `s-${name}`, timur})) {
      assert.ok(h.target, 'Тимур отвечает');
      assert.ok(!PEACEFUL.has(h.target.reaction), `${name}: «${h.target.reaction}» после удара`);
      assert.ok(ALLOWED_A3.has(h.target.reaction), `${name}: «${h.target.reaction}» — не из допустимых при A3`);
    }
  }
});

test('35-66 публичное унижение (сорвать одежду при свидетелях) — уровень A3; без свидетелей — A2, но тоже без мирных реакций', () => {
  for (const h of oneTurn([ACT.pants], {prefix: 'pub'})) assert.ok(ALLOWED_A3.has(h.target.reaction), `при свидетелях: «${h.target.reaction}»`);
  for (const h of oneTurn([ACT.pants], {prefix: 'priv', scene: {nina: null, publicness: 'private'}})) {
    assert.ok(!PEACEFUL.has(h.target.reaction), `без свидетелей: «${h.target.reaction}»`);
    assert.ok(ALLOWED_A2.has(h.target.reaction));
  }
});

const FIGHT = new Set(['physical_resistance']);
const FLEE = new Set(['call_help', 'withdraw']);

test('35-67 монотонность драки: напористость и сила — не меньше драк; сдержанность — не больше', () => {
  const pairs = [
    ['напористость', {temperament: {assertiveness: 0.3}}, {temperament: {assertiveness: 0.9}}, false],
    ['сдержанность (обратная)', {restraint: 0.9}, {restraint: 0.2}, false],
    ['сила (physique)', {physique: 0.2}, {physique: 0.9}, true]
  ];
  for (const [what, lo, hi, strict] of pairs) {
    const a = share(oneTurn([ACT.strike, ACT.shove], {prefix: 'm', timur: lo}), FIGHT);
    const b = share(oneTurn([ACT.strike, ACT.shove], {prefix: 'm', timur: hi}), FIGHT);
    assert.ok(b >= a, `${what}: доля драки ${b} < ${a}`);
    if (strict) assert.ok(b > a, `${what}: поле не влияет на выбор (${a} = ${b})`);
  }
});

test('35-68 монотонность ухода и зова на помощь: слабее и боязливее — не реже', () => {
  const weak = share(oneTurn([ACT.strike, ACT.shove], {prefix: 'f', timur: {physique: 0.2}}), FLEE);
  const strong = share(oneTurn([ACT.strike, ACT.shove], {prefix: 'f', timur: {physique: 0.9}}), FLEE);
  assert.ok(weak > strong, `слабый уходит/зовёт не чаще сильного: ${weak} против ${strong}`);
  const fear = [{id: 'violence', triggers: ['strike', 'shove'], weight: 0.9}];
  const afraid = share(oneTurn([ACT.strike, ACT.shove], {prefix: 'g', timur: {fears: fear}}), FLEE);
  const fearless = share(oneTurn([ACT.strike, ACT.shove], {prefix: 'g', timur: {fears: []}}), FLEE);
  assert.ok(afraid >= fearless, `страх не повышает уход/зов: ${afraid} против ${fearless}`);
});

test('35-69 эскалация как в живой проверке: ни в одном из трёх ходов нет мирной реакции, в том числе в словесном втором', () => {
  const ctx = liteSetup();
  const runs = runSequence(ctx, {prefix: 'live', seeds: N, rules: 'lite-3.5', sequence: SEQUENCES.escalation});
  for (const [i, turns] of runs.entries()) turns.forEach((t, k) => assert.ok(!PEACEFUL.has(t.target), `зерно ${i}, ход ${k + 1}: «${t.target}»`));
  for (const turns of runs) assert.ok(ALLOWED_A3.has(turns[2].target), `публичное унижение: «${turns[2].target}»`);
});

test('35-70 свидетель, прекративший разговор с игроком, видит удар — реагирует обязательно, и при повторе тоже', () => {
  const ctx = liteSetup();
  let reached = 0;
  for (let i = 0; i < N; i++) {
    const u = importWorld(ctx, `w-${i}`);
    brawlScene(ctx, u);
    let ended = false;
    for (let k = 0; k < 4 && !ended; k++) {
      const res = ctx.narrator('submit_action', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: `ask${k}`, actor_id: 'player', duration_seconds: 20,
        player_text: 'Нина, а ты с кем живёшь и почему одна по вечерам ходишь?', acts: [{kind: 'ask_personal', target: 'nina', quote: 'Нина, а ты с кем живёшь и почему одна по вечерам ходишь?'}]});
      ended = res.consequences.reactions.some(r => r.npc === 'nina' && r.role === 'target' && r.reaction === 'end_conversation');
      commitFallback(ctx, u, `ask${k}`, res);
    }
    if (!ended) continue;
    reached++;
    for (const k of [1, 2]) {
      const w = brief(hit(ctx, u, `hit${k}`, [ACT.strike, ACT.shove]));
      assert.ok(w.witness && w.witness !== 'ignore', `удар ${k}: свидетель «${w.witness}»`);
      assert.ok(WITNESS_ALLOWED.has(w.witness) && w.witness !== 'support_actor', `удар ${k}: «${w.witness}» — не из обязательных`);
      assert.equal(w.witness_optional, false, `удар ${k}: реакция свидетеля обязательна к изображению`);
    }
  }
  assert.ok(reached >= N / 2, `Нина прекратила разговор на ${reached} из ${N} зёрен`);
});

function commitFallback(ctx, u, turn_id, res) {
  const c = ctx.narrator('get_turn_context', {universe_id: u});
  const lines = [c.presentation.heading, c.presentation.stamp, '**Ты:**', ...res.narration_requirements.verbatim_speech.map(s => `— ${s}`)];
  const spans = {};
  for (const r of res.consequences.reactions) { spans[r.id] = `${r.npc_name} ${r.label}.`; lines.push(`*${spans[r.id]}*`); }
  const out = ctx.narrator('submit_narration', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id, narration: lines.join('\n\n'), reaction_spans: spans, commit: true});
  assert.equal(out.committed, true, JSON.stringify(out.violations));
}

test('35-71 свидетель далеко (far) при драке реагирует так же обязательно, как рядом', () => {
  for (const h of oneTurn([ACT.strike, ACT.shove], {prefix: 'far', scene: {nina: {distance: 'far'}}})) {
    assert.ok(h.witness, 'Нина видит драку');
    assert.ok(h.witness.reaction !== 'ignore' && WITNESS_ALLOWED.has(h.witness.reaction), `далеко: «${h.witness.reaction}»`);
  }
});

test('35-72 защитный: словесная перепалка (A0/A1) в lite-3.5 решается как до правок', () => {
  const ctx = liteSetup();
  assert.deepEqual(runSequence(ctx, {prefix: 'b35v', seeds: BASE.seeds, rules: 'lite-3.5', sequence: SEQUENCES.verbal}), BASE.verbal_v35);
});

test('35-73 lite-3.4 и lite-3.3: эскалация решается как до правок; поле physique в lite-3.4 принимается и не меняет решений', () => {
  const ctx = liteSetup();
  assert.deepEqual(runSequence(ctx, {prefix: 'b34e', seeds: BASE.seeds, rules: 'lite-3.4', sequence: SEQUENCES.escalation}), BASE.escalation_v34);
  assert.deepEqual(runSequence(ctx, {prefix: 'b33e', seeds: BASE.seeds, rules: 'lite-3.3', sequence: SEQUENCES.escalation}), BASE.escalation_v33);
  const other = liteSetup();
  assert.deepEqual(runSequence(other, {prefix: 'b34e', seeds: BASE.seeds, rules: 'lite-3.4', sequence: SEQUENCES.escalation, timur: {physique: 0.95}}), BASE.escalation_v34);
});

test('35-88 повторы не ослабляют ответ на нападение: драка, зов на помощь и уход после прежних таких же ответов выбираются так же', async () => {
  const {appraiseTarget} = await import('../src/social/appraise.js');
  const {seededRandom} = await import('../src/util.js');
  const ctx = liteSetup();
  let changedFits = 0;
  for (const [name, timur] of Object.entries(PROFILES)) {
    const u = importWorld(ctx, `rep-${name}`, {timur});
    brawlScene(ctx, u);
    const s0 = ctx.engine.store.universe(u).state;
    const s1 = structuredClone(s0);
    const prior = ['physical_resistance', 'call_help', 'withdraw'].flatMap(reaction => [0, 1].map(k => ({npc: 'timur', subject: 'player', acts: ['strike'], reaction, turn_seq: k, scene_seq: s0.clock.scene_seq})));
    ((s1.history.timur ??= {}).player ??= {interactions: [], boundary: {}, repairs: []}).interactions.push(...prior);
    for (let i = 0; i < N; i++) {
      const run = s => appraiseTarget({state: s, npc: s.characters.timur, actorId: 'player', acts: [ACT.strike], rng: seededRandom(`rep:${i}`), turnSeq: 6, audience: 1});
      const a = run(s0), b = run(s1);
      assert.ok(b.repeats.hostile > 0, 'прежние нападения в сцене учтены');
      assert.equal(b.reaction, a.reaction, `${name}, зерно ${i}: после прежних ответов «${a.reaction}» → «${b.reaction}»`);
      if (a.score !== b.score) changedFits++;
    }
  }
  assert.equal(changedFits, 0, 'веса ответов на нападение от повторов не меняются');
});

/** Нина, которой скандалы нравятся и которая обычно смеётся или поддерживает пострадавшего. */
function ninaWorld(ctx, id, patch) {
  const sc = liteScenario();
  const nina = sc.characters.find(c => c.id === 'nina');
  patch(nina.personality);
  ctx.owner('import_universe', {operation_id: op(), universe: {...sc.universe, universe_id: id, rules: 'lite-3.5'}, characters: sc.characters, canon: sc.canon, places: [GENERATOR_YARD()]});
  brawlScene(ctx, id);
  return id;
}

test('35-90 свидетель нападения не смеётся и не стоит в стороне, даже если обычно так и делает', () => {
  const ctx = liteSetup();
  const seen = new Set();
  for (let i = 0; i < N; i++) {
    const u = ninaWorld(ctx, `laugh-${i}`, p => {
      p.preferences.likes = [...p.preferences.likes, 'scandal'];
      p.reaction_tendencies = {...p.reaction_tendencies, laugh: 1, ignore: 1, support_target: 1};
    });
    const w = brief(hit(ctx, u, 't1', [ACT.strike]));
    seen.add(w.witness);
    assert.ok(WITNESS_ALLOWED.has(w.witness) && w.witness !== 'support_actor', `зерно ${i}: «${w.witness}»`);
  }
  assert.ok(seen.size >= 1);
});

test('35-91 одинаковый ответ свидетеля на повторное нападение изображается снова (не optional)', () => {
  const ctx = liteSetup();
  let repeats = 0;
  for (let i = 0; i < N; i++) {
    const u = ninaWorld(ctx, `rep-w-${i}`, p => { p.reaction_tendencies = {...p.reaction_tendencies, disapprove: 1, intervene: 1, leave: 0, call_help: 0}; });
    let prev = null;
    for (const k of [1, 2, 3]) {
      const h = hit(ctx, u, `t${k}`, [ACT.strike]);
      if (!h.witness) break;
      if (prev && prev === h.witness.reaction && !h.witness.actions) { repeats++; assert.ok(!h.witness.optional, `зерно ${i}, удар ${k}: «${h.witness.reaction}» помечено необязательным`); }
      prev = h.witness.reaction;
    }
  }
  assert.ok(repeats > 0, 'повтор того же ответа свидетеля встретился');
});
