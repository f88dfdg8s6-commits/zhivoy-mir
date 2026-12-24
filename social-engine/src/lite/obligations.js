// v3.6, группа D: обязательства. Обещание — не просьба, не намерение и не предположение.
//
// Обязательство (state.obligations): кто, кому, что, условие, срок (не назван — null, движок его не придумывает),
// источник (ход и дословная цитата), статус, результат, кто слышал. Исполнение — только событие:
//   return  — обещавший снова рядом с тем, кому обещал (или на том же месте, если адресат ушёл сам);
//   deliver — сообщение передано получателю (deliver_message в сцене; у NPC — встреча с получателем);
//   do      — keep_promise с obligation_id и исходом либо record_outcome по сохранённому ходу.
// Слова «сделал» обязательства не исполняют. Просрочка отмечается один раз и моментом срока, а не моментом проверки;
// пришедший вовремя не опоздал, в каком бы порядке ни обрабатывались события (строго позже срока).
// Реакция ждущего NPC — по характеру и только из того, что он знает (mutual.js): объективная причина, о которой ему
// сказали и которой он поверил, доверия не снижает.
//
// Структурная проверка разбора видит явные формы («вернусь через полчаса», «обещаю», «наверное», «собираюсь»).
// Естественный язык код не понимает: остальное — ответственность рассказчика.
import {activeDecisions, isAlive, relation} from '../social/state.js';
import {fail, normalizeText, round} from '../util.js';
import {stems} from './meaning.js';
import {absMs} from './rules.js';
import {valueScore} from './deeds.js';
import {pointOf} from './whereabouts.js';

export const OBLIGATION_KINDS = Object.freeze(['return', 'do', 'deliver']);
/** Ещё не завершено: может исполниться, быть перенесено или просрочено. */
export const PENDING = Object.freeze(new Set(['open', 'conditional', 'partial', 'overdue']));
/** Насколько исполнение само по себе говорит о человеке: вернуться в срок — мелочь, сделать обещанное — поступок. */
export const KIND_K = Object.freeze({return: 0.3, deliver: 0.6, do: 1});
const MIN = 60_000;

const W = '(^|[^а-я])', E_ = '([^а-я]|$)';
const has = (q, body) => new RegExp(W + '(' + body + ')' + E_).test(q);
const EXPLICIT = 'обещаю|клянусь|даю слово|честное слово';
const ASSUME = 'наверное|наверно|может быть|может|возможно|вероятно|вряд ли|пожалуй|скорее всего|если получится|как получится';
const INTEND = 'собираюсь|хочу|думаю|планирую|намерен|намерена|постараюсь|попробую|подумаю';
const FUTURE = 'вернусь|приду|зайду|заеду|приеду|подойду|забегу|загляну|принесу|привезу|верну|отдам|передам|скажу|расскажу|сообщу|позвоню|перезвоню|напишу|помогу|сделаю|починю|куплю|заплачу|отвезу|встречу|провожу|подожду|найду|достану|исправлю|закончу';
const ASKING = 'пожалуйста|можно|можешь|можете|разреши|разрешите|позволь|давай|подожди|подождите|жди|ждите|дай|дайте|скажи|скажите|помоги|помогите|держи|посмотри|посиди|побудь|не уходи|открой|принеси|возьми|прошу';

/** Явная форма высказывания: promise | assumption | intention | null (структура неочевидна — решает рассказчик). */
export function commitmentForm(quote) {
  const q = normalizeText(quote);
  if (has(q, EXPLICIT)) return 'promise';
  if (has(q, ASSUME)) return 'assumption';
  if (has(q, INTEND)) return 'intention';
  if (has(q, FUTURE) && !q.includes('?') && !has(q, ASKING)) return 'promise';
  return null;
}
const NUM = {один: 1, одну: 1, пару: 2, два: 2, две: 2, три: 3, четыре: 4, пять: 5, шесть: 6, семь: 7, восемь: 8, девять: 9, десять: 10, пятнадцать: 15, двадцать: 20, тридцать: 30, сорок: 40, пятьдесят: 50};
const UNIT = [[/^мин/, 1], [/^час/, 60], [/^(дн|день|сут)/, 1440], [/^недел/, 10080]];
/** Названный срок в минутах («через полчаса», «через 20 минут», «минут через десять») или null. */
export function statedDelay(quote) {
  const q = normalizeText(quote);
  if (has(q, '(через|в течение|в течении|за) (полчаса|пол часа|получаса)')) return 30;
  if (has(q, '(через|в течение|в течении|за) (полтора|полутора) (часа|часов)')) return 90;
  const single = q.match(/(?:через|в течени[еи]|не позже чем через) (минуту|минуты|час|часа|день|дня|сутки|суток|неделю|недели)([^а-я]|$)/);
  if (single) return UNIT.find(([r]) => r.test(single[1]))[1];
  const n = x => /^\d+$/.test(x) ? Number(x) : NUM[x];
  const a = q.match(/(?:через|в течени[еи]) (\d+|[а-я]+) (мин[а-я]*|час[а-я]*|дн[а-я]*|день|сут[а-я]*|недел[а-я]*)/);
  if (a && n(a[1])) return n(a[1]) * UNIT.find(([r]) => r.test(a[2]))[1];
  const b = q.match(/(минут|часа|часов|дня|дней) через (\d+|[а-я]+)/);
  if (b && n(b[2])) return n(b[2]) * UNIT.find(([r]) => r.test(b[1]))[1];
  return null;
}
const TIMED = /\d|час|минут|полчаса|день|дня|дней|завтра|вечер|утр|ноч|недел|сегодня|полден|полноч|месяц/;

/** Расхождения разбора одного акта со структурой цитаты: [{detected, message}]. */
export function commitmentProblems(a) {
  const out = [], form = commitmentForm(a.quote), q = normalizeText(a.quote), p = a.promise;
  const NAME = {assumption: 'предположение (state_assumption)', intention: 'намерение (state_intention)'};
  if (['request', 'small_talk', 'state_intention', 'state_assumption'].includes(a.kind) && form === 'promise' && !(a.kind === 'request' && p))
    out.push({detected: 'promise', message: `«${a.quote.slice(0, 120)}» — это обещание (promise), а не ${a.kind}: говорящий сам обязуется, а не просит`});
  if (a.kind === 'promise') {
    if (NAME[form]) out.push({detected: form, message: `«${a.quote.slice(0, 120)}» — ${NAME[form]}, а не обещание: обязательства не возникает`});
    if (has(q, 'если') && !p?.condition) out.push({detected: 'conditional', message: 'обещание с условием: укажите promise.condition'});
    const said = statedDelay(a.quote);
    if (said !== null && (p?.due_in_minutes === undefined || Math.abs(p.due_in_minutes - said) > 0.2 * said)) out.push({detected: 'due', message: `в цитате назван срок: promise.due_in_minutes=${said}`});
    if (said === null && p?.due_in_minutes !== undefined && !TIMED.test(q)) out.push({detected: 'no_due', message: 'срок в цитате не назван: не придумывайте due_in_minutes'});
  }
  return out;
}

/** Спит ли NPC сейчас у себя по расписанию — и сцена именно там. */
const asleepNow = (state, id, now) => { const s = pointOf(state, id, now); return !!s?.rest && s.place_id === state.scene.place_id; };
const open = (state, id) => (state.obligations ?? []).find(o => o.id === id);
const listFor = (state, a, b) => (state.obligations ?? []).filter(o => PENDING.has(o.status) && [o.from, o.to].includes(a) && [o.from, o.to, o.recipient].includes(b)).map(o => ({id: o.id, from: o.from, to: o.to, what: o.what}));

/**
 * Насколько точен названный срок. «Через полчаса» — примерно: пятой части срока (не меньше пяти минут, не больше суток) никто
 * опозданием не назовёт. «В течение», «не позже», «ровно» — граница: позже неё уже поздно. window_minutes рассказчика важнее.
 */
const ROUGH = Object.freeze({PART: 0.2, MIN: 5, MAX: 1440});
const STRICT = 'в течение|в течении|не позже|не позднее|максимум|ровно|точно';
export function windowOf(p, quote) {
  if (p.window_minutes !== undefined) return p.window_minutes * MIN;
  if (p.due_in_minutes === undefined || !has(normalizeText(quote ?? ''), 'через') || has(normalizeText(quote), STRICT)) return 0;
  return Math.min(ROUGH.MAX, Math.max(ROUGH.MIN, ROUGH.PART * p.due_in_minutes)) * MIN;
}
/** О чём обещание: предметы, а не глаголы и формулировки. */
function matter(o) {
  const text = normalizeText(o.what ?? '').split(/[^а-яa-z0-9]+/).filter(w => !/(?:ть|ти|чь|ться|тись|чься)$/.test(w) && !has(w, FUTURE)).join(' ');
  return stems(text);
}
/** Одно и то же обязательство, сказанное другими словами: тот же вид, те же люди, и предмет одного целиком входит в другой. */
export function sameMatter(a, b) {
  if (a.kind !== b.kind || a.from !== b.from || a.to !== b.to || (a.recipient ?? null) !== (b.recipient ?? null)) return false;
  if (a.kind === 'return') return true;
  const [x, y] = [matter(a), matter(b)].sort((p, q) => p.size - q.size);
  return x.size ? [...x].every(k => y.has(k)) : normalizeText(a.what ?? '') === normalizeText(b.what ?? '');
}
const NOVELTY_MS = 48 * 3_600_000;
/** Одно и то же, обещанное и исполненное снова и снова, за двое суток ценится всё меньше; новое дело — полностью. */
const kept = (state, o, at) => 1 / (1 + (state.obligations ?? []).filter(x => x.id !== o.id && x.status.startsWith('fulfilled') && sameMatter(x, o) && at - (x.history?.at(-1)?.at_ms ?? x.made_ms) < NOVELTY_MS).length);

/** Полнота и согласованность актов об обязательствах (до расчёта хода). */
export function validateObligationActs(state, actorId, acts) {
  const bad = (m, details) => fail('INVALID_INPUT', m, details ? {details} : {});
  const fate = new Map();
  for (const a of acts.filter(x => x.obligation_id && ['keep_promise', 'break_promise', 'reschedule_promise', 'deliver_message'].includes(x.kind))) {
    const f = a.kind === 'deliver_message' || a.kind === 'keep_promise' ? 'keep' : a.kind, was = fate.get(a.obligation_id);
    if (was && was !== f) fail('CONTRADICTORY_ACTS', `Обязательство ${a.obligation_id} в одном сообщении и исполнено, и нарушено либо перенесено: оставьте то, что случилось на самом деле.`);
    fate.set(a.obligation_id, f);
  }
  for (const a of acts) {
    if (a.promise && !['promise', 'request', 'reschedule_promise', 'deliver_message'].includes(a.kind)) bad(`promise не относится к акту ${a.kind}.`);
    if (a.kind === 'deliver_message' && a.promise && !(a.promise.kind === 'deliver' && a.promise.message)) bad('deliver_message: promise нужен, только если передано не то, что просили, — тогда promise.kind=deliver и promise.message с тем, что сказано на самом деле.');
    if (a.promise && !['reschedule_promise', 'deliver_message'].includes(a.kind)) {
      const p = a.promise;
      if (p.kind === 'deliver') {
        const messenger = a.kind === 'request' ? a.target : actorId;
        if (!p.recipient || !(p.what || p.message)) bad('Для deliver укажите recipient и содержание (what или message).');
        if (!state.characters[p.recipient]) fail('UNKNOWN_CHARACTER', `Получатель ${p.recipient} не найден.`);
        if (state.characters[p.recipient].kind !== 'npc') bad('Получатель сообщения — NPC; игроку NPC говорит сам (обращение или ход).');
        if (p.recipient === messenger) bad('Передающий не может быть получателем.');
      } else if (p.recipient || p.message) bad('recipient и message — только для deliver.');
      if (p.window_minutes !== undefined && p.due_in_minutes === undefined) bad('window_minutes без срока не имеет смысла.');
    }
    if (a.obligation_id && !['keep_promise', 'break_promise', 'reschedule_promise', 'explain_delay', 'deliver_message'].includes(a.kind)) bad(`obligation_id не относится к акту ${a.kind}.`);
    if (['keep_promise', 'reschedule_promise', 'explain_delay', 'deliver_message'].includes(a.kind) || a.obligation_id) {
      const o = a.obligation_id ? open(state, a.obligation_id) : null;
      if (!o) bad(`${a.kind}: укажите obligation_id действующего обязательства.`, {open: listFor(state, actorId, a.target)});
      if (!PENDING.has(o.status)) fail('INVALID_STATE', `Обязательство ${o.id} уже завершено (${o.status}).`);
      const peer = a.kind === 'deliver_message' ? o.recipient : o.from === actorId ? o.to : o.from;
      if (o.from !== actorId && !(a.kind === 'reschedule_promise' && o.to === actorId)) bad(`Обязательство ${o.id} дал другой персонаж.`);
      if (a.target !== peer) bad(`Обязательство ${o.id} относится к ${peer}, а не к ${a.target}.`);
      if (a.kind === 'keep_promise' && !a.outcome) bad('keep_promise: укажите outcome (succeeded, partial или attempted) — слово «сделал» исполнением не является.');
      if (a.kind === 'keep_promise' && o.kind === 'deliver') fail('DELIVERY_REQUIRED', `Обязательство ${o.id} — передать сообщение: оно исполняется только передачей получателю (deliver_message, когда ${o.recipient} рядом), а не словами о ней.`);
      if (a.kind === 'reschedule_promise' && a.promise?.due_in_minutes === undefined) bad('reschedule_promise: укажите promise.due_in_minutes — новый срок.');
      if (a.kind === 'explain_delay' && !a.circumstances) bad('explain_delay: укажите circumstances с дословной причиной.');
    }
  }
}

/** Что исполнение обещания меняет в том, кому обещали (NPC). part — доля: частичное, позднее. */
export function keptDelta(state, o, part) {
  const npc = state.characters[o.to];
  if (npc?.kind !== 'npc' || !npc.personality || !isAlive(npc) || !(part > 0)) return null;
  const r = relation(state, o.to, o.from);
  const k = KIND_K[o.kind] * part * kept(state, o, absMs(state)) * (0.75 + 0.5 * Math.max(0, valueScore(npc, 'keep_promise'))) * (1 - 0.6 * Math.max(r.resentment, r.dislike) / 100);
  return {npc: o.to, subject: o.from, delta: {trust: round(8 * k), respect: round(3 * k)}};
}
const LATE = 0.3;
const partOf = (o, at) => o.due_ms === null || at <= o.due_ms + o.window_ms ? 1 : LATE;
const lateStatus = (o, at) => partOf(o, at) === 1 ? 'fulfilled' : 'fulfilled_late';

/** Обязательства хода: новые, изменённые; влияние — только от событий. granted(i) — согласился ли адресат просьбы i. */
export function turnObligations({state, turnId, actorId, acts, granted, hearers}) {
  const at = absMs(state), created = [], updates = [], deltas = [], delivered = [], entrusted = [];
  const up = (o, status, extra = {}) => updates.push({id: o.id, status, at_ms: at, turn_id: turnId, ...extra});
  let n = (state.obligations ?? []).length;
  // Что уже решено этим же ходом: вторая цитата о том же исполнении — то же самое исполнение.
  const settled = new Map();
  acts.forEach((a, i) => {
    const p = a.promise ?? {};
    if (a.kind === 'promise' || (a.kind === 'request' && a.promise && granted(i))) {
      const from = a.kind === 'promise' ? actorId : a.target, to = a.kind === 'promise' ? a.target : actorId;
      const kind = p.kind ?? 'do', what = p.what ?? a.quote.slice(0, 300);
      // Повторённое обещание — то же самое обещание.
      if ([...(state.obligations ?? []), ...created].some(o => PENDING.has(settled.get(o.id) ?? o.status) && sameMatter(o, {from, to, kind, what, recipient: p.recipient ?? null}))) return;
      const o = {id: `o${++n}`, from, to, kind, what, quote: a.quote, turn_id: turnId, made_ms: at,
        due_ms: p.due_in_minutes === undefined ? null : at + p.due_in_minutes * MIN, window_ms: windowOf(p, a.quote),
        condition: p.condition ?? null, recipient: p.recipient ?? null, message: p.message ?? null, ...(kind === 'deliver' ? behalf(state, from === actorId ? to : from, actorId, p.recipient) : {}), place_id: state.scene.place_id ?? null,
        known_to: [...new Set([from, to, ...hearers(a)])].sort(), status: p.condition ? 'conditional' : 'open', result: null};
      created.push(o);
      if (kind === 'deliver') entrusted.push(o);
      return;
    }
    if (!a.obligation_id) return;
    const o = open(state, a.obligation_id), was = settled.get(o.id) ?? o.status;
    if (!PENDING.has(was)) return;
    if (a.kind === 'keep_promise') {
      if (['attempted', 'failed'].includes(a.outcome)) return;
      const done = was === 'partial' ? 0.5 : 0, part = a.outcome === 'partial' ? 0.5 : 1;
      if (part <= done) return;
      settled.set(o.id, a.outcome === 'partial' ? 'partial' : 'fulfilled');
      up(o, a.outcome === 'partial' ? 'partial' : lateStatus(o, at), {result: a.quote, creditor_knows: true});
      const d = keptDelta(state, o, (part - done) * partOf(o, at));
      if (d) deltas.push(d);
    } else if (a.kind === 'break_promise') { settled.set(o.id, 'broken'); up(o, 'broken', {result: a.quote, creditor_knows: true}); }
    else if (a.kind === 'deliver_message') {
      // Передано не то, что просили: разговор был, но поручение исполнено лишь отчасти — и получатель знает именно услышанное.
      const altered = a.promise?.message;
      settled.set(o.id, 'fulfilled');
      up(o, altered ? 'partial' : lateStatus(o, at), {result: altered ? 'передано не то, что просили' : 'передано лично', creditor_knows: false, ...(altered ? {distorted: true} : {})});
      delivered.push(altered ? {...o, message: altered, altered: true} : o);
      if (!altered) updates.push(...upstream(state, o, at, turnId));
    }
    else if (a.kind === 'reschedule_promise') {
      const agreed = o.to === actorId || agreesToWait(state, o);
      up(o, agreed ? (o.condition ? 'conditional' : 'open') : o.status, {note: agreed ? 'rescheduled' : 'reschedule_refused', ...(agreed ? {due_ms: at + p.due_in_minutes * MIN, window_ms: windowOf(p, a.quote), stage: null, reschedules: (o.reschedules ?? 0) + 1} : {})});
    } else if (a.kind === 'explain_delay') {
      const unable = !!a.circumstances.unable, believed = believes(state, o);
      up(o, o.status, {note: believed ? 'explained' : 'explanation_doubted', excuse: {unable, believed, turn_id: turnId}});
      // Доверие, снятое из-за незнания причины, возвращается, когда объективной причине поверили.
      if (unable && believed && o.revised) deltas.push({npc: o.to, subject: o.from, delta: {trust: o.revised}});
    }
  });
  return {created, updates, deltas, delivered, entrusted};
}
/** Поручение внутри поручения: взявшийся передать просит другого. Исходное обещание исполнит только настоящая передача. */
const behalf = (state, creditor, actorId, recipient) => {
  const up = (state.obligations ?? []).find(o => PENDING.has(o.status) && o.kind === 'deliver' && o.from === actorId && o.recipient === recipient && creditor !== o.to);
  return up ? {on_behalf: up.id} : {};
};
/** Передано посредником — исполнено и то обещание, ради которого его просили; тот, кому обещали, об этом ещё не знает. */
export function upstream(state, o, at, turnId = null) {
  const first = o.on_behalf ? open(state, o.on_behalf) : null;
  return first && PENDING.has(first.status) ? [{id: first.id, status: lateStatus(first, at), at_ms: at, ...(turnId ? {turn_id: turnId} : {}), result: 'передано через посредника', creditor_knows: false}, ...upstream(state, first, at, turnId)] : [];
}
/** Согласие ждать дольше: доверие и терпение против обиды и прежних переносов. */
export function agreesToWait(state, o) {
  const npc = state.characters[o.to];
  if (npc?.kind !== 'npc' || !npc.personality) return false;
  if (activeDecisions(state, o.to, o.from).length) return false;
  const r = relation(state, o.to, o.from);
  return r.trust / 100 + npc.personality.temperament.patience - r.resentment / 100 - 0.3 * (o.reschedules ?? 0) >= 0.6;
}
/** Верит ли ждавший объяснению: доверие, доверчивость и прежние невыполненные обещания этого же лица. */
export function believes(state, o) {
  const npc = state.characters[o.to];
  if (npc?.kind !== 'npc' || !npc.personality) return true;
  const before = (state.obligations ?? []).filter(x => x.id !== o.id && x.from === o.from && x.to === o.to && ['overdue', 'broken'].includes(x.status)).length;
  return relation(state, o.to, o.from).trust / 100 + 0.4 * ((npc.personality.cognition?.credulity ?? 0.5) - 0.5) - 0.2 * before >= 0.35;
}

/**
 * Проверка обязательств на текущий момент: возвращение, просрочка, невозможность. Вызывается после смены сцены,
 * сохранения хода и по ходу времени. Каждое изменение статуса — один раз. Возвращает {updates, deltas} или null.
 */
export function obligationStep(state) {
  const now = absMs(state), C = state.characters, updates = [], deltas = [];
  const at = new Map((state.scene?.present ?? []).map(p => [p.id, p])), here = new Set(at.keys());
  /** Физически рядом — одно, а замечен ли человек — другое: скрытого, вошедшего при спящем или беспамятном не видели. */
  const noticed = (who, by) => here.has(who) && here.has(by) && !at.get(who).concealed && !at.get(by).resting && C[by]?.status === 'alive' && !(C[by]?.kind === 'npc' && asleepNow(state, by, now));
  const together = (a, b) => here.has(a) && here.has(b);
  const up = (o, status, extra = {}) => updates.push({id: o.id, status, at_ms: now, ...extra});
  for (const o of state.obligations ?? []) {
    // Игрок узнаёт, чем кончилось поручение, когда снова видит исполнителя или получателя.
    if (o.status.startsWith('fulfilled') && o.creditor_knows === false && C[o.to]?.kind === 'player' && here.has(o.to) && (here.has(o.from) || here.has(o.recipient))) { up(o, o.status, {creditor_knows: true}); continue; }
    // Вернулся незаметно — исполнено, но ждавший этого не знает; увидев, судит по тому моменту, когда увидел сам.
    if (o.kind === 'return' && o.status.startsWith('fulfilled') && o.creditor_knows === false && noticed(o.from, o.to)) {
      const part = partOf(o, now), d = keptDelta(state, o, part);
      up(o, o.status, {creditor_knows: true, creditor_view: part === 1 ? 'in_time' : 'late', seen_ms: now, note: 'noticed'});
      if (d) { if (o.revised && o.excuse?.believed) d.delta.trust = round(d.delta.trust + o.revised); deltas.push(d); }
      continue;
    }
    if (!PENDING.has(o.status)) continue;
    if (C[o.from]?.status === 'dead' || C[o.to]?.status === 'dead') { up(o, 'impossible', {result: 'персонажа больше нет', creditor_knows: false}); continue; }
    if (o.kind === 'return' && o.status !== 'conditional') {
      const met = together(o.from, o.to);
      if (o.apart_ms !== undefined && (met || (here.has(o.from) && !here.has(o.to) && o.place_id && state.scene.place_id === o.place_id))) {
        const seen = met && noticed(o.from, o.to);
        up(o, lateStatus(o, now), {result: seen ? 'вернулся(лась)' : met ? 'вернулся(лась), но остался(лась) незамеченным(ой)' : 'вернулся(лась), но адресата не было на месте', creditor_knows: seen});
        const d = seen ? keptDelta(state, o, partOf(o, now)) : null;
        if (d) deltas.push(d);
        continue;
      }
      // Ушёл тот, кто обещал вернуться: если разошёлся адресат, а обещавший остался на месте, возвращаться ему неоткуда.
      const stayed = met || (here.has(o.from) && o.place_id && state.scene.place_id === o.place_id);
      if (o.apart_ms === undefined && !stayed) { up(o, o.status, {apart_ms: now}); }
      else if (o.apart_ms === undefined && o.due_ms !== null && now > o.due_ms + o.window_ms) { up(o, 'cancelled', {result: 'не уходил(а): возвращаться не понадобилось'}); continue; }
    }
    if (['open', 'partial'].includes(o.status) && o.due_ms !== null && now > o.due_ms + o.window_ms) up(o, 'overdue', {at_ms: o.due_ms + o.window_ms, was: o.status});
  }
  return updates.length ? {updates, deltas} : null;
}

/** Применение (редьюсер). История статусов не стирается. */
export function applyObligations(state, {created = [], updates = []}) {
  if (created.length) { state.obligations ??= []; for (const o of created) state.obligations.push({...o, history: [{status: o.status, at_ms: o.made_ms, turn_id: o.turn_id}]}); }
  for (const {id, status, at_ms, turn_id, note, ...patch} of updates) {
    const o = open(state, id);
    if (o.status !== status || note) o.history.push({status, at_ms, ...(turn_id ? {turn_id} : {}), ...(note ? {note} : {})});
    Object.assign(o, patch, {status});
  }
}

const STATUS = {open: 'ждёт исполнения', conditional: 'ждёт условия', partial: 'исполнено частично', overdue: 'срок прошёл', fulfilled: 'исполнено', fulfilled_late: 'исполнено с опозданием',
  broken: 'нарушено', impossible: 'стало невозможным', cancelled: 'отпало'};
/**
 * Обязательства для рассказчика: только те, где игрок — сторона, и только то, что игроку известно. Чем кончилось
 * поручение NPC вне глаз игрока, рассказчик не видит (outcome_unknown), пока игрок об этом не узнает.
 */
export function obligationsView(state, when) {
  const C = state.characters, isPlayer = id => C[id]?.kind === 'player';
  return (state.obligations ?? []).filter(o => isPlayer(o.from) || isPlayer(o.to)).filter((o, i, all) => PENDING.has(o.status) || o.creditor_knows === false || i >= all.length - 5).map(o => {
    const unseen = isPlayer(o.to) && o.creditor_knows === false;
    const status = unseen ? 'open' : o.status;
    return {id: o.id, from: o.from, to: o.to, kind: o.kind, what: o.what, ...(o.recipient ? {recipient: o.recipient} : {}), due: o.due_ms === null ? null : when(o.due_ms),
      ...(o.condition ? {condition: o.condition} : {}), status, status_text: unseen ? 'исход игроку неизвестен' : STATUS[status], said_in_turn: o.turn_id};
  });
}
