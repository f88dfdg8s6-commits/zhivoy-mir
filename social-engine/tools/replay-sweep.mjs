// Сквозная сверка: каждый мир, созданный любым тестом, в конце пересчитывается из журнала и сверяется с сохранённым состоянием,
// а история мира lite-3.6 проверяется на смысловые противоречия (src/lite/integrity.js). Тесты при этом идут как обычно.
//   REPLAY_SWEEP=<файл.jsonl> NODE_OPTIONS="--import ./tools/replay-sweep.mjs" npm test
//   node tools/replay-sweep.mjs --report <файл.jsonl>
// Расхождения ожидаемы только в мирах, которые тест испортил нарочно (подмена записей, чужой ключ, старая сборка): они перечисляются.
import {appendFileSync, readFileSync} from 'node:fs';
import {basename} from 'node:path';
import {SocialEngine} from '../src/engine.js';

const out = process.env.REPLAY_SWEEP, file = basename(process.argv[1] ?? '');
if (out && file.endsWith('.test.mjs')) {
  const {open} = SocialEngine, {close} = SocialEngine.prototype, live = new Set();
  const check = e => {
    if (!live.delete(e)) return;
    try {
      for (const id of e.store.universeIds()) {
        const v = e.t_verify_integrity({role: 'owner'}, {universe_id: id});
        appendFileSync(out, JSON.stringify({file, id, ok: v.ok, chain: v.chain.ok, snapshot: v.snapshot_hash_valid, difference: v.replay_difference, contradictions: v.history?.found?.filter(x => x.level === 'contradiction').map(x => x.code)}) + '\n');
      }
    } catch (x) { appendFileSync(out, JSON.stringify({file, error: x.message}) + '\n'); }
  };
  SocialEngine.open = (...a) => { const e = open.apply(SocialEngine, a); live.add(e); return e; };
  SocialEngine.prototype.close = function () { check(this); return close.call(this); };
  process.on('exit', () => { for (const e of [...live]) check(e); });
}
if (process.argv[2] === '--report') {
  const rows = readFileSync(process.argv[3], 'utf8').trim().split('\n').map(x => JSON.parse(x)), bad = rows.filter(r => !r.ok || r.contradictions?.length), n = {};
  for (const r of bad) { const k = `${r.file}: ${r.error ?? [!r.chain && 'журнал', !r.snapshot && 'снимок', r.difference && (r.difference.only_later_fields ? 'поля новее сохранения' : `пересчёт (${r.difference.paths[0]})`), !r.ok && r.chain && r.snapshot && !r.difference && 'пересчёт', ...new Set(r.contradictions ?? [])].filter(Boolean).join(', ')}`; n[k] = (n[k] ?? 0) + 1; }
  console.log(`Миров: ${rows.length}, полностью сошлись: ${rows.length - bad.length}`); for (const [k, v] of Object.entries(n)) console.log(`${String(v).padStart(4)} × ${k}`);
}
