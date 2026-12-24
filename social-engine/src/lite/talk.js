// v3.6: обычный разговор. Повтор не накручивает: n-й удачный (или неудачный) разговор той же пары меняет отношение в
// 1/(1+n) от первого — то же правило, что у общих событий в hearts.js. Поэтому сотня бесед о погоде не превращает
// знакомых в лучших друзей, а сотня хмурых встреч — во врагов: крупные перемены остаются за поступками и событиями.
export const TALK = Object.freeze({GOOD: {sympathy: 3, trust: 2}, BAD: {irritation: 5, sympathy: -2}});
/** Сколько таких разговоров у x с y уже было: sign > 0 — удачных, иначе неудачных. */
export const talkCount = (state, x, y, sign) => state.life?.talked?.[`${x}>${y}`]?.[sign > 0 ? 0 : 1] ?? 0;
export const talkWeight = n => 1 / (1 + n);
/** Учёт: tally — {пара: [удачных, неудачных]} одного расчёта. */
export function tallyTalk(tally, x, y, sign) { (tally[`${x}>${y}`] ??= [0, 0])[sign > 0 ? 0 : 1]++; }
export function applyTalks(state, tally) {
  if (!tally || !state.life) return;
  const all = (state.life.talked ??= {});
  for (const [k, [g, b]] of Object.entries(tally)) all[k] = [(all[k]?.[0] ?? 0) + g, (all[k]?.[1] ?? 0) + b];
}
