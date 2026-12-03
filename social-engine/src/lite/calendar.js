// Игровой календарь режима «Живой мир Lite». Время движется только через advance_time:
// рассказчик сообщает, сколько часов заняли поездка, сон или работа, — движок не добавляет минуты сам.
import {fail} from '../util.js';

const MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
const START_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

export function parseStart(start) {
  const m = String(start ?? '').match(START_RE) ?? fail('INVALID_INPUT', 'calendar.start: формат ГГГГ-ММ-ДДTЧЧ:ММ, например 2026-11-28T19:42.');
  const ms = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  if (Number.isNaN(ms) || new Date(ms).getUTCDate() !== +m[3]) fail('INVALID_INPUT', 'calendar.start: несуществующая дата.');
  return ms;
}

/** Текущее игровое время: начало календаря + прошедшие игровые часы. */
export function gameTime(state) {
  const ms = parseStart(state.calendar.start) + Math.round(state.clock.social_hours * 60) * 60_000;
  const d = new Date(ms);
  const hh = String(d.getUTCHours()).padStart(2, '0'), mm = String(d.getUTCMinutes()).padStart(2, '0');
  return {
    iso: d.toISOString().slice(0, 16), date: `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`,
    time: `${hh}:${mm}`, minutes: d.getUTCHours() * 60 + d.getUTCMinutes(), part: dayPart(d.getUTCHours()),
    // Единое обозначение времени для фактов и наблюдений (proposition.slot): дата и часть суток.
    slot: `${d.toISOString().slice(0, 10)} ${dayPart(d.getUTCHours())}`
  };
}

export function dayPart(h) {
  if (h >= 5 && h < 12) return 'утро';
  if (h >= 12 && h < 17) return 'день';
  if (h >= 17 && h < 23) return 'вечер';
  return 'ночь';
}

// Приблизительное время (статья 25 допускает «точное или приблизительное»): слово должно соответствовать часам.
const PART_WORDS = {
  утро: /утр|рассвет|восход/u, день: /(?<!\p{L})(?:д[её]н|днём|днем)|полдень|полудн|обед/u,
  вечер: /вечер|закат|сумер/u, ночь: /ноч|полноч|рассвет|глубок/u
};
export const timeOfDayMatches = (text, part) => PART_WORDS[part].test(text.toLowerCase());
