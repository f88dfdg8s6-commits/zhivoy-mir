// Аудит §24: настоящие сохранения сборок 36ac10d (E+F) и 4e62b03 (группа C), сделанные test/fixtures/make-old-save.mjs, в новой сборке.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, writeFileSync, existsSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {SocialEngine} from '../src/engine.js';
import {hashOf} from '../src/util.js';
import {relation} from '../src/social/state.js';
import {replayDifference} from '../src/lite/integrity.js';
import {repairSave} from '../tools/repair-save.mjs';
import {SECRET, op, tempDb} from './helpers.mjs';

const U = 'old-save', OWNER = {id: 'owner', role: 'owner', universes: '*'}, NARRATOR = {id: 'narrator', role: 'narrator', universes: '*'};
const save = n => { const f = tempDb(); writeFileSync(f, gunzipSync(readFileSync(new URL(`./fixtures/save-${n}.db.gz`, import.meta.url)))); return f; };
const open = f => { const e = SocialEngine.open(f, {secret: SECRET}); return {e, s: () => e.store.universe(U).state, call: (p, t, x = {}) => e.call(p, t, {universe_id: U, ...x}), rev: () => e.store.universe(U).revision}; };
const rows = s => Object.fromEntries(Object.keys(s.characters).flatMap(a => Object.keys(s.characters).filter(b => b !== a).map(b => [`${a}→${b}`, relation(s, a, b)])));

for (const n of ['36ac10d', '4e62b03']) test(`старое сохранение ${n}: открывается, ничего не теряет, играется дальше и не начисляет повторно`, () => {
  const f = save(n), {e, s, call, rev} = open(f);
  try {
    const was = s(), hash = hashOf(was), owner = call(OWNER, 'verify_integrity'), told = call(NARRATOR, 'get_turn_context');
    assert.equal(hashOf(s()), hash, 'открытие и чтение сохранения не меняют');
    assert.deepEqual([owner.chain.ok, owner.snapshot_hash_valid, owner.rules.ok], [true, true, true]);
    if (n === '4e62b03') assert.equal(owner.replay_difference.only_later_fields, true); else assert.equal(owner.ok, true);
    assert.ok(owner.history.found.some(x => x.code === 'eyewitness_not_present') && owner.history.found.some(x => x.level === 'uncertain' && x.code === 'origin_unknown'), 'старые ошибки названы');
    assert.ok(!JSON.stringify(told).includes('eyewitness_not_present'));
    assert.equal(Object.keys(was.characters).length, 11); assert.ok(was.deeds.length >= 2 && was.social_log.length > 100 && Object.keys(was.turns).length >= 6);
    const kept = was.obligations.find(o => o.status === 'fulfilled'), due = was.obligations.find(o => o.status === 'open'); assert.ok(kept && due);
    assert.throws(() => call(OWNER, 'record_outcome', {operation_id: op(), expected_revision: rev(), turn_id: kept.turn_id, quote: 'кран', obligation_id: kept.id, outcome: 'succeeded'}), 'исполненное второй раз не начисляется');
    const before = structuredClone(rows(was)), appraised = Object.fromEntries(was.deeds.map(d => [d.id, d.appraisals]));
    const wait = {operation_id: op(), universe_id: U, expected_revision: rev(), hours: 1}, r1 = e.call(NARRATOR, 'advance_time', wait), h1 = hashOf(s());
    assert.deepEqual(e.call(NARRATOR, 'advance_time', wait), {...r1, replayed: true}); assert.equal(hashOf(s()), h1, 'повтор запроса ничего не добавил');
    for (const [k, v] of Object.entries(before)) for (const [q, x] of Object.entries(v)) assert.ok(Math.abs(rows(s())[k][q] - x) < 25, `${k}.${q}: за час не пересчитано заново`);
    call(NARRATOR, 'advance_time', {operation_id: op(), expected_revision: rev(), hours: 72});
    const now = s();
    for (const d of was.deeds) { const x = now.deeds.find(y => y.id === d.id); assert.ok(x, d.id); for (const [npc, a] of Object.entries(appraised[d.id])) assert.deepEqual(x.appraisals[npc], a, `${npc} не оценивает ${d.id} заново`); }
    assert.equal(now.obligations.find(o => o.id === due.id).status, 'open', 'настоящее обещание живо');
    assert.equal(now.obligations.filter(o => o.id === kept.id && o.status === 'fulfilled').length, 1);
    assert.equal(JSON.stringify(now.social_log.slice(0, was.social_log.length)), JSON.stringify(was.social_log), 'записанная история не переписана');
    assert.equal(call(OWNER, 'verify_integrity').chain.ok, true);
  } finally { e.close(); }
  const again = open(f); try { assert.equal(again.call(OWNER, 'verify_integrity').snapshot_hash_valid, true, 'и после перезапуска'); } finally { again.e.close(); }
});
test('испорченная история: правка только на копии, без удаления, выдуманных свидетелей и пересчёта отношений', () => {
  const f = save('36ac10d'), bytes = readFileSync(f), out = `${f}.fixed.db`, plan = repairSave({db: f, universe: U, secret: SECRET});
  assert.ok(plan.marked > 0 && !existsSync(out)); assert.ok(readFileSync(f).equals(bytes), 'исходный файл не тронут');
  repairSave({db: f, universe: U, out, secret: SECRET}); assert.ok(readFileSync(f).equals(bytes));
  assert.throws(() => repairSave({db: f, universe: U, out: f, secret: SECRET})); assert.throws(() => repairSave({db: f, universe: U, out, secret: SECRET}), /новый файл/);
  const a = open(f), b = open(out);
  try {
    const x = a.s(), y = b.s(), changed = y.cognition.memories.filter((m, i) => hashOf(m) !== hashOf(x.cognition.memories[i]));
    assert.equal(y.cognition.memories.length, x.cognition.memories.length); assert.equal(changed.length, plan.marked);
    for (const m of changed) { assert.equal(m.origin, 'unknown'); assert.match(m.circumstances, /неизвестно/); assert.notEqual(m.claim.subject === 'player' && m.claim.predicate === 'did', true, 'автор скрытой помощи больше не «увиден»'); }
    assert.deepEqual(rows(y), rows(x)); assert.deepEqual(y.deeds, x.deeds);
    const r = b.call(OWNER, 'verify_integrity'); assert.equal(r.ok, true, 'правка записана в журнал и воспроизводится');
    assert.ok(r.history.contradictions < a.call(OWNER, 'verify_integrity').history.contradictions);
    b.call(NARRATOR, 'advance_time', {operation_id: op(), expected_revision: b.rev(), hours: 48});
  } finally { a.e.close(); b.e.close(); }
});
test('расхождение с журналом: служебные поля новее сохранения отличаются от настоящей порчи', () => {
  assert.equal(replayDifference({life: {}, departures: [{npc: 'a'}]}, {life: {spans: {player: [[1, 2]]}}, departures: [{npc: 'a', place_id: 'room'}]}).only_later_fields, true);
  for (const [a, b] of [[{life: {}, x: 1}, {life: {spans: {}}, x: 2}], [{relations: {}}, {relations: {nina: {}}}], [{departures: [{npc: 'a'}]}, {departures: [{npc: 'b', place_id: 'room'}]}]]) assert.equal(replayDifference(a, b).only_later_fields, false);
  assert.deepEqual(replayDifference({a: 1}, {a: 1}), {only_later_fields: false, paths: []});
});
