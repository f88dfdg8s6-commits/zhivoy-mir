// v3.6, группа A: поступки — подтверждённые события, одинаково значимые в обе стороны.
//
// Поступок (state.deeds) создаёт сервер из сохранённого хода: кто, кому, что, чем кончилось, где, когда, кто видел.
// Отдельно хранятся три вещи:
//   сведение  — память Cognition Engine (did с deed_id): что NPC знает, от кого и насколько это надёжно;
//   доверие к источнику — отношение NPC к рассказчику (relation), от содержания рассказа не меняется;
//   оценка    — deeds[].appraisals[npc]: как именно этот NPC отнёсся к поступку. Одна на поступок и NPC.
// Добрый поступок не гарантирует благодарности: получатель судит по своему характеру, ценностям, прежним отношениям,
// обстоятельствам хода. Обида, неприязнь и влечение от помощи не меняются. Мотив, цену и вред другим движок не
// додумывает — только circumstances с дословной цитатой.
//
// Граница проверки: «подтверждено» значит «записано рассказчиком с дословной цитатой». Смысл текста код не понимает;
// структурно отклоняются лишь явные несоответствия (результат, заявленный словами о себе или словами «пытаюсь»).
import {ACTS} from '../model/acts.js';
import {activeDecisions, attachment, relation} from '../social/state.js';
import {clamp, normalizeText, round, seededRandom} from '../util.js';
import {absMs} from './rules.js';
import {outcomeContradiction} from './meaning.js';

/** Значимость доброго поступка — та же шкала 0..5, что тяжесть проступка (удар — 5). */
export const GOOD_WEIGHT = Object.freeze({help: 2, care: 3, defend: 3, rescue: 5});
export const GOOD_DEEDS = Object.freeze(new Set(Object.keys(GOOD_WEIGHT)));
/** Проступки против доверия: в 3.6 — такие же записанные поступки, как нападение. */
const BREACHES = new Set(['betray', 'lie_exposed', 'reveal_secret', 'break_promise']);
/** Акты, чьё влияние на отношение в 3.6 считает не сам акт: поступки — здесь, обещания — obligations.js. */
export const APPRAISED_ELSEWHERE = Object.freeze(new Set([...GOOD_DEEDS, 'promise', 'keep_promise']));
/** Что видно и без слов: помощь руками не требует слышать разговор. */
export const VISIBLE_DEEDS = Object.freeze(new Set(['help', 'care', 'rescue']));
/** Какая часть поступка состоялась. Попытка без результата ценится как попытка. */
export const OUTCOME_K = Object.freeze({succeeded: 1, partial: 0.7, attempted: 0.4, failed: 0.3});
/** Повторение одного и того же для одного человека за это время ценится всё меньше — считая по игровым часам, а не по сценам. */
export const NOVELTY_MS = 48 * 3_600_000;
const BLOCKING = new Set(['no_contact', 'no_cooperation', 'relationship_ended']);
const RISK_K = {some: 1.15, high: 1.3};
/** Ценность, названная для близкого по смыслу поступка, распространяется на него (спасение — тоже помощь). */
const FAMILY = {help: ['help'], care: ['care', 'help'], defend: ['defend'], rescue: ['rescue', 'help', 'defend']};
export const DEED_NOUNS = {help: 'помощь', care: 'забота', defend: 'защита', rescue: 'спасение', refuse_help: 'отказ в помощи',
  strike: 'удар', shove: 'толчок', spit: 'плевок', touch_unwanted: 'непрошеное прикосновение', insult: 'публичное оскорбление',
  mock: 'публичная насмешка', provoke: 'публичная провокация', tease: 'публичная издёвка', betray: 'предательство', lie_exposed: 'раскрывшаяся ложь', reveal_secret: 'разглашённая тайна', break_promise: 'нарушенное обещание'};
const PREFIX = {succeeded: '', partial: 'частично: ', attempted: 'попытка: ', failed: 'неудачная попытка: '};

export const deedName = (kind, outcome, name) => `${PREFIX[outcome] ?? ''}${DEED_NOUNS[kind] ?? kind} — ${name}`.slice(0, 120);

export function valueScore(npc, kind) {
  let vs = 0;
  const family = FAMILY[kind] ?? [kind];
  for (const v of npc.personality.values) {
    if (family.some(k => v.upheld_by.includes(k))) vs += v.weight;
    if (family.some(k => v.violated_by.includes(k))) vs -= v.weight;
  }
  return clamp(vs, -1, 1);
}

/**
 * Оценка поступка одним NPC. role: beneficiary | witness | heard | harmed. rel — отношение к совершившему до поступка.
 * Возвращает {label, gratitude 0..1, delta} для полного результата: доля исхода — в factor.
 */
export function appraiseGood({npc, deed, role, rel, factor, clash = false, novelty = 1, reliability = 1}) {
  const p = npc.personality, T = p.temperament, E = ACTS[deed.kind].effects, W = deed.weight / 5;
  const c = deed.circumstances ?? {};
  const hostility = Math.max(rel.resentment, rel.dislike) / 100;
  const vs = valueScore(npc, deed.kind);
  const doubt = (p.cognition?.suspicion ?? 0.5) * (1 - rel.trust / 100);
  if (role === 'harmed') return {label: 'harmed', gratitude: 0,
    delta: {resentment: 10 * (0.5 + p.grudge.holds), trust: -10, dislike: 6}};
  if (role === 'beneficiary' && c.unwanted) return {label: 'resented', gratitude: 0,
    delta: {irritation: round(10 * W * (0.5 + T.assertiveness) * factor), trust: round(0.2 * E.trust * factor * (1 - 0.7 * doubt))}};
  const base = factor * novelty * (RISK_K[c.risk] ?? 1) * (0.75 + 0.5 * Math.max(0, vs)) * (clash ? 0.5 : 1);
  const warm = (0.75 + 0.5 * T.warmth) * (1 - 0.8 * hostility) * (1 - 0.5 * rel.fear / 100) * (c.for_gain ? 0.5 : 1);
  const faith = (1 - 0.6 * hostility) * (1 - 0.7 * doubt) * (c.for_gain ? 0.3 : 1);
  if (role === 'beneficiary') {
    const gratitude = round(clamp(base * warm * (1 - 0.5 * doubt), 0, 1), 3);
    const label = clash ? 'conflicted' : gratitude >= 0.5 ? 'grateful' : hostility >= 0.5 || doubt >= 0.5 ? 'doubtful' : gratitude >= 0.25 ? 'warmed' : 'indifferent';
    return {label, gratitude, delta: {trust: E.trust * base * faith, respect: (E.respect ?? 0) * base, sympathy: E.sympathy * base * warm, cooperation: (E.cooperation ?? 0) * base * warm}};
  }
  if (vs < 0) return {label: 'disapproves', gratitude: 0, delta: {respect: 4 * vs * factor * reliability}};
  // Со стороны: небезразличен получатель или сам поступок — ценит больше; недруг получателя — меньше.
  const involved = Math.min(1, 0.3 + 0.5 * vs + 0.5 * attachment(npc, deed.beneficiary)) * (deed.disliked ? 0.3 : 1);
  if (role === 'witness') return {label: involved >= 0.5 ? 'approves' : 'notes', gratitude: round(clamp(base * involved * warm * attachment(npc, deed.beneficiary), 0, 1), 3),
    delta: {respect: 8 * W * base * involved, sympathy: 6 * W * base * involved * warm, trust: 5 * W * base * involved * faith}};
  // Рассказанное слабее увиденного и ровно настолько весомо, насколько слушатель верит сведению.
  const k = 0.5 * reliability;
  return {label: involved >= 0.5 ? 'approves' : 'notes', gratitude: round(clamp(k * base * involved * warm * attachment(npc, deed.beneficiary), 0, 1), 3),
    delta: {respect: 8 * W * base * involved * k, sympathy: 6 * W * base * involved * warm * k, trust: 5 * W * base * involved * faith * k}};
}

/** Отношение к совершившему в момент поступка: по нему же оценивается и результат, ставший известным позже. */
const moodOf = r => ({trust: r.trust, fear: r.fear, resentment: r.resentment, dislike: r.dislike});
/** Прежняя оценка не становится мягче от времени: новая враждебность учитывается, накопленное с тех пор доверие — нет. */
const thenAndNow = (basis, now) => basis?.trust === undefined ? now : {...now, trust: Math.min(basis.trust, now.trust), fear: Math.max(basis.fear, now.fear), resentment: Math.max(basis.resentment, now.resentment), dislike: Math.max(basis.dislike, now.dislike)};
const isGoodAct = a => GOOD_DEEDS.has(a.kind);
export const actOutcome = a => a.outcome ?? 'attempted';

/**
 * Структурная проверка: результат нельзя заявить словами о себе («— Я тебя спас») и словами намерения («пытаюсь»).
 * speech — нормализованные реплики игрока. defend не проверяется на речь: заступаются и словами.
 */
export const TRYING = /(^|[^а-я])(пыта(юсь|лся|лась|ясь)|попыта(юсь|лся|лась)|пробую|попробую|попробовал|старал(ся|ась)|стараюсь|хочу|собираюсь|намерен|чуть не|едва не)([^а-я]|$)/;
export function outcomeProblem(a, speech, text = a.quote) {
  if (!(isGoodAct(a) || a.kind === 'keep_promise') || !['succeeded', 'partial'].includes(a.outcome)) return null;
  const q = normalizeText(a.quote);
  if (TRYING.test(q)) return 'цитата говорит о попытке, а не о результате: outcome=attempted (исход подтвердит record_outcome после сохранённого хода)';
  const why = outcomeContradiction(text, a.quote, a.outcome);
  if (why) return `${why}: outcome=${why.includes('неудача') ? 'failed' : 'attempted'}`;
  if (a.kind !== 'defend' && speech.some(s => normalizeText(s).includes(q))) return 'цитата — слова персонажа о поступке, а не сам поступок: слова результата не подтверждают';
  return null;
}

/**
 * Поступки хода. targetResults/witnessResults — уже рассчитанные реакции; hostile — нападения v3.5 (consequences.deeds).
 * Возвращает записи поступков, оценки и изменения отношений; память пишет engine.resolve.
 */
export function turnDeeds({state, turnId, actorId, acts, witnessResults, hostile, isPresent}) {
  const C = state.characters, records = [], appraisals = [], deltas = [];
  const concealed = !!isPresent.get(actorId)?.concealed;
  const at_ms = absMs(state);
  let n = 0;
  const seenBy = kinds => witnessResults.filter(w => kinds(w.seen ?? [])).map(w => w.npc);
  const add = (rec, observers) => {
    const d = {id: `${turnId}:d${++n}`, actor: actorId, turn_id: turnId, at_ms, place: state.scene.place ?? state.scene.location ?? null, slot: state.scene.time_slot ?? null,
      scene_seq: state.clock.scene_seq, observers: concealed ? [] : [...new Set(observers)].sort(), ...rec};
    records.push(d);
    return d;
  };
  const conscious = id => C[id]?.status === 'alive';
  const applyTo = (d, npcId, role, clash) => {
    const npc = C[npcId];
    if (npc?.kind !== 'npc' || !npc.personality || !conscious(npcId)) return;
    const rel = relation(state, npcId, actorId);
    const novelty = 1 / (1 + (state.deeds ?? []).filter(x => x.actor === actorId && x.kind === d.kind && x.beneficiary === d.beneficiary && at_ms - x.at_ms < NOVELTY_MS && Object.hasOwn(x.appraisals, npcId)).length);
    const a = appraiseGood({npc, deed: {...d, disliked: relation(state, npcId, d.beneficiary).dislike >= 60}, role, rel, factor: OUTCOME_K[d.outcome], clash, novelty});
    appraisals.push({deed_id: d.id, npc: npcId, role, via: role === 'beneficiary' || role === 'harmed' ? 'self' : 'saw', label: a.label, gratitude: a.gratitude, outcome: d.outcome,
      basis: {novelty, ...(clash ? {clash: true} : {}), ...moodOf(rel)}});
    deltas.push({npc: npcId, subject: actorId, delta: clean(a.delta)});
  };

  // Добрые поступки: по одному на получателя и вид — две цитаты об одной помощи не удваивают её.
  const rank = {succeeded: 3, partial: 2, attempted: 1, failed: 0};
  const good = new Map();
  // Одни и те же слова, размеченные и помощью, и заботой, и спасением, — один поступок: остаётся самый весомый вид.
  const same = new Map();
  for (const a of acts.filter(isGoodAct)) { const k = `${a.target}|${normalizeText(a.quote)}`; if (!same.has(k) || GOOD_WEIGHT[a.kind] > GOOD_WEIGHT[same.get(k)]) same.set(k, a.kind); }
  for (const a of acts.filter(x => isGoodAct(x) && same.get(`${x.target}|${normalizeText(x.quote)}`) === x.kind)) {
    const key = `${a.kind}|${a.target}`, cur = good.get(key);
    if (!cur || rank[actOutcome(a)] > rank[actOutcome(cur)]) good.set(key, a);
  }
  for (const a of good.values()) {
    const outcome = actOutcome(a), {quote, ...circ} = a.circumstances ?? {};
    const watchers = seenBy(seen => seen.some(x => x.kind === a.kind && x.target === a.target));
    const harmed = (circ.harmed ?? []).filter(x => x !== actorId && x !== a.target && isPresent.has(x));
    const d = add({kind: a.kind, good: true, beneficiary: a.target, outcome, weight: GOOD_WEIGHT[a.kind], quote: a.quote, value: deedName(a.kind, outcome, C[a.target]?.name ?? a.target),
      ...(a.circumstances ? {circumstances: a.circumstances} : {})}, [...(conscious(a.target) ? [a.target] : []), ...watchers, ...harmed.filter(conscious)]);
    if (concealed) continue;
    // Спорный поступок: в том же ходе — враждебность к самому получателю.
    const clash = acts.some(x => x.target === a.target && ACTS[x.kind].severity >= 2);
    applyTo(d, a.target, 'beneficiary', clash);
    for (const w of watchers) applyTo(d, w, harmed.includes(w) ? 'harmed' : 'witness', false);
    for (const h of harmed) if (!watchers.includes(h)) applyTo(d, h, 'harmed', false);
  }
  // Отказ в помощи: огорчает того, кому отказали, — если отказ не вынужден (подтверждённое unable).
  for (const a of acts.filter(x => x.kind === 'refuse_help')) {
    const watchers = seenBy(seen => seen.some(x => x.kind === a.kind && x.target === a.target));
    const d = add({kind: a.kind, good: false, beneficiary: a.target, outcome: 'succeeded', weight: 1, quote: a.quote, value: deedName(a.kind, 'succeeded', C[a.target]?.name ?? a.target),
      ...(a.circumstances ? {circumstances: a.circumstances} : {})}, [a.target, ...watchers]);
    if (concealed || C[a.target]?.kind !== 'npc') continue;
    const unable = !!a.circumstances?.unable;
    // Отказ тому, кто просил о помощи, весит вдвое больше отказа без просьбы.
    const asked = state.intentions.some(i => i.npc === a.target && i.about === actorId && i.mode === 'ask_help' && ['active', 'done'].includes(i.status));
    const k = unable ? 0 : asked ? 1 : 0.5;
    appraisals.push({deed_id: d.id, npc: a.target, role: 'beneficiary', via: 'self', label: unable ? 'understands' : 'disappointed', gratitude: 0, outcome: 'succeeded'});
    if (k) deltas.push({npc: a.target, subject: actorId, delta: {cooperation: -5 * k, sympathy: -4 * k, trust: -2 * k, irritation: 3 * k}});
  }
  // Нападения и публичные унижения (v3.5) и проступки против доверия. Их влияние на отношения уже посчитано реакцией.
  const bad = new Map();
  for (const h of hostile ?? []) {
    const cur = bad.get(h.target) ?? bad.set(h.target, {kind: h.kind, target: h.target, severity: h.severity, level: h.level, observers: []}).get(h.target);
    if (h.severity > cur.severity) Object.assign(cur, {kind: h.kind, severity: h.severity, level: h.level});
    cur.observers.push(h.npc);
  }
  for (const h of bad.values()) add({kind: h.kind, good: false, beneficiary: h.target, outcome: 'succeeded', weight: h.severity, level: h.level,
    value: deedName(h.kind, 'succeeded', C[h.target]?.name ?? h.target)}, h.observers);
  for (const a of acts.filter(x => BREACHES.has(x.kind))) {
    if (records.some(r => r.kind === a.kind && r.beneficiary === a.target)) continue;
    add({kind: a.kind, good: false, beneficiary: a.target, outcome: 'succeeded', weight: ACTS[a.kind].severity, quote: a.quote, value: deedName(a.kind, 'succeeded', C[a.target]?.name ?? a.target)},
      [a.target, ...seenBy(seen => seen.some(x => x.kind === a.kind && x.target === a.target))]);
  }
  for (const d of records.filter(r => !r.good && r.kind !== 'refuse_help')) for (const o of d.observers) if (C[o]?.kind === 'npc')
    appraisals.push({deed_id: d.id, npc: o, role: o === d.beneficiary ? 'beneficiary' : 'witness', via: o === d.beneficiary ? 'self' : 'saw', label: o === d.beneficiary ? 'harmed' : 'condemns', gratitude: 0, outcome: d.outcome});
  return {records, appraisals, deltas: deltas.filter(x => Object.keys(x.delta).length)};
}
const clean = delta => Object.fromEntries(Object.entries(delta).map(([k, v]) => [k, round(v)]).filter(([, v]) => v));

/** Утверждение о поступке для памяти. severity — значимость; good отличает доброе дело от обвинения. */
export function deedClaim(d) {
  return {subject: d.actor, predicate: 'did', value: d.value, ...(d.place ? {place: d.place} : {}), ...(d.slot ? {slot: d.slot} : {}),
    severity: d.weight, concerns: [d.beneficiary], ...(d.good ? {good: true} : {}), deed_id: d.id};
}

/**
 * Связать сказанное с известным поступком: рассказчик передаёт обычное did, а говорящий пересказывает то, что знает.
 * Для NPC — только по его собственной памяти, для игрока — по поступкам, при которых он был.
 */
export function linkClaim({state, mind, speaker, claim}) {
  if (claim.predicate !== 'did' || claim.negated) return claim;
  const same = c => c.deed_id && !c.negated && c.subject === claim.subject && c.value === claim.value && (!claim.slot || claim.slot === c.slot);
  const own = mind.memoriesOf(speaker).findLast(m => same(m.claim));
  if (own) return own.claim;
  if (state.characters[speaker]?.kind !== 'player') return claim;
  const d = (state.deeds ?? []).findLast(x => (x.actor === speaker || x.observers.includes(speaker)) && x.value && same(deedClaim(x)));
  return d ? deedClaim(d) : claim;
}

/**
 * Услышанное о поступке. Одна оценка на поступок и NPC; узнал о большем результате позже — добавляется только разница.
 * Похвала самому себе оценки не создаёт. Возвращает {delta, appraisal} или null.
 */
export function appraiseHeard({state, npc, m, pending, rel}) {
  const c = m.claim;
  if (!c.good || c.negated || c.subject === npc.id) return null;
  const d = c.deed_id ? (state.deeds ?? []).find(x => x.id === c.deed_id) : null;
  // Признание самого совершившего — не похвала себе, только если слушатель сам обнаружил результат, не зная, чей он.
  if (m.source === c.subject && !(d?.found?.[npc.id] && d.beneficiary === npc.id)) return null;
  const outcome = d ? ['partial', 'attempted', 'failed'].find(o => c.value.startsWith(PREFIX[o])) ?? 'succeeded' : 'succeeded';
  const prior = c.deed_id ? pending.get(c.deed_id) ?? d?.appraisals[npc.id] : null;
  const factor = OUTCOME_K[outcome] - (prior ? OUTCOME_K[prior.outcome] : 0);
  if (factor <= 0) return null;
  const beneficiary = (c.concerns ?? [])[0] ?? null;
  const kind = d?.kind ?? 'help';
  // Обстоятельства (корысть, риск) рассказчик слуха не передаёт: слушатель их не знает, движок не раскрывает.
  const a = appraiseGood({npc, role: beneficiary === npc.id ? 'beneficiary' : 'heard', rel, factor: OUTCOME_K[outcome], reliability: m.reliability,
    deed: {kind, weight: c.severity ?? GOOD_WEIGHT[kind], beneficiary, disliked: beneficiary && beneficiary !== npc.id ? relation(state, npc.id, beneficiary).dislike >= 60 : false}});
  const k = (beneficiary === npc.id ? m.reliability : 1) * factor / OUTCOME_K[outcome];
  return {delta: clean(Object.fromEntries(Object.entries(a.delta).map(([x, v]) => [x, v * k]))),
    appraisal: c.deed_id ? {deed_id: c.deed_id, npc: npc.id, role: 'heard', via: 'heard', source: m.source, reliability: m.reliability, label: a.label, gratitude: Math.max(prior?.gratitude ?? 0, a.gratitude), outcome} : null};
}

/** Что обнаружил получатель, не видевший, кто это сделал: результат есть, исполнитель неизвестен, ссылки на поступок нет. */
export const foundClaim = d => { const {deed_id, ...c} = deedClaim(d); return {...c, subject: '?'}; };

/**
 * Подтверждённый исход попытки. Событие, исполнитель, намерение, попытка, результат, обнаружение результата и авторство —
 * разные сведения, и каждый узнаёт только доступное ему:
 *   кто воспринимал сам поступок (deed.observers) и видит исход — знает, чьих это рук дело; его оценка дополняется ровно до той,
 *     какой была бы сразу (исходные новизна, обстоятельства и отношение: подтверждение — не новая услуга);
 *   получатель, который исполнителя не видел, обнаруживает только результат: ни благодарности, ни памяти об авторе;
 *   остальные присутствующие ничего о поступке не узнают.
 * Авторство может установиться позже — признанием или рассказом очевидца (appraiseHeard): оценка применяется один раз.
 */
export function confirmDeed({state, deed, outcome, witnesses}) {
  const after = {...deed, outcome, value: deedName(deed.kind, outcome, state.characters[deed.beneficiary]?.name ?? deed.beneficiary)};
  const appraisals = [], deltas = [], intentions = [], cared = [], here = witnesses.filter(id => state.characters[id]?.kind === 'npc' && state.characters[id].status === 'alive' && state.characters[id].personality);
  const aware = here.filter(id => deed.observers.includes(id));
  for (const id of aware) {
    const npc = state.characters[id];
    const prior = deed.appraisals[id], role = prior?.role ?? (id === deed.beneficiary ? 'beneficiary' : 'witness');
    const factor = OUTCOME_K[outcome] - (prior ? OUTCOME_K[prior.outcome] : 0);
    const a = appraiseGood({npc, deed: {...after, disliked: relation(state, id, deed.beneficiary).dislike >= 60}, role, rel: thenAndNow(prior?.basis, relation(state, id, deed.actor)), factor: OUTCOME_K[outcome],
      novelty: prior?.basis?.novelty ?? 1, clash: !!prior?.basis?.clash});
    appraisals.push({deed_id: deed.id, npc: id, role, via: role === 'beneficiary' ? 'self' : 'saw', label: factor > 0 ? a.label : prior.label, gratitude: Math.max(prior?.gratitude ?? 0, a.gratitude), outcome, ...(prior?.basis ? {basis: prior.basis} : {})});
    if (!(factor > 0)) continue;
    if (role === 'beneficiary' && a.gratitude >= 0.5 && !((prior?.gratitude ?? 0) >= 0.5)) cared.push(id);
    intentions.push(...deedIntentions({state, npc, deed: after, gratitude: a.gratitude, label: a.label, rng: seededRandom(`${state.id}:confirmed:${id}:${deed.id}`)}));
    deltas.push({npc: id, subject: deed.actor, delta: clean(Object.fromEntries(Object.entries(a.delta).map(([k, v]) => [k, v * factor / OUTCOME_K[outcome]])))});
  }
  const found = OUTCOME_K[outcome] > OUTCOME_K.attempted && here.includes(deed.beneficiary) && !aware.includes(deed.beneficiary) && !deed.found?.[deed.beneficiary] ? [deed.beneficiary] : [];
  return {deed: after, appraisals, intentions, aware, found, cared, deltas: deltas.filter(x => Object.keys(x.delta).length)};
}

/**
 * Намерения из оценки поступка: поблагодарить, ответить добром, рассказать о человеке хорошее. Возникают не всегда —
 * по мере благодарности и характера; холодный, обиженный или скрытный может промолчать.
 */
export function deedIntentions({state, npc, deed, gratitude, label, rng}) {
  if (!deed.good || !(gratitude > 0) || deed.actor === npc.id) return [];
  const T = npc.personality.temperament, cog = npc.personality.cognition ?? {gossip: 0.3, discretion: 0.5};
  const r = relation(state, npc.id, deed.actor), actor = state.characters[deed.actor], out = [];
  const [a, b, c] = [rng(), rng(), rng()]; // всегда три броска: исход одного намерения не сдвигает другие
  if (activeDecisions(state, npc.id, deed.actor).some(d => BLOCKING.has(d.kind))) return [];
  const own = deed.beneficiary === npc.id;
  const player = actor?.kind === 'player';
  const basis = {sympathy: round(r.sympathy, 1), attraction: round(r.attraction, 1), trust: round(r.trust, 1), resentment: round(r.resentment, 1)};
  const mk = (kind, mode, priority) => out.push(player ? {npc: npc.id, kind: 'contact_player', about: deed.actor, priority, disclosure: 'message', mode, basis, deed_id: deed.id}
    : {npc: npc.id, kind, about: deed.actor, priority, deed_id: deed.id});
  if (own && ['grateful', 'warmed'].includes(label) && a < gratitude * (0.5 + 0.5 * T.warmth)) mk('thank', 'thank', 2);
  if (own && label === 'grateful' && deed.weight >= 3 && b < gratitude * 0.5 * (0.5 + r.cooperation / 100)) mk('repay', 'offer_help', 2);
  if (['grateful', 'approves'].includes(label) && c < Math.max(gratitude, 0.3) * (0.3 + 0.7 * cog.gossip) * (1 - 0.5 * cog.discretion))
    out.push({npc: npc.id, kind: 'pass_praise', about: deed.actor, priority: 1, deed_id: deed.id});
  return out;
}

/** Применение (редьюсер): записи поступков и оценки. */
export function applyDeeds(state, {records = [], appraisals = [], found = []}) {
  if (records.length) { state.deeds ??= []; for (const r of records) state.deeds.push({...r, appraisals: {}}); }
  for (const {deed_id, npc, ...a} of appraisals) {
    const d = (state.deeds ?? []).find(x => x.id === deed_id);
    if (d) d.appraisals[npc] = {...a, at_turn_seq: state.turn_seq};
  }
  for (const {deed_id, npc, at_ms, turn_id} of found) { const d = (state.deeds ?? []).find(x => x.id === deed_id); if (d) (d.found ??= {})[npc] = {at_ms, turn_id}; }
}
