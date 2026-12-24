// Проверяемая кодом часть статей конституции о подаче игрового ответа (профиль «Живой мир Lite»).
// Код проверяет форму и сверяет дату, время и место с сохранённым состоянием; смысл — дело контролёра.
// Списки примеров («Что ты будешь делать?», «Он тяжело вздохнул» и т. п.) берутся из текста самих статей.
import {fateLine} from './peril.js';
import {normalizeText, words} from '../util.js';
import {quotedTerms} from '../constitution/text.js';
import {gameTime, timeOfDayMatches} from './calendar.js';

export const LONG_SPEECH_WORDS = 12;   // с этой длины реплика игрока считается «длинной» (статья 30) и проверяется дословно
const TECH_SEPARATOR = /^\s*(?:---+|___+|\*\*\*+)\s*$/;
const SPEAKER = /^\*\*([^*\n]{1,80}):\*\*\s*$/u;
const DIALOGUE = /^—\s?\S/u;
const WRONG_DASH = /^[-–]\s+\S/u;
const ITALIC = /^\*(?!\*)[^\n]*[^*\s]\*[.,!?…»"]*\s*$|^_[^_\n].*_\s*$/u;
const LIST_ITEM = /^\s*(?:\d{1,2}[.)]|[•●▪◦])\s+\S/u;
const RANGE = /\b([01]?\d|2[0-3])[:.]([0-5]\d)\s*[-–—]\s*([01]?\d|2[0-3])[:.]([0-5]\d)\b/;
const MARK = /(?<![\d:.])([01]?\d|2[0-3]):([0-5]\d)(?![\d:])/g;
const MIN = 60_000, DAY_MIN = 1440;
export const RANGE_START_TOLERANCE = 15; // минут: начало диапазона и нижняя граница текущего отрезка (правка А7)
export const RETRO_BACKING_MS = 30 * MIN; // подтверждение воспоминания журналом: ±30 мин
const dayMinute = ms => ((Math.floor(ms / MIN) % DAY_MIN) + DAY_MIN) % DAY_MIN;
const circ = (a, b) => Math.min(Math.abs(a - b), DAY_MIN - Math.abs(a - b));
const hhmm = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
/** Последний момент не позже limit, когда на часах minute (минута суток). */
function latestAt(minute, limit) {
  const day = Math.floor(Math.floor(limit / MIN) / DAY_MIN);
  let t = (day * DAY_MIN + minute) * MIN;
  if (t > limit) t -= DAY_MIN * MIN;
  return t;
}
const strip = t => normalizeText(t).replace(/"/g, '').replace(/\s+/g, ' ').trim();
const letters = t => normalizeText(t).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** Строка оформления, которую рассказчик должен поставить в начало ответа (подсказка из состояния). */
export function stampFor(state) {
  const g = gameTime(state);
  return {heading: `# ${state.title}`, stamp: `*${g.date} года. ${g.time}. ${state.scene.location ?? '…'}.*`, date: g.date, time: g.time, day_part: g.part,
    location: state.scene.location ?? null};
}

function articleQuotes(constitution, n) {
  const a = constitution?.articles.find(x => x.number === n);
  return a ? quotedTerms(a.text) : [];
}

/**
 * Проверка формы ответа. Возвращает нарушения со ссылкой на статью.
 * recent — тексты последних сохранённых ответов (для повторяющихся шаблонов, статьи 5 и 24).
 */
/**
 * v3.5 (правка А7): timeline — {now_ms, previous_end_ms, backed(ms)} — абсолютные моменты игрового времени.
 * Задаётся только для lite-3.5: тогда в заголовке допустим диапазон «окончание прошлого хода – сейчас», а отметки
 * ЧЧ:ММ в описаниях раньше прошлого хода должны подтверждаться журналом (backed). Без timeline — проверка прежняя.
 */
export function checkPresentation({narration, state, turn, constitution, recent = [], timeline = null}) {
  const out = [];
  const v = (article, invariant, fragment, reason) => out.push({article, invariant, rule_id: `constitution:${article}`, fragment: String(fragment ?? '').slice(0, 200), reason, checked_by: 'code'});
  const all = narration.replace(/\r\n/g, '\n').split('\n');
  const sep = all.findIndex(l => TECH_SEPARATOR.test(l));
  const art = (sep >= 0 ? all.slice(0, sep) : all);
  const lines = art.map((text, i) => ({text, i})).filter(l => l.text.trim());
  const g = gameTime(state);

  // Статья 25: заголовок с названием игры.
  const head = lines[0]?.text ?? '';
  if (!/^#{1,3}\s+\S/.test(head)) v('K25', 'heading', head, 'ответ не начинается заголовком с названием ролевой игры');
  else if (!letters(head).includes(letters(state.title))) v('K25', 'heading', head, `в заголовке нет названия игры «${state.title}»`);
  // Статья 25 и 30 (ДАТА, ВРЕМЯ, МЕСТО): курсивная строка сверяется с сохранённым состоянием.
  const stamp = lines[1]?.text ?? '';
  if (!ITALIC.test(stamp.trim())) v('K25', 'stamp', stamp, 'после заголовка нет курсивной строки с датой, временем и местом');
  else {
    const s = normalizeText(stamp);
    if (!s.includes(normalizeText(g.date))) v('K25', 'stamp_date', stamp, `игровая дата должна быть «${g.date}»`);
    const loc = state.scene.location;
    if (loc && !letters(stamp).includes(letters(loc))) v('K25', 'stamp_place', stamp, `место должно совпадать с текущей сценой: «${loc}»`);
    const hm = stamp.match(/\b([01]?\d|2[0-3])[:.]([0-5]\d)\b/);
    let range = timeline ? stamp.match(RANGE) : null;
    // v3.5 (правка Р3): диапазон через смену даты — «28 ноября, 20:05 – 29 ноября, 08:10»: первое и последнее время через тире.
    if (timeline && !range) {
      const marks = [...stamp.matchAll(MARK)];
      if (marks.length >= 2 && /[-–—]/.test(stamp.slice(marks[0].index + marks[0][0].length, marks.at(-1).index)))
        range = [null, marks[0][1], marks[0][2], marks.at(-1)[1], marks.at(-1)[2]];
    }
    if (range) {
      const [from, to] = [+range[1] * 60 + +range[2], +range[3] * 60 + +range[4]];
      const prev = timeline.previous_end_ms === null ? null : dayMinute(timeline.previous_end_ms);
      if (prev === null) v('K25', 'stamp_time', stamp, 'диапазон времени в заголовке — только после сохранённого хода; укажите текущее время ' + g.time);
      else if (circ(from, prev) > RANGE_START_TOLERANCE) v('K25', 'stamp_time', stamp, `начало диапазона ${range[1]}:${range[2]} должно совпадать с окончанием прошлого хода (${hhmm(prev)})`);
      if (circ(to, g.minutes) > 90) v('K25', 'stamp_time', stamp, `конец диапазона ${range[3]}:${range[4]} расходится с игровым ${g.time} больше чем на полтора часа; продвигайте время через advance_time`);
    } else if (hm) {
      const shown = +hm[1] * 60 + +hm[2];
      const diff = Math.min(Math.abs(shown - g.minutes), 1440 - Math.abs(shown - g.minutes));
      if (diff > 90) v('K25', 'stamp_time', stamp, `время ${hm[0]} расходится с игровым ${g.time} больше чем на полтора часа; продвигайте время через advance_time`);
    } else if (!timeOfDayMatches(stamp, g.part)) v('K25', 'stamp_time', stamp, `нет времени: укажите ${g.time} или приблизительно (${g.part})`);
  }

  // Статья 25 (v3.5, правка А7): отметки ЧЧ:ММ в описаниях раньше прошлого хода — только подтверждённые журналом.
  if (timeline) for (const l of lines.slice(2)) {
    const t = l.text.trim();
    if (SPEAKER.test(t) || DIALOGUE.test(t) || WRONG_DASH.test(t)) continue; // реплики называют и будущее время (планы, встречи) — их смысл проверяет контролёр
    for (const m of t.matchAll(MARK)) {
      const minute = +m[1] * 60 + +m[2];
      const lo = (timeline.previous_end_ms ?? timeline.start_ms) - RANGE_START_TOLERANCE * MIN, hi = timeline.now_ms + 90 * MIN;
      const at = latestAt(minute, hi);
      if (at >= lo) continue; // внутри текущего отрезка
      if (!timeline.backed(at)) v('K25', 'retro_unbacked', t, `воспоминание о ${m[0]} не подтверждено журналом: в это время не было ни сохранённого хода, ни события места`);
    }
  }

  // Статья 25: курсив для действий, имена говорящих жирным на отдельной строке, реплики с длинного тире.
  let prev = null, prevRaw = -2;
  for (const l of lines.slice(2)) {
    const t = l.text.trim();
    if (SPEAKER.test(t)) { prev = 'speaker'; prevRaw = l.i; continue; }
    if (DIALOGUE.test(t)) {
      if (prev !== 'speaker' && prev !== 'dialogue') v('K25', 'speaker', t, 'реплика без строки с именем говорящего (**Имя:**)');
      prev = 'dialogue'; prevRaw = l.i; continue;
    }
    if (WRONG_DASH.test(t)) { v('K25', 'dash', t, 'реплика должна начинаться с длинного тире «—»'); prev = 'dialogue'; prevRaw = l.i; continue; }
    if (ITALIC.test(t)) { prev = 'italic'; prevRaw = l.i; continue; }
    // Продолжение реплики (стихи, песня, монолог) — строка сразу под репликой, без пустой строки.
    if (prev === 'dialogue' && l.i === prevRaw + 1) { prevRaw = l.i; continue; }
    v('K25', 'italics', t, 'действие или описание не оформлено курсивом');
    prev = 'plain'; prevRaw = l.i;
  }

  // Статья 25: реплики игрока включены с обозначением «Ты» или имени его персонажа.
  const actor = state.characters[turn.actor];
  if (actor?.kind === 'player' && turn.speech.length) {
    const names = ['ты', ...actor.name.split(/\s+/).map(x => x.toLowerCase())];
    const speakers = lines.map(l => l.text.trim().match(SPEAKER)?.[1]).filter(Boolean).map(x => x.toLowerCase().trim());
    if (!speakers.some(s => names.includes(s) || s === actor.name.toLowerCase())) v('K25', 'player_lines', '', 'реплики игрока не включены в сцену с обозначением «Ты» или имени персонажа');
  }

  // Статья 30: длинные реплики, монологи и песни игрока — полностью и дословно.
  const hay = strip(narration);
  for (const seg of turn.speech) {
    if (words(seg).length >= LONG_SPEECH_WORDS && !hay.includes(strip(seg))) v('K30', 'long_speech_verbatim', seg, `длинная реплика игрока (${words(seg).length} слов) включена не полностью или не дословно`);
  }

  // Статья 26: не заканчивать вопросом к игроку и не предлагать список вариантов.
  const last = lines.at(-1)?.text.trim() ?? '';
  const tail = lines.slice(-2).map(l => l.text);
  if (lines.length > 2 && !DIALOGUE.test(last) && /\?[*_»"”)\s]*$/.test(last)) v('K26', 'ends_with_question', last, 'ответ заканчивается вопросом рассказчика к игроку');
  if (tail.length === 2 && tail.every(t => LIST_ITEM.test(t))) v('K26', 'options_list', tail.join(' / '), 'ответ заканчивается списком вариантов действий');
  const meta = articleQuotes(constitution, 26).map(strip).filter(q => q.endsWith('?'));
  for (const q of meta) if (strip(last).includes(q)) v('K26', 'meta_question', last, `финальный вопрос-шаблон «${q}»`);

  // Статьи 5 и 24: примеры шаблонов из текста статей не должны превращаться в повторяющийся приём.
  const templates = [...articleQuotes(constitution, 5), ...articleQuotes(constitution, 24)].map(q => strip(q).replace(/[.!?…]+$/, '')).filter(q => q.split(' ').length >= 2);
  const window = [...recent.slice(-3), narration].map(strip);
  for (const q of templates) {
    const n = window.filter(t => t.includes(q)).length;
    if (n >= 3 && hay.includes(q)) v(articleQuotes(constitution, 24).some(x => strip(x).startsWith(q)) ? 'K24' : 'K5', 'repeated_template', q, `шаблон «${q}» повторяется в ${n} из ${window.length} последних ответов`);
  }
  return out;
}

/** Резервный текст сервера в оформлении статьи 25: сухой, но со всеми обязательными элементами. */
export function liteFallback({turn, state}) {
  const s = stampFor(state);
  const actor = state.characters[turn.actor];
  const isPlayer = actor?.kind === 'player';
  const parts = [s.heading, s.stamp];
  const text = turn.player_text.trim();
  const speech = turn.speech;
  const actions = speech.reduce((t, seg) => t.split(seg).join(' '), text).replace(/[«»"“”„]/g, '').replace(/\s*[—–]\s*/g, ' ').replace(/\s+/g, ' ').trim();
  if (actions) parts.push(`*${isPlayer ? 'Ты' : actor?.name ?? turn.actor}: ${actions.replace(/\*/g, '')}*`);
  if (speech.length) parts.push(`**${isPlayer ? 'Ты' : actor?.name ?? turn.actor}:**`, ...speech.map(x => `— ${x}`));
  const spans = {};
  for (const r of turn.consequences.reactions) {
    const line = r.role === 'background' ? `${r.label}.` : `${r.npc_name} ${r.label}.`;
    parts.push(`*${line}*`);
    spans[r.id] = line;
  }
  for (const [id, status] of Object.entries(turn.consequences.perils?.statuses ?? {})) parts.push(`*${fateLine(state.characters[id].name, status)}*`);
  return {narration: parts.join('\n\n'), reaction_spans: spans};
}
