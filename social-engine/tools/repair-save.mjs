// Диагностика и безопасная правка старого сохранения lite-3.6. Исходный файл открывается только на чтение копией и не меняется.
//   node tools/repair-save.mjs --db <файл.db> --universe <id>                       что не так и что предлагается
//   node tools/repair-save.mjs --db <файл.db> --universe <id> --out <новый.db>      то же, применённое к копии
// Ключ подписи — SOCIAL_ENGINE_SECRET или social-engine.key рядом с базой (для --out положите его и рядом с копией). Правятся только пометки происхождения воспоминаний; подробности — src/lite/integrity.js.
import {existsSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {SocialEngine} from '../src/engine.js';
import {examine, repairPlan} from '../src/lite/integrity.js';

export function repairSave({db, universe, out = null, secret}) {
  if (!existsSync(db)) throw new Error(`Нет файла ${db}`);
  if (out && (resolve(out) === resolve(db) || existsSync(out))) throw new Error('Нужен новый файл: поверх существующего правка не пишется.');
  const keyFile = join(dirname(resolve(db)), 'social-engine.key'); secret ??= process.env.SOCIAL_ENGINE_SECRET ?? (existsSync(keyFile) ? readFileSync(keyFile, 'utf8').trim() : undefined);
  if (!secret) throw new Error('Нужен ключ подписи: SOCIAL_ENGINE_SECRET или social-engine.key рядом с базой.');
  const dir = out ? null : mkdtempSync(join(tmpdir(), 'repair-')), path = out ?? join(dir, 'copy.db');
  const src = new DatabaseSync(db, {readOnly: true}); try { src.prepare('VACUUM INTO ?').run(path); } finally { src.close(); }
  const e = SocialEngine.open(path, {secret}), owner = {id: 'repair', role: 'owner', universes: '*'};
  try {
    const u = e.store.universe(universe), before = examine(u.state), plan = repairPlan(u.state);
    if (plan.memories.length) e.mutate(owner, {universe_id: universe, expected_revision: u.revision}, (state, emit) => { emit('history_marked', {memories: plan.memories}); return {}; });
    return {universe, found: before.length, marked: plan.memories.length, left: plan.left, after: examine(e.store.universe(universe).state).filter(x => x.level === 'contradiction').length, out};
  } finally { e.close(); if (dir) rmSync(dir, {recursive: true, force: true}); }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = k => { const i = process.argv.indexOf(`--${k}`); return i < 0 ? undefined : process.argv[i + 1]; };
  console.log(JSON.stringify(repairSave({db: arg('db'), universe: arg('universe'), out: arg('out') ?? null}), null, 2));
}
