// Естественное изменение тёплых чувств (ТЗ v3, раздел 2 и тесты 4.2): переосмысление конкретных собственных
// воспоминаний может укрепить, ослабить или сохранить чувство; без основания ничего не растёт.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {importLite, liteSetup} from './lite-helpers.mjs';
import {socialLife} from '../src/lite/life.js';
import {relation} from '../src/social/state.js';

const ctx = liteSetup();
const u = importLite(ctx);
const BASE = ctx.engine.store.universe(u).state;
const SEED = ctx.engine.store.seed(u);

/** Алла — единственная живущая своей жизнью; её единственная связь — с x, с данной историей поступков x. */
function only(x, rel, acts, tune = {}) {
  const st = structuredClone(BASE);
  for (const c of Object.values(st.characters)) if (c.personality && c.id !== 'alla') c.personality = {...c.personality, social: null};
  st.scene.present = [];
  const p = st.characters.alla.personality;
  st.characters.alla = {...st.characters.alla, initial_relations: {}, personality: {...p, ...Object.fromEntries(Object.entries(tune).map(([k, v]) => [k, Array.isArray(v) ? v : {...p[k], ...v}]))}};
  st.relations.alla = rel ? {[x]: {...relation(st, 'alla', x), ...rel}} : {};
  st.history.alla = acts.length ? {[x]: {interactions: acts.map((a, i) => ({npc: 'alla', subject: x, acts: a, reaction: 'neutral', turn_seq: i + 1, scene_seq: i + 1})), boundary: {}, repairs: []}} : {};
  return st;
}
const runs = (st, days = 30, n = 16) => Array.from({length: n}, (_, k) => socialLife({state: st, hours: 24 * days, seed: `${SEED}:${k}`}));
const d = (life, x, dim) => life.relation_deltas.filter(r => r.npc === 'alla' && r.subject === x).reduce((s, r) => s + (r.delta[dim] ?? 0), 0);
const reasons = (life, x) => life.social_events.filter(e => e.kind === 'npc_reflection' && e.from === 'alla' && e.to === x).flatMap(e => e.reasons);
const WARM = {sympathy: 40, trust: 40, attraction: 0};

test('4.2G тёплый опыт может укрепить симпатию и доверие — не всегда, ограниченно и без влечения из дружбы', () => {
  const lives = runs(only('player', WARM, [['help'], ['defend']]));
  const s = lives.map(l => d(l, 'player', 'sympathy'));
  assert.ok(s.some(v => v > 0), 'естественное укрепление возможно');
  assert.ok(new Set(s).size > 1, 'исход не предрешён: у разных вселенных по-разному');
  // Каждый эпизод переосмысляется не более одного раза: прибавка ограничена (≤ 4 симпатии и ≤ 1 доверия на эпизод).
  for (const l of lives) {
    assert.ok(d(l, 'player', 'sympathy') <= 8 && d(l, 'player', 'trust') <= 2, JSON.stringify(l.relation_deltas));
    assert.ok(!(d(l, 'player', 'attraction') > 0), 'дружеская помощь не рождает влечения');
    assert.ok(reasons(l, 'player').filter(r => r.startsWith('вспоминает и переосмысляет')).every(r => /help|defend/.test(r)), 'основание — конкретный эпизод');
  }
});

test('4.2G нейтральный и негативный опыт тёплых чувств не прибавляет; незнакомцу — ничего', () => {
  for (const l of runs(only('player', WARM, [['request'], ['greet'], ['small_talk']]))) {
    assert.equal(d(l, 'player', 'sympathy'), 0, 'обыденные эпизоды не основание');
    assert.equal(d(l, 'player', 'trust'), 0);
  }
  for (const l of runs(only('player', WARM, [['insult'], ['break_promise']]))) {
    assert.ok(d(l, 'player', 'sympathy') <= 0 && d(l, 'player', 'trust') <= 0, 'обида не превращается в симпатию');
  }
  // Незнакомец: нет ни истории, ни сложившихся отношений — нет и чувств.
  for (const l of runs(only('player', null, []))) assert.deepEqual(l.relation_deltas.filter(r => r.npc === 'alla'), []);
  // Знакомство без пережитого: время, отсутствие и статус игрока сами ничего не прибавляют.
  for (const l of runs(only('player', {sympathy: 20, trust: 20}, []), 60)) {
    assert.equal(d(l, 'player', 'sympathy'), 0);
    assert.equal(d(l, 'player', 'trust'), 0);
    assert.ok(!(d(l, 'player', 'attraction') > 0));
  }
});

test('4.2G романтический эпизод может усилить уже существующее влечение, но только его', () => {
  const lives = runs(only('player', {...WARM, attraction: 25}, [['compliment', 'flirt'], ['compliment']]), 30, 24);
  const grew = lives.filter(l => reasons(l, 'player').some(r => /^вспоминает и переосмысляет: compliment/.test(r)));
  assert.ok(grew.length > 0, 'переосмысление ухаживания возможно');
  // При нуле влечения то же самое ухаживание его не создаёт.
  for (const l of runs(only('player', WARM, [['compliment', 'flirt'], ['compliment']]), 30, 24)) assert.ok(!(d(l, 'player', 'attraction') > 0));
  // Занятому (в паре с другим) — не прибавляется.
  const taken = only('player', {...WARM, attraction: 25}, [['compliment', 'flirt'], ['compliment']]);
  taken.bonds = [...(taken.bonds ?? []), {kind: 'couple', a: 'alla', b: 'stas', status: 'active', since_tick: 0}];
  for (const l of runs(taken, 30, 24)) assert.ok(!(d(l, 'player', 'attraction') > 0), 'не к занятому сердцу');
});

test('4.2H повторы не дают бесконечного роста; одно воспоминание засчитывается один раз', () => {
  const one = runs(only('player', WARM, [['help']]), 120, 16);
  for (const l of one) {
    assert.ok(d(l, 'player', 'sympathy') <= 4 && d(l, 'player', 'trust') <= 1, 'один эпизод — одна прибавка за 120 суток');
    const marks = Object.values(l.life.reappraised).flat();
    assert.equal(marks.length, new Set(marks).size, 'эпизод не переосмысляется дважды');
  }
  // Сорок одинаковых эпизодов — ограниченная сумма, а не неограниченный рост.
  const many = runs(only('player', WARM, Array(40).fill(['help'])), 30, 8);
  for (const l of many) assert.ok(d(l, 'player', 'sympathy') <= 40 * 4 && d(l, 'player', 'sympathy') <= 30 * 4, 'не больше одного эпизода в сутки');
});

test('4.2H NPC→NPC и NPC→игрок — одна и та же логика', () => {
  for (const [rel, acts] of [[WARM, [['help'], ['compliment', 'flirt'], ['insult']]], [{sympathy: 50, attraction: 30, resentment: 20}, [['flirt'], ['break_promise']]]]) {
    for (let k = 0; k < 6; k++) {
      const p = socialLife({state: only('player', rel, acts), hours: 24 * 21, seed: `${SEED}:h${k}`});
      const n = socialLife({state: only('stas', rel, acts), hours: 24 * 21, seed: `${SEED}:h${k}`});
      assert.deepEqual(JSON.parse(JSON.stringify(n.relation_deltas).replaceAll('"stas"', '"player"')), p.relation_deltas);
      assert.deepEqual(reasons(n, 'stas'), reasons(p, 'player'));
    }
  }
});

test('4.2I один NPC первым идёт на примирение, другой держит дистанцию; непрощаемое остаётся непрощённым', () => {
  const hurt = [['insult'], ['help']];
  const rel = {sympathy: 45, resentment: 40, irritation: 30};
  const alla = runs(only('player', rel, hurt, {temperament: {assertiveness: 0.9}}), 21, 16);
  const strict = only('player', rel, hurt, {grudge: {holds: 0.8, forgiveness: 0.2}, temperament: {warmth: 0.3, assertiveness: 0.9}});
  const kirillLike = runs(strict, 21, 16);
  assert.ok(alla.some(l => d(l, 'player', 'resentment') < 0), 'отходчивая смягчается');
  assert.ok(alla.some(l => l.intentions.some(i => i.npc === 'alla' && i.mode === 'reconcile')), 'и может сделать первый шаг');
  for (const l of alla) {
    assert.ok(!l.relation_deltas.some(r => r.npc === 'player'), 'игрок не прощает «сам собой»: исход решает игрок');
    assert.ok(!l.bonds.some(b => [b.a, b.b].includes('player')));
  }
  for (const l of kirillLike) {
    assert.ok(d(l, 'player', 'resentment') >= 0, 'злопамятная не смягчается');
    assert.ok(!l.intentions.some(i => i.mode === 'reconcile'), 'и не мирится первой');
  }
  // Непрощаемый поступок: даже отходчивая не смягчается и не мирится.
  const betrayed = only('player', rel, [['betray'], ['help']], {grudge: {permanent_on: ['betray']}, temperament: {assertiveness: 0.9}});
  for (const l of runs(betrayed, 21, 16)) {
    assert.ok(d(l, 'player', 'resentment') >= 0);
    assert.ok(!l.intentions.some(i => i.mode === 'reconcile'));
  }
});
