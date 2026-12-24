// v3.6: обновление и откат не должны необратимо портить сохранения.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, mkdtempSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {SECRET, op, rev, roles} from './helpers.mjs';
import {liteSetup} from './lite-helpers.mjs';
import {act, home, play, state, wait, world, yard} from './lite-v36-helpers.mjs';
import {SocialEngine} from '../src/engine.js';
import {Store} from '../src/store.js';

const dir = () => mkdtempSync(join(tmpdir(), 'v36-compat-'));
test('36-90 старая сборка не может дописать журнал lite-3.6: запись прерывается, журнал цел; вселенные lite-3.5 рядом не задеты', () => {
  const ctx = liteSetup(), u = world(ctx, 'g36'), v = world(ctx, 'g35', {rules: 'lite-3.5'});
  const db = ctx.engine.store.db, count = x => db.prepare('SELECT count(*) n FROM events WHERE universe_id=?').get(x).n;
  const cols = db.prepare('PRAGMA table_info(events)').all().map(c => c.name);
  const raw = x => { const e = db.prepare('SELECT * FROM events WHERE universe_id=? ORDER BY seq DESC LIMIT 1').get(x); return db.prepare(`INSERT INTO events(${cols.join(',')}) VALUES(${cols.map(() => '?').join(',')})`).run(...cols.map(c => c === 'seq' ? e.seq + 1 : e[c])); };
  const n = count(u);
  assert.throws(() => raw(u), /RULES_UNSUPPORTED/);
  assert.equal(count(u), n);
  yard(ctx, u, ['nina']); play(ctx, u, [act('small_talk', 'nina', 'болтаю')]);
  assert.ok(count(u) > n, 'своя сборка пишет');
  assert.throws(() => raw(u), /RULES_UNSUPPORTED/, 'затвор остался открыт');
  raw(v); // в 3.5 затвора нет: прежнее поведение не изменено
  assert.ok(ctx.owner('verify_integrity', {universe_id: u}).ok);
});

test('36-91 без вселенных lite-3.6 база не меняется: ни таблицы, ни триггера', () => {
  const ctx = liteSetup(), u = world(ctx, 'only35', {rules: 'lite-3.5'});
  wait(ctx, u, 9);
  assert.equal(ctx.engine.store.db.prepare("SELECT count(*) n FROM sqlite_master WHERE name LIKE '%guard%'").get().n, 0);
});

test('36-92 неизвестные (будущие) правила: ничего не читаем по-старому и ничего не пишем; в списке видно, почему', () => {
  const ctx = liteSetup(), u = world(ctx, 'future');
  const real = ctx.engine.store.universe.bind(ctx.engine.store);
  ctx.engine.store.universe = id => { const x = real(id); return x && id === u ? {...x, state: {...x.state, rules: 'lite-9.9'}} : x; };
  for (const [t, a] of [['get_turn_context', {}], ['advance_time', {operation_id: op(), expected_revision: 1, hours: 1}]]) assert.throws(() => ctx.owner(t, {universe_id: u, ...a}), e => e.code === 'RULES_UNSUPPORTED');
  const row = ctx.owner('list_universes', {}).universes.find(x => x.id === u);
  assert.ok(row.unsupported && row.rules === 'lite-9.9');
});

test('36-93 потерян или подменён ключ: сервер не создаёт новый молча и не портит журнал; с прежним ключом всё открывается', () => {
  const d = dir(), file = join(d, 'social-engine.db'), key = join(d, 'social-engine.key');
  const open = () => new Store(file);
  try {
    const s = open(); s.close();
    assert.ok(existsSync(key), 'пустая база создаёт ключ как прежде');
    const db = new DatabaseSync(file);
    const cols = db.prepare('PRAGMA table_info(events)').all();
    const add = i => db.prepare(`INSERT INTO events(${cols.map(c => c.name).join(',')}) VALUES(${cols.map(() => '?').join(',')})`).run(...cols.map(c => c.name === 'seq' ? i : /INT/.test(c.type) ? i : `${c.name}${i}`));
    add(1); add(2); db.close();
    assert.throws(open, e => e.code === 'KEY_MISMATCH');
    renameSync(key, key + '.bak');
    assert.throws(open, e => e.code === 'KEY_MISSING');
    assert.ok(!existsSync(key), 'новый ключ создан поверх чужого журнала');
  } finally { rmSync(d, {recursive: true, force: true}); }
});

test('36-94 B-03: перезапуск сервера — поступки, обязательства и статусы обращений те же, без дублей; игра продолжается', () => {
  const ctx = liteSetup(), u = world(ctx, 'restart');
  yard(ctx, u, ['nina']);
  play(ctx, u, [act('rescue', 'nina', 'вытаскиваю', {outcome: 'succeeded'}), act('promise', 'nina', 'Вернусь через полчаса', {promise: {kind: 'return', due_in_minutes: 30}})]);
  home(ctx, u); wait(ctx, u, 9);
  const again = {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), hours: 24};
  const before = structuredClone(state(ctx, u));
  ctx.engine.close();
  const engine = SocialEngine.open(ctx.path, {secret: SECRET}), next = {engine, ...roles(engine, ctx.tokens)};
  assert.deepEqual(state(next, u), before);
  assert.ok(before.deeds.filter(d => d.actor === 'player').length === 1 && before.obligations[0].status === 'overdue');
  next.narrator('advance_time', again);
  const r = rev(next, u), n = state(next, u).intentions.length;
  next.narrator('advance_time', again);
  assert.deepEqual([rev(next, u), state(next, u).intentions.length], [r, n], 'повтор операции прошёл второй раз');
  assert.equal(state(next, u).obligations[0].history.filter(h => h.status === 'overdue' && !h.note).length, 1);
  const v = next.owner('verify_integrity', {universe_id: u});
  assert.ok(v.ok && v.replay_matches_snapshot);
  engine.close();
});

test('36-95 правила по умолчанию не изменились; вселенные прежних правил сами не переводятся', () => {
  const ctx = liteSetup(), u = world(ctx, 'v35', {rules: 'lite-3.5'});
  yard(ctx, u, ['nina']); wait(ctx, u, 24);
  assert.equal(state(ctx, u).rules, 'lite-3.5');
  for (const k of ['deeds', 'obligations', 'interpretation_overrides']) assert.ok(!(k in state(ctx, u)), k);
});
