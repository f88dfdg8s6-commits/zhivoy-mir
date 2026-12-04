// Планировщик социального времени «Живого мира Lite».
//
// Отсчёт: абсолютная минута = минута от полуночи дня начала календаря (calendar.start) + прошедшие игровые минуты
// (clock.social_hours × 60, с округлением до минуты). Период k — интервал [480·k, 480·(k+1)), т. е. 00–08, 08–16,
// 16–24 игровых часов; сутки — три периода, граница суток — полночь календаря.
//
// Устойчивое состояние (state.life): cursor — номер следующего необработанного периода; accounted_from — минута,
// с которой ведётся учёт (начало вселенной или момент перехода старого состояния на планировщик); day — встречи
// текущих суток; last_together — когда NPC последний раз был рядом с игроком; reappraised — переосмысленные эпизоды.
// Дробный остаток не теряется и не округляется случайно: он просто остаётся частью незавершённого периода.
//
// Период k обрабатывается ровно один раз — когда часы пересекают его конец, в таком порядке событий журнала:
//   clock_advanced (до границы) → social_tick (слухи, жалобы, конфликты) → life_period (жизнь NPC; курсор, тик)
//   → cognition_updated (расследования). Каждое событие сразу применяется к состоянию, поэтому следующий шаг
//   и следующий период видят последствия предыдущих. Случайность — от seed вселенной и номера периода.
// Обычные ходы, OOC, «перепиши» и чтение контекста часов не двигают: время идёт только через advance_time.
import {advanceTime} from '../social/tick.js';
import {cognitionTick} from '../cognition/investigate.js';
import {relation} from '../social/state.js';
import {applyConsequences} from '../social/resolve.js';
import {parseStart} from './calendar.js';
import {PERIOD_HOURS, PERIOD_MINUTES, lifePeriod} from './life.js';
import {hashOf, round} from '../util.js';
import {reduce} from '../reducer.js';

export function epochMinute(state) {
  const d = new Date(parseStart(state.calendar?.start ?? '2000-01-01T00:00'));
  return d.getUTCHours() * 60 + d.getUTCMinutes();
}
export const nowMinute = state => epochMinute(state) + Math.round(state.clock.social_hours * 60);

/** Начальное состояние планировщика. Для старых вселенных — с текущего момента, без ретроактивных событий. */
export function initialLife(state) {
  const t = nowMinute(state);
  const cursor = Math.floor(t / PERIOD_MINUTES);
  return {version: 1, cursor, accounted_from: t, day: {index: Math.floor(cursor / 3), met: []},
    periods_processed: 0, days_reflected: 0, last_together: {}, reappraised: {}};
}

/**
 * Продвинуть игровое время на hours в профиле Lite. emit(type, payload) должен сразу применять событие к state.
 * Возвращает обработанные периоды. Длинная перемотка обрабатывается последовательно, период за периодом:
 * ограничение — только схема advance_time (не больше года за вызов), время не отбрасывается.
 */
export function advanceLite({state, hours, seed, emit}) {
  if (!state.life) emit('life_scheduler_started', {life: initialLife(state), migrated_at_hours: state.clock.social_hours});
  let t = nowMinute(state);
  const end = t + Math.round(hours * 60);
  const processed = [];
  while ((state.life.cursor + 1) * PERIOD_MINUTES <= end) {
    const k = state.life.cursor, boundary = (k + 1) * PERIOD_MINUTES;
    if (boundary > t) { emit('clock_advanced', {minutes: boundary - t}); t = boundary; }
    const weight = round((boundary - Math.max(k * PERIOD_MINUTES, state.life.accounted_from)) / PERIOD_MINUTES, 6);
    const h = PERIOD_HOURS * weight, pseed = `${seed}:period:${k}`;
    const tick = advanceTime({state, hours: h, seed: pseed});
    emit('social_tick', {period: k, consequences: tick});
    const life = lifePeriod({state, seed, period: k, weight});
    emit('life_period', {period: k, life});
    const cognition = cognitionTick({state, hours: h, seed: pseed, tick: state.clock.tick_seq});
    emit('cognition_updated', {consequences: cognition, period: k});
    processed.push({period: k, tick, life, cognition});
  }
  if (end > t) emit('clock_advanced', {minutes: end - t});
  return processed;
}

/** Применение событий планировщика к состоянию (вызывается из reducer). */
export function reduceLiteTime(state, type, p) {
  switch (type) {
    case 'life_scheduler_started': state.life = structuredClone(p.life); return true;
    case 'clock_advanced': state.clock.social_hours = (Math.round(state.clock.social_hours * 60) + p.minutes) / 60; return true;
    case 'social_tick': applyConsequences(state, p.consequences); return true;
    case 'life_period': {
      applyConsequences(state, p.life);
      for (const b of p.life.bonds) {
        const cur = state.bonds.find(x => x.kind === b.kind && x.status === 'active' && x.a === b.a && x.b === b.b);
        if (b.status === 'ended' && cur) Object.assign(cur, {status: 'ended', ended_tick: b.ended_tick, ended_period: b.ended_period, reason: b.reason, ended_by: b.ended_by});
        else if (b.status === 'active' && !cur) state.bonds.push({...b});
      }
      const L = state.life, s = p.life.life_state;
      if (L.day.index !== s.day) L.day = {index: s.day, met: []};
      L.day.met = [...new Set([...L.day.met, ...s.met])].sort();
      Object.assign(L.last_together, s.together);
      for (const r of s.reappraised) (L.reappraised[r.key] ??= []).push(r.episode);
      L.cursor = p.period + 1;
      L.periods_processed += 1;
      if (s.reflected) L.days_reflected += 1;
      state.clock.tick_seq += 1;
      return true;
    }
    default: return false;
  }
}

/**
 * Проигрыш жизни на копии состояния (для тестов и анализа): те же события и тот же reducer, что в движке.
 * Возвращает сводку изменений относительно исходного состояния.
 */
export function socialLife({state, hours, seed}) {
  const work = structuredClone(state);
  const emit = (type, payload) => reduce(work, {type, payload});
  const processed = advanceLite({state: work, hours, seed, emit});
  return summarize(state, work, processed);
}

export function summarize(before, after, processed) {
  const deltas = [];
  const pairs = new Set([...Object.entries(before.relations), ...Object.entries(after.relations)].flatMap(([a, m]) => Object.keys(m).map(b => `${a}\u0000${b}`)));
  for (const k of [...pairs].sort()) {
    const [a, b] = k.split('\u0000');
    const x = relation(before, a, b), y = relation(after, a, b);
    const delta = Object.fromEntries(Object.keys(y).filter(d => y[d] !== x[d]).map(d => [d, round(y[d] - x[d], 3)]));
    if (Object.keys(delta).length) deltas.push({npc: a, subject: b, delta});
  }
  const ids = new Set(before.cognition?.memories?.map(m => JSON.stringify(m)) ?? []);
  const out = {
    periods: processed.length, days_reflected: processed.filter(p => p.life.life_state.reflected).length,
    relation_deltas: deltas,
    social_events: after.social_log.slice(before.social_log.length),
    intentions: after.intentions.slice(before.intentions.length),
    decisions_created: after.decisions.slice(before.decisions.length),
    bonds: (after.bonds ?? []).filter(b => !(before.bonds ?? []).some(o => JSON.stringify(o) === JSON.stringify(b))),
    cognition: {memories: after.cognition.memories.filter(m => !ids.has(JSON.stringify(m))),
      hypotheses: after.cognition.hypotheses.slice((before.cognition?.hypotheses ?? []).length)},
    life: after.life
  };
  out.hash = hashOf(out);
  return out;
}
