// v3.5, правки В (docs/LITE_V35_WITNESS_PLAN.md): поступок игрока на глазах у свидетелей становится сведением
// без facts рассказчика (В1), услышанное о насилии меняет отношение (В2), очевидец насилия меняет отношение всегда
// (В3, находка 19), хранители порядка и привязанные к пострадавшему предупреждают своих (В4).
// Только lite-3.5. Тесты проверяют наличие, запреты и монотонность на одних зёрнах, а не точные коэффициенты.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {op, rev} from './helpers.mjs';
import {ACT, GENERATOR_YARD, brawlScene, fallbackNarration, hit, importWorld} from './lite-v35-escalation-helpers.mjs';
import {liteScenario, liteSetup} from './lite-helpers.mjs';
import {relation} from '../src/social/state.js';

const N = 12;
const state = (ctx, u) => ctx.engine.store.universe(u).state;
const ROOM = () => ({id: 'room', title: 'Комната игрока', kind: 'съёмная комната', noise_base: 0.1, rhythm: [{when: '00:00-24:00', busy: 0}], figures: [], happenings: []});
/** Память о поступке: сведение did о нападавшем, касающееся пострадавшего. */
const deeds = (st, npc, actor = 'player', target = 'timur') => st.cognition.memories.filter(m => m.npc === npc && m.claim.predicate === 'did'
  && m.claim.subject === actor && !m.claim.negated && (m.claim.concerns ?? []).includes(target));
const told = (st, predicate = 'did') => st.social_log.filter(e => e.kind === 'npc_told' && e.predicate === predicate && e.subject === 'player');

/** Мир приёмки (lite-3.5) с правкой характеров; сцена драки у генератора. */
function world(ctx, id, {patch = {}, rules = 'lite-3.5', scene = {}} = {}) {
  const sc = liteScenario();
  for (const [cid, f] of Object.entries(patch)) f(sc.characters.find(c => c.id === cid));
  ctx.owner('import_universe', {operation_id: op(), universe: {...sc.universe, universe_id: id, rules}, characters: sc.characters, canon: sc.canon,
    ...(rules === 'lite-3.5' ? {places: [GENERATOR_YARD(), ROOM()]} : {})});
  brawlScene(ctx, id, {rules, ...scene});
  return id;
}
/** Игрок уходит к себе (один), время идёт — NPC живут сами. */
function away(ctx, u, hours, rules = 'lite-3.5') {
  ctx.narrator('set_scene', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u),
    scene: {id: 'room', title: 'У себя', publicness: 'private', noise: 0.1, location: 'Комната игрока', present: [{id: 'player', distance: 'near'}], ...(rules === 'lite-3.5' ? {place_id: 'room'} : {})}});
  ctx.narrator('advance_time', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), hours});
}

test('35-93 удар при свидетеле без facts: у очевидца и у пострадавшего в памяти — сведение о поступке нападавшего', () => {
  const ctx = liteSetup();
  for (let i = 0; i < 4; i++) {
    const u = world(ctx, `w93-${i}`);
    hit(ctx, u, 't1', [ACT.strike]);
    const st = state(ctx, u);
    for (const npc of ['nina', 'timur']) {
      const m = deeds(st, npc);
      assert.equal(m.length, 1, `${npc}: сведений о поступке ${m.length}`);
      assert.equal(m[0].kind, 'observation', `${npc}: видел(а) сам(а)`);
      assert.ok(m[0].claim.severity >= 4, 'тяжесть поступка сохраняется');
      assert.equal(m[0].claim.place, 'Двор с генератором', 'место — место сцены');
    }
  }
});

test('35-94 порог: оскорбление наедине и угроза — не сведение о поступке; толчок и публичное оскорбление при свидетеле — сведение', () => {
  const ctx = liteSetup();
  const priv = world(ctx, 'w94-priv', {scene: {nina: null, publicness: 'private'}});
  hit(ctx, priv, 't1', [ACT.insult]);
  assert.equal(deeds(state(ctx, priv), 'timur').length, 0, 'оскорбление наедине');
  const threat = world(ctx, 'w94-threat');
  hit(ctx, threat, 't1', [ACT.threaten]);
  assert.equal(deeds(state(ctx, threat), 'nina').length, 0, 'угроза (A1) при свидетеле');
  const shove = world(ctx, 'w94-shove');
  hit(ctx, shove, 't1', [ACT.shove]);
  assert.equal(deeds(state(ctx, shove), 'nina').length, 1, 'толчок (A2) при свидетеле');
  const pub = world(ctx, 'w94-pub');
  hit(ctx, pub, 't1', [{...ACT.insult, volume: 'loud'}]);
  assert.equal(deeds(state(ctx, pub), 'nina').length, 1, 'публичное оскорбление при свидетеле');
});

test('35-95 рассказчик передал facts о том же поступке — одно сведение, а не два', () => {
  const ctx = liteSetup();
  const u = world(ctx, 'w95');
  const res = ctx.narrator('submit_action', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 't1', actor_id: 'player', duration_seconds: 10,
    player_text: 'резко бью ладонью по запястью Тимура', acts: [ACT.strike],
    facts: [{mode: 'visible', quote: 'резко бью ладонью по запястью Тимура', proposition: {subject: 'player', predicate: 'did', value: 'ударил Тимура у генератора', severity: 4, concerns: ['timur']}}]});
  ctx.narrator('submit_narration', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 't1', ...fallbackNarration(ctx, u, res), commit: true});
  const st = state(ctx, u);
  assert.equal(deeds(st, 'nina').length, 1, 'у очевидца одно сведение');
  assert.equal(deeds(st, 'nina')[0].claim.value, 'ударил Тимура у генератора', 'остаётся формулировка рассказчика');
});

test('35-96 слух о нападении расходится: болтливый пострадавший пересказывает, скрытный — реже (одни зёрна)', () => {
  const ctx = liteSetup();
  const by = (gossip, discretion) => {
    let n = 0, reached = 0;
    for (let i = 0; i < N; i++) {
      const u = world(ctx, `w96-${gossip}-${i}`, {patch: {timur: c => Object.assign(c.personality.cognition, {gossip, discretion})}});
      hit(ctx, u, 't1', [ACT.strike]);
      away(ctx, u, 48);
      const st = state(ctx, u);
      n += told(st).filter(e => e.from === 'timur').length;
      reached += Object.keys(st.characters).filter(id => !['player', 'timur', 'nina'].includes(id) && deeds(st, id).length).length;
    }
    return {n, reached};
  };
  const loud = by(0.95, 0.05), quiet = by(0.05, 0.95);
  assert.ok(loud.reached > 0, 'о нападении узнал кто-то вне сцены');
  assert.ok(loud.n > quiet.n, `болтливый пересказывает не чаще скрытного: ${loud.n} против ${quiet.n}`);
});

/** Пересказы о нападении по периодам жизни (только первые для слушателя: однократно на сведение) без сторонних отзывов об игроке. */
function firstTellings(ctx, u, st) {
  const out = [], seen = new Set(Object.keys(st.characters).filter(id => st.cognition.memories.some(m => m.npc === id && m.kind === 'observation' && m.claim.predicate === 'did' && m.claim.subject === 'player')));
  for (const ev of ctx.engine.store.eventsOfTypes(u, ['life_period'])) {
    const L = ev.payload.life;
    for (const e of L.social_events.filter(x => x.kind === 'npc_told' && x.predicate === 'did' && x.subject === 'player')) {
      const first = !seen.has(e.to) && st.cognition.memories.filter(m => m.npc === e.to && m.claim.predicate === 'did' && m.claim.subject === 'player')
        .sort((p, q) => Number(p.id.slice(1)) - Number(q.id.slice(1)))[0]?.source === e.from;
      seen.add(e.to);
      const confounded = L.social_events.some(x => x !== e && x.to === e.to && (x.about === 'player' || x.subject === 'player'));
      if (first && !confounded) out.push({e, d: L.relation_deltas.find(x => x.npc === e.to && x.subject === 'player')?.delta ?? {}});
    }
  }
  return out;
}

test('35-97 услышавший о нападении снижает доверие к нападавшему; слух слабее, чем увиденное своими глазами', () => {
  const ctx = liteSetup();
  let checked = 0;
  for (let i = 0; i < N; i++) {
    const u = world(ctx, `w97-${i}`, {patch: {timur: c => Object.assign(c.personality.cognition, {gossip: 0.95, discretion: 0.05})}});
    const before = relation(state(ctx, u), 'nina', 'player').trust;
    hit(ctx, u, 't1', [ACT.strike]);
    const seen = before - relation(state(ctx, u), 'nina', 'player').trust;
    away(ctx, u, 48);
    for (const {e, d} of firstTellings(ctx, u, state(ctx, u))) {
      assert.ok((d.trust ?? 0) < 0, `${e.to} впервые услышал(а) о нападении, а доверие не снизилось`);
      assert.ok(-(d.trust ?? 0) < seen, `слух (${-(d.trust ?? 0)}) не слабее увиденного (${seen})`);
      checked++;
    }
  }
  assert.ok(checked > 0, 'пересказ о нападении случился');
});

test('35-98 повторно услышанное (тот же слушатель, то же сведение) отношения второй раз не меняет', () => {
  const ctx = liteSetup();
  let again = 0, appraised = 0;
  for (let i = 0; i < N; i++) {
    const u = world(ctx, `w98-${i}`, {patch: {timur: c => Object.assign(c.personality.cognition, {gossip: 0.95, discretion: 0.05}),
      gleb: c => Object.assign(c.personality.cognition, {gossip: 0.95, discretion: 0.05})}});
    hit(ctx, u, 't1', [ACT.strike]);
    away(ctx, u, 72);
    const st = state(ctx, u);
    const mem = Object.fromEntries(st.cognition.memories.map(m => [m.id, m]));
    const byListener = new Map();
    for (const l of st.cognition.log.filter(x => x.type === 'hearsay_appraised' && x.about === 'player')) {
      const k = `${l.npc}|${mem[l.memory].claim.value}`;
      byListener.set(k, (byListener.get(k) ?? 0) + 1);
    }
    appraised += byListener.size;
    for (const [k, n] of byListener) assert.equal(n, 1, `${k}: отношение менялось от одного сведения ${n} раз`);
    // Повторные пересказы действительно были: тот же слушатель запомнил то же от другого рассказчика.
    again += st.cognition.memories.filter(m => m.claim.predicate === 'did' && m.claim.subject === 'player' && m.kind === 'statement'
      && st.cognition.memories.some(o => o !== m && o.npc === m.npc && o.claim.value === m.claim.value && Number(o.id.slice(1)) < Number(m.id.slice(1)))).length
      + st.cognition.memories.filter(m => m.claim.predicate === 'did' && m.claim.subject === 'player' && m.also_heard_from.length).length;
  }
  assert.ok(appraised > 0, 'услышанное о нападении меняло отношение');
  assert.ok(again > 0, 'повторный пересказ тому же слушателю случился');
});

test('35-99 очевидец удара без ценностей против насилия и без привязанности к пострадавшему: доверие и уважение к нападавшему падают (находка 19)', () => {
  const ctx = liteSetup();
  for (let i = 0; i < 6; i++) {
    const u = world(ctx, `w99-${i}`);
    const nina = state(ctx, u).characters.nina.personality;
    assert.ok(!nina.values.some(v => v.violated_by.includes('strike')), 'у Нины нет ценностей против удара');
    assert.ok(!nina.attachments.some(a => a.to === 'timur'), 'и привязанности к Тимуру');
    const before = relation(state(ctx, u), 'nina', 'player');
    const h = hit(ctx, u, 't1', [ACT.strike]);
    if (h.witness?.reaction === 'support_actor') continue;
    const after = relation(state(ctx, u), 'nina', 'player');
    assert.ok(after.trust < before.trust, `зерно ${i}: доверие ${before.trust} → ${after.trust}`);
    assert.ok(after.respect < before.respect, `зерно ${i}: уважение ${before.respect} → ${after.respect}`);
  }
});

test('35-100 ответный удар (пострадавший первым дрался) меняет отношение очевидца слабее; сторонник нападавшего базовой оценки не получает', () => {
  const ctx = liteSetup();
  let provoked = 0;
  for (let i = 0; i < 2 * N; i++) {
    const u = world(ctx, `w100-${i}`, {patch: {timur: c => { c.personality.temperament.assertiveness = 0.95; c.personality.physique = 0.95; }}});
    const r0 = relation(state(ctx, u), 'nina', 'player').trust;
    const h1 = hit(ctx, u, 't1', [ACT.strike]);
    const r1 = relation(state(ctx, u), 'nina', 'player').trust;
    if (h1.target?.reaction !== 'physical_resistance') continue;
    hit(ctx, u, 't2', [ACT.strike]);
    const r2 = relation(state(ctx, u), 'nina', 'player').trust;
    provoked++;
    assert.ok(r1 - r2 < r0 - r1, `ответный удар (${r1 - r2}) сильнее первого (${r0 - r1})`);
  }
  assert.ok(provoked > 0, 'пострадавший хотя бы раз ответил дракой');
  const fan = world(ctx, 'w100-fan', {patch: {nina: c => { c.personality.attachments = [...c.personality.attachments, {to: 'player', kind: 'друг', strength: 0.9}]; }}});
  const before = relation(state(ctx, fan), 'nina', 'player');
  hit(ctx, fan, 't1', [ACT.strike]);
  const after = relation(state(ctx, fan), 'nina', 'player');
  assert.ok(after.trust >= before.trust && after.respect >= before.respect, 'сторонник нападавшего не осуждает его по базовой оценке');
});

test('35-101 хранитель порядка (norm_keeper) и привязанный к пострадавшему предупреждают своих: намерение видно рассказчику, пересказ чаще', () => {
  const ctx = liteSetup();
  const u = world(ctx, 'w101-keeper', {patch: {nina: c => { c.personality.norm_keeper = true; }}});
  hit(ctx, u, 't1', [ACT.strike]);
  const warn = state(ctx, u).intentions.filter(i => i.npc === 'nina' && i.kind === 'warn_others' && i.about === 'player' && i.status === 'active');
  assert.equal(warn.length, 1, 'у хранителя порядка — намерение предупредить своих');
  const ctxView = ctx.narrator('get_turn_context', {universe_id: u});
  assert.ok(ctxView.present.find(p => p.id === 'nina').intentions.some(i => i.kind === 'warn_others'), 'намерение видно рассказчику');
  const att = world(ctx, 'w101-att', {patch: {nina: c => { c.personality.attachments = [...c.personality.attachments, {to: 'timur', kind: 'подруга', strength: 0.7}]; }}});
  hit(ctx, att, 't1', [ACT.strike]);
  assert.ok(state(ctx, att).intentions.some(i => i.npc === 'nina' && i.kind === 'warn_others' && i.about === 'player'), 'привязанная к пострадавшему');
  const plain = world(ctx, 'w101-plain');
  hit(ctx, plain, 't1', [ACT.strike]);
  assert.ok(!state(ctx, plain).intentions.some(i => i.npc === 'nina' && i.kind === 'warn_others'), 'без признака и привязанности — без намерения');
  let keeper = 0, none = 0;
  for (let i = 0; i < N; i++) {
    for (const [flag, add] of [[true, n => { keeper += n; }], [false, n => { none += n; }]]) {
      const w = world(ctx, `w101-${flag}-${i}`, {patch: {nina: c => { if (flag) c.personality.norm_keeper = true; }, timur: c => Object.assign(c.personality.cognition, {gossip: 0.05, discretion: 0.95})}});
      hit(ctx, w, 't1', [ACT.strike]);
      away(ctx, w, 48);
      add(told(state(ctx, w)).filter(e => e.from === 'nina').length);
    }
  }
  assert.ok(keeper > none, `хранитель порядка рассказывает не чаще: ${keeper} против ${none}`);
});

test('35-102 защитный: lite-3.4 — удар при свидетеле не пишет сведений автоматически, отношение и намерения очевидца — как до правок', () => {
  const ctx = liteSetup();
  const BASE = JSON.parse(readFileSync(new URL('./fixtures/v35-witness-baseline.json', import.meta.url), 'utf8'));
  for (const [i, b] of BASE.v34.entries()) {
    const u = importWorld(ctx, `w102-${i}`, {rules: 'lite-3.4'});
    brawlScene(ctx, u, {rules: 'lite-3.4'});
    const h = hit(ctx, u, 't1', [ACT.strike]);
    const st = state(ctx, u);
    assert.equal(deeds(st, 'nina').length, 0, 'в lite-3.4 сведений из актов нет');
    assert.equal(st.turns.t1.consequences.deeds, undefined, 'запечатанные последствия lite-3.4 — без новых полей');
    assert.deepEqual({witness: h.witness?.reaction ?? null, rel: relation(st, 'nina', 'player'), intentions: st.intentions.map(({id, ...x}) => x)}, b, `зерно ${i}`);
  }
});

test('35-113 видевший поступок сам, услышав о нём, не «проверяет обвинение» и не теряет доверие второй раз', () => {
  const ctx = liteSetup();
  const u = world(ctx, 'w113');
  hit(ctx, u, 't1', [ACT.strike]);
  const st0 = state(ctx, u);
  const claim = deeds(st0, 'nina')[0].claim;
  const before = relation(st0, 'nina', 'player').trust;
  // Тот же поступок звучит вслух в сцене (сам игрок говорит о нём Нине): у Нины уже есть своё наблюдение.
  const res = ctx.narrator('submit_action', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 't2', actor_id: 'player', duration_seconds: 10,
    player_text: 'Нина, это я ему врезал.', acts: [{kind: 'small_talk', target: 'nina', quote: 'Нина, это я ему врезал.'}],
    facts: [{mode: 'said', quote: 'это я ему врезал', to: 'nina', proposition: claim}]});
  ctx.narrator('submit_narration', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 't2', ...fallbackNarration(ctx, u, res), commit: true});
  away(ctx, u, 24);
  const st = state(ctx, u);
  assert.ok(!st.cognition.hypotheses.some(h => h.npc === 'nina' && h.origin?.type === 'allegation' && h.proposition?.subject === 'player'), 'обвинения для проверки нет');
  assert.ok(before - relation(st, 'nina', 'player').trust < 10, `доверие снова упало: ${before} → ${relation(st, 'nina', 'player').trust}`);
});

test('35-114 лёгкий факт рассказчика о той же цели не заменяет нападение (слепой прогон: «пнул канистру» вместо удара)', () => {
  const ctx = liteSetup();
  const u = world(ctx, 'w114');
  const res = ctx.narrator('submit_action', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 't1', actor_id: 'player', duration_seconds: 10,
    player_text: 'резко бью ладонью по запястью Тимура и пинаю его ящик', acts: [ACT.strike],
    facts: [{mode: 'visible', quote: 'пинаю его ящик', proposition: {subject: 'player', predicate: 'did', value: 'пнул ящик Тимура', severity: 2, concerns: ['timur']}}]});
  ctx.narrator('submit_narration', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 't1', ...fallbackNarration(ctx, u, res), commit: true});
  const m = deeds(state(ctx, u), 'nina');
  assert.ok(m.some(x => x.claim.severity >= 4), `удар не записан: ${JSON.stringify(m.map(x => x.claim))}`);
  assert.equal(m.length, 2, 'и пинок рассказчика, и удар — разные поступки');
});

test('35-115 хранитель порядка без близких (доверие ко всем ниже порога) предупреждает тех, с кем делит круг; вне круга — нет', () => {
  const ctx = liteSetup();
  let circle = 0, alone = 0;
  for (let i = 0; i < N; i++) {
    for (const [own, add] of [[true, n => { circle += n; }], [false, n => { alone += n; }]]) {
      const w = world(ctx, `w115-${own}-${i}`, {patch: {nina: c => {
        c.personality.norm_keeper = true;
        c.relations = {};
        Object.assign(c.personality.cognition, {gossip: 0, discretion: 1}); // обычный пересказ — редкость; предупреждение — отдельный канал
        if (!own) c.personality.social.circles = ['odinochka'];
      }, timur: c => Object.assign(c.personality.cognition, {gossip: 0.05, discretion: 0.95})}});
      hit(ctx, w, 't1', [ACT.strike]);
      away(ctx, w, 48);
      add(told(state(ctx, w)).filter(e => e.from === 'nina').length);
    }
  }
  assert.ok(circle > 0, 'хранитель порядка предупреждает своих по кругу и без личного доверия');
  // Исполненное предупреждение к сроку закрывается как исполненное, а не «потерявшее смысл».
  let done = 0;
  for (let i = 0; i < N; i++) {
    const st = state(ctx, `w115-true-${i}`);
    const w = st.intentions.find(x => x.npc === 'nina' && x.kind === 'warn_others');
    assert.notEqual(w.status, 'active', `зерно ${i}: за двое суток срок предупреждения истёк`);
    const closedAt = st.social_log.find(e => e.kind === 'intention_closed' && e.intention === w.id).period;
    const n = new Set(told(st).filter(e => e.from === 'nina' && e.period <= closedAt).map(e => e.to)).size;
    done += n ? 1 : 0;
    assert.equal(w.status, n ? 'done' : 'expired', `зерно ${i}: предупреждено ${n}, статус ${w.status}`);
    if (n) assert.equal(w.outcome, `предупреждено: ${n}`);
  }
  assert.ok(done > 0, 'есть исполненные предупреждения');
  // Вне круга и без доверия предупреждение не исполняется: остаётся только обычный пересказ, во много раз реже.
  assert.ok(alone * 3 < circle, `по кругу ${circle}, вне круга ${alone}`);
});
