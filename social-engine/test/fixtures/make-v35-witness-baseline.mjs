// Генератор эталона для защитного теста 35-102 (правки В, свидетели).
// Запускается ОДИН раз на сборке до правок В (коммит b0822ae); результат хранится в репозитории.
//   node --disable-warning=ExperimentalWarning test/fixtures/make-v35-witness-baseline.mjs
import {writeFileSync} from 'node:fs';
import {liteSetup} from '../lite-helpers.mjs';
import {ACT, brawlScene, hit, importWorld} from '../lite-v35-escalation-helpers.mjs';
import {relation} from '../../src/social/state.js';

const ctx = liteSetup();
const v34 = [];
for (let i = 0; i < 6; i++) {
  const u = importWorld(ctx, `w102-${i}`, {rules: 'lite-3.4'});
  brawlScene(ctx, u, {rules: 'lite-3.4'});
  const h = hit(ctx, u, 't1', [ACT.strike]);
  const st = ctx.engine.store.universe(u).state;
  v34.push({witness: h.witness?.reaction ?? null, rel: relation(st, 'nina', 'player'), intentions: st.intentions.map(({id, ...x}) => x)});
}
writeFileSync(new URL('./v35-witness-baseline.json', import.meta.url), JSON.stringify({made_at_commit: 'b0822ae', v34}, null, 1) + '\n');
console.log('ok', v34.length);
