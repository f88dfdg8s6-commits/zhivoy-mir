// v3.6, группа E: где находится NPC. Чистые функции от состояния и времени; случайности здесь нет.
//
// Единственный источник расписания — описания мест (associated_npcs: живёт, работает, бывает; окна времени, дни, занятие,
// часы сна) и подтверждённые ходом изменения планов (state.plans). Кто нигде не описан, о том движок честно не знает, где он:
// «неизвестно» не равно «свободен везде», но и общаться такому человеку не мешает.
//
// Положение считается отрезками от границы до границы окон (выход, дорога, прибытие), а не обходом минут: число отрезков
// зависит от расписания, а не от длины перемотки. В каждый момент у человека ровно одно положение; время, проведённое в сцене
// с игроком (state.life.spans), из остальной жизни вычитается точно по своим минутам.
import {parseStart} from './calendar.js';
import {absMs} from './rules.js';

const MIN = 60_000, DAY = 1440 * MIN;
/** Минуты дороги: шаг внутри одного дома (квартира — подъезд — двор) и путь между местами, о котором ничего не сказано. */
export const TRAVEL = Object.freeze({STEP: 2, UNKNOWN: 20, VISIT_MIN: 10});
/** Обычные часы сна дома; своё значение — associated_npcs.rest. */
export const REST = '23:00-07:00';
const ORDER = {works: 0, frequents: 1, lives: 2};

const win = w => { const [a, b] = w.split('-').map(s => { const [h, m] = s.split(':').map(Number); return (h * 60 + m) * MIN; }); return [a, b > a ? b : b + DAY]; };
const parentOf = (state, id) => state.places?.[id]?.profile.parent ?? null;
/** Место и всё, внутри чего оно находится: комната → квартира → подъезд → дом. */
export function chain(state, id) {
  const out = [];
  for (let x = id; x && !out.includes(x); x = parentOf(state, x)) out.push(x);
  return out;
}
/** Сколько минут идти. Смежность и вложенность дают только дорогу — не слышимость и не видимость. */
export function travelMinutes(state, a, b) {
  if (!a || !b || a === b) return 0;
  const A = chain(state, a), B = chain(state, b), common = A.find(x => B.includes(x));
  if (common) return TRAVEL.STEP * (A.indexOf(common) + B.indexOf(common));
  for (const [i, x] of A.entries()) for (const [j, y] of B.entries()) {
    const l = (state.places[x]?.profile.links ?? []).find(q => q.to === y) ?? (state.places[y]?.profile.links ?? []).find(q => q.to === x);
    if (l) return l.minutes + TRAVEL.STEP * (i + j);
  }
  return TRAVEL.UNKNOWN;
}

/** Расписание npc: записи описанных мест. */
const entriesOf = (state, npc) => Object.values(state.places ?? {}).flatMap(P => (P.profile.associated_npcs ?? []).filter(a => a.id === npc).map(a => ({...a, place_id: P.id})))
  .sort((a, b) => ORDER[a.role] - ORDER[b.role] || a.place_id.localeCompare(b.place_id));
const hasPlan = e => e.role === 'lives' || !!e.when?.length; // «работает» без часов — связь с местом, а не расписание

/** Отрезки жизни npc на [from, to): где он по расписанию и подтверждённым планам, без учёта сцены игрока. */
export function segmentsOf(state, npc, from, to) {
  const entries = entriesOf(state, npc).filter(hasPlan), plans = (state.plans ?? []).filter(p => p.npc === npc);
  if (!entries.length && !plans.length) return [{from, to, place_id: null, known: false, free: true}];
  const first = new Date(parseStart(state.calendar?.start ?? '2000-01-01T00:00')).getUTCDay(); // 0 — воскресенье
  const cuts = new Set([from, to]), spans = [];
  const lo = Math.floor(from / DAY) - 1, hi = Math.floor(to / DAY) + 1;
  for (const e of entries) for (let day = lo; day <= hi; day++) {
    const iso = ((first + day - 1) % 7 + 7) % 7 + 1;
    for (const w of [...(e.when ?? []).map(q => [q, 'at']), ...(e.role === 'lives' ? [[e.rest ?? REST, 'rest']] : [])]) {
      if (w[1] === 'at' && e.days && !e.days.includes(iso)) continue;
      const [a, b] = win(w[0]);
      spans.push({e, kind: w[1], from: day * DAY + a, to: day * DAY + b}); cuts.add(day * DAY + a); cuts.add(day * DAY + b);
    }
  }
  for (const p of plans) { cuts.add(p.from_ms); cuts.add(p.until_ms); }
  const points = [...cuts].sort((a, b) => a - b), raw = [];
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i], b = points[i + 1], inside = s => s.from <= a && s.to >= b;
    const plan = plans.findLast(p => p.from_ms <= a && p.until_ms >= b);
    let s;
    if (plan) s = plan.place_id ? {place_id: plan.place_id, known: true, role: 'plan', timed: true, free: true, activity: plan.activity} : {place_id: null, known: true, away: true, role: 'plan', timed: true, free: false};
    else {
      const on = spans.find(q => q.kind === 'at' && q.e.role !== 'lives' && inside(q)) ?? spans.find(q => q.kind === 'at' && inside(q));
      const e = on?.e ?? entries.find(q => q.role === 'lives' && !q.when?.length);
      const rest = e?.role === 'lives' && spans.some(q => q.kind === 'rest' && q.e === e && inside(q));
      s = e ? {place_id: e.place_id, known: true, role: e.role, timed: !!on, free: e.role !== 'works' && !rest, ...(rest ? {rest: true} : {}), ...(e.activity ? {activity: e.activity} : {})}
        : {place_id: null, known: false, free: true};
    }
    const last = raw.at(-1);
    if (last && ['place_id', 'known', 'role', 'rest', 'away', 'activity'].every(k => last[k] === s[k])) last.to = b; else raw.push({...s, from: a, to: b});
  }
  // Дорога: к назначенному часу — до него, домой — после.
  const out = [];
  for (const s of raw) {
    const p = out.at(-1), way = p?.known && s.known && p.place_id !== s.place_id && p.place_id && s.place_id ? travelMinutes(state, p.place_id, s.place_id) * MIN : 0;
    if (!way) { out.push(s); continue; }
    const road = {place_id: null, known: true, moving: true, free: false, to_place: s.place_id};
    if (s.timed) { const at = Math.max(p.from, s.from - way); p.to = at; out.push({...road, from: at, to: s.from}, s); }
    else { const at = Math.min(s.to, s.from + way); out.push({...road, from: s.from, to: at}, {...s, from: at}); }
  }
  return out.map(s => ({...s, from: Math.max(s.from, from), to: Math.min(s.to, to)})).filter(s => s.to > s.from);
}

const cross = (a, b) => [Math.max(a.from, b.from), Math.min(a.to, b.to)];
/** Длина [f, t) за вычетом времени в сцене игрока обоих. */
function outside(state, ids, f, t) {
  let left = [[f, t]];
  for (const id of ids) for (const [a, b] of state.life?.spans?.[id] ?? []) left = left.flatMap(([x, y]) => (b <= x || a >= y ? [[x, y]] : [[x, Math.max(x, a)], [Math.min(y, b), y]].filter(([p, q]) => q > p)));
  return left.reduce((n, [x, y]) => n + y - x, 0);
}

/** Положения всех на отрезке [from, to). Отрезки каждого считаются один раз. */
export function whereabouts(state, from, to) {
  const memo = new Map();
  const segments = id => { if (!memo.has(id)) memo.set(id, segmentsOf(state, id, from, to)); return memo.get(id); };
  const at = (id, ms) => segments(id).find(s => s.from <= ms && ms < s.to) ?? null;
  /**
   * Доля отрезка, в которую a и b могли быть вместе: в одном месте, либо оба свободны и один дошёл до другого (дорога
   * вычитается). За работой, во сне, в пути и в сцене игрока навестить нельзя. same — без визитов: для незнакомых.
   */
  const together = (a, b, f = from, t = to) => {
    let same = 0, visit = 0, place = null, best = 0, when = [f, t];
    for (const x of segments(a)) for (const y of segments(b)) {
      let [p, q] = cross(x, y);
      p = Math.max(p, f); q = Math.min(q, t);
      if (q <= p) continue;
      let len = outside(state, [a, b], p, q), where = null, sort;
      if (x.known && y.known && x.place_id && x.place_id === y.place_id) { if (x.rest || y.rest) continue; where = x.place_id; sort = 'same'; }
      else if (!x.free || !y.free) continue;
      else if (!x.known && !y.known) sort = 'same';
      else {
        len -= travelMinutes(state, x.place_id, y.place_id) * MIN;
        if (len < TRAVEL.VISIT_MIN * MIN) continue;
        sort = 'visit'; where = (y.role === 'lives' || !x.place_id ? y.place_id : x.place_id) ?? x.place_id;
      }
      if (sort === 'same') same += len; else visit += len;
      if (len > best) { best = len; place = where; when = [p, q]; }
    }
    const n = Math.max(1, t - f);
    return {share: (same + visit) / n, same: same / n, place_id: place, from: when[0], to: when[1]};
  };
  /**
   * Мог ли o своими глазами видеть то, что случилось в месте place на отрезке [f, t) между people. Сначала тело, потом внимание:
   * расписание помещает o именно туда и именно тогда, он не спит, не в дороге и не в сцене игрока — как и сами участники.
   * Место события или самого o неизвестно — очевидца нет: круг общения и дружба зрения не дают. 0 — не мог, 0,5 — был занят, 1 — мог.
   */
  const couldSee = (o, place, f, t, people = []) => {
    if (!place) return 0;
    let best = 0;
    for (const s of segments(o)) {
      if (!s.known || s.place_id !== place || s.rest || s.moving) continue;
      const p = Math.max(s.from, f), q = Math.min(s.to, t);
      if (q > p && outside(state, [o, ...people], p, q) > 0) best = Math.max(best, s.role === 'works' ? 0.5 : 1);
    }
    return best;
  };
  /** Доля времени для своих дел: не в сцене, не на работе, не во сне и не в дороге. */
  const freeShare = id => segments(id).filter(s => s.free).reduce((n, s) => n + outside(state, [id], s.from, s.to), 0) / Math.max(1, to - from);
  return {segments, at, together, couldSee, freeShare};
}
/** Отрезок, в который попадает момент ms (с запасом, чтобы видеть его настоящее начало). */
export const pointOf = (state, npc, ms) => segmentsOf(state, npc, ms - DAY, ms + DAY).find(s => s.from <= ms && ms < s.to);

// ---------- Сцена игрока ----------
/** Кто по расписанию сейчас в этом месте и не ушёл из него сам. Это видно каждому вошедшему — поэтому не тайна. */
export function peopleAt(state, place_id, ms) {
  if (!state.places?.[place_id]) return [];
  return Object.values(state.characters).filter(c => c.kind === 'npc' && c.status !== 'dead').sort((a, b) => a.id.localeCompare(b.id))
    .map(c => ({c, s: pointOf(state, c.id, ms)}))
    .filter(({c, s}) => s?.place_id === place_id && !(state.departures ?? []).some(d => d.npc === c.id && d.status === 'away' && d.place_id === place_id && (d.at_ms ?? -Infinity) >= s.from))
    .map(({c, s}) => ({id: c.id, role: s.role, ...(s.rest ? {rest: true} : {}), ...(s.activity ? {activity: s.activity} : {})}));
}
/**
 * Мог ли npc оказаться в месте сцены к моменту ms: пришёл вместе с игроком, должен быть здесь или был свободен и успевал дойти.
 * Причина отказа называет только «не здесь»: где человек на самом деле, рассказчик не узнаёт.
 */
export function cannotBeHere(state, npc, place_id, ms) {
  if (state.scene.present.some(p => p.id === npc)) return null;
  const s = pointOf(state, npc, ms);
  if (s.known && s.place_id === place_id) return null;
  if (s.away || s.role === 'works') return 'занят(а) в другом месте';
  const seen = state.life?.last_seen?.[npc];
  if (seen && ms - seen.ms < travelMinutes(state, seen.place_id, place_id) * MIN) return 'не мог(ла) успеть дойти';
  return null;
}

/** Ошибки вложенности: вышестоящее место существует, цикла нет, связи ведут в известные места. */
export function nestingProblems(P, places) {
  const out = [], known = id => id === P.id || !!places[id];
  if (P.parent && !known(P.parent)) out.push(`вышестоящее место ${P.parent} не описано`);
  const seen = new Set([P.id]);
  for (let x = P.parent; x; x = places[x]?.parent) { if (seen.has(x)) { out.push('место вложено само в себя'); break; } seen.add(x); }
  for (const l of P.links ?? []) if (!known(l.to) || l.to === P.id) out.push(`дорога в неизвестное место ${l.to}`);
  return out;
}
/** Поля мест, которые есть только в lite-3.6. */
export const placeV36Fields = P => [...['parent', 'links'].filter(k => P[k] !== undefined), ...['days', 'rest', 'activity'].filter(k => (P.associated_npcs ?? []).some(a => a[k] !== undefined))];
export const nowOf = absMs;
