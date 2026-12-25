// v3.6, группа A: поступки. Проверяется и то, что механика работает, и то, что она обязана НЕ сработать.
// Точные величины не проверяются — только направление, наличие, порядок и запреты.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {op, rev} from './helpers.mjs';
import {liteSetup} from './lite-helpers.mjs';
import {appraiseHeard} from '../src/lite/deeds.js';
import {WHOM, act, all, deedMemories, diff, home, play, rel, set, state, wait, world, yard} from './lite-v36-helpers.mjs';

const HELP = (target, outcome = 'succeeded', extra = {}) => act('help', target, `доношу тяжёлые сумки ${WHOM[target][1]} до двери`, {outcome, ...extra});
const RESCUE = (target, outcome = 'succeeded', extra = {}) => act('rescue', target, `вытаскиваю ${WHOM[target][0]} из горящей машины`, {outcome, ...extra});
const KEEP = ['vera', 'gleb', 'alla', 'timur', 'nina', 'stas'];
const rejects = (f, code, re) => assert.throws(f, e => e.code === code && (!re || re.test(e.message)));

test('36-01 A-01: подтверждённая помощь без facts — поступок, память получателя и свидетеля; ушедший далеко и скрытый не знают', () => {
  const ctx = liteSetup(), u = world(ctx, 'a01', {keep: KEEP});
  yard(ctx, u, ['nina', 'vera', {id: 'stas', distance: 'near', concealed: true}]);
  play(ctx, u, [HELP('nina')]);
  const st = state(ctx, u);
  assert.equal(st.deeds.length, 1);
  const d = st.deeds[0];
  assert.deepEqual([d.kind, d.actor, d.beneficiary, d.outcome, d.good], ['help', 'player', 'nina', 'succeeded', true]);
  assert.ok(d.turn_id && d.place && d.at_ms !== undefined, 'нет источника, места или времени');
  for (const id of ['nina', 'vera']) assert.equal(deedMemories(st, id, 'player', 'nina').length, 1, id);
  for (const id of ['gleb', 'alla', 'timur']) assert.equal(deedMemories(st, id, 'player', 'nina').length, 0, `${id} не был в сцене`);
  assert.ok(!Object.hasOwn(d.appraisals, 'gleb'), 'отсутствующий не оценивает');
});

test('36-02 A-01: сам скрытый поступок никем не замечен', () => {
  const ctx = liteSetup(), u = world(ctx, 'a01c', {keep: KEEP});
  ctx.narrator('set_scene', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), scene: {id: 's', title: 'Двор', publicness: 'public', noise: 0.2, location: 'Двор', place_id: 'yard',
    present: [{id: 'player', distance: 'near', concealed: true}, {id: 'nina', distance: 'near'}, {id: 'vera', distance: 'near'}]}});
  play(ctx, u, [HELP('nina')]);
  assert.equal(deedMemories(state(ctx, u), 'vera', 'player', 'nina').length, 0);
});

test('36-03 A-02: без outcome и при attempted/failed спасения нет — ни в памяти, ни в поступке; оценка слабее успеха', () => {
  const ctx = liteSetup();
  const gain = {};
  for (const outcome of [undefined, 'attempted', 'failed', 'succeeded']) {
    const u = world(ctx, `a02-${outcome}`, {keep: KEEP});
    yard(ctx, u, ['nina']);
    const before = rel(ctx, u, 'nina');
    const a = RESCUE('nina'); if (outcome) a.outcome = outcome; else delete a.outcome;
    play(ctx, u, [a]);
    const st = state(ctx, u), d = st.deeds[0], m = deedMemories(st, 'nina', 'player', 'nina');
    gain[outcome] = diff(before, rel(ctx, u, 'nina')).trust;
    if (outcome === 'succeeded') { assert.match(m[0].claim.value, /^спас/); continue; }
    assert.equal(d.outcome, outcome ?? 'attempted');
    for (const x of m) assert.match(x.claim.value, /^(попытка|неудач)/, `«${x.claim.value}» выдаёт попытку за результат`);
  }
  assert.ok(gain.succeeded > gain.attempted && gain.undefined === gain.attempted, JSON.stringify(gain));
});

test('36-04 A-02: «я тебя спас» в речи и «пытаюсь» с outcome=succeeded отклоняются; с обоснованием — проходят и записаны в журнал', () => {
  const ctx = liteSetup(), u = world(ctx, 'a02w', {keep: KEEP});
  yard(ctx, u, ['nina']);
  const send = (a, text, id) => ctx.narrator('submit_action', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: id, actor_id: 'player', duration_seconds: 5, player_text: text, acts: [a]});
  rejects(() => send(act('rescue', 'nina', 'Я тебя спас', {outcome: 'succeeded'}), '— Я тебя спас, помнишь?', 'w1'), 'DEED_NOT_CONFIRMED');
  rejects(() => send(act('rescue', 'nina', 'Пытаюсь вытащить её', {outcome: 'succeeded'}), 'Пытаюсь вытащить её', 'w2'), 'DEED_NOT_CONFIRMED');
  assert.equal((state(ctx, u).deeds ?? []).length, 0);
  send(act('help', 'nina', 'Набери вот этот номер', {outcome: 'succeeded', interpretation_override: {reason: 'помощь здесь и есть сказанный вслух номер врача'}}), '— Набери вот этот номер.', 'w3');
  const o = state(ctx, u).interpretation_overrides;
  assert.equal(o.length, 1);
  assert.match(o[0].reason, /номер врача/);
  assert.ok(ctx.owner('get_history', {universe_id: u, limit: 500}).events.some(e => e.type === 'interpretation_overridden'), 'нет события в журнале');
});

test('36-05 обоснование без расхождения не принимается: переопределение не может стать привычкой', () => {
  const ctx = liteSetup(), u = world(ctx, 'ovr', {keep: KEEP});
  yard(ctx, u, ['nina']);
  rejects(() => play(ctx, u, [HELP('nina', 'succeeded', {interpretation_override: {reason: 'на всякий случай, чтобы прошло'}})]), 'INVALID_INPUT', /расхожден/);
});

test('36-06 исход попытки подтверждается сохранённым ходом: до него спасения нет, после — есть, эффект один раз', () => {
  const ctx = liteSetup(), u = world(ctx, 'conf', {keep: KEEP});
  yard(ctx, u, ['nina', 'vera']);
  play(ctx, u, [RESCUE('nina', 'attempted')]);
  const id = state(ctx, u).deeds[0].id;
  const mid = rel(ctx, u, 'nina');
  const line = '*Огонь остался позади, она дышит.*';
  const t = play(ctx, u, [act('small_talk', 'vera', 'оглядываюсь на Веру')], {lines: [line]});
  const confirm = (quote, turn_id = t.turn_id, link = 'огонь — это горящая машина, из которой её вытащили') => ctx.narrator('record_outcome', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), deed_id: id, outcome: 'succeeded', turn_id, quote, ...(link ? {link} : {})});
  rejects(() => confirm('Огонь остался позади, она дышит', t.turn_id, null), 'EVIDENCE_UNRELATED'); // связь видна только из смысла: её называет рассказчик
  rejects(() => confirm('Огонь потушили пожарные'), 'QUOTE_NOT_IN_SOURCE');
  confirm('Огонь остался позади, она дышит');
  const st = state(ctx, u);
  assert.equal(st.deeds[0].outcome, 'succeeded');
  assert.ok(deedMemories(st, 'nina', 'player', 'nina').some(m => /^спас/.test(m.claim.value)));
  assert.ok(rel(ctx, u, 'nina').trust > mid.trust);
  rejects(() => confirm('Огонь остался позади, она дышит'), 'INVALID_STATE');
});

test('36-07 слова игрока о себе исход не подтверждают', () => {
  const ctx = liteSetup(), u = world(ctx, 'confw', {keep: KEEP});
  yard(ctx, u, ['nina']);
  play(ctx, u, [RESCUE('nina', 'attempted')]);
  const t = play(ctx, u, [act('small_talk', 'nina', 'Я тебя вытащил')], {text: '— Я тебя вытащил, цени.'});
  rejects(() => ctx.narrator('record_outcome', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), deed_id: state(ctx, u).deeds[0].id, outcome: 'succeeded', turn_id: t.turn_id, quote: 'Я тебя вытащил'}), 'DEED_NOT_CONFIRMED');
  assert.equal(state(ctx, u).deeds[0].outcome, 'attempted');
});

test('36-08 A-03: помощь врага учтена, но обида и неприязнь не обнулены; влечение от помощи не возникает', () => {
  const ctx = liteSetup();
  const enemy = set('relations.player', {trust: 15, sympathy: 10, resentment: 70, dislike: 60, cooperation: 15});
  const friend = set('relations.player', {trust: 60, sympathy: 60, cooperation: 55});
  const got = {};
  for (const [k, f] of Object.entries({enemy, friend})) {
    const u = world(ctx, `a03-${k}`, {keep: KEEP, patch: {nina: f}});
    yard(ctx, u, ['nina']);
    const before = rel(ctx, u, 'nina');
    play(ctx, u, [RESCUE('nina')]);
    got[k] = {d: diff(before, rel(ctx, u, 'nina')), a: state(ctx, u).deeds[0].appraisals.nina};
    assert.equal(got[k].d.attraction, 0, 'помощь создала влечение');
  }
  assert.equal(got.enemy.d.resentment, 0); assert.equal(got.enemy.d.dislike, 0);
  assert.ok(got.enemy.d.trust > 0, 'поступок врага не учтён вовсе');
  assert.ok(got.friend.d.sympathy > got.enemy.d.sympathy);
  assert.notEqual(got.enemy.a.label, 'grateful');
});

test('36-09 A-03: грубый, но помогающий — в одном ходе учтены и грубость, и помощь; ни злодей, ни герой', () => {
  const ctx = liteSetup(), u = world(ctx, 'a03r', {keep: KEEP});
  yard(ctx, u, ['nina', 'alla']);
  const nb = rel(ctx, u, 'nina'), ab = rel(ctx, u, 'alla');
  play(ctx, u, [act('mock', 'nina', 'ну и растяпа'), RESCUE('nina')]);
  const nd = diff(nb, rel(ctx, u, 'nina')), ad = diff(ab, rel(ctx, u, 'alla')), a = state(ctx, u).deeds.find(d => d.good).appraisals;
  assert.ok(nd.resentment > 0 && nd.trust > 0, JSON.stringify(nd));
  assert.ok(ad.respect > 0, JSON.stringify(ad));
  assert.equal(a.nina.label, 'conflicted');
});

test('36-10 реакция зависит от обстоятельств: корысть и помощь против воли ценятся меньше; цена поступка — только подтверждённая', () => {
  const ctx = liteSetup();
  const run = (id, c) => {
    const u = world(ctx, `circ-${id}`, {keep: KEEP});
    yard(ctx, u, ['nina']);
    const b = rel(ctx, u, 'nina');
    play(ctx, u, [RESCUE('nina', 'succeeded', c ? {circumstances: {quote: 'никого рядом нет', ...c}} : {})]);
    return {d: diff(b, rel(ctx, u, 'nina')), a: state(ctx, u).deeds[0].appraisals.nina, deed: state(ctx, u).deeds[0]};
  };
  const plain = run('plain'), risk = run('risk', {risk: 'high'}), gain = run('gain', {for_gain: true}), against = run('against', {unwanted: true});
  assert.ok(risk.d.trust > plain.d.trust && plain.d.trust > gain.d.trust);
  assert.equal(against.a.label, 'resented'); assert.ok(against.d.irritation > 0);
  assert.equal(plain.deed.circumstances, undefined, 'движок сам придумал обстоятельства');
  const u = world(ctx, 'circ-bad', {keep: KEEP}); yard(ctx, u, ['nina']);
  rejects(() => play(ctx, u, [RESCUE('nina', 'succeeded', {circumstances: {quote: 'рискуя жизнью', risk: 'high'}})], {text: 'вытаскиваю Нину из горящей машины'}), 'QUOTE_NOT_IN_SOURCE');
});

test('36-11 спасение одного ценой другого: спасённый и пострадавший оценивают один поступок по-разному', () => {
  const ctx = liteSetup(), u = world(ctx, 'harm', {keep: KEEP});
  yard(ctx, u, ['nina', 'timur']);
  const tb = rel(ctx, u, 'timur');
  play(ctx, u, [RESCUE('nina', 'succeeded', {circumstances: {quote: 'отшвырнув Тимура с дороги', harmed: ['timur']}})]);
  const a = state(ctx, u).deeds[0].appraisals, td = diff(tb, rel(ctx, u, 'timur'));
  assert.equal(a.timur.label, 'harmed'); assert.ok(td.resentment > 0 && td.trust < 0);
  assert.notEqual(a.nina.label, 'harmed');
});

test('36-12 отказ помочь: огорчает того, кому отказали, но не при подтверждённой невозможности', () => {
  const ctx = liteSetup();
  const run = (id, extra) => { const u = world(ctx, id, {keep: KEEP}); yard(ctx, u, ['nina']); const b = rel(ctx, u, 'nina'); play(ctx, u, [act('refuse_help', 'nina', 'отказываюсь везти её', extra)]); return diff(b, rel(ctx, u, 'nina')); };
  assert.ok(run('ref1').cooperation < 0);
  assert.equal(run('ref2', {circumstances: {quote: 'машина разбита', unable: true}}).cooperation, 0);
});

test('36-13 повтор одной и той же помощи в сцене не накручивает отношение', () => {
  const ctx = liteSetup(), u = world(ctx, 'farm', {keep: KEEP});
  yard(ctx, u, ['nina']);
  const gains = [];
  for (let i = 0; i < 4; i++) { const b = rel(ctx, u, 'nina'); play(ctx, u, [HELP('nina')]); gains.push(diff(b, rel(ctx, u, 'nina')).trust); }
  for (let i = 1; i < 4; i++) assert.ok(gains[i] < gains[i - 1] || gains[i] === 0, JSON.stringify(gains));
});

test('36-14 помощь помнится не слабее проступка той же значимости', async () => {
  const {recall} = await import('../src/social/memory.js');
  const ctx = liteSetup();
  const run = (id, a) => { const u = world(ctx, id, {keep: ['nina', 'vera']}); yard(ctx, u, ['nina']); play(ctx, u, [a]); home(ctx, u); wait(ctx, u, 72); return recall(state(ctx, u), 'nina').find(x => x.entry.acts?.includes(a.kind)); };
  const good = run('mem1', RESCUE('nina')), bad = run('mem2', act('strike', 'nina', 'бью Нину по щеке'));
  assert.equal(good.remembered, bad.remembered);
  assert.ok(Math.abs(good.retention - bad.retention) < 1e-9, `${good.retention} и ${bad.retention}`);
});

/** Рассказ о поступке: Вера видела помощь Нине и рассказывает Алле (сведение и слушатель те же, меняется только доверие). */
function hearsay(ctx, id, {trust, credulity = 0.5, n = 1}) {
  const u = world(ctx, id, {keep: KEEP, patch: {alla: all(set('relations.vera', {trust}), set('relations.player', {trust: 45, sympathy: 45}), set('personality.cognition.credulity', credulity))}});
  yard(ctx, u, ['nina', 'vera']);
  play(ctx, u, [RESCUE('nina')]);
  yard(ctx, u, ['vera', 'alla'], {id: 's2'});
  const b = rel(ctx, u, 'alla'), gains = [];
  for (let i = 0; i < n; i++) {
    const st = state(ctx, u), m = deedMemories(st, 'vera', 'player', 'nina')[0];
    const {deed_id, ...p} = m.claim;
    play(ctx, u, [act('small_talk', 'alla', 'рассказывает про пожар')], {actor: 'vera', facts: [{mode: 'said', quote: 'рассказывает про пожар', proposition: p}]});
    gains.push(diff(b, rel(ctx, u, 'alla')).respect);
  }
  return {u, gains, m: deedMemories(state(ctx, u), 'alla', 'player', 'nina')[0], st: state(ctx, u)};
}
test('36-15 A-04: рассказ о добром деле меняет отношение в меру доверия к рассказчику; источник и достоверность сохранены отдельно от оценки', () => {
  const ctx = liteSetup();
  const hi = hearsay(ctx, 'h-hi', {trust: 90}), lo = hearsay(ctx, 'h-lo', {trust: 25});
  assert.equal(hi.m.source, 'vera'); assert.equal(hi.m.informant_basis, 'saw');
  assert.ok(hi.m.reliability > lo.m.reliability);
  assert.ok(hi.gains[0] > lo.gains[0] && lo.gains[0] >= 0, JSON.stringify([hi.gains, lo.gains]));
  const a = hi.st.deeds[0].appraisals.alla;
  assert.equal(a.via, 'heard'); assert.equal(a.source, 'vera'); assert.equal(a.reliability, hi.m.reliability);
  assert.equal(hi.st.relations.alla?.vera?.trust ?? 90, 90, 'доверие к рассказчику изменилось от содержания слуха');
});
test('36-16 A-04: повтор той же истории новой оценки не даёт; рассказ слабее увиденного', () => {
  const ctx = liteSetup();
  const r = hearsay(ctx, 'h-rep', {trust: 90, n: 3});
  assert.equal(r.gains[0], r.gains[2]);
  assert.equal(Object.keys(r.st.deeds[0].appraisals).filter(x => x === 'alla').length, 1);
  assert.ok(r.gains[0] < rel(ctx, 'h-rep', 'nina').respect - 45, 'слух сильнее пережитого');
});
test('36-17 самовосхваление: «я спас Нину» от самого игрока отношения не меняет', () => {
  const ctx = liteSetup(), u = world(ctx, 'brag', {keep: KEEP});
  yard(ctx, u, ['alla']);
  const b = rel(ctx, u, 'alla');
  play(ctx, u, [], {facts: [{mode: 'said', quote: 'Я вытащил Нину из огня', proposition: {subject: 'player', predicate: 'did', value: 'спас Нину', severity: 5, concerns: ['nina'], good: true}}], text: '— Я вытащил Нину из огня.'});
  const d = diff(b, rel(ctx, u, 'alla'));
  assert.equal(d.trust, 0); assert.equal(d.respect, 0); assert.equal(d.dislike, 0);
  assert.equal((state(ctx, u).deeds ?? []).length, 0);
  assert.equal(state(ctx, u).cognition.hypotheses.filter(h => h.npc === 'alla').length, 0, 'доброе дело стало обвинением');
});
test('36-18 доброе дело само расходится по двору через существующий обмен сведениями, без всеведения', () => {
  const ctx = liteSetup();
  let spread = 0;
  for (let i = 0; i < 5; i++) {
    const u = world(ctx, `sp-${i}`);
    yard(ctx, u, ['gleb', 'nina']);
    play(ctx, u, [RESCUE('nina')]);
    home(ctx, u); wait(ctx, u, 72);
    const st = state(ctx, u), id = st.deeds[0].id;
    const chain = st.cognition.memories.filter(m => m.claim.deed_id === id);
    for (const m of chain) if (!['gleb', 'nina'].includes(m.npc)) { spread++; assert.ok(m.kind === 'statement' && st.characters[m.source], 'узнал без источника'); }
    for (const npc of Object.keys(st.deeds[0].appraisals)) assert.ok(chain.some(m => m.npc === npc), `${npc} оценил то, чего не знает`);
    assert.ok(!st.cognition.hypotheses.some(h => h.proposition?.deed_id === id), 'расследование доброго дела');
  }
  assert.ok(spread > 0, 'за 5 миров никто никому не рассказал');
});
test('36-19 потерпевший без сознания: спасение видят другие, сам он не знает, пока ему не скажут', () => {
  const ctx = liteSetup(), u = world(ctx, 'unc', {keep: KEEP});
  yard(ctx, u, ['nina', 'vera']);
  ctx.owner('set_character_status', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), character_id: 'nina', status: 'unconscious', reason: 'надышалась дымом'});
  play(ctx, u, [RESCUE('nina')]);
  const st = state(ctx, u);
  assert.equal(deedMemories(st, 'vera', 'player', 'nina').length, 1);
  assert.equal(deedMemories(st, 'nina', 'player', 'nina').length, 0);
  assert.ok(!Object.hasOwn(st.deeds[0].appraisals, 'nina'));
  rejects(() => play(ctx, u, [act('small_talk', 'nina', 'шепчу ей')]), 'TARGET_NOT_ALIVE');
});
test('36-20 прежние правила: новые виды актов и поля в lite-3.5 отклоняются, помощь оценивается как раньше', () => {
  const ctx = liteSetup(), u = world(ctx, 'old', {keep: KEEP, rules: 'lite-3.5'});
  yard(ctx, u, ['nina']);
  rejects(() => play(ctx, u, [RESCUE('nina')]), 'INVALID_INPUT', /lite-3\.6/);
  rejects(() => play(ctx, u, [HELP('nina')]), 'INVALID_INPUT', /lite-3\.6/);
  const b = rel(ctx, u, 'nina');
  play(ctx, u, [act('help', 'nina', 'доношу сумки')]);
  const d = diff(b, rel(ctx, u, 'nina')), st = state(ctx, u);
  assert.deepEqual([d.sympathy, d.trust, d.cooperation], [5, 3, 5]);
  assert.ok(!('deeds' in st) && !('obligations' in st));
  rejects(() => world(ctx, 'old2', {keep: KEEP, rules: 'lite-3.5', patch: {nina: c => { c.personality.values[0].upheld_by.push('rescue'); }}}), 'IMPORT_INCOMPLETE');
});
test('36-21 предательство и нарушенное слово — такие же записанные поступки, как удар', () => {
  const ctx = liteSetup(), u = world(ctx, 'betr', {keep: KEEP});
  yard(ctx, u, ['nina', 'vera']);
  play(ctx, u, [act('betray', 'nina', 'отдаю письма Нины')]);
  const st = state(ctx, u);
  assert.equal(st.deeds[0].good, false);
  assert.equal(deedMemories(st, 'vera', 'player', 'nina').length, 1);
});
test('36-22 распускающий слухи не превращает помощь в проступок', () => {
  const ctx = liteSetup();
  for (let i = 0; i < 5; i++) {
    const u = world(ctx, `rum-${i}`, {patch: {zoya: c => { c.personality.goal_triggers = [{on: 'helped', intention: 'spread_rumor', weight: 1}]; c.personality.attachments = [{to: 'nina', kind: 'подруга', strength: 0.6}]; }}});
    yard(ctx, u, ['zoya']);
    const b = rel(ctx, u, 'nina');
    play(ctx, u, [HELP('zoya')]);
    home(ctx, u); wait(ctx, u, 9);
    assert.ok(rel(ctx, u, 'nina').dislike <= b.dislike, 'неприязнь из рассказа о помощи');
  }
});

test('36-23 подтверждение исхода: находящийся без сознания спасённый об исходе не узнаёт, очевидец — узнаёт', () => {
  const ctx = liteSetup(), u = world(ctx, 'conf-unc', {keep: ['vera', 'gleb', 'alla', 'timur', 'nina', 'stas']});
  yard(ctx, u, ['nina', 'vera']);
  ctx.owner('set_character_status', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), character_id: 'nina', status: 'unconscious', reason: 'авария'});
  play(ctx, u, [act('rescue', 'nina', 'вытаскиваю Нину из машины', {outcome: 'attempted'})]);
  const d = state(ctx, u).deeds[0], t = play(ctx, u, [act('small_talk', 'vera', 'перевожу дух')], {lines: ['*Нина лежит на траве, далеко от огня.*']});
  ctx.narrator('record_outcome', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), deed_id: d.id, outcome: 'succeeded', turn_id: t.turn_id, quote: 'далеко от огня', link: 'её вытащили из машины, и огня рядом уже нет'});
  const st = state(ctx, u);
  assert.equal(st.deeds[0].outcome, 'succeeded');
  assert.ok(!st.cognition.memories.some(m => m.npc === 'nina' && m.claim.deed_id === d.id) && !st.deeds[0].appraisals.nina, 'узнала без сознания');
  assert.ok(st.cognition.memories.some(m => m.npc === 'vera' && m.claim.deed_id === d.id && /^спас/.test(m.claim.value)));
});

test('36-24 попытка, затем подтверждённый успех — в сумме не больше сразу удавшегося спасения', () => {
  const ctx = liteSetup(), gain = {};
  for (const mode of ['direct', 'steps']) {
    const u = world(ctx, `sum-${mode}`, {keep: KEEP});
    yard(ctx, u, ['nina', 'vera']);
    const b = rel(ctx, u, 'nina');
    play(ctx, u, [RESCUE('nina', mode === 'direct' ? 'succeeded' : 'attempted')], {seconds: 0});
    if (mode === 'steps') {
      const t = play(ctx, u, [act('small_talk', 'vera', 'оглядываюсь')], {seconds: 0, lines: ['*Огонь остался позади.*']});
      ctx.narrator('record_outcome', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), deed_id: state(ctx, u).deeds[0].id, outcome: 'succeeded', turn_id: t.turn_id, quote: 'Огонь остался позади', link: 'огонь — горящая машина, из которой вытащили'});
    }
    gain[mode] = diff(b, rel(ctx, u, 'nina'));
  }
  // Оценка второй части опирается на уже изменившееся отношение, поэтому допускается небольшое расхождение, но не второй полный эффект.
  assert.ok(gain.steps.trust <= gain.direct.trust * 1.15 && gain.steps.trust >= gain.direct.trust * 0.85, JSON.stringify(gain));
});

test('36-25 одно и то же доброе дело от двух рассказчиков — одна оценка; узнал о большем результате — добавилась только разница', () => {
  const ctx = liteSetup(), u = world(ctx, 'two', {keep: KEEP});
  yard(ctx, u, ['alla', 'vera']);
  const say = who => play(ctx, u, [], {actor: who, seconds: 0, text: '— Игрок помог соседям.', facts: [{mode: 'said', quote: 'Игрок помог соседям', proposition: {subject: 'player', predicate: 'did', value: 'помог соседям', severity: 3, good: true}}]});
  const b = rel(ctx, u, 'alla'); say('vera'); const one = rel(ctx, u, 'alla');
  yard(ctx, u, ['alla', 'gleb'], {id: 'second'}); say('gleb'); // Глеб первого рассказа не слышал: источник независимый
  assert.ok(one.respect > b.respect, 'рассказ не подействовал вовсе');
  assert.deepEqual(rel(ctx, u, 'alla'), one, 'второй рассказчик дал вторую оценку');
  assert.equal(state(ctx, u).cognition.memories.filter(m => m.npc === 'alla' && m.claim.value === 'помог соседям').length, 2, 'второй источник не записан');
  const st = state(ctx, u), npc = st.characters.alla;
  st.deeds = [{id: 'x', actor: 'player', kind: 'rescue', beneficiary: 'nina', outcome: 'succeeded', weight: 5, good: true, appraisals: {}}];
  const heard = (value, prior) => appraiseHeard({state: st, npc, rel: rel(ctx, u, 'alla'), pending: new Map(prior ? [['x', prior]] : []), m: {source: 'vera', reliability: 0.8, claim: {subject: 'player', predicate: 'did', value, severity: 5, concerns: ['nina'], good: true, deed_id: 'x'}}});
  const part = heard('попытка: спасение — Нина'), full = heard('спасение — Нина'), rest = heard('спасение — Нина', part.appraisal);
  assert.ok(Math.abs(part.delta.respect + rest.delta.respect - full.delta.respect) < 0.05, JSON.stringify([part.delta, rest.delta, full.delta]));
  assert.equal(heard('спасение — Нина', full.appraisal), null);
});

test('36-13а сделанное добро оценивается один раз: изменение отношения — ровно оценка поступка, без второй за сам акт', () => {
  const ctx = liteSetup(), u = world(ctx, 'once', {keep: ['nina']}); yard(ctx, u, ['nina']);
  const b = rel(ctx, u, 'nina'), {res} = play(ctx, u, [act('help', 'nina', 'доношу её сумки до двери', {outcome: 'succeeded'})]);
  const deltas = ctx.owner('get_history', {universe_id: u, limit: 500}).events.filter(e => e.type === 'turn_resolved').at(-1).payload.consequences.relation_deltas.filter(d => d.npc === 'nina' && d.subject === 'player');
  assert.equal(deltas.length, 1, JSON.stringify(deltas)); const a = rel(ctx, u, 'nina');
  for (const [k, v] of Object.entries(deltas[0].delta)) assert.ok(Math.abs(a[k] - b[k] - v) < 0.02, `${k}: ${a[k] - b[k]} против ${v}`);
  void res;
});
