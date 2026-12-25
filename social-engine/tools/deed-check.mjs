// v3.6: прогон сетки deed-gen.mjs через сам движок: вопрос, отказ или принято. `node tools/deed-check.mjs [--list]`.
import {fileURLToPath} from 'node:url';
import {deeds} from './deed-gen.mjs';
import {extractSpeech} from '../src/turn/speech.js';
import {liteSetup} from '../test/lite-helpers.mjs';
import {act, play, state, world, yard} from '../test/lite-v36-helpers.mjs';

const W = {}, WHO = {vera: 'Вера', nina: 'Нина'};
/** Мир, на состоянии которого судят фразы: во дворе Вера, Нина и Тимур, прошлый ход игрока обращён к talk. Сам мир не меняется. */
export function court(talk = 'vera') {
  if (W[talk]) return W[talk]; const ctx = liteSetup(), u = world(ctx, 'court', {keep: ['nina', 'timur', 'vera']}); yard(ctx, u, ['nina', 'timur', 'vera']); play(ctx, u, [act('small_talk', talk, `Здравствуй, ${WHO[talk]}`)]); return (W[talk] = {ctx, u, st: state(ctx, u)});
}
/** Решение движка об одном акте: 'принято' | 'вопрос' | 'отказ' и причина. Тот же код, что в submit_action, без записи хода. */
export function judge(text, a, talk) {
  const {ctx, st} = court(talk), asks = [];
  try { ctx.engine.verifyActs(st, 'player', text, [a], extractSpeech(text), st.scene.present.map(p => p.id), [], {asks}); } catch (e) { if (!e.code) throw e; return {d: 'отказ', why: e.message}; }
  return asks.length ? {d: 'вопрос', why: asks.flatMap(a => a.why).join('; ')} : {d: 'принято', why: ''};
}
export function measure(list = deeds()) {
  const out = {ложно_принято: [], ложно_отказано: [], лишний_вопрос: [], отрицательных: 0, положительных: 0};
  for (const x of list) { const {d, why} = judge(x.text, {kind: x.kind, target: 'vera', quote: x.quote, ...x.extra}), row = {...x, d, why};
    if (x.real) { out.положительных++; if (d === 'отказ') out.ложно_отказано.push(row); if (d === 'вопрос') out.лишний_вопрос.push(row); } else { out.отрицательных++; if (d === 'принято') out.ложно_принято.push(row); } }
  return out;
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const m = measure(); for (const [k, v] of Object.entries(m)) { console.log(k, Array.isArray(v) ? v.length : v); if (Array.isArray(v) && process.argv.includes('--list')) for (const x of v) console.log('  ', x.event, '|', x.form, '|', x.cut, '|', x.text, '|', x.why.slice(0, 130)); }
}
