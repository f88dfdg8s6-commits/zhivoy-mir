// v3.5, этап 1: живое окружение и фоновая жизнь мест (правила lite-3.5). Проект: docs/LITE_V35_DESIGN.md.
//
// Разделение работы. Репертуар места (кто здесь бывает, чем занят, что может случиться, когда и с какими
// последствиями) описывает рассказчик — данными, один раз. Движок решает, кто здесь сейчас и что происходит,
// по часу, загруженности, зерну вселенной и прошлому; помнит, кто пришёл и ушёл; передаёт воспринятое.
//
// Принципы (раздел 0 проекта):
//  1. Фон не пишет чувства, отношения, намерения и решения NPC — только состояние мест, фон сцены и наблюдения
//     (память). Что NPC решит, узнав о случившемся, решают обычные механизмы движка.
//  2. Статья 28: у события нет цели «игрок». Бытовая мелочь «к кому-то обратились» (addresses_someone) возможна
//     только у обычного фона, в публичной сцене, к любому стоящему рядом с одинаковой вероятностью.
//  4. Никаких событий задним числом: события вне присутствия вычисляются при наступлении их периода; результат
//     не зависит ни от нарезки времени, ни от того, когда вернётся игрок; у места нет придуманной предыстории.
//  5. Место не придумывается заново: при входе люди восстанавливаются той же детерминированной функцией времени,
//     события — только с момента входа.
import {Mind, applyCognition} from '../cognition/mind.js';
import {seededRandom, round} from '../util.js';
import {absMs} from './rules.js';

export const MIN = 60_000;
const H = 3_600_000, DAY_MIN = 1440, PERIOD_MS = 8 * H;
export const AMBIENCE = Object.freeze({TURN_NOTABLE_CAP: 3, NOW_MAX: 6, ONGOING_MAX: 4, STATE_MAX: 4, PENDING_MAX: 6, OFFSCREEN_PLACES_MAX: 50,
  HEARSAY_RELIABILITY: 0.5, WITNESS_NEAR: 0.9, WITNESS_FAR: 0.75, CONTEXT_MAX: 700});
/** Виды событий журнала, которые пишет фон (принцип 1: других он не порождает). */
export const AMBIENCE_EVENTS = Object.freeze(['place_registered', 'place_changed', 'ambience_minutes', 'offscreen_period']);

// ---------------------------------------------------------------- Окна времени и ритм

const TIME = /^([01]\d|2[0-4]):([0-5]\d)$/;
export const WINDOW_PATTERN = '^([01]\\d|2[0-4]):[0-5]\\d-([01]\\d|2[0-4]):[0-5]\\d$';
const toMin = s => { const m = TIME.exec(s); return m ? Number(m[1]) * 60 + Number(m[2]) : NaN; };
const WINDOWS = new Map(); // разбор окна — чистая функция строки; кэш только ускоряет поминутный обход
export function parseWindow(w) {
  const key = String(w);
  if (WINDOWS.has(key)) return WINDOWS.get(key);
  const [a, b] = key.split('-').map(toMin);
  const out = !(a >= 0 && a <= DAY_MIN && b >= 0 && b <= DAY_MIN) || a === b || a === DAY_MIN ? null : Object.freeze([a, b]);
  if (WINDOWS.size < 10_000) WINDOWS.set(key, out);
  return out;
}
/** Минута суток (0…1439) входит в окно «ЧЧ:ММ-ЧЧ:ММ»; окно может переходить через полночь. */
export function inWindow(minuteOfDay, w) {
  const p = parseWindow(w); if (!p) return false;
  const [a, b] = p;
  return a < b ? minuteOfDay >= a && minuteOfDay < b : minuteOfDay >= a || minuteOfDay < b;
}
const mod = (x, n) => ((x % n) + n) % n;
const dayMin = m => mod(m, DAY_MIN);
const inAny = (m, ws) => (ws ?? []).some(w => inWindow(dayMin(m), w));
export const busyAt = (profile, m) => profile.rhythm.find(r => inWindow(dayMin(m), r.when))?.busy ?? 0;
const windowLen = ([a, b]) => (b > a ? b - a : DAY_MIN - a + b);

// ---------------------------------------------------------------- Проверка профиля

/** Смысловые проверки профиля сверх схемы. Возвращает список проблем (пусто — профиль принят). */
export function profileProblems(p, characters) {
  const out = [];
  for (const r of p.rhythm) if (!parseWindow(r.when)) out.push(`ритм: неверное окно ${r.when}`);
  const types = new Set();
  for (const f of p.figures) {
    if (types.has(f.type)) out.push(`тип ${f.type} указан дважды`); types.add(f.type);
    for (const w of f.when) if (!parseWindow(w)) out.push(`${f.type}: неверное окно ${w}`);
    if (f.stay_max < f.stay_min) out.push(`${f.type}: stay_max меньше stay_min`);
  }
  for (const h of p.happenings) {
    if (types.has(h.type)) out.push(`тип ${h.type} указан дважды`); types.add(h.type);
    for (const w of h.when) if (!parseWindow(w)) out.push(`${h.type}: неверное окно ${w}`);
    if (h.lasts_max < h.lasts_min) out.push(`${h.type}: lasts_max меньше lasts_min`);
    if (!h.cause?.trim()) out.push(`${h.type}: нужна причина (cause)`);
    if (h.tier === 'critical' && !(h.effects ?? []).length) out.push(`${h.type}: у критического события должны быть последствия`);
    if (h.addresses_someone && h.tier !== 'ambient') out.push(`${h.type}: обратиться к кому-то может только обычный фон (статья 28)`);
    if (h.offscreen && h.tier === 'ambient') out.push(`${h.type}: обычный фон без игрока не моделируется (offscreen только у заметных и критических)`);
    for (const e of h.effects ?? []) {
      if (e.kind === 'regular_absent' && !p.figures.some(f => f.type === e.figure && f.regular)) out.push(`${h.type}: regular_absent ссылается на неизвестное постоянное лицо ${e.figure}`);
      if (e.kind === 'regular_absent' && !e.lasts_h) out.push(`${h.type}: у regular_absent нужен срок lasts_h`);
      if (e.kind === 'condition' && !e.label) out.push(`${h.type}: у condition нужно описание label`);
      if (e.kind === 'noise' && (e.delta === undefined || !e.lasts_h)) out.push(`${h.type}: у noise нужны delta и lasts_h`);
    }
  }
  for (const a of p.associated_npcs ?? []) {
    if (characters[a.id]?.kind !== 'npc') out.push(`связанный персонаж ${a.id} не найден среди NPC`);
    for (const w of a.when ?? []) if (!parseWindow(w)) out.push(`${a.id}: неверное окно ${w}`);
  }
  return out;
}

// ---------------------------------------------------------------- Состояние места

export const emptyPlace = (profile, at_ms, cause) => ({id: profile.id, profile, version: 1, registered_ms: at_ms,
  history: [{version: 1, at_ms, profile, cause}], conditions: [], absent: [], noise_mods: [], cooldown: {}, promoted: [], last_present_ms: null, seq: 0});
const activeAt = (list, t) => (list ?? []).filter(x => x.until_ms === null || x.until_ms === undefined || x.until_ms > t);
const absentAt = (place, type, t) => activeAt(place.absent, t).some(a => a.figure === type && a.since_ms <= t);
/** Правка А3: событие репертуара подавлено (record_place_change happening_suppressed) в момент t. Поле создаётся только этим изменением. */
export const suppressedAt = (place, type, t) => activeAt(place.suppressed, t).some(x => x.type === type && x.since_ms <= t);

/** Применить последствие события к месту (в редьюсере). Только объявленные виды; ничего не дописывается. */
function applyEffect(place, e, h) {
  const cause = {happening: h.id, type: h.type, label: h.label};
  const until = e.lasts_h ? h.started_ms + Math.round(e.lasts_h * H) : null;
  if (e.kind === 'condition') place.conditions.push({id: `${place.id}:c${++place.seq}`, label: e.label, since_ms: h.started_ms, until_ms: until, cause, critical: h.tier === 'critical', shown: false});
  if (e.kind === 'regular_absent') place.absent.push({figure: e.figure, since_ms: h.started_ms, until_ms: until, cause});
  if (e.kind === 'noise') place.noise_mods.push({delta: e.delta, since_ms: h.started_ms, until_ms: until, cause});
}
function startHappening(place, h) {
  place.cooldown[h.type] = h.started_ms;
  for (const e of h.effects ?? []) applyEffect(place, e, h);
}

// ---------------------------------------------------------------- Восприятие

/** Слышит/видит ли наблюдатель событие: та же логика дальности и шума, что для речи (audible в v3.4). */
export function perceives({distance, zone, loud, noise}) {
  const near = zone === 'whole' || distance === zone; // игрок — точка отсчёта (его часть сцены — near)
  return loud ? near || noise < 0.9 : near || noise < 0.5;
}

// ---------------------------------------------------------------- Минуты сцены

/** Состояние фона текущей сцены (создаётся при входе в место). */
export const ambienceOf = state => state.ambience ?? null;

/** Какие статисты есть в минуту m: восстановление без игрока той же функцией, что и при нём (без событий). */
function figureDraws({seed, place, profile, m}) {
  const out = [];
  const day = Math.floor(m / DAY_MIN);
  for (const f of profile.figures) {
    const stay = r => f.stay_min + Math.floor(r * (f.stay_max - f.stay_min + 1));
    if (f.regular) {
      // Постоянное лицо: одно появление в своё окно каждый день; время — от зерна, места, типа и дня.
      for (const w of f.when) {
        const pw = parseWindow(w); if (!pw) continue;
        for (const d of [day, day - 1]) {
          const rng = seededRandom(`${seed}:amb:${place.id}:${f.type}:reg:${w}:${d}`);
          const s = stay(rng()), span = Math.max(1, windowLen(pw) - s);
          const arrive = d * DAY_MIN + pw[0] + Math.floor(rng() * span);
          if (arrive === m) out.push({id: `x:${place.id}:${f.type}:d${d}`, type: f.type, regular: true, regular_key: `${place.id}:${f.type}:1`, stay: s});
        }
      }
      continue;
    }
    if (!inAny(m, f.when)) continue;
    const rate = f.weight * busyAt(profile, m) / 60;
    if (rate <= 0) continue;
    const rng = seededRandom(`${seed}:amb:${place.id}:${f.type}:${m}`);
    if (rng() >= 1 - Math.exp(-rate)) continue;
    out.push({id: `x:${place.id}:${f.type}:${m}`, type: f.type, stay: stay(rng())});
  }
  return out;
}
function arrive(extras, d, f, t, place) {
  if (place.promoted.includes(d.id)) return null;
  if (d.regular ? absentAt(place, d.type, t) || extras.some(x => x.id === d.id) : extras.filter(x => x.type === d.type).length >= f.max) return null;
  const x = {id: d.id, type: d.type, label: f.label, activity: f.activity, arrived_ms: t, leaves_ms: t + d.stay * MIN, noticed: [],
    ...(d.regular ? {regular: true, regular_key: d.regular_key} : {})};
  extras.push(x);
  return x;
}

/** Люди во дворе в момент входа: последние сутки восстанавливаются без событий (у места нет придуманной истории). */
export function warmExtras({state, seed, place, toMs}) {
  const profile = place.profile, extras = [];
  const span = Math.max(...profile.figures.map(f => f.stay_max), 1);
  const last = Math.floor(toMs / MIN), from = last - Math.min(DAY_MIN, span);
  for (let m = from; m < last; m++) {
    const t = m * MIN;
    for (let i = extras.length - 1; i >= 0; i--) if (extras[i].leaves_ms <= t) extras.splice(i, 1);
    for (const d of figureDraws({seed, place, profile, m})) arrive(extras, d, profile.figures.find(f => f.type === d.type), t, place);
  }
  return extras.filter(x => x.leaves_ms > toMs - 0 && x.arrived_ms <= toMs);
}

/**
 * Обработать минуты фона сцены до момента toMs. Чистая функция: возвращает запечатываемый результат.
 * mode: 'turn' (ход игрока: заметное, воспринятое игроком, — до cap, критическое — всегда) или 'wait'.
 */
export function ambienceStep({state, seed, toMs, mode, prefix = 'amb', cap = AMBIENCE.TURN_NOTABLE_CAP, mind = null}) {
  // В ходе память пишется в общий Mind хода (одна нумерация); в ожидании — в свой, и патч идёт в событие.
  const own = !mind;
  mind ??= new Mind(state);
  const A = state.ambience;
  const place = structuredClone(state.places[A.place_id]);
  const profile = place.profile, sc = state.scene, C = state.characters;
  const extras = structuredClone(A.extras), happenings = structuredClone(A.happenings);
  const out = {place: place.id, scene: sc.id, from: A.cursor, cursor: A.cursor, mode, arrived: [], left: [], started: [], ended: [], deferred: [], knowledge: []};
  const last = Math.floor(toMs / MIN);
  const player = sc.present.find(p => C[p.id]?.kind === 'player') ?? null;
  const noise = sc.noise;
  let shownNotable = 0, k = A.seq ?? 0;
  for (let m = A.cursor; m < last; m++) {
    const t = m * MIN;
    for (let i = extras.length - 1; i >= 0; i--) if (extras[i].leaves_ms <= t) { out.left.push({id: extras[i].id, type: extras[i].type, at_ms: t}); extras.splice(i, 1); }
    for (let i = happenings.length - 1; i >= 0; i--) if (happenings[i].ends_ms <= t) { out.ended.push({id: happenings[i].id, at_ms: t}); happenings.splice(i, 1); }
    for (const d of figureDraws({seed, place, profile, m})) {
      const x = arrive(extras, d, profile.figures.find(f => f.type === d.type), t, place);
      if (x) out.arrived.push(x);
    }
    for (const def of profile.happenings) {
      if (happenings.some(h => h.type === def.type) || !inAny(m, def.when) || suppressedAt(place, def.type, t)) continue;
      const busy = busyAt(profile, m);
      if (busy < (def.min_busy ?? 0)) continue;
      const lastStart = place.cooldown[def.type];
      if (lastStart !== undefined && t - lastStart < def.cooldown_h * H) continue;
      const rng = seededRandom(`${seed}:amb:${place.id}:h:${def.type}:${m}`);
      if (rng() >= 1 - Math.exp(-def.per_hour / 60)) continue;
      const zone = def.reach === 'whole' ? 'whole' : rng() < 0.5 ? 'near' : 'far';
      const lasts = def.lasts_min + Math.floor(rng() * (def.lasts_max - def.lasts_min + 1));
      const seen = player ? perceives({distance: 'near', zone, loud: !!def.loud, noise}) : false;
      if (mode === 'turn' && def.tier === 'notable' && seen && shownNotable >= cap) {
        out.deferred.push({type: def.type, tier: def.tier, at_ms: t, reason: 'turn_cap'});
        continue;
      }
      const h = {id: `${prefix}:h${++k}`, place: place.id, scene: sc.id, type: def.type, label: def.label, tier: def.tier, zone, loud: !!def.loud,
        started_ms: t, ends_ms: t + lasts * MIN, cause: def.cause, effects: structuredClone(def.effects ?? []), perceived: {player: seen, npcs: []}};
      // Бытовая мелочь «обратились к кому-то» — только обычный фон, только в публичной сцене, только к стоящим рядом,
      // все равновероятны (статья 28: игрок не выделяется).
      if (def.addresses_someone && def.tier === 'ambient' && sc.publicness === 'public') {
        const near = sc.present.filter(p => p.distance === 'near' && !p.concealed && C[p.id] && C[p.id].status === 'alive').map(p => p.id).sort();
        if (near.length) { h.addressee = near[Math.floor(rng() * near.length)]; h.among = near; } // among — для проверки равновероятности
      }
      if (def.tier !== 'ambient') {
        for (const p of [...sc.present].sort((a, b) => a.id.localeCompare(b.id))) {
          if (C[p.id]?.kind !== 'npc' || p.concealed) continue;
          if (!perceives({distance: p.distance, zone, loud: !!def.loud, noise})) continue;
          h.perceived.npcs.push(p.id);
          const mem = mind.remember(p.id, {kind: 'observation', claim: happenedClaim(place, h), source: 'self',
            reliability: p.distance === 'near' || zone === 'whole' ? AMBIENCE.WITNESS_NEAR : AMBIENCE.WITNESS_FAR,
            circumstances: `видел(а) и слышал(а) в месте «${profile.title}»: ${def.label}`});
          if (mem) { mem.happening = h.id; out.knowledge.push({npc: p.id, memory: mem.id, happening: h.id}); }
        }
        if ((def.effects ?? []).some(e => e.kind === 'rumor')) rumor({state, place, h, mind, out, blocked: new Set(sc.present.map(p => p.id))});
      }
      if (seen && def.tier === 'notable') shownNotable++;
      startHappening(place, h);
      happenings.push(h);
      out.started.push(h);
    }
  }
  out.cursor = Math.max(A.cursor, last);
  out.extras = extras;
  out.happenings = happenings;
  out.seq = k;
  if (own) out.hidden = {cognition: mind.patch()};
  return out;
}

/** Утверждение о случившемся в месте (для памяти NPC): «в месте «…» случилось: …». */
export const happenedClaim = (place, h) => ({subject: '?', predicate: 'happened', value: h.label.slice(0, 120), place: place.profile.title.slice(0, 120),
  slot: `day${Math.floor(h.started_ms / (DAY_MIN * MIN))}-${String(Math.floor(dayMin(Math.floor(h.started_ms / MIN)) / 60)).padStart(2, '0')}h`});

/** Слух среди связанных с местом NPC, которых не было рядом: «слышал(а) от соседей», с меньшей надёжностью. */
function rumor({state, place, h, mind, out, blocked}) {
  for (const a of [...(place.profile.associated_npcs ?? [])].sort((x, y) => x.id.localeCompare(y.id))) {
    if (blocked.has(a.id) || out.knowledge.some(k => k.npc === a.id && k.happening === h.id)) continue;
    if (state.characters[a.id]?.kind !== 'npc') continue;
    const mem = mind.remember(a.id, {kind: 'statement', claim: happenedClaim(place, h), source: `place:${place.id}`, reliability: AMBIENCE.HEARSAY_RELIABILITY,
      circumstances: `слышал(а) от соседей: ${h.label}`});
    if (mem) { mem.happening = h.id; out.knowledge.push({npc: a.id, memory: mem.id, happening: h.id, basis: 'hearsay'}); }
  }
}

// ---------------------------------------------------------------- Вне присутствия (минуты отсутствия)

/*
 * Правка А5 (частичное присутствие). Без игрока разыгрываются минуты отсутствия каждого периода, а не только
 * периоды целиком без героя. Возможные начала события — детерминированная функция зерна, места, типа и суток
 * (пуассоновский поток с интенсивностью per_hour по минутам, где событие вообще возможно: окно и загруженность);
 * поэтому результат не зависит ни от нарезки времени, ни от момента вычисления. Минуты присутствия отбрасываются
 * (их обслуживает живой фон), откат (cooldown) общий с живым фоном, не больше одного события вне присутствия на
 * место за период. Розыгрыш — при закрытии периода (минуты после ухода героя) и при входе героя (минуты до входа).
 */
const DAY_MS = DAY_MIN * MIN;
const STARTS = new Map(); // чистая функция аргументов; кэш только ускоряет
function offscreenStarts(seed, place, def, day) {
  const profile = place.profile;
  const key = `${seed}|${place.id}|${def.type}|${day}|${def.per_hour}|${def.min_busy ?? 0}|${def.when.join(',')}|${profile.rhythm.map(r => `${r.when}=${r.busy}`).join(',')}`;
  const hit = STARTS.get(key);
  if (hit) return hit;
  const minutes = [];
  for (let mm = 0; mm < DAY_MIN; mm++) if (inAny(mm, def.when) && busyAt(profile, mm) >= (def.min_busy ?? 0)) minutes.push(mm);
  const out = [], rate = def.per_hour / 60;
  if (rate > 0 && minutes.length) {
    const rng = seededRandom(`${seed}:off:${place.id}:${def.type}:d${day}`);
    const gap = () => -Math.log(1 - rng()) / rate;
    for (let x = gap(); x < minutes.length; x += gap()) {
      const m = day * DAY_MIN + minutes[Math.floor(x)];
      if (out.at(-1) !== m) out.push(m);
    }
  }
  if (STARTS.size > 20_000) STARTS.clear();
  STARTS.set(key, out);
  return out;
}

/** Первое событие вне присутствия на отрезке [from, to) (в пределах одного периода) или null. */
function offscreenFirst({seed, place, from, to}) {
  let best = null;
  for (const def of place.profile.happenings) {
    if (!def.offscreen || def.tier === 'ambient') continue;
    const lastStart = place.cooldown[def.type];
    found: for (let day = Math.floor(from / DAY_MS); day * DAY_MS < to; day++) {
      for (const m of offscreenStarts(seed, place, def, day)) {
        const t = m * MIN;
        if (t < from) continue; // from — не раньше регистрации места (absentFrom)
        if (t >= to || (best && t > best.t)) break found;
        if (lastStart !== undefined && t - lastStart < def.cooldown_h * H) continue;
        if (suppressedAt(place, def.type, t)) continue;
        if (!best || t < best.t || def.type < best.def.type) best = {def, t};
        break found;
      }
    }
  }
  return best;
}

/** Событие вне присутствия: очевидцы из связанных с местом NPC (кто там бывает в этот час и не был с игроком) и слух. */
function offscreenHappening({state, seed, place, period, def, t, mind, out, presence}) {
  const id = place.id, profile = place.profile, m = t / MIN;
  const rng = seededRandom(`${seed}:off:${id}:${def.type}:lasts:${m}`);
  const lasts = def.lasts_min + Math.floor(rng() * (def.lasts_max - def.lasts_min + 1));
  const h = {id: `off:${id}:${period}`, place: id, type: def.type, label: def.label, tier: def.tier, started_ms: t, ends_ms: t + lasts * MIN, cause: def.cause,
    effects: structuredClone(def.effects ?? []), period,
    conditions: {window: def.when.find(w => inWindow(dayMin(m), w)), busy: busyAt(profile, m), min_busy: def.min_busy ?? 0, cooldown_ok: true, cooldown_h: def.cooldown_h},
    witnesses: [], witnesses_blocked: []};
  const hasRumor = h.effects.some(e => e.kind === 'rumor');
  for (const a of [...(profile.associated_npcs ?? [])].sort((x, y) => x.id.localeCompare(y.id))) {
    const npc = state.characters[a.id];
    if (npc?.kind !== 'npc' || npc.status !== 'alive') continue;
    const there = (a.when ?? []).some(w => inWindow(dayMin(m), w));
    // Занятость v3.4: кто в этот период был в сцене с игроком, тот не был очевидцем во дворе.
    const busyElsewhere = (presence[a.id] ?? 0) > 0;
    if (there && busyElsewhere) h.witnesses_blocked.push(a.id);
    let mem = null;
    if (there && !busyElsewhere) {
      const claim = happenedClaim(place, h);
      mem = mind.remember(a.id, {kind: 'observation', claim, source: 'self', reliability: AMBIENCE.WITNESS_NEAR,
        circumstances: `видел(а) сам(а) в месте «${profile.title}»: ${def.label}`, at: {scene_id: null, place: profile.title, slot: claim.slot}});
      if (mem) h.witnesses.push(a.id);
    } else if (hasRumor) {
      mem = mind.remember(a.id, {kind: 'statement', claim: happenedClaim(place, h), source: `place:${id}`, reliability: AMBIENCE.HEARSAY_RELIABILITY,
        circumstances: `слышал(а) от соседей: ${def.label}`, at: {scene_id: null, place: null, slot: null}});
    }
    if (mem) { mem.happening = h.id; out.knowledge.push({npc: a.id, memory: mem.id, happening: h.id, basis: mem.kind === 'observation' ? 'witness' : 'hearsay'}); }
  }
  out.happenings.push(h);
}

/** Минуты отсутствия места в периоде до момента to: с начала периода, регистрации или ухода героя. */
const absentFrom = (place, start) => Math.max(start, place.registered_ms, place.last_present_ms ?? -Infinity);

function offscreenRun({state, seed, period, ids, to}) {
  let mind_ = null; // Mind (копия памяти NPC) создаётся, только если что-то случилось
  const mind = {remember: (...a) => (mind_ ??= new Mind(state)).remember(...a)};
  const presence = state.life?.presence?.period === period ? state.life.presence.ms : {};
  const start = period * PERIOD_MS;
  const out = {v: 2, period, places: ids, happenings: [], knowledge: [], partial: []};
  for (const id of ids) {
    const place = state.places[id];
    const from = absentFrom(place, start);
    if (from > start) out.partial.push({place: id, from_ms: from});
    if (place.offscreen_fired === period || from >= to) continue;
    const first = offscreenFirst({seed, place, from, to});
    if (first) offscreenHappening({state, seed, place, period, ...first, mind, out, presence});
  }
  if (mind_) out.hidden = {cognition: mind_.patch()};
  return out;
}

/**
 * Закрытие периода k: события мест без игрока за минуты отсутствия периода (из advanceLite). Только объявленные
 * offscreen-события заметного и критического уровня; места сверх лимита не считаются (с предупреждением).
 */
export function offscreenPeriod({state, seed, period}) {
  const start = period * PERIOD_MS, end = start + PERIOD_MS;
  const sceneHere = state.ambience?.place_id ?? null;
  const eligible = Object.keys(state.places ?? {}).sort().filter(id => id !== sceneHere && state.places[id].registered_ms < end && state.places[id].profile.happenings.some(h => h.offscreen));
  const counted = eligible.slice(0, AMBIENCE.OFFSCREEN_PLACES_MAX);
  const out = offscreenRun({state, seed, period, ids: counted, to: end});
  out.skipped_places = eligible.length - counted.length;
  if (out.skipped_places) out.warning = `мест с событиями вне присутствия больше ${AMBIENCE.OFFSCREEN_PLACES_MAX}: ${out.skipped_places} не считались в этом периоде`;
  return out;
}

/** Вход героя в место: минуты отсутствия текущего периода до входа разыгрываются сразу (событие — раньше входа). */
export function offscreenEntry({state, seed, placeId}) {
  const place = state.places?.[placeId];
  if (!place || !place.profile.happenings.some(h => h.offscreen)) return null;
  const now = absMs(state), period = Math.floor(now / PERIOD_MS);
  const out = offscreenRun({state, seed, period, ids: [placeId], to: now});
  return out.happenings.length ? {...out, entry: {place: placeId, to_ms: now}} : null;
}

// ---------------------------------------------------------------- Редьюсер

/** Применение событий фона. Меняет только state.places, state.ambience и память NPC (cognition). */
export function reduceAmbience(state, type, payload) {
  if (!AMBIENCE_EVENTS.includes(type) && type !== 'extra_promoted') return false;
  // Состояние не держит ссылок на полезную нагрузку журнала: событие неизменно, состояние меняется дальше.
  const p = structuredClone(payload);
  switch (type) {
    case 'place_registered':
      (state.places ??= {})[p.place.id] = emptyPlace(p.place, p.at_ms, p.cause);
      // Правка А1: место текущей сцены описано после входа — фон сцены включается в этом же событии.
      if (p.ambience) { state.ambience = p.ambience; state.places[p.place.id].last_present_ms = p.at_ms; }
      return true;
    case 'place_changed': {
      const P = state.places[p.place_id];
      P.version++;
      if (p.profile) P.profile = p.profile;
      P.history.push({version: P.version, at_ms: p.at_ms, profile: P.profile, cause: p.cause, ...(p.change ? {change: p.change} : {})});
      const c = p.change;
      if (c?.kind === 'condition_set') P.conditions.push({id: p.condition_id, label: c.label, since_ms: p.at_ms, until_ms: c.lasts_h ? p.at_ms + Math.round(c.lasts_h * H) : null,
        cause: p.cause, critical: false, shown: false});
      if (c?.kind === 'condition_cleared') for (const x of P.conditions) if (x.id === c.condition_id && (x.until_ms === null || x.until_ms > p.at_ms)) x.until_ms = p.at_ms;
      if (c?.kind === 'regular_absent') P.absent.push({figure: c.figure, since_ms: p.at_ms, until_ms: p.at_ms + Math.round(c.lasts_h * H), cause: p.cause});
      if (c?.kind === 'regular_back') for (const a of P.absent) if (a.figure === c.figure && (a.until_ms === null || a.until_ms > p.at_ms)) a.until_ms = p.at_ms;
      if (c?.kind === 'happening_suppressed') (P.suppressed ??= []).push({type: c.happening, label: c.label ?? '', since_ms: p.at_ms, until_ms: null, cause: p.cause});
      if (c?.kind === 'happening_restored') for (const x of P.suppressed ?? []) if (x.type === c.happening && (x.until_ms === null || x.until_ms > p.at_ms)) x.until_ms = p.at_ms;
      if (p.seq !== undefined) P.seq = p.seq;
      return true;
    }
    case 'ambience_minutes': applyAmbience(state, p.ambience); return true;
    case 'extra_promoted': {
      if (state.ambience) state.ambience.extras = state.ambience.extras.filter(x => x.id !== p.extra_id);
      state.places[p.place]?.promoted.push(p.extra_id);
      // v3.5 (правка Р6): ставший персонажем статист остаётся в сцене (у прежних записей поля joins нет — как было).
      if (p.joins && !state.scene.present.some(x => x.id === p.character_id)) state.scene.present.push({id: p.character_id, distance: p.joins.distance});
      return true;
    }
    case 'offscreen_period': {
      for (const h of p.happenings) startHappening(state.places[h.place], h);
      // Правка А5 (записи v: 2): не больше одного события вне присутствия на место за период — и при входе, и при закрытии.
      if (p.v === 2) for (const h of p.happenings) state.places[h.place].offscreen_fired = p.period;
      if (p.hidden?.cognition) applyCognition(state, p.hidden.cognition);
      return true;
    }
    default: return false;
  }
}

/** Вход в место при смене сцены: отметка последнего присутствия у прежнего и нового места (для событий вне присутствия). */
export function enterPlace(state, payload) {
  const p = {ambience: payload.ambience ? structuredClone(payload.ambience) : payload.ambience};
  const now = absMs(state);
  const prev = state.ambience?.place_id;
  if (prev && state.places?.[prev]) state.places[prev].last_present_ms = now;
  state.ambience = p.ambience;
  if (p.ambience && state.places?.[p.ambience.place_id]) state.places[p.ambience.place_id].last_present_ms = now;
}

/** Сохранение хода: фон окна хода, изображённое отложенное и первые следы критического отмечаются показанными. */
export function commitAmbience(state, payload) {
  const a = structuredClone(payload);
  applyAmbience(state, a);
  const A = state.ambience;
  if (!A || A.place_id !== a.place) return;
  A.pending = A.pending.slice(a.pending_consumed);
  for (const c of state.places[a.place].conditions) if (a.shown_conditions.includes(c.id) || a.shown_happenings.includes(c.cause?.happening)) c.shown = true;
}

/** Результат минут фона (из хода или из ожидания) применяется к состоянию. */
export function applyAmbience(state, a) {
  const A = state.ambience;
  if (!A || A.place_id !== a.place) return;
  const place = state.places[a.place];
  for (const h of a.started) startHappening(place, h);
  A.extras = a.extras;
  A.happenings = a.happenings;
  A.cursor = a.cursor;
  A.seq = a.seq;
  if (a.mode === 'wait') {
    const pend = a.started.filter(h => h.tier !== 'ambient' && h.perceived.player).map(h => ({happening: h.id, type: h.type, tier: h.tier, label: h.label, at_ms: h.started_ms}));
    // Повторы одного некритического вида за ожидание — один пункт «не раз» (изображается одним фрагментом); критическое — каждое отдельно.
    const keep = [];
    for (const x of [...A.pending, ...pend]) {
      const same = x.tier !== 'critical' && keep.find(y => y.tier !== 'critical' && y.type === x.type);
      if (same) { same.times = (same.times ?? 1) + (x.times ?? 1); same.at_ms = x.at_ms; } else keep.push({...x});
    }
    const crit = keep.filter(x => x.tier === 'critical'), rest = keep.filter(x => x.tier !== 'critical');
    A.pending = [...crit, ...rest.slice(-Math.max(0, AMBIENCE.PENDING_MAX - crit.length))].sort((x, y) => x.at_ms - y.at_ms);
  }
  if (a.hidden?.cognition) applyCognition(state, a.hidden.cognition);
}

// ---------------------------------------------------------------- Представление для рассказчика

const BUSY = b => (b <= 0 ? 'пусто' : b < 0.35 ? 'тихо' : b < 0.7 ? 'людно' : 'оживлённо');
const ago = (now, since) => { const h = (now - since) / H; return h < 1 ? 'только что' : h < 24 ? `${Math.round(h)} ч назад` : `${Math.round(h / 24)} сут. назад`; };

/** Блок ambience контекста хода: только воспринимаемое персонажем игрока и явное состояние места. */
export function ambienceView(state, {full = false} = {}) {
  const A = state.ambience;
  const sc = state.scene;
  if (!sc.place_id) return undefined;
  const place = state.places?.[sc.place_id];
  if (!A || !place) return {place: {id: sc.place_id, title: sc.location ?? sc.place_id}, missing_profile: true, now: [],
    hint: 'Место ещё не описано: опишите его репертуар через describe_place (кто здесь бывает, что может случиться). Движок сам ничего не придумывает.'};
  const t = absMs(state), m = Math.floor(t / MIN), profile = place.profile;
  const max = full ? 20 : AMBIENCE.NOW_MAX;
  const short = s => full ? s : s.length > 60 ? s.slice(0, 59) + '…' : s;
  const shown = A.extras.slice().sort((a, b) => a.arrived_ms - b.arrived_ms || a.id.localeCompare(b.id)).slice(0, max);
  const now = shown.map(x => short(`${x.label}: ${x.activity}`));
  const ongoing = A.happenings.filter(h => h.perceived.player).slice(0, full ? 20 : AMBIENCE.ONGOING_MAX).map(h => ({id: h.id, tier: h.tier, label: short(h.label)}));
  const st = activeAt(place.conditions, t).filter(c => c.since_ms <= t).slice(-(full ? 20 : AMBIENCE.STATE_MAX)).map(c => ({id: c.id, label: short(c.label), since: ago(t, c.since_ms),
    ...(c.critical && !c.shown ? {must_show: true} : {})}));
  const absent = profile.figures.filter(f => f.regular && inAny(m, f.when) && absentAt(place, f.type, t)).map(f => short(`обычно в это время здесь ${f.label} — сегодня нет`));
  const noise = round(Math.min(1, Math.max(sc.noise, profile.noise_base + activeAt(place.noise_mods, t).reduce((s, x) => s + x.delta, 0))), 2);
  // Правка А2: идентификаторы тех же статистов, что в now (для introduce_character.from_extra); А8: usual_busy — по часам места.
  const extras = shown.map(x => ({id: x.id, label: short(x.label)}));
  return {place: {id: place.id, title: short(profile.title)}, usual_busy: BUSY(busyAt(profile, m)), noise, now, extras,
    ...(ongoing.length ? {ongoing} : {}), ...(st.length ? {state: st} : {}), ...(absent.length ? {absent} : {}),
    ...(A.pending.length ? {pending: A.pending.length} : {})};
}

/** Обязательные к изображению пункты фона в ходе: отложенное из ожидания, новое в ходе, первые следы критического. */
export function ambienceReactions(turnId, state, step) {
  const out = [];
  const A = state.ambience;
  if (!A) return out;
  A.pending.forEach((p, j) => out.push({id: `${turnId}:p${j + 1}`, role: 'background', tier: p.tier, reaction: p.type, label: `${p.label}${p.times > 1 ? ', не раз' : ''}, пока шло время`, happening: p.happening, npc: null, npc_name: ''}));
  let j = 0;
  for (const h of step?.started ?? []) if (h.tier !== 'ambient' && h.perceived.player) out.push({id: `${turnId}:b${++j}`, role: 'background', tier: h.tier, reaction: h.type, label: h.label, happening: h.id, npc: null, npc_name: ''});
  const place = state.places[A.place_id];
  const t = absMs(state);
  // Правка А10: одинаковые следы (одна метка) — один пункт с числом; изображается одним фрагментом.
  const traces = [];
  for (const c of activeAt(place.conditions, t).filter(c => c.critical && !c.shown && c.since_ms <= t)) {
    const same = traces.find(x => x.label === c.label);
    if (same) same.ids.push(c.id); else traces.push({label: c.label, ids: [c.id]});
  }
  traces.forEach((x, i) => out.push({id: `${turnId}:s${i + 1}`, role: 'background', tier: 'critical', reaction: 'trace', label: x.ids.length > 1 ? `${x.label} (${times(x.ids.length)})` : x.label,
    condition: x.ids[0], ...(x.ids.length > 1 ? {conditions: x.ids} : {}), npc: null, npc_name: ''}));
  return out;
}

/** «2 раза», «5 раз», «21 раз» (А10). */
function times(n) {
  const a = n % 10, b = n % 100;
  return `${n} ${a >= 2 && a <= 4 && !(b >= 12 && b <= 14) ? 'раза' : 'раз'}`;
}
