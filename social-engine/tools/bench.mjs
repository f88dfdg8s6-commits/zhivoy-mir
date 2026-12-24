// Замеры производительности — отдельно от функциональных проверок (docs/TESTING.md).
//   node tools/bench.mjs [--repeats 5] [--root <другая сборка>] [--only месяц]
// Каждый замер — в отдельном процессе; печатается среда, медиана, разброс и наибольшая занятая память. Предел прежний: 30 000 мс
// на месяц с 50 местами. Измеряйте на свободной машине: при параллельной нагрузке в 4 потока время вырастает вдвое-втрое.
import {spawnSync} from 'node:child_process';
import {cpus, loadavg, totalmem} from 'node:os';
import {dirname, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const self = fileURLToPath(import.meta.url), arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i < 0 ? d : process.argv[i + 1]; };
const root = resolve(arg('root', resolve(dirname(self), '..'))), at = p => import(pathToFileURL(resolve(root, p)).href);
const LIMIT = {'35-38: месяц, 50 мест': 30_000};

async function world(rules, n) {
  const [{liteSetup, liteScenario}, {op, rev}, {YARD}] = await Promise.all([at('test/lite-helpers.mjs'), at('test/helpers.mjs'), at('test/lite-v35-fixtures.mjs')]);
  const ctx = liteSetup(), sc = liteScenario(), u = 'bench', base = YARD();
  const places = Array.from({length: n - 1}, (_, i) => ({...structuredClone(base), id: `p${i}`, title: `Место номер ${i}`}));
  places.unshift({id: 'room', title: 'Комната игрока', kind: 'съёмная комната', noise_base: 0.1, rhythm: [{when: '00:00-24:00', busy: 0}], figures: [], happenings: []});
  ctx.owner('import_universe', {operation_id: op(), universe: {...sc.universe, universe_id: u, title: 'Замер', rules}, characters: sc.characters, places: places.slice(0, 20)});
  for (const place of places.slice(20)) ctx.narrator('describe_place', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), place});
  ctx.narrator('set_scene', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), scene: {id: 'far', title: 'В дороге', publicness: 'private', noise: 0.1, location: 'Комната игрока', place_id: 'room', present: [{id: 'player', distance: 'near'}]}});
  return hours => ctx.narrator('advance_time', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), hours});
}
const CASES = {
  '35-38: месяц, 50 мест': async () => { const go = await world('lite-3.5', 50); return () => go(24 * 30); },
  '3.6: месяц, 50 мест': async () => { const go = await world('lite-3.6', 50); return () => go(24 * 30); },
  '3.6: сутки, 50 мест': async () => { const go = await world('lite-3.6', 50); return () => go(24); }
};
if (process.argv.includes('--case')) {
  const run = await CASES[arg('case')](), t0 = performance.now(); run();
  console.log(JSON.stringify({ms: Math.round(performance.now() - t0), rss_mb: Math.round(process.resourceUsage().maxRSS / 1024)}));
} else {
  const repeats = +arg('repeats', 5), only = arg('only', '');
  console.log(JSON.stringify({node: process.version, cpu: cpus()[0].model, cores: cpus().length, memory_gb: Math.round(totalmem() / 2 ** 30), load: loadavg().map(x => +x.toFixed(2)), repeats, root}));
  for (const name of Object.keys(CASES).filter(n => n.includes(only))) {
    const list = Array.from({length: repeats}, () => { const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', self, '--case', name, '--root', root], {encoding: 'utf8'}); if (r.status) throw new Error(r.stderr); return JSON.parse(r.stdout.trim().split('\n').at(-1)); });
    const ms = list.map(x => x.ms).sort((a, b) => a - b), median = ms[Math.floor(ms.length / 2)];
    console.log(JSON.stringify({case: name, median_ms: median, min_ms: ms[0], max_ms: ms.at(-1), spread: +((ms.at(-1) - ms[0]) / median).toFixed(2), max_rss_mb: Math.max(...list.map(x => x.rss_mb)), ...(LIMIT[name] ? {limit_ms: LIMIT[name], within: median < LIMIT[name]} : {})}));
  }
}
