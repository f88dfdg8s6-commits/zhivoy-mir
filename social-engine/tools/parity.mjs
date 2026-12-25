// Парное сравнение (docs/AUDIT_V36.md, «Сюжетная броня»): один и тот же поступок совершает игрок и NPC с теми же исходными
// отношениями и тем же возрастом. Расхождение, которое держится во всех мирах, — преимущество самого статуса игрока.
//   node tools/parity.mjs [миров] — таблица средних изменений отношения Нины к исполнителю и её решений.
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {op, rev} from '../test/helpers.mjs';
import {liteSetup} from '../test/lite-helpers.mjs';
import {decide} from '../src/lite/hearts.js';
import {act, play, rel, state, world, yard} from '../test/lite-v36-helpers.mjs';

export const START = {trust: 50, sympathy: 50, respect: 50, cooperation: 50};
export const CASES = {
  'грубость': [['mock', 'Нина, ты опять нарядилась']], 'оскорбление': [['insult', 'Нина, ты дура']], 'унижение': [['spit', 'плюю на Нину, посмотрите все на неё, ничтожество']], 'угроза': [['threaten', 'Нина, я тебе устрою']],
  'физическая агрессия': [['strike', 'бью Нину по лицу']], 'обман раскрыт': [['lie_exposed', 'Нина, признаюсь, что врал']], 'предательство': [['betray', 'сдаю Нину хозяину']], 'помощь': [['help', 'доношу сумки Нины до двери', {outcome: 'succeeded'}]],
  'спасение': [['rescue', 'вытаскиваю Нину из-под балки', {outcome: 'succeeded'}]], 'подарок': [['gift', 'дарю Нине шарф']], 'извинение': [['insult', 'Нина, ты дура'], ['apology', 'Нина, прости меня']], 'нарушение обещания': [['promise', 'Нина, обещаю, починю кран', {promise: {kind: 'do', what: 'починить кран'}}], ['break_promise', 'кран чинить не буду, забыл', {obligation_id: 'o1'}]],
  'разговор': [['small_talk', 'Нина, как день прошёл']], 'флирт': [['flirt', 'Нина, ты сегодня красивая']]
};
const D = ['trust', 'respect', 'sympathy', 'fear', 'resentment', 'irritation', 'dislike', 'cooperation'];
/** Средние изменения у Нины после поступка, совершённого actor. */
export function measure(name, actor, worlds = 8) {
  const sum = Object.fromEntries(D.map(d => [d, 0])); let ended = 0;
  for (let i = 0; i < worlds; i++) {
    const ctx = liteSetup(), other = actor === 'player' ? 'player' : actor;
    // Двойник — NPC без вкусов и ценностей, которые могли бы понравиться или не понравиться: у игрока их движок тоже не знает.
    const plain = c => { c.personality.values = [{id: 'neutral', weight: 0.5, violated_by: [], upheld_by: []}]; c.personality.preferences = {...c.personality.preferences, likes: [], dislikes: []}; c.personality.attachments = []; c.age = 30; };
    const u = world(ctx, `par${i}`, {keep: ['nina', 'gleb'], patch: {nina: c => { c.age = 30; c.personality.attachments = []; c.relations = {[other]: {...START}}; }, gleb: plain, player: c => { c.age = 30; }}});
    yard(ctx, u, ['nina', 'gleb']);
    const b = rel(ctx, u, 'nina', other);
    for (const [k, q, extra] of CASES[name]) play(ctx, u, [act(k, 'nina', q, extra)], {actor, seconds: 5});
    const a = rel(ctx, u, 'nina', other);
    for (const d of D) sum[d] += a[d] - b[d];
    ended += state(ctx, u).decisions.some(x => x.npc === 'nina' && x.subject === other) ? 1 : 0;
  }
  return {...Object.fromEntries(D.map(d => [d, Math.round(sum[d] / worlds * 100) / 100])), decided: ended / worlds};
}
/** Доля «да» Нины на приглашение от actor при одинаковых чувствах: решает одна функция движка, число миров — только настроение дня. */
export function consentShare(step, actor, feelings, seeds = 400) {
  const ctx = liteSetup(), u = world(ctx, 'consent', {keep: ['nina', 'gleb'], patch: {nina: c => { c.age = 30; c.personality.social = {...c.personality.social, romance_openness: 0.7, desire: 0.7, interested_in: ['male'], attracted_to: ['male']}; c.personality.attachments = []; c.relations = {player: {...START}, gleb: {...START}}; }, gleb: c => { c.age = 30; c.gender = 'male'; }, player: c => { c.age = 30; c.gender = 'male'; }}});
  const st = structuredClone(state(ctx, u)); let yes = 0;
  st.relations.nina ??= {}; for (const x of ['player', 'gleb']) st.relations.nina[x] = {...rel(ctx, u, 'nina', x), ...feelings};
  for (let i = 0; i < seeds; i++) yes += decide({state: st, seed: `c${i}`, npc: st.characters.nina, from: actor, step}).answer === 'accepted' ? 1 : 0;
  return yes / seeds;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const n = +(process.argv[2] ?? 8); void op; void rev;
  for (const name of Object.keys(CASES)) for (const who of ['player', 'gleb']) { let r; try { r = measure(name, who, n); } catch (e) { r = {error: `${e.code}: ${e.message}`.slice(0, 200)}; } console.log(name.padEnd(20), (who === 'player' ? 'игрок' : 'NPC').padEnd(6), JSON.stringify(r)); }
}
