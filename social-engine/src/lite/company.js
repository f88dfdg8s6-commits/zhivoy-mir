// v3.6: провести время вместе — по-дружески. Не свидание и не ступень к нему.
//
// Без этого у NPC была ловушка: общие события (свидание, прогулка вдвоём) открывались лишь тому, чей интерес уже вырос, а
// расти ему было не на чем — обычный разговор приедается (сумма вклада повторов сходится около 14,6 при среднем отклике).
// Люди же сначала просто проводят время вместе. Зовёт тот, кому человек приятен; второй решает сам и может отказаться или
// быть занят; встрече нужны общие часы и место; понравится ли она — у каждого своё (hearts.quality) и бывает плохо.
// Ни совместимость, ни отклик здесь не меняются: у кого его нет, дружба так и останется дружбой.
import {activeDecisions, relation} from '../social/state.js';
import {clamp, round} from '../util.js';
import {quality} from './hearts.js';

const DAY = 24 * 3_600_000;
export const COMPANY = Object.freeze({
  /** Приятен ли человек настолько, чтобы звать; настолько, чтобы согласиться. */ LIKES: 55, AGREES: 45,
  /** Общие часы: столько же, сколько свиданию, — два из восьми. */ SHARE: 0.25,
  /** После двух отказов подряд больше не зовут, пока тот не позовёт сам. */ REFUSALS: 2, AGAIN_MS: 2 * DAY
});
const BLOCKING = new Set(['no_contact', 'no_cooperation', 'relationship_ended', 'conversation_ended']);
const log = (state, x, y) => state.social_log.filter(e => (e.kind === 'npc_outing' || e.kind === 'npc_outing_declined') && [e.from, e.to].includes(x) && [e.from, e.to].includes(y));

/** Позовёт ли x: 0..0.4 за встречу. Основания — только его симпатия, общительность и то, как ему отвечали раньше. */
export function invites(state, x, y, at_ms) {
  const r = relation(state, x, y), S = state.characters[x].personality.social;
  if (r.sympathy < COMPANY.LIKES || Math.max(r.resentment, r.dislike, r.irritation, r.fear) >= 40) return 0;
  if ([[x, y], [y, x]].some(([p, q]) => activeDecisions(state, p, q).some(d => BLOCKING.has(d.kind)))) return 0;
  const past = log(state, x, y), last = past.at(-1);
  if (last && at_ms - last.at_ms < COMPANY.AGAIN_MS) return 0;
  const tail = past.slice(-COMPANY.REFUSALS);
  if (tail.length === COMPANY.REFUSALS && tail.every(e => e.kind === 'npc_outing_declined' && e.from === x && e.why !== 'busy')) return 0;
  return round(clamp(S.sociability * (0.2 + (r.sympathy - 50) / 100), 0, 0.4), 4);
}
/** Ответ y: своя симпатия, общительность и настроение. */
export function agrees(state, y, x, roll) {
  const r = relation(state, y, x), p = state.characters[y].personality;
  if (r.sympathy < COMPANY.AGREES || Math.max(r.resentment, r.dislike, r.irritation) >= 45 || r.fear >= 30) return false;
  return roll < clamp(0.3 + 0.5 * p.social.sociability + (r.sympathy - 50) / 100, 0.05, 0.95);
}
/** Что даёт x проведённое вместе время, кроме чувств: повтор весит меньше, неудачная встреча — раздражает. */
export function impression({state, seed, x, y, key}) {
  const q = quality({state, seed, x, y, key}), n = log(state, x, y).filter(e => e.kind === 'npc_outing').length, k = 1 / (1 + n);
  return {q, delta: q >= 0 ? {sympathy: round(4 * q * k), trust: round(3 * q * k)} : {irritation: round(-8 * q), sympathy: round(3 * q)}};
}
