// v3.6, группа C: чувства и решения о близости. Чистые функции; случайность — от зерна вселенной.
//
// Доверие, уважение, симпатия, физическое влечение (attraction), романтический интерес (romance), привязанность
// (attachment) и любовь (love) — отдельные числа. Ни одно не вычисляется из другого: каждое меняется только событием, и на
// одно и то же событие каждый человек отзывается по-своему в каждом измерении (respond). Поэтому любовь без влечения,
// влечение без доверия и любовь вместе с обидой — обычные состояния.
//
// Время ничего не создаёт и не отнимает: сроков у чувств нет. Каждое событие считается один раз, а повтор одного и того же
// приносит всё меньше: ряд 1/(1+n)² сходится, поэтому слова, подарки и флирт не накручиваются (не больше ~1,65 первого раза).
// Помощь и доверие романтикой не становятся: они лишь один раз могут быть поводом, на который человек отзовётся или нет.
//
// Близость — отдельные решения о конкретном шаге (STEPS). Возраст обоих должен быть установлен; неизвестный закрывает ветку.
import {HEART_DIMS} from '../model/acts.js';
import {adulthood} from '../model/character.js';
import {activeDecisions, isAlive, relation} from '../social/state.js';
import {clamp, round, seededRandom} from '../util.js';
import {absMs} from './rules.js';
import {compatibility, honestyOf} from './life.js';
import {FATE, knowsFate} from './peril.js';

const DAY_MS = 86_400_000;
const BLOCKING = new Set(['no_contact', 'relationship_ended', 'conversation_ended']);
const social = c => c?.personality?.social ?? null;
const KIN = /(^|[^а-яё])(брат|сестр|мать|мама|отец|отч|мачех|сын|доч|дед|бабушк|внук|внучк|дяд|т[её]т[яи]|плем|кузен|кузин|родн|родител)/i;
const SPOUSE = /(^|[^а-яё])(жена|муж|супруг|жених|невест|парень|девушка|возлюбленн|партн[её]рша?$)/i;
const FORMER = /бывш/i;

/** Чувства npc к человеку: прежние измерения и отдельные чувства v3.6 (не заданы — 0). */
export const feelings = (state, a, b) => ({...Object.fromEntries(HEART_DIMS.map(d => [d, 0])), ...relation(state, a, b)});
export const kin = (a, b) => [[a, b], [b, a]].some(([x, y]) => (x?.personality?.attachments ?? []).some(t => t.to === y?.id && KIN.test(t.kind) && !FORMER.test(t.kind)));
export const adults = (a, b) => adulthood(a) === 'adult' && adulthood(b) === 'adult';
/** Возможны ли романтический интерес и физическое влечение x к y вообще: заявленные предпочтения, взрослость, не родня. */
/** Пол и предпочтения пишут словами, и «ж», «женский», female — одно и то же: иначе разнобой в карточках молча отменяет чувства. */
const GENDER = {'ж': 'ж', 'жен': 'ж', 'женский': 'ж', 'женщина': 'ж', 'женщины': 'ж', f: 'ж', female: 'ж', woman: 'ж', 'м': 'м', 'муж': 'м', 'мужской': 'м', 'мужчина': 'м', 'мужчины': 'м', m: 'м', male: 'м', man: 'м'};
const genderOf = g => { const k = g.trim().toLowerCase().replace(/\.$/, ''); return GENDER[k] ?? k; };
export const likesGender = (list, g) => (list ?? []).some(x => genderOf(x) === genderOf(g));
export const romantic = (x, y) => adults(x, y) && !kin(x, y) && !!y.gender && !!social(x) && social(x).romance_openness > 0 && likesGender(social(x).interested_in, y.gender);
export const physical = (x, y) => adults(x, y) && !kin(x, y) && !!y.gender && likesGender(social(x)?.attracted_to, y.gender) && (social(x).desire ?? 0) > 0;

/** Действующая пара: возникшая в игре или заданная карточкой (жена, муж…). */
/** Смерть размыкает пару для того, кто о ней знает; кто не знает — ждёт и остаётся верен. */
const widowed = (state, id, z) => state.characters[z]?.status === 'dead' && (!state.characters[id]?.personality || knowsFate(state, id, z, FATE.dead));
export function partnerOf(state, id) {
  const b = (state.bonds ?? []).find(x => x.kind === 'couple' && x.status === 'active' && [x.a, x.b].includes(id) && !widowed(state, id, x.a === id ? x.b : x.a));
  if (b) return {id: b.a === id ? b.b : b.a, agreement: b.agreement ?? 'unspoken', bond: b};
  const ended = z => (state.bonds ?? []).some(x => x.kind === 'couple' && x.status === 'ended' && [x.a, x.b].includes(id) && [x.a, x.b].includes(z));
  const declared = (x, y) => (state.characters[x]?.personality?.attachments ?? []).find(t => t.to === y && SPOUSE.test(t.kind) && !FORMER.test(t.kind));
  const z = Object.keys(state.characters).sort().find(y => y !== id && isAlive(state.characters[y]) && (declared(id, y) || declared(y, id)) && !ended(y));
  return z ? {id: z, agreement: agreementOf(state.characters[id], state.characters[z]), bond: null} : null;
}
/** Договорённость пары — только из заявленного обоими; недосказанное остаётся недосказанным. */
export function agreementOf(a, b) {
  const x = social(a)?.partnership, y = social(b)?.partnership;
  return x && x === y ? x : 'unspoken';
}
/** Насколько npc удерживает верность нынешнему партнёру: договорённость, честность, чувства к партнёру. 0 — не удерживает. */
export function fidelity(state, npc, other) {
  const p = partnerOf(state, npc.id);
  if (!p || p.id === other || p.agreement === 'open') return 0;
  const f = feelings(state, npc.id, p.id);
  return round(clamp((p.agreement === 'exclusive' ? 1 : 0.7) * (0.3 + 0.4 * honestyOf(npc) + 0.3 * f.love / 100 + 0.2 * f.attachment / 100 - 0.3 * f.resentment / 100), 0, 0.95), 3);
}

// ---------- Отклик на события ----------
/** Предельный вклад первого события каждого вида в каждое чувство. Исполненные вдвоём шаги умножаются на то, как они прошли. */
export const PULL = Object.freeze({
  met: {romance: 8, attraction: 10}, talk: {romance: 8, attachment: 10, attraction: 3}, bonding: {romance: 8, attachment: 10, attraction: 3}, cared: {attachment: 10, romance: 6},
  /** Проведённое вместе время — те же чувства, что удачный разговор, но пережитое вдвоём: см. SHARED. */ outing: {romance: 8, attachment: 10, attraction: 3},
  compliment: {romance: 3, attraction: 1}, gift: {romance: 3, attachment: 2}, flirt: {romance: 8, attraction: 6}, confessed: {romance: 8, love: 8},
  date: {romance: 14, attachment: 10, attraction: 8, love: 8}, embrace: {attachment: 8, romance: 5, love: 4, attraction: 3},
  kiss: {romance: 10, attraction: 10, attachment: 5, love: 5}, intimacy: {attraction: 8, attachment: 8, romance: 6, love: 6}, couple: {attachment: 12, romance: 8, love: 12}
});
/** Порог качества разговора с игроком (quality ниже): прошёл по-настоящему хорошо. Между NPC разговор считает talk.js. */
export const GOOD_TALK = 0.5;
/** Слова, подарки и чужая инициатива — одностороннее: повтор сходится. Пережитое вдвоём по согласию — медленнее. */
const SHARED = new Set(['outing']);
/**
 * Шаги, на которые каждый раз согласны оба. Их вклад убывает не от счёта, а от силы самого чувства: оно приближается к пределу,
 * заданному откликом этого человека (100 × respond), и не выше. Прежде и здесь было 1/(1+n): после семидесяти свиданий за год чувство
 * застревало на 36 при нужных 45 — порог пары оставался недостижим почти для всех.
 */
const AGREED = new Set(['date', 'embrace', 'kiss', 'intimacy']);
/** Независимые события: только они дают новый контекст после отказа (не слова, не подарки, не время). */
const MILESTONES = ['bonding', 'cared', 'date', 'embrace', 'kiss', 'intimacy', 'couple'];
export const heartKey = (a, b) => `${a}>${b}`;
export const seenCount = (state, a, b, kind) => state.hearts?.[heartKey(a, b)]?.[kind] ?? 0;
export const milestones = (state, a, b) => MILESTONES.reduce((n, k) => n + seenCount(state, a, b, k), 0);

/**
 * Насколько x вообще отзывается на y в этом измерении: 0..1. Свойство пары «этот человек к этому человеку», своё для каждого
 * чувства и независимое между ними; у трети пар по каждому чувству отклика нет. Игрок — такой же человек, как остальные.
 */
export function respond({state, seed, x, y, dim}) {
  const a = state.characters[x], b = state.characters[y];
  if ((dim === 'romance' || dim === 'love') && !romantic(a, b)) return 0;
  if (dim === 'attraction' && !physical(a, b)) return 0;
  const taste = b.personality && a.personality ? compatibility(a, b) : 0;
  const lean = clamp((seededRandom(`${seed}:heart:${x}>${y}:${dim}`)() + 0.15 * taste - 0.33) / 0.67, 0, 1);
  // Открытость и желание решают, скоро ли человек шагнёт навстречу и согласится (ownWish, decide), — но не то, способен ли он чувствовать.
  // Прежде они входили и сюда (0,4 + 0,6 × открытость): одно свойство считалось четырежды, и сдержанный не мог полюбить никого и никогда.
  const own = dim === 'attachment' ? 0.5 + 0.5 * (a.personality?.temperament.warmth ?? 0) : 1;
  return round(lean * own, 4);
}
/** Изменение чувств x к y от события. quality −1..1: неудачное событие охлаждает, а не «меньше радует». */
export function pull({state, seed, x, y, kind, quality = 1}) {
  const n = seenCount(state, x, y, kind), novelty = SHARED.has(kind) ? 1 / (1 + n) : 1 / (1 + n) ** 2;
  const f = feelings(state, x, y), out = {};
  for (const [dim, base] of Object.entries(PULL[kind])) {
    const R = respond({state, seed, x, y, dim}), room = !AGREED.has(kind) ? novelty : R > 0 ? clamp(1 - f[dim] / (100 * R), 0, 1) : 0;
    const v = quality >= 0 ? base * quality * room * R : f[dim] > 0 ? base * quality * (dim === 'love' || dim === 'attachment' ? 0.3 : 0.6) : 0;
    if (round(v)) out[dim] = round(v);
  }
  return out;
}
/** Охлаждение от того, что произошло: сила 1..5. Любовь и привязанность держатся дольше интереса — поэтому чувства расходятся. */
export function cooling({state, x, y, force}) {
  const f = feelings(state, x, y), out = {};
  for (const [dim, k] of [['romance', 2], ['attraction', 1.5], ['attachment', 0.8], ['love', 0.5]]) if (f[dim] > 0) out[dim] = -round(Math.min(f[dim], k * force));
  return out;
}

// ---------- Флирт и слова о чувствах ----------
/**
 * Как npc принимает флирт или признание: interested | neutral | embarrassed | wary | repelled. Видимое поведение — flirtLabel:
 * скрытный заинтересованность, смущение и настороженность не показывает.
 */
export function flirtOutcome({state, seed, npc, from, key, tries = 0, pressure = false}) {
  const other = state.characters[from], r = feelings(state, npc.id, from), T = npc.personality.temperament;
  if (adulthood(npc) === 'minor' || adulthood(other) === 'minor' || kin(npc, other)) return 'repelled';
  if (pressure || r.fear >= 30) return 'wary';
  if (finalRefusal(state, npc.id, from) || Math.max(r.resentment, r.dislike) >= 45 || activeDecisions(state, npc.id, from).some(d => BLOCKING.has(d.kind))) return 'repelled';
  const spark = 0.5 * r.romance / 100 + 0.3 * r.attraction / 100 + 0.2 * r.love / 100;
  const said = lastRefusal(state, npc.id, from);
  if (said && !newContext(state, npc.id, from, said)) return tries >= 1 ? 'repelled' : 'wary';
  if (tries >= 2 && r.romance < 30) return 'wary'; // настойчивость без взаимности интереса не создаёт
  if (!romantic(npc, other)) return T.assertiveness < 0.5 ? 'embarrassed' : 'neutral'; // в том числе при неизвестном возрасте
  const liking = spark + 0.6 * respond({state, seed, x: npc.id, y: from, dim: 'romance'}) + 0.2 * (r.sympathy - 50) / 50 - 0.8 * fidelity(state, npc, from)
    + (seededRandom(`${seed}:flirt:${key}:${npc.id}`)() - 0.5) * (0.1 + 0.3 * T.volatility);
  if (liking >= 0.3) return 'interested';
  if (liking < -0.35 || r.trust < 25) return 'wary';
  return liking < 0.1 && T.assertiveness < 0.5 ? 'embarrassed' : 'neutral';
}
const FLIRT_LABEL = {interested: 'отвечает с заметным интересом', neutral: 'отвечает ровно, без намёка в ответ', embarrassed: 'смущается', wary: 'настораживается и отвечает сдержаннее', repelled: 'даёт понять, что такое внимание неприятно'};
export function flirtLabel(npc, outcome) {
  const hides = (npc.personality.cognition?.discretion ?? 0.5) >= 0.65 && outcome !== 'repelled';
  return {outcome: hides ? 'neutral' : outcome, label: FLIRT_LABEL[hides ? 'neutral' : outcome]};
}

// ---------- Журнал шагов ----------
const between = (state, a, b) => (state.closeness ?? []).filter(c => [c.from, c.to].includes(a) && [c.from, c.to].includes(b));
export const happened = (state, a, b, step) => between(state, a, b).some(c => c.step === step && c.status === 'happened');
const REFUSED = new Set(['declined', 'unsure', 'withdrawn', 'lapsed']);
/** Отказавший — тот, к кому обращались; отозвать согласие может любой. */
const refusedBy = c => c.status === 'withdrawn' ? c.by : c.to;
/** Последний отказ, сомнение или отзыв согласия со стороны npc в адрес other; step — только об этом шаге и более близких. */
export const lastRefusal = (state, npcId, other) => between(state, npcId, other).filter(c => REFUSED.has(c.status) && refusedBy(c) === npcId).at(-1) ?? null;
export const finalRefusal = (state, npcId, other) => between(state, npcId, other).some(c => c.final && refusedBy(c) === npcId);
/** Новый независимый контекст после отказа: отказавший сам сделал шаг навстречу или между ними случилось новое событие. Время — не повод. */
export function newContext(state, npcId, other, refusal) {
  const later = between(state, npcId, other).slice(between(state, npcId, other).indexOf(refusal) + 1);
  return later.some(c => c.from === npcId && c.status !== 'withdrawn') || milestones(state, npcId, other) > (refusal.mark ?? 0);
}
const ORDER = {date: 0, embrace: 1, kiss: 2, relationship: 2, intimacy: 3};

/** Почему ветка закрыта ещё до решения: возраст, недееспособность. null — открыта. */
export function closed(a, b) {
  const A = [a, b].map(adulthood);
  if (A.includes('minor')) return 'minor';
  if (A.includes('unknown')) return 'age';
  if (![a, b].every(isAlive)) return 'unable';
  return null;
}

/**
 * Решение npc о конкретном шаге с from. Только собственные чувства, предпочтения, границы и обстоятельства npc: прошлое
 * согласие, пара, подарок, долг и спасение в расчёт не входят. Давление ведёт к отказу всегда. Настроение дня одно на день:
 * повторный вопрос в тот же день ответа не меняет.
 */
export function decide({state, seed, npc, from, step, pressure = false, alone = true}) {
  const other = state.characters[from], S = social(npc), T = npc.personality.temperament, r = feelings(state, npc.id, from);
  const no = (why, final = false) => ({answer: 'declined', why, ...(final ? {final: true} : {})});
  if (closed(npc, other)) return no(closed(npc, other));
  if (kin(npc, other)) return no('kin', true);
  if (finalRefusal(state, npc.id, from)) return no('final', true);
  if (pressure || r.fear >= 30) return no('pressure');
  if (activeDecisions(state, npc.id, from).some(d => BLOCKING.has(d.kind))) return no('decided');
  if (!S || S.closeness_limits?.includes(step)) return no('limit', true);
  if (step === 'intimacy' ? !physical(npc, other) : !romantic(npc, other)) return no('no_interest', true);
  const refusal = lastRefusal(state, npc.id, from);
  if (refusal && ORDER[step] >= ORDER[refusal.step] && !newContext(state, npc.id, from, refusal)) return no('repeated', refusal.status === 'declined' && r.romance < 15);
  if (!alone && step === 'intimacy') return no('not_here');
  const u = v => v / 100, bond = Math.max(u(r.attachment), u(r.love), u(r.trust) / 2);
  const [wish, need] = {
    date: [0.9 * u(r.romance) + 0.3 * u(r.attraction) + 0.25 * (r.sympathy - 50) / 50 + 0.2 * S.romance_openness, 0.4],
    embrace: [0.6 * Math.max(u(r.romance), u(r.attachment), u(r.love)) + 0.3 * (r.trust - 40) / 60 + 0.2 * T.warmth, 0.45],
    kiss: [0.9 * u(r.romance) + 0.3 * u(r.attraction) + 0.2 * u(r.love), 0.5],
    intimacy: [0.7 * u(r.attraction) + 0.3 * (S.desire ?? 0) + 0.3 * u(r.romance) - 0.6 * (S.needs_bond ?? 0.5) * (1 - bond), 0.6],
    relationship: [0.6 * u(r.romance) + 0.4 * u(r.love) + 0.2 * u(r.attachment) + 0.2 * S.romance_openness, 0.55]
  }[step];
  const day = Math.floor(absMs(state) / DAY_MS);
  const mood = (seededRandom(`${seed}:mood:${npc.id}:${from}:${day}`)() - 0.5) * (0.1 + 0.2 * T.volatility);
  const strain = Math.max(0, Math.max(r.resentment, r.dislike, r.irritation) - 15) / 100;
  const total = round(wish + mood - 0.8 * strain - 0.8 * fidelity(state, npc, from) - (step === 'date' ? 0 : 0.6 * Math.max(0, 40 - r.trust) / 40)
    - (!alone && step !== 'date' ? 0.25 * npc.personality.reputation_sensitivity : 0), 3);
  if (total >= need) return {answer: 'accepted', why: 'own_wish', wish: total, need};
  if (total >= need - 0.12) return {answer: 'unsure', why: 'unsure', wish: total, need};
  return {...no('not_wanted', refusal?.status === 'declined' && r.romance < 15), wish: total, need};
}

/** Как прошёл шаг для x: −1..1. Свой характер, вкусы и настроение каждого; хорошее не гарантировано. */
export function quality({state, seed, x, y, key}) {
  const a = state.characters[x], b = state.characters[y], T = a.personality.temperament, r = feelings(state, x, y);
  const taste = b.personality ? compatibility(a, b) : 0;
  return round(clamp(0.3 + 0.4 * taste + 0.3 * (T.warmth - 0.5) + (r.sympathy - r.resentment - r.irritation - 40) / 200
    + (seededRandom(`${seed}:quality:${key}:${x}`)() - 0.5) * (0.8 + 0.6 * T.volatility), -1, 1), 3);
}

// ---------- Собственная инициатива ----------
/** Два раза заигрывал(а) без взаимности — и хватит: x судит по ответам, которые видел, а не по чувствам y. */
function coldFlirts(state, x, y) {
  if (between(state, x, y).some(c => ['accepted', 'happened'].includes(c.status)) || seenCount(state, x, y, 'flirt')) return false;
  return state.social_log.filter(e => e.kind === 'npc_flirt' && e.from === x && e.to === y && e.response !== 'interested').length >= 2;
}
/**
 * Чего x сам хотел бы от y сейчас: {step | 'flirt', drive 0..1} или null. Основания — только чувства x и то, что между ними
 * уже произошло у x на глазах (шаги и ответы y). Чувства y не читаются; для игрока правила и числа те же. Доверие и близость
 * в пространстве поводом не являются.
 */
export function ownWish({state, x, y, alone = true, afar = false}) {
  const a = state.characters[x], b = state.characters[y], S = social(a);
  // afar — y не рядом: о том, что с ним случилось, x может и не знать.
  const shut = closed(a, b), unaware = afar && shut === 'unable' && isAlive(a) && !knowsFate(state, x, y);
  if (!S || shut && !unaware || kin(a, b) || finalRefusal(state, y, x) || finalRefusal(state, x, y)) return null;
  if ([[x, y], [y, x]].some(([p, q]) => activeDecisions(state, p, q).some(d => BLOCKING.has(d.kind)))) return null;
  const log = between(state, x, y);
  if (log.some(c => c.status === 'proposed' || (c.status === 'accepted' && c.step === 'date'))) return null; // ждёт ответа или назначенного
  const r = feelings(state, x, y), T = a.personality.temperament, u = v => v / 100;
  if (Math.max(r.resentment, r.irritation, r.fear) >= 45) return null;
  const refusal = lastRefusal(state, y, x);
  // «Новый контекст» для x — то, что видно x: y сам сделал шаг или у x с y случилось новое событие.
  const barred = refusal && !(log.slice(log.indexOf(refusal) + 1).some(c => c.from === y) || milestones(state, x, y) > (refusal.mark_from ?? 0));
  if (barred && ORDER[refusal.step] === 0) return null;
  const did = s => log.some(c => c.step === s && c.status === 'happened'), mine = partnerOf(state, x), couple = mine?.id === y;
  const wants = [];
  if (romantic(a, b)) {
    if (r.romance >= 15 && !couple && !coldFlirts(state, x, y)) wants.push(['flirt', u(r.romance) * S.romance_openness]);
    if (r.romance >= 25) wants.push(['date', u(r.romance) * (0.3 + 0.4 * S.romance_openness + 0.3 * T.assertiveness)]);
    if ((did('date') || couple) && Math.max(r.attachment, r.romance) >= 30) wants.push(['embrace', 0.8 * u(Math.max(r.attachment, r.romance)) * T.warmth]);
    if ((did('date') || couple) && r.romance >= 35) wants.push(['kiss', u(r.romance) * (0.3 + 0.7 * T.assertiveness)]);
    if (!couple && !mine && ((did('date') && Math.max(r.romance, r.love) >= 45) || Math.max(r.romance, r.love) >= 65)) wants.push(['relationship', u(Math.max(r.romance, r.love)) * (0.4 + 0.6 * T.assertiveness)]);
  }
  if (physical(a, b) && did('kiss') && r.attraction >= 40 && alone && 100 * (S.needs_bond ?? 0.5) * 0.6 <= Math.max(r.attachment, r.love, r.trust / 2)) wants.push(['intimacy', u(r.attraction) * S.desire]);
  const keep = 1 - fidelity(state, a, y);
  const list = wants.filter(([s]) => !S.closeness_limits?.includes(s) && !(barred && (s === 'flirt' || ORDER[s] >= ORDER[refusal.step])) && (alone || !['kiss', 'embrace'].includes(s) || a.personality.reputation_sensitivity < 0.5))
    .map(([step, d]) => ({step, drive: round(clamp(d * keep, 0, 0.9), 4)})).filter(w => w.drive > 0.02);
  return list.length ? list : null;
}
