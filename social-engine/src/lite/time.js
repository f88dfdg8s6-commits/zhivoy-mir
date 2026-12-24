// Планировщик социального времени «Живого мира Lite».
//
// Отсчёт ведётся в целых игровых миллисекундах: абсолютный момент = миллисекунда от полуночи дня начала календаря
// (calendar.start) + clock.social_ms. Часы шага переводятся в миллисекунды один раз (округление до 1 мс, для любых
// шагов с точностью до 10⁻⁶ ч — точно), дальше складываются целые числа: разбиение времени на вызовы не накапливает
// ошибки. clock.social_hours = social_ms / 3 600 000. Период k — интервал [k·8 ч, (k+1)·8 ч), т. е. 00–08, 08–16,
// 16–24; сутки — три периода, граница суток — полночь календаря.
//
// Устойчивое состояние (state.life, version 2, моменты — в мс): cursor — номер следующего необработанного периода;
// accounted_from — момент, с которого ведётся учёт (начало вселенной или переход старого состояния на планировщик);
// day — с кем виделись за текущие сутки (встречи NPC и всё время, проведённое вместе в одной сцене); last_together —
// когда NPC последний раз был рядом с игроком; reappraised — переосмысленные эпизоды.
// Совместное присутствие учитывается за каждый отрезок времени (событие clock_advanced) по сцене этого отрезка, а не
// только по тому, кто рядом в момент границы периода.
// Дробный остаток не теряется и не округляется случайно: он просто остаётся частью незавершённого периода.
//
// Период k обрабатывается ровно один раз — когда часы пересекают его конец, в таком порядке событий журнала:
//   clock_advanced (до границы) → social_tick (слухи, жалобы, конфликты) → life_period (жизнь NPC; курсор, тик)
//   → cognition_updated (расследования). Каждое событие сразу применяется к состоянию, поэтому следующий шаг
//   и следующий период видят последствия предыдущих. Случайность — от seed вселенной и номера периода.
// v3.2: время идёт через advance_time и через длительность сохранённого хода (submit_action.duration_seconds, прибавляется
// при сохранении в той же транзакции). OOC, «перепиши», отозванные и несохранённые ходы, чтение контекста часов не двигают.
import {applyTalks} from './talk.js';
import {advanceTime} from '../social/tick.js';
import {cognitionTick} from '../cognition/investigate.js';
import {isAlive, relation} from '../social/state.js';
import {applyConsequences} from '../social/resolve.js';
import {parseStart} from './calendar.js';
import {PERIOD_HOURS, PERIOD_MS, DAY_PERIODS, lifePeriod, pairKey} from './life.js';
import {hashOf, round} from '../util.js';
import {isV34, isV35, isV36} from './rules.js';
import {courtshipPeriod} from './courtship.js';
import {mutualPeriod} from './mutual.js';
import {obligationStep} from './obligations.js';
import {ambienceStep, offscreenPeriod} from './ambience.js';
import {agendaPeriod} from './agenda.js';
import {reduce} from '../reducer.js';
import {Mind} from '../cognition/mind.js';
import {sceneLife, sceneStep} from './scene.js';
import {perilPeriod} from './peril.js';

export const HOUR_MS = 3_600_000;
export const toMs = hours => Math.round(hours * HOUR_MS);
export function epochMs(state) {
  const d = new Date(parseStart(state.calendar?.start ?? '2000-01-01T00:00'));
  return (d.getUTCHours() * 60 + d.getUTCMinutes()) * 60_000;
}
/** Прошедшее игровое время в целых мс (для состояний до v3 — из social_hours, один раз). */
export const elapsedMs = state => state.clock.social_ms ?? toMs(state.clock.social_hours);
export const nowMs = state => epochMs(state) + elapsedMs(state);

/** Начальное состояние планировщика. Для старых вселенных — с текущего момента, без ретроактивных событий. */
export function initialLife(state) {
  const t = nowMs(state);
  const cursor = Math.floor(t / PERIOD_MS);
  return {version: 2, cursor, accounted_from: t, day: {index: Math.floor(cursor / DAY_PERIODS), met: []},
    periods_processed: 0, days_reflected: 0, last_together: {}, reappraised: {}};
}

/**
 * Продвинуть игровое время на hours в профиле Lite. emit(type, payload) должен сразу применять событие к state.
 * Возвращает обработанные периоды. Длинная перемотка обрабатывается последовательно, период за периодом:
 * ограничение — только схема advance_time (не больше года за вызов), время не отбрасывается.
 */
export function advanceLite({state, hours, ms, seed, emit, wait = false}) {
  // version 1 существовала только в разработке v3 (без единиц в мс) и не публиковалась: начинается заново.
  if (state.life?.version !== 2) emit('life_scheduler_started', {life: initialLife(state), migrated_at_hours: state.clock.social_hours});
  let t = nowMs(state);
  const end = t + (ms ?? toMs(hours)); // ms — целое число миллисекунд (длительность хода), hours — advance_time
  const processed = [];
  // v3.4, ожидание без хода: минуты сцены обрабатываются до каждого отрезка часов (уходы, возвращения, разговоры NPC),
  // чтобы ушедший не считался присутствующим. Событие пишется, только если что-то произошло, и в конце — курсор.
  const sceneWait = wait && isV34(state);
  let sceneFrom = null;
  // Событие сцены записывается в свой момент: часы сначала доводятся до его минуты (присутствие до ухода учтено
  // точно, воспоминания помечены верным временем), затем событие — результат не зависит от нарезки времени на вызовы.
  const sceneUntil = until => {
    if (!sceneWait) return;
    for (;;) {
      const probe = sceneStep({state, seed, toMs: until, fromMinute: sceneFrom, mode: 'wait', mind: new Mind(state), stopOnEvent: true});
      sceneFrom = probe.cursor;
      if (!probe.initiatives.length) return;
      if (probe.event_at > t) { emit('clock_advanced', {ms: probe.event_at - t}); t = probe.event_at; }
      const mind = new Mind(state);
      const s = sceneStep({state, seed, toMs: probe.cursor * 60_000, fromMinute: probe.from, mode: 'wait', mind});
      emit('scene_minutes', {scene: s, hidden: mind.consequences()});
      sceneFrom = null;
    }
  };
  // v3.5: фон места сцены в ожидании — по тем же минутам (каждая один раз); событие пишется, только если курсор сдвинулся.
  const ambUntil = until => {
    if (!wait || !isV35(state) || !state.ambience) return;
    const s = ambienceStep({state, seed, toMs: until, mode: 'wait'});
    if (s.cursor > state.ambience.cursor) emit('ambience_minutes', {ambience: s});
  };
  const sceneDone = () => {
    if (!sceneWait || sceneFrom === null || sceneFrom === sceneLife(state).cursor) return;
    emit('scene_minutes', {scene: {from: sceneLife(state).cursor, cursor: sceneFrom, mode: 'wait', initiatives: [], deferred: [],
      effects: {relation_deltas: [], social_events: [], intentions_done: [], actions: []}, cool: sceneLife(state).cool}});
  };
  const settle = () => { const s = isV36(state) ? obligationStep(state) : null; if (s) emit('obligations_updated', s); };
  while ((state.life.cursor + 1) * PERIOD_MS <= end) {
    const k = state.life.cursor, boundary = (k + 1) * PERIOD_MS;
    sceneUntil(boundary);
    ambUntil(boundary);
    if (boundary > t) { emit('clock_advanced', {ms: boundary - t}); t = boundary; }
    const weight = round((boundary - Math.max(k * PERIOD_MS, state.life.accounted_from)) / PERIOD_MS, 6);
    const h = PERIOD_HOURS * weight, pseed = `${seed}:period:${k}`;
    // v3.6: раненые и погибшие — раньше прочей жизни периода: найти их могут только те, кто там был.
    if (isV36(state) && state.bodies) {
      const mind = new Mind(state), {events, ...perils} = perilPeriod({state, seed, period: k, mind}) ?? {};
      if (events) emit('peril_period', {period: k, perils: {origin: `peril:p${k}`, perils, social_events: events.map(e => ({tick: state.clock.tick_seq, ...e})), cognition: mind.patch()}});
    }
    const tick = advanceTime({state, hours: h, seed: pseed});
    emit('social_tick', {period: k, consequences: tick});
    const life = lifePeriod({state, seed, period: k, weight});
    emit('life_period', {period: k, life});
    // v3.4: собственные дела — пересмотр намерений, исполнение, цели-проекты (после встреч этого периода).
    const agenda = isV34(state) ? agendaPeriod({state, seed, period: k, weight, met: life.life_state.met}) : null;
    if (agenda) emit('agenda_period', {period: k, agenda});
    // v3.6: обязательства — на момент конца периода, затем взаимность, забота и ожидание.
    const mutual = isV36(state) ? (settle(), mutualPeriod({state, seed, period: k, weight, met: life.life_state.met})) : null;
    if (mutual) emit('mutual_period', {period: k, mutual});
    const court = isV36(state) ? courtshipPeriod({state, seed, period: k, weight, met: life.life_state.met, talks: life.life_state.talks, meetings: life.life_state.meetings}) : null;
    if (court) emit('courtship_period', {period: k, court});
    const cognition = cognitionTick({state, hours: h, seed: pseed, tick: state.clock.tick_seq});
    emit('cognition_updated', {consequences: cognition, period: k});
    // v3.5: события мест без игрока — при наступлении периода (не при возвращении игрока; не задним числом).
    if (isV35(state)) {
      const off = offscreenPeriod({state, seed, period: k});
      // Период записывается, если хоть одно место было рассмотрено: «проверено, ничего не случилось» — тоже след.
      if (off.places.length || off.skipped_places) emit('offscreen_period', off);
    }
    processed.push({period: k, tick, life, cognition, ...(agenda ? {agenda} : {}), ...(mutual ? {mutual} : {})});
  }
  sceneUntil(end);
  ambUntil(end);
  sceneDone();
  if (end > t) emit('clock_advanced', {ms: end - t});
  settle();
  return processed;
}

/** Применение событий планировщика к состоянию (вызывается из reducer). */
export function reduceLiteTime(state, type, p) {
  switch (type) {
    case 'life_scheduler_started':
      state.life = structuredClone(p.life);
      state.clock.social_ms = elapsedMs(state);
      state.clock.social_hours = state.clock.social_ms / HOUR_MS;
      return true;
    case 'clock_advanced': {
      state.clock.social_ms = elapsedMs(state) + p.ms;
      state.clock.social_hours = state.clock.social_ms / HOUR_MS;
      // Все, кто был в сцене на протяжении этого отрезка, провели его вместе: это встреча за сутки
      // (для NPC и игрока одинаково), а для пары «NPC — игрок» — и последнее совместное время.
      const L = state.life, now = nowMs(state);
      const day = Math.floor((now - 1) / (PERIOD_MS * DAY_PERIODS));
      if (L.day.index !== day) L.day = {index: day, met: []};
      const ids = [...new Set(state.scene.present.map(x => x.id))].filter(id => state.characters[id] && isAlive(state.characters[id])).sort();
      const pairs = [];
      for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) pairs.push(pairKey(ids[i], ids[j]));
      L.day.met = [...new Set([...L.day.met, ...pairs])].sort();
      for (const a of ids) for (const b of ids) if (state.characters[a].kind !== 'player' && state.characters[b].kind === 'player') L.last_together[`${a}|${b}`] = now;
      // v3.5: место сцены посещалось до этого момента (для событий вне присутствия).
      if (isV35(state) && state.ambience && state.places?.[state.ambience.place_id]) state.places[state.ambience.place_id].last_present_ms = now;
      // v3.4: сколько времени текущего периода каждый провёл в сцене — это время он не мог провести где-то ещё.
      if (isV34(state)) {
        const k = Math.floor((now - 1) / PERIOD_MS);
        if (L.presence?.period !== k) L.presence = {period: k, ms: {}};
        for (const id of ids) L.presence.ms[id] = (L.presence.ms[id] ?? 0) + p.ms;
        // v3.6: не только сколько, но и когда именно: остальное время периода остаётся его собственным.
        if (isV36(state)) {
          L.spans = Object.fromEntries(Object.entries(L.spans ?? {}).map(([id, list]) => [id, list.filter(s => s[1] > k * PERIOD_MS)]).filter(([, list]) => list.length));
          for (const id of ids) {
            const list = (L.spans[id] ??= []), last = list.at(-1);
            if (last && last[1] === now - p.ms) last[1] = now; else list.push([now - p.ms, now]);
            (L.last_seen ??= {})[id] = {place_id: state.scene.place_id ?? null, ms: now};
          }
        }
      }
      return true;
    }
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
      for (const r of s.reappraised) (L.reappraised[r.key] ??= []).push(r.episode);
      applyTalks(state, s.talked);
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
