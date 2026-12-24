// Самостоятельная социальная жизнь NPC (профиль «Живой мир Lite»): ОДИН социальный период.
// Встречи, сближение, ссоры, флирт, признания, пары и расставания, слухи, ревность, переосмысление
// отношений и собственного опыта, собственные обращения NPC к игроку.
//
// Время. Сутки игрового календаря делятся на три периода по 8 часов: 00–08, 08–16, 16–24 (номер периода —
// от полуночи дня начала календаря). Период обрабатывается один раз, когда игровые часы пересекают его конец;
// случайность привязана к номеру периода. Планировщик, курсор и порядок событий — в ./time.js.
// Суточное переосмысление — в последнем периоде суток (16–24), с учётом встреч за все сутки.
//
// Принципы (статьи 3, 4, 6–9, 11, 16, 28, 29 конституции):
//  - нет телепатии: решения NPC опираются на его собственные чувства, личность, историю и сведения
//    (память Cognition Engine). Скрытые чувства и знания других не читаются;
//  - объективное событие (npc_flirt — служебный журнал), сведение о нём (воспоминание с источником)
//    и толкование (убеждение) разделены. Подозрение не становится фактом;
//  - одинаковые правила NPC–NPC и NPC–игрок. Решения, чувства, слова и поступки игрока не моделируются;
//  - положительные чувства меняются только от взаимодействия, полученных сведений или переосмысления
//    КОНКРЕТНОГО пережитого эпизода (каждый эпизод — не более одного раза). Время, отсутствие и статус
//    главного героя сами по себе ничего не дают. Нет гарантированных исходов;
//  - что NPC скажет в ответ на обвинение, решает его характер (ценности, скрытность, опасения, доверие) и
//    его собственная память о своих поступках и чувствах, а не «истина движка».
import {decisionReopen} from '../social/appraise.js';
import {activeDecisions, addDelta, attachment, isAlive, isNpc, pairHistory, relation} from '../social/state.js';
import {ACTS} from '../model/acts.js';
import {Mind} from '../cognition/mind.js';
import {clamp, hashOf, round, seededRandom} from '../util.js';
import {isV34, isV35, isV36} from './rules.js';
import {adults, partnerOf as pairOf, romantic} from './hearts.js';
import {whereabouts} from './whereabouts.js';
import {BAD_AT, GOOD_AT, SOUR_AT, TALK, WARM_AT, shuns, talkCount, talkMood, talkWeight, tallyTalk} from './talk.js';
import {WARN, hear, shareCandidates, shareChance, toldKey, toldSet, warnCandidate} from './share.js';
import {propKey} from '../cognition/props.js';
import {knowsFate} from './peril.js';
import {trace} from './trace.js';
import {aftermath, apart, grievance, hostility, regrets, speaksUp} from './friction.js';

export const PERIOD_HOURS = 8;
export const PERIOD_MS = PERIOD_HOURS * 3_600_000;
export const DAY_PERIODS = 3;
/** v3.4: встречи внутри периода — тактами по 2 часа: сведение может пройти по цепочке за вечер, а не за сутки. */
export const BEATS = 4;
/** v3.4: повторное обращение к игроку без нового основания — не раньше, чем через это время после прежнего. */
export const CONTACT_COOLDOWN_MS = 48 * 3_600_000;
const COUPLE = {attraction: 60, sympathy: 55};
const JEALOUS_AT = 0.5, EASED_AT = 0.35; // порог толкования «измена вероятна» и порог снятия ревности (гистерезис)
const BLOCKING = ['no_contact', 'no_cooperation', 'relationship_ended'], SILENT = new Set(['no_contact', 'relationship_ended']);
const PREDICATES = new Set(['romance', 'flirted']); // интерес (чувство) и поступок (флирт) — раздельные утверждения
const FLIRT_WEIGHT = 0.6; // сведение о флирте — лишь частичное основание думать о романе
const TRUST_ACTS = new Set(['help', 'defend', 'keep_promise', 'rescue', 'care']);
const ROMANTIC_ACTS = new Set(['flirt', 'compliment']);

const social = c => c?.personality?.social ?? null;
const shared = (a, b) => a.filter(x => b.includes(x));
const logistic = L => 1 / (1 + Math.exp(-L));
/** Суточная вероятность → вероятность за один из трёх периодов суток (без зависимости от длины шага). */
const perPeriod = pDay => 1 - Math.pow(1 - clamp(pDay, 0, 0.95), 1 / DAY_PERIODS);
export const pairKey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);

export function knows(state, a, b) {
  return attachment(a, b.id) >= 0.1 || attachment(b, a.id) >= 0.1 || !!state.relations[a.id]?.[b.id] || !!state.relations[b.id]?.[a.id]
    || !!a.initial_relations?.[b.id] || !!b.initial_relations?.[a.id];
}
/** Объективная «химия» встречи: совпадение ценностей и вкусов. Это свойство взаимодействия, а не чтение чужих чувств. */
export function compatibility(a, b) {
  const pa = a.personality, pb = b.personality;
  const values = shared(pa.values.map(v => v.id), pb.values.map(v => v.id)).length;
  const likes = shared(pa.preferences.likes, pb.preferences.likes).length;
  const clash = shared(pa.preferences.likes, pb.preferences.dislikes).length + shared(pb.preferences.likes, pa.preferences.dislikes).length;
  return clamp((values * 0.5 + likes * 0.4 - clash * 0.5) / 2, -1, 1);
}
// Пол — наблюдаемое свойство; интерес — собственная ориентация смотрящего.
const interested = (a, b) => !!b?.gender && !!social(a) && social(a).interested_in.includes(b.gender);
const claim = (predicate, subject, value, negated = false) => ({subject, predicate, value, ...(negated ? {negated: true} : {})});

function valueVerdict(npc, acts) {
  let vs = 0;
  for (const v of npc.personality.values) for (const a of acts) {
    if (v.violated_by.includes(a)) vs -= v.weight;
    if (v.upheld_by.includes(a)) vs += v.weight;
  }
  return vs;
}

/**
 * Честность как явно заданная ценность: вес ценности с id «honesty» или осуждающей разоблачённую ложь (lie_exposed).
 * Если такой ценности у персонажа нет, значение нейтральное (0.5): старым NPC новые убеждения не приписываются.
 */
export function honestyOf(npc) {
  const vs = npc.personality.values.filter(v => v.id === 'honesty' || v.violated_by.includes('lie_exposed'));
  return vs.length ? Math.max(...vs.map(v => v.weight)) : 0.5;
}

/**
 * Ответ NPC на обвинение в романе с rival. Основание — только его собственная память: флиртовал ли он сам
 * (свой поступок) и чувствует ли влечение (своё чувство). Варианты: сказать правду, признать лишь поступок,
 * всё отрицать, отказаться отвечать. Несуществующий поступок никогда не признаётся.
 */
export function answerAccusation({y, x, rival, did, feels, cur, couple, rng}) {
  const h = honestyOf(y), cog = y.personality.cognition ?? {}, T = y.personality.temperament;
  const d = cog.discretion ?? 0.5, trust = cur(y.id, x.id).trust / 100;
  const guilty = did || feels;
  // Опасение последствий: чем дорожит отвечающий и насколько вспыльчив спрашивающий (наблюдаемая черта).
  const stake = clamp(cur(y.id, x.id).attraction / 200 + attachment(y, x.id) + (couple ? 0.3 : 0) + 0.3 * x.personality.temperament.volatility, 0, 1.5);
  const truth = [claim('flirted', y.id, rival, !did), claim('romance', y.id, rival, !feels)];
  const options = [{answer: guilty ? 'admitted' : 'denied', honest: true, statements: truth,
    score: 0.6 * h + 0.3 * trust + 0.2 * T.assertiveness - (guilty ? 0.6 * stake : 0)}];
  if (did && feels) options.push({answer: 'minimized', honest: false, statements: [claim('flirted', y.id, rival), claim('romance', y.id, rival, true)],
    score: 0.35 + 0.3 * d - 0.6 * h + 0.3 * stake});
  if (guilty) options.push({answer: 'denied', honest: false, statements: [claim('flirted', y.id, rival, true), claim('romance', y.id, rival, true)],
    score: 0.6 * (1 - h) + 0.5 * stake - 0.3 * trust - 0.2 * h});
  // Скрытность — нежелание обсуждать личное, а не ложь: можно промолчать и честному.
  options.push({answer: 'refused', honest: true, statements: [], score: 0.6 * d - 0.2 * T.assertiveness + (guilty ? 0.1 : 0)});
  const noise = 0.2 + 0.4 * T.impulsivity;
  let best = null;
  for (const o of options) { const s = o.score + (rng() - 0.5) * noise; if (!best || s > best.s) best = {...o, s}; }
  return {answer: best.answer, honest: best.honest, statements: best.statements,
    reasons: {honesty: h, discretion: d, stake: round(stake, 3), trust: round(trust, 3), guilty}};
}

/** Эпизоды собственного опыта x с y: что y делал x в ходах (история) и что они пережили вместе (журнал жизни). */
export function episodesOf(state, x, y, log) {
  const out = [];
  pairHistory(state, x.id, y).interactions.forEach((it, i) => {
    const acts = it.acts ?? [];
    let v = 0;
    for (const k of acts) {
      const e = ACTS[k]?.effects ?? {};
      v += (e.sympathy ?? 0) + (e.trust ?? 0) + (e.respect ?? 0) + (e.cooperation ?? 0) + (e.attraction ?? 0)
        - (e.irritation ?? 0) - (e.resentment ?? 0) - (e.dislike ?? 0) - (e.fear ?? 0);
    }
    v = v / 3 + 3 * valueVerdict(x, acts);
    out.push({id: `turn:${it.turn_seq}:${i}`, valence: round(v, 3), romantic: acts.some(k => ROMANTIC_ACTS.has(k)), trust: acts.some(k => TRUST_ACTS.has(k)), what: acts.join('+')});
  });
  const V = {npc_bonding: 3, npc_quarrel: -4, npc_confession: 3, npc_flirt: 1, npc_rejected: -3, npc_jealous_scene: -2};
  for (const e of log) {
    if (!(e.kind in V)) continue;
    const both = [e.from, e.to].includes(x.id) && [e.from, e.to].includes(y);
    if (!both) continue;
    if (['npc_confession', 'npc_flirt'].includes(e.kind) && e.from !== y) continue;       // ухаживание y за x
    if (e.kind === 'npc_rejected' && e.to !== x.id) continue;                               // отказ, полученный x
    out.push({id: `log:${e.id ?? `${e.period}:${e.kind}`}`, valence: V[e.kind], romantic: ['npc_confession', 'npc_flirt'].includes(e.kind),
      trust: e.kind === 'npc_bonding', what: e.kind});
  }
  return out;
}

/**
 * Один социальный период. state — актуальное состояние на конец периода; period — абсолютный номер периода;
 * weight — доля периода, приходящаяся на время жизни вселенной (у первого периода может быть меньше 1).
 */
export function lifePeriod({state, seed, period, weight = 1}) {
  const tick = state.clock.tick_seq + 1;
  const baseRng = seededRandom(`${seed}:life:period:${period}`);
  let rng = baseRng;
  const v34 = isV34(state), v35 = isV35(state), v36 = isV36(state);
  const L = state.life ?? {day: {index: -1, met: []}, last_together: {}, reappraised: {}, accounted_from: 0};
  const day = Math.floor(period / DAY_PERIODS);
  const endMs = (period + 1) * PERIOD_MS;
  const deltas = {}, events = [], intentions = [], bonds = [], decisions = [], met = [], talks = [], meetings = [], reappraised = [], talked = {};
  const mind = new Mind(state, {tick, rng});
  mind.deltas = deltas; // последствия выводов Cognition Engine и жизни — в одном наборе изменений
  const npcs = Object.values(state.characters).filter(c => isNpc(c) && isAlive(c) && social(c)).sort((a, b) => a.id.localeCompare(b.id));
  // v3.6: о гибели или беспамятстве игрока знает только тот, кто видел или кому сказали; остальные пишут ему, как прежде.
  const players = Object.values(state.characters).filter(c => c.kind === 'player' && (isAlive(c) || isV36(state)));
  const here = new Set(state.scene.present.map(p => p.id));
  const push = e => events.push({tick, period, ...e});
  const allEvents = () => state.social_log.concat(events);
  const cur = (a, b) => {
    const r = relation(state, a, b);
    const d = deltas[`${a}→${b}`]?.delta ?? {};
    return Object.fromEntries(Object.entries(r).map(([k, v]) => [k, clamp(v + (d[k] ?? 0), 0, 100)]));
  };
  const activeBonds = () => [...(state.bonds ?? []), ...bonds].filter((x, i, all) => x.status === 'active'
    && !all.slice(i + 1).some(y => y.kind === x.kind && y.a === x.a && y.b === x.b && y.status === 'ended'));
  const bondOf = id => activeBonds().find(x => x.kind === 'couple' && (x.a === id || x.b === id));
  const partnerOf = id => { if (v36) return pairOf(state, id)?.id ?? null; const b = bondOf(id); return b ? (b.a === id ? b.b : b.a) : null; };
  const change = (a, b, dim, v) => addDelta(deltas, a, b, dim, v);
  const nameOf = id => state.characters[id]?.name ?? id;
  const hasRelation = (npc, id) => !!state.relations[npc.id]?.[id] || !!npc.initial_relations?.[id] || !!deltas[`${npc.id}→${id}`];
  const blocked = (npcId, id) => activeDecisions(state, npcId, id).some(d => BLOCKING.includes(d.kind))
    || decisions.some(d => d.npc === npcId && d.subject === id && BLOCKING.includes(d.kind));
  // v3.4: занятость. Время периода, проведённое в сцене, персонаж не мог провести где-то ещё (встречи, дела).
  const P = state.life?.presence;
  const freeOf = id => v34 ? clamp(1 - (P?.period === period ? P.ms[id] ?? 0 : 0) / (PERIOD_MS * Math.max(weight, 1e-6)), 0, 1) : 1;
  // v3.6: где каждый был в этом периоде; встреча возможна там и тогда, где и когда двое могли быть вместе.
  const from = Math.max(period * PERIOD_MS, L.accounted_from ?? 0), W = v36 ? whereabouts(state, period * PERIOD_MS, endMs) : null;
  const avoiding = (a, b) => state.intentions.some(i => i.status === 'active' && i.kind === 'avoid' && ((i.npc === a && i.about === b) || (i.npc === b && i.about === a)));
  // v3.6: поссорившиеся несколько дней держатся порознь, пока не помирятся: иначе одни и те же двое бранятся каждый день.
  const sulking = (a, b) => apart(state.social_log, a, b, period) || apart(events, a, b, period);
  const told = v34 ? toldSet(state.social_log) : null;
  const reflections = new Map();
  const reflect = (x, y, dim, v, why) => {
    if (!v) return;
    change(x, y, dim, v);
    const k = `${x}→${y}`;
    const r = reflections.get(k) ?? {from: x, to: y, changes: {}, reasons: []};
    r.changes[dim] = round((r.changes[dim] ?? 0) + v, 2);
    if (!r.reasons.includes(why)) r.reasons.push(why);
    reflections.set(k, r);
  };

  // ---------- Сведения: наблюдение, пересказ, толкование ----------
  const observe = (o, c, reliability, circumstances) => mind.remember(o, {kind: 'observation', claim: c, source: 'self', reliability, circumstances});
  /** Пересказ собственного сведения: получатель знает только рассказчика и его слова; достоверность — по своему доверию к нему. */
  const tell = (teller, hearer, m) => mind.remember(hearer, {kind: 'statement', claim: m.claim, source: teller, relay: m,
    reliability: cur(hearer, teller).trust / 100 * m.reliability, circumstances: `рассказал(а) ${nameOf(teller)}`});
  const aboutRomance = m => PREDICATES.has(m.claim.predicate);

  /** Прежний опыт самого NPC: его расставания и признания партнёров, услышанные им самим. */
  const experience = id => allEvents().filter(e => (e.kind === 'npc_breakup' && [e.from, e.to].includes(id))
    || (e.kind === 'npc_jealous_scene' && e.from === id && ['admitted', 'minimized'].includes(e.answer))).length;
  /**
   * Толкование: насколько NPC c сам верит, что t увлечён(а) x. Только память c (Cognition Engine: независимость
   * первоисточников, отказ информатора от слов, доверие к источнику), его недоверчивость, доверие к t и прежний опыт.
   * Сведение о флирте — частичное основание; отрицание интереса или флирта — довод против.
   */
  const belief = (c, t, x) => {
    const withdrawn = mind.retracted(c.id);
    const mems = mind.memoriesOf(c.id).filter(m => aboutRomance(m) && m.claim.subject === t && m.claim.value === x && !withdrawn.has(m.id));
    const w = m => (m.claim.predicate === 'flirted' ? FLIRT_WEIGHT : 1);
    const sup = mems.filter(m => !m.claim.negated), con = mems.filter(m => m.claim.negated);
    if (!sup.length) return null;
    const S = mind.strength(sup.map(m => [m, w(m)])), C = mind.strength(con.map(m => [m, w(m)]));
    const cog = c.personality.cognition;
    const prior = -1 + (cog.suspicion - 0.5) * 1.5 + (50 - cur(c.id, t).trust) / 50 + 0.3 * Math.min(3, experience(c.id));
    return {p: round(logistic(prior + S.total - C.total), 3), basis: sup.map(m => m.id), against: con.map(m => m.id)};
  };
  /** К кому у NPC собственные романтические чувства: партнёр по паре или тот, к кому сильное влечение (в т. ч. игрок). */
  const lovedBy = c => {
    const out = new Set();
    const p = partnerOf(c.id);
    if (p) out.add(p);
    for (const id of Object.keys(state.characters)) if (id !== c.id && (v36 ? Math.max(cur(c.id, id).romance ?? 0, cur(c.id, id).love ?? 0) >= 50 : cur(c.id, id).attraction >= 60)) out.add(id);
    return [...out].sort();
  };
  const lastJealousy = (c, t, x) => allEvents().filter(e => ['npc_jealousy', 'npc_jealousy_eased'].includes(e.kind) && e.from === c && e.to === t && e.about === x).at(-1);

  function jealousy(c) {
    if (!c.personality.cognition) return;
    for (const t of lovedBy(c)) {
      const rivals = [...new Set(mind.memoriesOf(c.id).filter(m => aboutRomance(m) && m.claim.subject === t && m.claim.value !== c.id).map(m => m.claim.value))].sort();
      for (const x of rivals) {
        const b = belief(c, t, x);
        if (!b) continue;
        const last = lastJealousy(c.id, t, x);
        const active = last?.kind === 'npc_jealousy';
        const key = b.basis.join(',');
        if (b.p >= JEALOUS_AT && !(active && last.key === key)) {
          // Новое основание для ревности (или первое). Сила — от личности и привязанности, а не от «правды».
          const couple = partnerOf(c.id) === t;
          const I = b.p * (0.5 + c.personality.temperament.volatility) * (couple ? 1 : 0.6) * (v36 && couple && pairOf(state, c.id).agreement === 'open' ? 0.3 : 1);
          change(c.id, t, 'irritation', round(8 * I, 2)); change(c.id, t, 'trust', -round(6 * I, 2));
          if (state.characters[x]) { change(c.id, x, 'dislike', round(8 * I, 2)); change(c.id, x, 'resentment', round(3 * I, 2)); }
          push({kind: 'npc_jealousy', from: c.id, to: t, about: x, belief: b.p, key, basis: b.basis, couple});
        } else if (active && b.p <= EASED_AT) {
          // Опровержение или отказ информатора от слов: ревность стихает; сделанное и сказанное не отменяется.
          change(c.id, t, 'trust', 3); change(c.id, t, 'irritation', -4);
          if (state.characters[x]) change(c.id, x, 'dislike', -3);
          push({kind: 'npc_jealousy_eased', from: c.id, to: t, about: x, belief: b.p, against: b.against});
        }
      }
    }
  }
  const jealousNow = (c, t) => [...new Set(allEvents().filter(e => e.kind === 'npc_jealousy' && e.from === c && e.to === t).map(e => e.about))]
    .filter(x => lastJealousy(c, t, x)?.kind === 'npc_jealousy');

  // ---------- Встречи NPC между собой ----------
  // v3.4: такты внутри периода; встреча только в свободное от сцены время обоих; за такт — не больше одной встречи
  // у каждого; избегающие видятся реже. v3.3 — один проход в прежнем порядке и с прежней случайностью.
  const pairs = [];
  for (let i = 0; i < npcs.length; i++) for (let j = i + 1; j < npcs.length; j++) pairs.push([npcs[i], npcs[j]]);
  for (let beat = 0; beat < (v34 ? BEATS : 1); beat++) {
  if (v34) rng = seededRandom(`${seed}:life:period:${period}:beat:${beat}`);
  const order = v34 ? pairs.map(p => [rng(), p]).sort((x, y) => x[0] - y[0]).map(x => x[1]) : pairs;
  const busy = new Set();
  const beatFrom = period * PERIOD_MS + beat * PERIOD_MS / BEATS, beatTo = beatFrom + PERIOD_MS / BEATS;
  for (const [a, b] of order) {
    if (v34 && (busy.has(a.id) || busy.has(b.id))) continue;
    const circle = shared(social(a).circles, social(b).circles).length > 0;
    const acquainted = knows(state, a, b) || allEvents().some(e => e.kind === 'npc_met' && [e.from, e.to].includes(a.id) && [e.from, e.to].includes(b.id));
    if (!acquainted && !circle) continue;
    let meet = ((0.1 + 0.5 * (social(a).sociability + social(b).sociability) / 2) * (acquainted ? 1 : 0.35)
      + 0.25 * Math.max(attachment(a, b.id), attachment(b, a.id))) * weight;
    // Такт не меняет частоты общения: ожидаемое число встреч за период прежнее, точнее только время встречи.
    let place = null, when = null;
    if (v36) {
      const T = Math.max(beatFrom, from) < beatTo ? W.together(a.id, b.id, Math.max(beatFrom, from), beatTo) : {share: 0, same: 0};
      place = T.place_id ?? null; when = [T.from, T.to];
      // Незнакомые из одного круга сходятся только там, где бывают оба: в гости к незнакомому не идут.
      meet = clamp(meet / Math.max(weight, 1e-6), 0, 0.95) / BEATS * (acquainted && ![[a, b], [b, a]].some(([x, y]) => shuns(cur(x.id, y.id))) ? T.share : T.same) * (beatTo - Math.max(beatFrom, from)) / (beatTo - beatFrom) * (avoiding(a.id, b.id) || sulking(a.id, b.id) ? 0.2 : 1);
    } else if (v34) meet = clamp(meet, 0, 0.95) / BEATS * freeOf(a.id) * freeOf(b.id) * (avoiding(a.id, b.id) ? 0.2 : 1);
    // v3.6: прекратившие общение и столкнувшись не заговаривают; помириться можно, но это отдельный шаг (agenda.js).
    if (v36 && [[a, b], [b, a]].some(([x, y]) => activeDecisions(state, x.id, y.id).concat(decisions.filter(d => d.npc === x.id && d.subject === y.id)).some(d => SILENT.has(d.kind)))) continue;
    const where = place ? {place_id: place} : {};
    // v3.6: очевидец — только тот, кто физически был там же и тогда же (whereabouts.couldSee) и сам не ушёл в это время в гости.
    const around = (o, x) => (v36 ? W.couldSee(o.id, place, ...when, [a.id, b.id]) > 0 && !meetings.some(m => m.beat === beat && m.place_id !== place && m.pair.split('|').includes(o.id))
      : shared(social(o).circles, social(x).circles).length > 0);
    if (meet > 0) trace(acquainted ? 'meet:chance' : 'meet:chance_new');
    if (rng() >= meet) continue;
    trace(acquainted ? 'meet:happened' : 'meet:new');
    if (v34) { busy.add(a.id); busy.add(b.id); }
    met.push(pairKey(a.id, b.id));
    if (v36) meetings.push({pair: pairKey(a.id, b.id), place_id: place, from: when[0], to: when[1], beat});
    if (!acquainted) push({kind: 'npc_met', from: a.id, to: b.id, ...where});
    const comp = compatibility(a, b);
    const moods = {};
    const ab0 = cur(a.id, b.id), ba0 = cur(b.id, a.id);
    for (const [x, y] of [[a, b], [b, a]]) {
      const r = cur(x.id, y.id), T = x.personality.temperament;
      const mood = v36 ? talkMood({comp, T, r, roll: rng()}) : comp * 0.5 + (T.warmth - 0.5) + (r.sympathy - r.resentment - r.dislike) / 100 + (rng() - 0.5) * (0.4 + 0.8 * T.volatility);
      moods[x.id] = mood;
      // v3.6: повтор обычного разговора весит всё меньше (talk.js); личная обида за резкость остаётся прежней.
      if (v36 && (mood > GOOD_AT || mood < BAD_AT)) {
        const sign = mood > 0 ? 1 : -1, w = talkWeight(talkCount(state, x.id, y.id, sign) + (talked[`${x.id}>${y.id}`]?.[sign > 0 ? 0 : 1] ?? 0));
        for (const [dim, v] of Object.entries(sign > 0 ? TALK.GOOD : TALK.BAD)) change(x.id, y.id, dim, round(v * w));
        if (sign < 0 && T.volatility > 0.6 && x.personality.conflict_tolerance < 0.4) change(x.id, y.id, 'resentment', round(3 * w));
        tallyTalk(talked, x.id, y.id, sign);
      } else if (v36) { /* ровный разговор ничего не меняет */ }
      else if (mood > 0.35) { change(x.id, y.id, 'sympathy', 3); change(x.id, y.id, 'trust', 2); }
      else if (mood < -0.25) {
        change(x.id, y.id, 'irritation', 5); change(x.id, y.id, 'sympathy', -2);
        if (T.volatility > 0.6 && x.personality.conflict_tolerance < 0.4) change(x.id, y.id, 'resentment', 3);
      }
      // Влечение растёт только при открытости, собственном интересе по ориентации и уже возникшей симпатии.
      // v3.6: симпатия и дружба влечения не создают; чувства меняет courtship.js.
      if (!v36 && interested(x, y) && social(x).romance_openness > 0.25 && r.sympathy >= 40 && mood > 0) change(x.id, y.id, 'attraction', round(4 * social(x).romance_openness * (1 + comp), 2));
    }
    const ab = cur(a.id, b.id), ba = cur(b.id, a.id);
    // v3.4: ссора — только если в этой встрече кто-то и правда был не в духе; сближение — событие перехода порога, а не метка каждой встречи.
    const kind = v34
      ? ((ab.irritation > 50 || ba.irritation > 50) && (ab.sympathy < 40 || ba.sympathy < 40) && Math.min(moods[a.id], moods[b.id]) < (v36 ? BAD_AT : -0.25) ? 'npc_quarrel'
        : ab0.sympathy + ba0.sympathy <= 120 && ab.sympathy + ba.sympathy > 120 ? 'npc_bonding' : null)
      : (ab.irritation > 50 || ba.irritation > 50) && (ab.sympathy < 40 || ba.sympathy < 40) ? 'npc_quarrel' : ab.sympathy + ba.sympathy > 120 ? 'npc_bonding' : null;
    if (kind && !allEvents().some(e => e.kind === kind && e.from === a.id && e.to === b.id && Math.floor(e.period / DAY_PERIODS) === day)) push({kind, from: a.id, to: b.id, ...where, ...(v36 && kind === 'npc_quarrel' ? hostility([{id: a.id, r: ab, mood: moods[a.id]}, {id: b.id, r: ba, mood: moods[b.id]}], BAD_AT) : {})});
    // v3.6: ссора из-за повода (friction.js): кто задет, тот и высказывает — или молчит. Своя случайность: прочую жизнь не сдвигает.
    if (v36 && kind !== 'npc_quarrel') {
      const roll = seededRandom(`${seed}:tiff:${period}:${beat}:${pairKey(a.id, b.id)}`), sides = roll() < 0.5 ? [[a, b], [b, a]] : [[b, a], [a, b]];
      for (const [x, y] of sides) {
        const g = grievance({state, events, x: x.id, y: y.id, at_ms: (period + 1) * PERIOD_MS, sour: moods[x.id] < SOUR_AT}), u = roll();
        if (!g) continue;
        trace(`tiff:ground:${g.over}`);
        if (u >= speaksUp(x, cur(x.id, y.id), g.over)) { trace('tiff:silent'); continue; }
        push({kind: 'npc_quarrel', from: x.id, to: y.id, ...where, over: g.over, cause: g.cause});
        for (const [p, q, began] of [[x, y, true], [y, x, false]]) for (const [dim, v] of Object.entries(aftermath(p, began))) change(p.id, q.id, dim, v);
        // Мириться идёт тот, кому человек дорог: само это намерение ещё не примирение (agenda.js).
        const sorry = [[y, x], [x, y]].find(([p, q]) => roll() < regrets(p, cur(p.id, q.id)));
        if (sorry) intentions.push({npc: sorry[0].id, kind: 'reconcile', about: sorry[1].id, priority: 2, basis: {quarrel: g.over}});
        break;
      }
    }

    // v3.6: разговор, который удался обоим, — событие; чувства к нему у каждого свои (courtship.js).
    if (v36 && Math.min(moods[a.id], moods[b.id]) > WARM_AT) talks.push(pairKey(a.id, b.id));
    for (const [x, y] of [[a, b], [b, a]]) {
      const xy = cur(x.id, y.id), partner = partnerOf(x.id);
      // Флирт — поступок x по его собственному влечению; в паре его сдерживает собственная привязанность к партнёру.
      if (!v36 && partner !== y.id && interested(x, y) && xy.attraction >= 45) {
        const restraint = partner ? 1 - 0.8 * cur(x.id, partner).attraction / 100 : 1;
        if (rng() < 0.4 * social(x).romance_openness * (xy.attraction - 40) / 60 * restraint) {
          push({kind: 'npc_flirt', from: x.id, to: y.id, ...(partner ? {while_in_couple: true} : {})});
          observe(y.id, claim('flirted', x.id, y.id), 0.9, `${nameOf(x.id)} заигрывал(а) со мной`);
          // Свидетели — те, кто вращается в тех же кругах; осторожность x снижает шанс, что заметят.
          for (const o of npcs) {
            if (o === x || o === y || !shared(social(o).circles, [...social(x).circles, ...social(y).circles]).length) continue;
            if (rng() < 0.15 * social(o).sociability * (1 - (x.personality.cognition?.discretion ?? 0.5)))
              observe(o.id, claim('flirted', x.id, y.id), 0.55, `видел(а), как ${nameOf(x.id)} заигрывал(а) с ${nameOf(y.id)}`);
          }
        }
      }
      // Ошибочное толкование: тёплый, но не романтический разговор подозрительный свидетель может принять за флирт.
      if ((!v36 || adults(x, y)) && moods[x.id] > 0.35 && moods[y.id] > 0.35 && partnerOf(x.id) !== y.id && (v36 ? romantic(x, y) || romantic(y, x) : interested(x, y) || interested(y, x))) {
        for (const o of npcs) {
          if (o === x || o === y || !(o.personality.cognition?.suspicion >= 0.6) || !around(o, x)) continue;
          if (rng() < 0.04 * social(o).sociability * o.personality.cognition.suspicion)
            observe(o.id, claim('flirted', x.id, y.id), 0.3, `видел(а) ${nameOf(x.id)} и ${nameOf(y.id)} вдвоём; показалось, что они заигрывают`);
        }
      }
      // Слухи: x пересказывает y своё сведение о чужом романе. Решает личность x (болтливость, осторожность,
      // привязанность к тому, о ком слух); получатель судит по своему доверию к x.
      const cogX = x.personality.cognition;
      if (cogX) {
        const yPartner = partnerOf(y.id);
        const pool = mind.memoriesOf(x.id).filter(m => aboutRomance(m) && !m.claim.negated && m.reliability >= 0.25
          && ![x.id, y.id].includes(m.claim.subject) && ![x.id, y.id].includes(m.claim.value)); // о себе и самому участнику не сплетничают
        const m = pool.find(q => q.claim.subject === yPartner) ?? pool[0];
        if (m) {
          const relevance = m.claim.subject === yPartner ? 1 : 0.3;
          if (rng() < 0.5 * cogX.gossip * (1 - 0.5 * cogX.discretion) * (1 - attachment(x, m.claim.subject)) * relevance) {
            tell(x.id, y.id, m);
            push({kind: 'npc_rumor', from: x.id, to: y.id, about: m.claim.subject, with: m.claim.value});
          }
        }
        // Отзыв о третьем (в том числе об игроке): x говорит то, что сам думает; y меняет мнение только о том,
        // кого знает сам, и в меру своего доверия к x. Влечение отзывом не создаётся.
        if (rng() < 0.25 * cogX.gossip) {
          const third = Object.keys(state.characters).filter(z => z !== x.id && z !== y.id && hasRelation(x, z) && hasRelation(y, z)).sort();
          const z = third.length ? third[Math.floor(rng() * third.length)] : null;
          if (z) {
            const xz = cur(x.id, z);
            // v3.6: то же мнение о том же человеке от того же рассказчика — не новость: второй раз оно ничего не меняет.
            const said = v36 ? allEvents().findLast(e => e.kind === 'npc_opinion' && e.from === x.id && e.to === y.id && e.about === z)?.tone : null;
            const v = clamp((xz.sympathy + xz.trust / 2 - xz.dislike - xz.resentment) / 100, -1, 1);
            if (Math.abs(v) >= 0.2 && said !== (v > 0 ? 'good' : 'bad')) {
              const w = cur(y.id, x.id).trust / 100 * (0.5 + (y.personality.cognition?.credulity ?? 0.5));
              if (v > 0) change(y.id, z, 'sympathy', round(3 * v * w, 2)); else change(y.id, z, 'dislike', round(-3 * v * w, 2));
              change(y.id, z, 'trust', round(2 * v * w, 2));
              push({kind: 'npc_opinion', from: x.id, to: y.id, about: z, tone: v > 0 ? 'good' : 'bad'});
            }
          }
        }
      }
      // v3.4: обычные сведения — из собственной памяти x, по его характеру и доверию к y; y верит в меру доверия к x.
      if (v34 && x.personality.cognition && y.personality.cognition) {
        // v3.5, правка В4: намерение предупредить своих — сначала сведение о поступке, тем, кому доверяет.
        // Хранитель порядка (norm_keeper) предупреждает своих по кругу — тех, с кем делит круг, без личного доверия;
        // предупреждающий из привязанности к пострадавшему — только тех, кому доверяет.
        const sameCircle = shared(social(x)?.circles ?? [], social(y)?.circles ?? []).length > 0;
        const warn = v35 ? state.intentions.filter(i => i.status === 'active' && i.npc === x.id && i.kind === 'warn_others' && i.victim
            && (cur(x.id, y.id).trust >= WARN.MIN_TRUST || (x.personality.norm_keeper && sameCircle)))
          .sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id, 'en', {numeric: true}))
          .map(i => warnCandidate({mind, intention: i, listenerId: y.id, told, x})).find(Boolean) : null;
        const m = warn ?? shareCandidates({mind, x, listenerId: y.id, told, knowsSubject: z => hasRelation(x, z) && hasRelation(y, z)})[0];
        if (m && rng() < (warn ? Math.max(WARN.MIN_CHANCE, shareChance(x, m, cur(x.id, y.id).trust)) : shareChance(x, m, cur(x.id, y.id).trust))) {
          hear(mind, {teller: x.id, listener: y.id, m, trust: cur(y.id, x.id).trust, circumstances: `рассказал(а) ${nameOf(x.id)} при встрече`});
          told.add(toldKey(x.id, y.id, m.claim));
          push({kind: 'npc_told', from: x.id, to: y.id, key: propKey(m.claim), subject: m.claim.subject, predicate: m.claim.predicate});
        }
      }
      // Ревнующий выясняет отношения при встрече. Ответ — решение y по его характеру и его собственной памяти
      // о своих поступках и чувствах; сказанное становится словами y в памяти x, а не фактом.
      if (x.personality.temperament.assertiveness >= 0.4 && x.personality.cognition) {
        for (const rival of jealousNow(x.id, y.id)) {
          if (allEvents().some(e => e.kind === 'npc_jealous_scene' && e.from === x.id && e.to === y.id && e.about === rival && e.key === lastJealousy(x.id, y.id, rival).key)) continue;
          if (rng() >= 0.6) continue;
          const did = allEvents().some(e => e.kind === 'npc_flirt' && e.from === y.id && e.to === rival)
            || v36 && (state.closeness ?? []).some(q => ['happened', 'accepted'].includes(q.status) && [q.from, q.to].includes(y.id) && [q.from, q.to].includes(rival));
          const feels = (v36 ? Math.max(cur(y.id, rival).romance ?? 0, cur(y.id, rival).love ?? 0) : cur(y.id, rival).attraction) >= 50;
          const ans = answerAccusation({y, x, rival, did, feels, cur, couple: partnerOf(x.id) === y.id, rng});
          for (const st of ans.statements) mind.remember(x.id, {kind: 'statement', claim: st, source: y.id, reliability: cur(x.id, y.id).trust / 100,
            circumstances: `${nameOf(y.id)} ответил(а), когда я спросил(а) напрямую`});
          change(y.id, x.id, 'irritation', 3);
          if (ans.answer === 'refused') change(x.id, y.id, 'irritation', 2);
          push({kind: 'npc_jealous_scene', from: x.id, to: y.id, about: rival, answer: ans.answer, honest: ans.honest, reasons: ans.reasons,
            key: lastJealousy(x.id, y.id, rival).key});
        }
      }
    }

    // Пара: один признаётся по своим чувствам, другой решает по своим. Безответное признание — отказ.
    const couple = activeBonds().find(x => x.kind === 'couple' && [x.a, x.b].includes(a.id) && [x.a, x.b].includes(b.id));
    if (v36) continue; // v3.6: предложения, пары и расставания — courtship.js
    if (!couple) {
      for (const [x, y] of [[a, b], [b, a]]) {
        const xy = cur(x.id, y.id);
        if (xy.attraction < COUPLE.attraction || xy.sympathy < COUPLE.sympathy || bondOf(x.id) || !interested(x, y)) continue;
        if (allEvents().some(e => e.kind === 'npc_rejected' && e.from === y.id && e.to === x.id)) continue;
        if (rng() >= 0.5 * social(x).romance_openness) continue;
        push({kind: 'npc_confession', from: x.id, to: y.id});
        const yx = cur(y.id, x.id);
        const accepts = yx.attraction >= COUPLE.attraction && yx.sympathy >= COUPLE.sympathy && !bondOf(y.id) && rng() < 0.5 + social(y).romance_openness / 2;
        if (accepts) {
          bonds.push({kind: 'couple', a: a.id, b: b.id, status: 'active', since_tick: tick, since_period: period});
          push({kind: 'npc_couple', from: x.id, to: y.id});
        } else {
          push({kind: 'npc_rejected', from: y.id, to: x.id});
          change(x.id, y.id, 'attraction', -8); change(x.id, y.id, 'irritation', 3);
        }
        break;
      }
    } else {
      // Расставание решает каждый сам — по своим обидам и раздражению.
      for (const [x, y] of [[a, b], [b, a]]) {
        const xy = cur(x.id, y.id);
        if (xy.resentment + xy.irritation / 2 > 60 && rng() < 0.5) {
          bonds.push({...couple, status: 'ended', ended_tick: tick, ended_period: period, reason: 'накопившиеся обиды', ended_by: x.id});
          push({kind: 'npc_breakup', from: x.id, to: y.id});
          break;
        }
      }
    }
  }
  }
  rng = baseRng;
  for (const c of npcs) jealousy(c);

  // Кто из NPC провёл этот период рядом с игроком (для «давно не виделись»).

  // ---------- Суточное переосмысление: в последнем периоде суток, только о тех, с кем за сутки не виделись ----------
  const reflected = period % DAY_PERIODS === DAY_PERIODS - 1;
  if (reflected) {
    const metToday = new Set([...(L.day?.index === day ? L.day.met : []), ...met]);
    for (const x of npcs) {
      const T = x.personality.temperament, g = x.personality.grudge;
      const targets = [...new Set([...Object.keys(state.relations[x.id] ?? {}), ...Object.keys(x.initial_relations ?? {})])]
        .filter(y => y !== x.id && state.characters[y] && isAlive(state.characters[y])).sort();
      for (const y of targets) {
        if (metToday.has(pairKey(x.id, y)) || (here.has(x.id) && here.has(y))) continue;
        const r = cur(x.id, y), couple = partnerOf(x.id) === y;
        // Интерес угасает без встреч; привязанность и теплота замедляют. Само по себе время ничего не прибавляет.
        if (!v36 && r.attraction > 0) reflect(x.id, y, 'attraction', -round(0.6 * (1 - attachment(x, y)) * (1 - 0.5 * T.warmth) * (couple ? 0.3 : 1), 2), 'интерес угасает без встреч');
        const permanentAct = pairHistory(state, x.id, y).interactions.some(i => i.acts.some(k => g.permanent_on.includes(k)))
          || activeDecisions(state, x.id, y).some(d => d.reopen?.permanent);
        // Переосмысление конкретного пережитого эпизода (каждый — не более одного раза).
        const done = new Set([...(L.reappraised?.[`${x.id}|${y}`] ?? []), ...reappraised.filter(e => e.key === `${x.id}|${y}`).map(e => e.episode)]);
        const ep = episodesOf(state, x, y, allEvents()).filter(e => !done.has(e.id)).sort((p, q) => Math.abs(q.valence) - Math.abs(p.valence) || p.id.localeCompare(q.id))[0];
        if (ep && rng() < 0.3 * (0.5 + 0.5 * T.warmth) * (Math.abs(ep.valence) >= 1 ? 1 : 0.5)) {
          reappraised.push({key: `${x.id}|${y}`, episode: ep.id});
          const u = rng(), cog = x.personality.cognition ?? {suspicion: 0.5};
          if (ep.valence >= 1) {
            const obstacle = blocked(x.id, y) || r.resentment >= 50;
            if (!obstacle && u < 0.3 + 0.4 * T.warmth - 0.3 * (cog.suspicion - 0.5)) {
              const why = `вспоминает и переосмысляет: ${ep.what}`;
              reflect(x.id, y, 'sympathy', round(Math.min(4, 1 + ep.valence / 3), 2), why);
              if (ep.trust) reflect(x.id, y, 'trust', 1, why);
              // Влечение — только если оно уже было, интерес по ориентации и открытость; не из дружбы и не к занятому.
              const other = partnerOf(x.id) && partnerOf(x.id) !== y;
              if (!v36 && ep.romantic && interested(x, state.characters[y]) && social(x).romance_openness > 0.25 && r.attraction >= 10 && !other && !(partnerOf(y) && partnerOf(y) !== x.id))
                reflect(x.id, y, 'attraction', round(2 * social(x).romance_openness, 2), why);
            } else if (cog.suspicion >= 0.6 && u > 0.9) reflect(x.id, y, 'trust', -1, `сомневается в искренности: ${ep.what}`);
          } else if (ep.valence <= -1) {
            if (!permanentAct && g.forgiveness >= 0.5 && g.holds < 0.5 && u < 0.3 * g.forgiveness) reflect(x.id, y, 'resentment', -1.5, `понимает, почему так вышло: ${ep.what}`);
            else if (g.holds >= 0.5 && u < 0.3 * g.holds) reflect(x.id, y, 'resentment', 1.5, `вспоминает обиду: ${ep.what}`);
          }
        }
        if (r.resentment >= 10) {
          if (!permanentAct && g.forgiveness >= 0.5 && g.holds < 0.5 && rng() < 0.25 * g.forgiveness) {
            reflect(x.id, y, 'resentment', -round(2 + 3 * g.forgiveness, 2), 'переосмыслил(а) ссору и смягчился(ась)');
            reflect(x.id, y, 'irritation', -3, 'переосмыслил(а) ссору и смягчился(ась)');
          } else if (g.holds >= 0.5 && r.resentment < 80 && rng() < 0.2 * g.holds * (0.5 + T.volatility)) {
            reflect(x.id, y, 'resentment', round(2 * g.holds, 2), 'прокручивает обиду');
          }
          const now = cur(x.id, y);
          if (now.resentment >= 60 && g.holds >= 0.6 && !blocked(x.id, y)) {
            const close = couple || attachment(x, y) >= 0.3 || (v36 ? Math.max(now.romance ?? 0, now.love ?? 0, now.attachment ?? 0) : now.attraction) >= 40;
            decisions.push({kind: close ? 'relationship_ended' : 'no_contact', npc: x.id, subject: y, scope: 'durable', basis: 'life:reflection',
              reopen: decisionReopen(x.personality, g.holds >= 0.85)});
            push({kind: 'npc_resolve', from: x.id, to: y, decision: close ? 'relationship_ended' : 'no_contact'});
            if (couple && bondOf(x.id)) {
              bonds.push({...bondOf(x.id), status: 'ended', ended_tick: tick, ended_period: period, reason: 'решение после долгих обид', ended_by: x.id});
              push({kind: 'npc_breakup', from: x.id, to: y});
            }
          }
        }
        const now = cur(x.id, y);
        if (!v36 && now.attraction >= 40 && (now.trust < 40 || now.irritation + now.resentment >= 40) && rng() < 0.3)
          reflect(x.id, y, 'attraction', -3, 'сомневается в отношениях');
      }
    }
    for (const r of reflections.values()) push({kind: 'npc_reflection', ...r});
  }

  /**
   * v3.4: актуальное основание для нового обращения. После прежнего обращения (выполненного, отменённого или истёкшего)
   * новое возможно, если с тех пор было новое взаимодействие, заметно изменились чувства (≥ 10 по любому измерению
   * основания) или прошло CONTACT_COOLDOWN_MS. Иначе это повтор того же самого.
   */
  const freshBasis = (npcId, plId, basis) => {
    const closed = state.intentions.filter(i => i.kind === 'contact_player' && i.npc === npcId && i.about === plId && i.status !== 'active');
    const last = closed.at(-1);
    if (!last) return true;
    if (pairHistory(state, npcId, plId).interactions.some(x => x.turn_seq >= (last.closed_turn_seq ?? state.turn_seq))) return true;
    if (Object.keys(basis).some(k => Math.abs(basis[k] - (last.basis?.[k] ?? 0)) >= 10)) return true;
    // Оставленные без ответа обращения подряд: каждое удваивает паузу — человек не пишет без конца в пустоту.
    let ignored = 0;
    for (let n = closed.length - 1; n >= 0 && closed[n].status === 'expired'; n--) ignored++;
    const since = last.closed_ms ?? last.created_ms;
    return since === undefined || endMs - since >= CONTACT_COOLDOWN_MS * 2 ** ignored;
  };

  // ---------- Обращения к игроку: по собственным чувствам и сведениям NPC; шанс — за период, не за вызов ----------
  for (const npc of npcs) for (const pl of players) {
    if (!isAlive(pl) && (here.has(npc.id) && here.has(pl.id) || knowsFate(state, npc.id, pl.id))) continue;
    const isTogether = here.has(npc.id) && here.has(pl.id);
    const known = hasRelation(npc, pl.id);
    if (!known && !isTogether) continue;
    if (state.intentions.some(i => i.status === 'active' && i.npc === npc.id && i.about === pl.id && ['contact_player', 'avoid'].includes(i.kind))) continue;
    const S = social(npc), T = npc.personality.temperament;
    const r = cur(npc.id, pl.id);
    const basis = {sympathy: round(r.sympathy, 1), attraction: round(r.attraction, 1), trust: round(r.trust, 1), resentment: round(r.resentment, 1)};
    const contact = (mode, disclosure = 'message') => {
      // v3.4: без нового основания то же обращение не повторяется (см. freshBasis).
      if (v34 && !freshBasis(npc.id, pl.id, basis)) return;
      intentions.push({npc: npc.id, kind: 'contact_player', about: pl.id, priority: 1, disclosure, mode, basis});
      push({kind: 'npc_contacts_player', from: npc.id, to: pl.id, mode});
    };
    // Только что принятое решение порвать — NPC может сам сообщить об этом.
    const ended = decisions.find(d => d.npc === npc.id && d.subject === pl.id && d.kind === 'relationship_ended');
    if (ended) { if (!isTogether && T.assertiveness >= 0.4) contact('end_relationship'); continue; }
    if (blocked(npc.id, pl.id)) continue;
    if (!known) {
      // Незнакомый игрок: только непринуждённый разговор и только при подтверждённом совместном присутствии в сцене.
      // v3.4: это инициатива в самой сцене (scene.js), а не отложенное обращение.
      if (!v34 && rng() < perPeriod(0.5 * S.sociability * T.warmth) * weight) contact('small_talk', 'on_encounter');
      continue;
    }
    if (isTogether) continue; // знакомые в одной сцене общаются в ходе игры
    const regret = [...state.intentions.filter(i => i.status === 'active'), ...mind.intentions].some(i => i.npc === npc.id && i.about === pl.id && i.kind === 'reconcile');
    if (regret) { if (rng() < perPeriod(0.3 + 0.5 * T.warmth) * weight) contact('apologize'); continue; }
    // Тоска: сколько суток NPC не видел игрока (с начала учёта, без ретроактивных догадок) — по его привязанности и теплоте.
    const since = L.last_together?.[`${npc.id}|${pl.id}`] ?? L.accounted_from ?? 0;
    const missing = Math.min(1, Math.max(0, endMs - since) / (7 * 24 * 3_600_000)) * (0.5 + 0.5 * T.warmth);
    const warm = (r.sympathy + 0.7 * (v36 ? r.attachment ?? 0 : r.attraction) + 0.3 * r.trust) / 170 * (0.7 + 0.6 * missing);
    const angry = (r.resentment + r.irritation) / 200 * T.assertiveness;
    if (rng() >= perPeriod(Math.min(0.9, Math.max(warm, angry) * S.sociability)) * weight) continue;
    const softened = allEvents().some(e => e.kind === 'npc_reflection' && e.from === npc.id && e.to === pl.id && e.period >= period - 3 * DAY_PERIODS
      && e.reasons.some(w => w.startsWith('переосмыслил') || w.startsWith('понимает')));
    let mode;
    // Был конфликт, и NPC сам его переосмыслил: обращение — попытка помириться (исход решает игрок).
    if (softened && r.sympathy >= 30 && T.warmth >= 0.5) mode = 'reconcile';
    else if (angry > warm) mode = 'confront';
    else if (!v36 && r.attraction >= 65 && S.romance_openness >= 0.5 && T.assertiveness >= 0.5) mode = 'confess';
    else if (attachment(npc, pl.id) >= 0.5 || r.sympathy >= 70) mode = 'call';
    else if (r.sympathy >= 55 || (!v36 && r.attraction >= 50 && S.romance_openness > 0.3)) mode = 'invite';
    else mode = 'message';
    // v3.6: сильно обиженный или решивший не иметь дел первым не мирится и не пишет по-дружески. Пороги те же, по которым agenda.js
    // такое обращение отменяет: раньше его сначала создавали, и обидчик получал шанс, которого не заслужил. Высказать претензию можно.
    if (v36 && mode !== 'confront' && (r.resentment >= 50 || r.resentment + r.irritation >= 60 && r.resentment + r.irritation > r.sympathy
      || r.trust < (decisionReopen(npc.personality).min_trust ?? 0) || activeDecisions(state, npc.id, pl.id).some(d => d.kind === 'no_cooperation'))) { if (angry <= warm) continue; mode = 'confront'; }
    contact(mode);
  }

  const c = {origin: `life:p${period}`, tick, period, weight, relation_deltas: Object.values(deltas), social_events: events,
    intentions: [...mind.intentions, ...intentions], bonds, decisions_created: [...mind.decisions, ...decisions], cognition: mind.patch(),
    life_state: {day, met: [...new Set(met)].sort(), reflected, reappraised, ...(talks.length ? {talks: [...new Set(talks)].sort()} : {}), ...(meetings.length ? {meetings} : {}), ...(Object.keys(talked).length ? {talked} : {})}};
  c.hash = hashOf(c);
  return c;
}

export {socialLife} from './time.js';
