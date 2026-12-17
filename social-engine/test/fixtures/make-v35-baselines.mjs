// Генератор эталонов для защитных тестов правок v3.5 (35-64, 35-72, 35-73).
// Запускается ОДИН раз на сборке до правок (коммит с красными тестами); результат хранится в репозитории.
// Повторный запуск после правок не нужен и не допускается: эталон фиксирует поведение до изменений.
//   node --disable-warning=ExperimentalWarning test/fixtures/make-v35-baselines.mjs
import {writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {op, rev} from '../helpers.mjs';
import {liteScenario, liteSetup, liteNarration} from '../lite-helpers.mjs';
import {reduce} from '../../src/reducer.js';
import {YARD} from '../lite-v35-fixtures.mjs';
import {SEQUENCES, runSequence} from '../lite-v35-escalation-helpers.mjs';
import {projection} from './v35-projection.mjs';

const dir = new URL('.', import.meta.url);
const SEEDS = 12;

// 35-64: журнал вселенной lite-3.5 с событиями вне присутствия (как в живой проверке) и проекция свёртки.
{
  const ctx = liteSetup();
  const sc = liteScenario();
  const fight = {...YARD().happenings[3], when: ['00:00-24:00'], per_hour: 3, cooldown_h: 48};
  ctx.owner('import_universe', {operation_id: op(), universe: {...sc.universe, universe_id: 'journal35', rules: 'lite-3.5'}, characters: sc.characters, canon: sc.canon,
    places: [{...YARD(), happenings: [...YARD().happenings.slice(0, 3), fight, YARD().happenings[4]]}]});
  const u = 'journal35';
  const set = s => ctx.narrator('set_scene', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), scene: s});
  const yard = id => ({id, title: 'Во дворе', publicness: 'public', noise: 0.3, location: 'Двор дома на Баумана', place_id: 'yard',
    present: [{id: 'player', distance: 'near'}, {id: 'vera', distance: 'near'}]});
  set(yard('y1'));
  set({id: 'flat', title: 'Квартира', publicness: 'private', noise: 0.1, location: 'Квартира Максима', place_id: 'flat', present: [{id: 'player', distance: 'near'}]});
  ctx.narrator('advance_time', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), hours: 40});
  set(yard('y2'));
  const res = ctx.narrator('submit_action', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 't1', actor_id: 'player',
    duration_seconds: 600, player_text: 'Стою у подъезда и смотрю по сторонам.', acts: []});
  const n = liteNarration(ctx, u, res);
  const c = ctx.narrator('submit_narration', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 't1', ...n, commit: true});
  if (!c.committed) throw new Error('эталонный ход не сохранён: ' + JSON.stringify(c.violations));
  const events = [];
  for (let after = 0; ;) { const h = ctx.owner('get_history', {universe_id: u, after, limit: 500}); events.push(...h.events.map(e => ({type: e.type, payload: e.payload}))); if (h.events.length < 500) break; after = h.events.at(-1).seq; }
  if (!events.some(e => e.type === 'offscreen_period' && e.payload.happenings.length)) throw new Error('в эталонном журнале нет событий вне присутствия');
  let s = null;
  for (const e of events) s = reduce(s, e);
  const hash = createHash('sha256').update(JSON.stringify(projection(s))).digest('hex');
  writeFileSync(new URL('v35-journal-before-fixes.json', dir), JSON.stringify({note: 'журнал lite-3.5 до правок; проекция свёртки — v35-projection.mjs', projection_sha256: hash, events}));
  console.log('журнал:', events.length, 'событий, проекция', hash.slice(0, 16));
}

// 35-72 и 35-73: решения адресата и свидетеля до правок.
{
  const ctx = liteSetup();
  const out = {seeds: SEEDS, verbal_v35: runSequence(ctx, {prefix: 'b35v', seeds: SEEDS, rules: 'lite-3.5', sequence: SEQUENCES.verbal}),
    escalation_v34: runSequence(ctx, {prefix: 'b34e', seeds: SEEDS, rules: 'lite-3.4', sequence: SEQUENCES.escalation}),
    escalation_v33: runSequence(ctx, {prefix: 'b33e', seeds: SEEDS, rules: 'lite-3.3', sequence: SEQUENCES.escalation})};
  writeFileSync(new URL('v35-escalation-baseline.json', dir), JSON.stringify(out, null, 1));
  const kinds = Object.fromEntries(Object.entries(out).filter(([k]) => k !== 'seeds').map(([k, v]) => [k, [...new Set(v.flat().map(x => x.target))]]));
  console.log('решения до правок:', JSON.stringify(kinds));
}
