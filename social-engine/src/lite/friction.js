// v3.6: ссора из-за настоящего повода.
//
// Без этого у NPC был тупик, такой же, как с чувствами: ссора требовала раздражения выше 50, а неприятные разговоры приедаются
// и дают его всё меньше (22 таких разговора — 18). Ссорились только те, кто враждовал с самого начала; все прочие не могли
// поссориться никогда. Здесь ничего не назначается и не считается «пора»: нужен повод — то, что этот человек только что
// пережил от другого сам, — и характер, который не промолчит. Один повод — не больше одной ссоры.
import {relation} from '../social/state.js';
import {clamp, round} from '../util.js';

const DAY = 24 * 3_600_000, PERIOD_MS = 8 * 3_600_000;
export const FRICTION = Object.freeze({
  /** Почему поссорились: любая ссора v3.6 — с причиной. */ REASONS: ['let_down', 'stood_up', 'bad_word', 'sour_talk', 'always_no', 'bad_day', 'hostility'],
  /** Повод свежий три дня: потом остыл(а). */ FRESH_MS: 3 * DAY,
  /** Насколько повод задевает. */ WEIGHT: {let_down: 0.9, stood_up: 0.8, bad_word: 0.6, sour_talk: 0.5, always_no: 0.4, bad_day: 0.2},
  /** Дорог ли тот, о ком дурно сказали. */ DEAR: 60
});
const LET_DOWN = {npc_gave_up_waiting: ['from', 'to'], npc_help_lapsed: ['to', 'from'], npc_stood_up: ['from', 'to']};
const HURT = {npc_rejected: 'to', npc_breakup: 'to', npc_quarrel: 'both', goal_failed: 'from'};
const whenOf = e => (e.period !== undefined ? (e.period + 1) * PERIOD_MS : e.at_ms ?? -Infinity);
/** Записи не старше ago: журнал идёт по времени, поэтому смотрим с конца. */
function since(list, from) { let i = list.length; while (i > 0 && whenOf(list[i - 1]) >= from) i--; return list.slice(i); }
const keyOf = e => `${e.kind}:${e.from}:${e.to ?? ''}:${e.period ?? e.at_ms}`;

/** Самый весомый свежий повод x быть недовольным y: {over, cause}; null — ссориться не из-за чего. Только то, что x знает сам. */
export function grievance({state, events: now, x, y, at_ms, sour = false}) {
  const events = [...since(state.social_log, at_ms - 60 * DAY), ...now];
  const used = new Set(); // за всю историю: старая беда не становится новой оттого, что прошло два месяца
  for (const list of [state.social_log, now]) for (const e of list) if (e.kind === 'npc_quarrel' && e.cause && e.over !== 'hostility' && (e.from === x || e.to === x)) used.add(e.cause);
  const fresh = events.filter(e => at_ms - whenOf(e) < FRICTION.FRESH_MS && whenOf(e) <= at_ms), list = [];
  const add = (over, cause) => { if (!used.has(cause)) list.push({over, cause}); };
  // Привычная вражда — одна беда, сколько бы раз эти двое ни ссорились: срываются из-за неё на других не каждую неделю.
  const trouble = e => (e.kind === 'npc_quarrel' ? `quarrel:${e.from === x ? e.to : e.from}` : keyOf(e));
  for (const e of fresh) {
    const L = LET_DOWN[e.kind];
    if (L && e[L[0]] === x && e[L[1]] === y) add(e.kind === 'npc_stood_up' ? 'stood_up' : 'let_down', e.obligation ? `promise:${e.obligation}` : keyOf(e));
    if (e.kind === 'npc_opinion' && e.tone === 'bad' && e.from === y && e.to === x && relation(state, x, e.about).sympathy >= FRICTION.DEAR) add('bad_word', keyOf(e));
    if (HURT[e.kind] && !(e.cause ?? '').startsWith('bad_day') && ![e.from, e.to].includes(y) && (HURT[e.kind] === 'both' ? [e.from, e.to].includes(x) : e[HURT[e.kind]] === x)) add('bad_day', `bad_day:${x}:${trouble(e)}`);
  }
  // «Опять не можешь»: два отказа подряд по своей воле; занятость — не обида.
  const asked = events.filter(e => (e.kind === 'npc_outing' || e.kind === 'npc_outing_declined') && [e.from, e.to].includes(x) && [e.from, e.to].includes(y)).slice(-2);
  if (asked.length === 2 && asked.every(e => e.kind === 'npc_outing_declined' && e.from === x && e.why === 'own_wish') && fresh.includes(asked[1])) add('always_no', keyOf(asked[1]));
  if (sour) list.push({over: 'sour_talk', cause: `talk:${x}:${y}:${at_ms}`});
  return list.reduce((m, q) => (!m || FRICTION.WEIGHT[q.over] > FRICTION.WEIGHT[m.over] ? q : m), null);
}
/**
 * Ссора застарелой вражды: свежего повода нет, но раздражение уже выше порога, приязни нет, и в этот раз кто-то не в духе. Сама она
 * отношений не меняет — их меняет неприятный разговор. {over, cause, basis}: cause — одна на всю вражду этих двоих, basis — чьё
 * раздражение, чья неприязнь и чьё настроение довели (значения порогов — только для закрытого журнала).
 */
export function hostility(sides, bad) {
  const [a, b] = sides, hot = a.r.irritation >= b.r.irritation ? a : b, cold = a.r.sympathy <= b.r.sympathy ? a : b, low = a.mood <= b.mood ? a : b;
  return {over: 'hostility', cause: `feud:${[a.id, b.id].sort().join('|')}`, basis: {
    irritation: {npc: hot.id, value: round(hot.r.irritation), over: 50}, sympathy: {npc: cold.id, value: round(cold.r.sympathy), under: 40}, mood: {npc: low.id, value: round(low.mood, 4), under: bad}}};
}
/** Выскажет ли x недовольство вслух: вспыльчивость, нетерпимость и напористость; приятному человеку прощают больше. */
export function speaksUp(npc, r, over) {
  const T = npc.personality.temperament, temper = (T.volatility + 1 - npc.personality.conflict_tolerance) / 2;
  return round(clamp(FRICTION.WEIGHT[over] * temper * (0.4 + 0.6 * T.assertiveness) * (1 - clamp((r.sympathy - 50) / 100, 0, 0.4)), 0, 0.9), 4);
}
/** Что остаётся после ссоры: у того, кто начал, — больше; обида — в меру злопамятности. */
export function aftermath(npc, began) {
  const p = npc.personality, k = 0.5 + p.temperament.volatility;
  return {irritation: round((began ? 8 : 6) * k), sympathy: began ? -4 : -3, resentment: round((began ? 6 : 3) * p.grudge.holds)};
}
/** Захочет ли npc помириться: тёплый и всё ещё неравнодушный; сильная обида мешает. */
export const regrets = (npc, r) => (r.sympathy < 45 || r.resentment >= 50 ? 0 : round(0.2 + 0.6 * npc.personality.temperament.warmth, 4));
/** Поссорились не больше трёх дней назад и ещё не помирились: смотрим журнал с конца. */
export function apart(log, a, b, period) {
  for (let i = log.length - 1; i >= 0; i--) {
    const e = log[i];
    if (e.period !== undefined && (period - e.period) * PERIOD_MS >= FRICTION.FRESH_MS) return false;
    if (![e.from, e.to].includes(a) || ![e.from, e.to].includes(b)) continue;
    if (e.kind === 'npc_apologized') return false;
    if (e.kind === 'npc_quarrel') return true;
  }
  return false;
}
