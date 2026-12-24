// v3.6: доброе дело по собственному почину — не в ответ на помощь и не ради неё.
//
// Нужны трое сразу: повод у другого, возможность и желание самого человека. Поводы — из состояния мира: ему плохо или он
// ранен и это видно; его дело-проект стоит на работе, с которой можно подсобить; он явно расстроен недавним; или обычная
// житейская мелочь — её доля среди встреч названа одним числом EVERYDAY, а не подгоняется под итог. Желание — характер,
// ценности и отношение к этому человеку; холодный, занятый собой или обиженный проходит мимо, и это тоже нормально.
// Никакой обязанности помогать, счёта добрых дел и ожидания благодарности здесь нет.
import {attachment, relation} from '../social/state.js';
import {clamp, round} from '../util.js';
import {valueScore} from './deeds.js';
import {feelings} from './hearts.js';

const DAY = 24 * 3_600_000, PERIOD_MS = 8 * 3_600_000;
/** Доля встреч, в которых у одного из двоих есть бытовая мелочь, с которой можно помочь. */
export const EVERYDAY = 0.15;
/** Недавнее, от чего человек расстроен: кому досталось — в журнале это from или to. */
const UPSET = {npc_rejected: 'to', npc_breakup: 'to', npc_quarrel: 'both', goal_failed: 'from'};

/** Есть ли у x дело, для которого нужна помощь именно y: корысть бывает только при наличии выгоды. */
export const hasUse = (state, x, y) => (state.goals[x] ?? []).some(g => g.status === 'active' && g.aim && g.progress && (g.aim.stages[g.progress.stage]?.requires ?? [])
  .some((q, j) => q.kind === 'help' && !g.progress.done[`${g.aim.stages[g.progress.stage].id}:${j}`] && (q.any_of ?? [q.who]).includes(y)));
/**
 * Почему x помогает: симпатия, долг, расчёт, желание понравиться или обычная отзывчивость. Мотив — то, что весит больше
 * всего у этого человека к этому человеку; случайность не участвует. Знает его только сам x (и журнал владельца).
 */
export function motiveOf(state, x, y, kind = 'help') {
  const npc = state.characters[x], r = feelings(state, x, y), T = npc.personality.temperament;
  const list = [['kindness', 0.6 * T.warmth], ['duty', 0.5 * Math.max(0, valueScore(npc, kind))], ['sympathy', 0.3 * attachment(npc, y) + 0.8 * Math.max(0, r.sympathy - 50) / 50],
    ['impress', 0.8 * Math.max(r.romance, r.attraction) / 100], ['gain', hasUse(state, x, y) ? 0.5 * (1 - T.warmth) + 0.2 : 0]];
  return list.reduce((m, q) => (q[1] > m[1] ? q : m))[0];
}
/** Чем кончилось: мелочь и участие удаются, настоящее дело — смотря по усердию. */
export function effort(npc, need, roll) {
  if (need !== 'project') return 'succeeded';
  const good = 0.6 + 0.35 * (npc.personality.cognition?.diligence ?? 0.5);
  return roll < good ? 'succeeded' : roll < good + (1 - good) / 2 ? 'partial' : 'failed';
}
/** Принимает ли y помощь: от неприятного или подозрительного ему человека — может и не принять. */
export function accepts(state, y, x) {
  const r = relation(state, y, x), sus = state.characters[y].personality.cognition?.suspicion ?? 0.5;
  return Math.max(r.resentment, r.dislike) < 45 && r.fear < 30 && r.trust >= 30 * sus;
}
/** Склонность x помочь y самому: 0..0.9. */
export function willingness(state, x, y, kind = 'help') {
  const npc = state.characters[x], r = relation(state, x, y), T = npc.personality.temperament;
  if (Math.max(r.resentment, r.dislike) >= 60 || r.fear >= 40) return 0;
  const v = 0.6 * T.warmth + 0.3 * valueScore(npc, kind) + 0.2 * attachment(npc, y) + 0.2 * (r.sympathy - 50) / 50 + 0.1 * (r.cooperation - 50) / 50
    + (hasUse(state, x, y) ? 0.25 * (1 - T.warmth) : 0) // холодному помощь выгодна, когда этот человек нужен ему самому
    - Math.max(r.resentment, r.dislike, r.irritation) / 100;
  return round(clamp(v, 0, 0.9), 4);
}
const whenOf = e => (e.period !== undefined ? (e.period + 1) * PERIOD_MS : e.at_ms ?? -Infinity);
/**
 * Последнее, чем y явно расстроен(а): {at, cause, by}; null — ничем или не видно: сдержанный и скрытный держит лицо.
 * Причина ссоры — человек, с которым она: привычная ссора тех же двоих остаётся той же бедой, пока они не помирятся.
 */
export function visiblyUpset(state, y, at_ms) {
  const p = state.characters[y].personality;
  if (!p || (p.cognition?.discretion ?? 0.5) >= 0.65 && p.temperament.volatility <= 0.4) return null;
  const list = state.social_log.filter(e => UPSET[e.kind] && (UPSET[e.kind] === 'both' ? [e.from, e.to].includes(y) : e[UPSET[e.kind]] === y))
    .map(e => { const by = e.from === y ? e.to : e.from; return {at: whenOf(e), by, cause: e.kind === 'npc_quarrel' ? `quarrel:${by}` : `${e.kind}:${whenOf(e)}`}; });
  for (const d of state.deeds ?? []) if (!d.good && d.beneficiary === y && d.weight >= 3) list.push({at: d.at_ms, by: d.actor, cause: `deed:${d.id}`});
  return list.filter(q => at_ms - q.at < 2 * DAY).reduce((m, q) => (!m || q.at >= m.at ? q : m), null);
}
/** Утешал(а) ли уже x — y об этом же. Примирение и новая ссора — уже новый повод. */
function comforted(state, x, y, {cause, by}) {
  const last = state.social_log.findLast(e => e.kind === 'npc_helped' && e.from === x && e.to === y && e.cause === cause);
  return !!last && !(cause.startsWith('quarrel:') && state.social_log.some(e => ['npc_apologized', 'npc_bonding'].includes(e.kind) && [e.from, e.to].includes(y) && [e.from, e.to].includes(by) && whenOf(e) > whenOf(last)));
}
/** Работа, с которой y можно подсобить: незаконченный труд текущего этапа его дела. */
export function openEffort(state, y) {
  const list = state.goals[y] ?? [], g = list.filter(x => x.status === 'active' && x.aim && x.progress).sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id))[0];
  const st = g?.aim.stages[g.progress.stage], k = st ? st.requires.findIndex((q, j) => q.kind === 'effort' && !g.progress.done[`${st.id}:${j}`]) : -1;
  return k < 0 ? null : {goal: g.id, key: `${st.id}:${k}`};
}
/**
 * Повод помочь y, о котором x может знать при встрече. Дело — только близкому или приятелю: о чужих заботах посторонний не
 * знает. Возвращает {need, kind, scale} или null; scale — насколько это весомо (мелочь ценится как мелочь).
 */
export function occasion({state, x, y, at_ms, roll}) {
  const upset = visiblyUpset(state, y, at_ms);
  if (upset && upset.by !== x && !comforted(state, x, y, upset)) return {need: 'upset', kind: 'care', scale: 0.7, cause: upset.cause};
  const friend = attachment(state.characters[x], y) >= 0.3 || relation(state, x, y).sympathy >= 60;
  const work = friend ? openEffort(state, y) : null;
  if (work && roll < 0.5) return {need: 'project', kind: 'help', scale: 1, ...work};
  return roll >= 1 - EVERYDAY ? {need: 'everyday', kind: 'help', scale: 0.4} : null;
}
