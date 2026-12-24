// Расчёт социальной реакции одного NPC. Чистые функции: вход — состояние, личность,
// воспринятые акты и секретный генератор; выход — предложенные последствия.
// Решение принимается ДО художественного повествования и затем запечатывается.
import {ACTS, ACTION_LABELS, CONSENT_ACTS, PHYSICAL, REACTION_AS_ACT, REACTION_LABELS} from '../model/acts.js';
import {activeDecisions, addDelta, attachment, isAlive, isNpc, pairHistory, relation} from './state.js';
import {clamp, round} from '../util.js';
import {isV35, isV36, seqSince} from '../lite/rules.js';
import {APPRAISED_ELSEWHERE, GOOD_DEEDS, VISIBLE_DEEDS} from '../lite/deeds.js';
import {CLOSENESS_ACTS, HEART_ACTS} from '../lite/courtship.js';

const CONFIRMED = new Set(['succeeded', 'partial']);

const HUMILIATING = new Set(['mock', 'insult', 'provoke', 'touch_unwanted', 'spit', 'strike', 'shove', 'tease']);
const SOCIAL_BLOCKING = new Set(['no_contact', 'relationship_ended', 'conversation_ended']);
// Явный ответ NPC: после него продолжение — это уже игнорирование отказа или предупреждения.
export const EXPLICIT = new Set(['refuse', 'warn', 'confront', 'end_conversation', 'withdraw', 'physical_resistance', 'irritation',
  'stop_cooperation', 'break_relationship', 'call_help']);
const SERVICE_STOPPING = new Set(['refuse', 'end_conversation', 'withdraw', 'stop_cooperation', 'break_relationship', 'physical_resistance', 'confront', 'call_help']);
const hostileKinds = kinds => (kinds ?? []).some(k => (ACTS[k]?.severity ?? 0) >= 2);

/*
 * v3.5, правка Б1 (только lite-3.5): уровень тяжести агрессии хода для адресата — до выбора реакции.
 *  A0 — словесное без угрозы; A1 — угроза, вызов, вторжение в пространство, преграждение;
 *  A2 — толчок, плевок, нежелательное прикосновение; A3 — удар, а также A2, совершённое публично и унижающее.
 */
export const AGGRESSION = Object.freeze({A1: new Set(['threaten', 'challenge', 'invade_space', 'block_path']), A2: new Set(['shove', 'spit', 'touch_unwanted']), A3: new Set(['strike'])});
/** Мирные ответы — при A2 и выше недоступны. */
export const PEACEFUL = Object.freeze(new Set(['ignore', 'comply', 'irritation', 'warn', 'refuse', 'end_conversation', 'stop_cooperation', 'break_relationship']));
export function aggressionLevel(kinds, {isPublic = false} = {}) {
  let level = 0;
  for (const k of kinds) {
    if (AGGRESSION.A3.has(k)) level = Math.max(level, 3);
    else if (AGGRESSION.A2.has(k)) level = Math.max(level, isPublic && HUMILIATING.has(k) ? 3 : 2);
    else if (AGGRESSION.A1.has(k)) level = Math.max(level, 1);
  }
  return level;
}
/*
 * v3.5, правка В1 (только lite-3.5): поступок, который становится сведением без facts рассказчика.
 * Порог — нападение A2 и выше (толчок, плевок, нежелательное прикосновение, удар) или унижение публично при свидетелях.
 * Оскорбление наедине и угроза (A1) сведением о поступке не становятся.
 */
export function deedOf(kinds, {isPublic = false} = {}) {
  const level = aggressionLevel(kinds, {isPublic});
  const humiliation = isPublic && kinds.some(k => HUMILIATING.has(k) && (ACTS[k]?.severity ?? 0) >= 2);
  if (level < 2 && !humiliation) return null;
  const kind = [...kinds].sort((a, b) => (ACTS[b]?.severity ?? 0) - (ACTS[a]?.severity ?? 0) || a.localeCompare(b))[0];
  return {kind, kinds: [...new Set(kinds)].sort(), level, severity: Math.max(...kinds.map(k => ACTS[k]?.severity ?? 0))};
}
/** Свидетельская базовая оценка нападения (правка В3): A2 — 6, A3 — 10; далеко — половина; ответный удар — треть. */
export const WITNESS_BASE = Object.freeze({2: 6, 3: 10, far: 0.5, provoked: 1 / 3});

/** Сила относительно обидчика: 0..1, 0,5 — равные (у кого поля нет — 0,5). */
const physique = c => c?.personality?.physique ?? 0.5;
export const relativeStrength = (npc, actor) => clamp(0.5 + physique(npc) - physique(actor), 0, 1);

/**
 * Ответ адресата на нападение (A2 и выше): только драка или самооборона, зов на помощь (если помощь есть), уход;
 * при A2 — ещё конфронтация. Веса — из личности: напористость, вспыльчивость, импульсивность — к драке;
 * сдержанность и боязнь — от неё; сила относительно обидчика — к драке и от бегства.
 */
export function assaultFits({p, level, strength, fear, help}) {
  const T = p.temperament, flee = 1 - strength;
  const fit = {
    physical_resistance: (0.35 + 0.35 * T.assertiveness + 0.2 * T.volatility + 0.1 * T.impulsivity) * (1 - 0.75 * p.restraint.physical)
      * (0.4 + 1.2 * strength) * (1 - 0.6 * fear) * (level >= 3 ? 1.2 : 1),
    withdraw: (0.3 + 0.4 * (1 - T.assertiveness)) * (0.4 + 1.2 * flee) * (1 + fear)
  };
  if (help) fit.call_help = (0.3 + 0.4 * (1 - T.assertiveness)) * (0.4 + 1.2 * flee) * (1 + fear);
  if (level === 2) fit.confront = 0.6 + 0.4 * T.assertiveness;
  return fit;
}

/**
 * v3.2: возможности сцены, заданные доверенным слоем мира (set_scene). Ничего не придумывается:
 * персонал — только присутствующие с role 'staff', выходы — scene.exits, внешняя помощь — scene.help.
 */
export function sceneAffordances(state, npcId, actorId) {
  const sc = state.scene;
  const me = sc.present.find(p => p.id === npcId);
  const staff = sc.present.filter(p => p.id !== npcId && p.id !== actorId && p.role === 'staff' && isNpc(state.characters[p.id]) && isAlive(state.characters[p.id]))
    .map(p => ({to: p.id, kind: 'staff'}));
  const declared = (sc.help ?? []).filter(h => h.id !== npcId && h.id !== actorId).map(h => ({to: h.id ?? null, label: h.label, kind: 'declared'}));
  return {staff: me?.role === 'staff', exits: sc.exits ?? [], help: [...staff, ...declared]};
}
/** Склонность звать на помощь: из личности, если задана; иначе выводится из темперамента (не единое число). */
const callHelpTendency = p => p.reaction_tendencies.call_help ?? round(0.6 * (1 - p.temperament.assertiveness) + 0.2 * (1 - p.conflict_tolerance), 3);

/**
 * Повторы в текущей сцене: сколько раз действующий уже был враждебен, сколько явных ответов NPC
 * проигнорировано и какие реакции уже были испробованы против продолжающейся враждебности.
 */
export function sceneRepeats(hist, sceneSeq, sinceSeq = Infinity) {
  const here = hist.interactions.filter(i => (i.scene_seq === sceneSeq || i.turn_seq >= sinceSeq) && hostileKinds(i.acts));
  const tried = {};
  for (const i of here) tried[i.reaction] = (tried[i.reaction] ?? 0) + 1;
  return {hostile: here.length, signals: here.filter(i => EXPLICIT.has(i.reaction)).length, tried};
}

/** v3.6: переоткрытая сцена — не новая жизнь: враждебное за последние полчаса помнится и в ней. */
const EPISODE_MS = 30 * 60_000;
/** v3.6: то же самое, повторённое за двое суток, действует всё слабее; ссора между повторами даёт словам новый смысл. */
const FADE_MS = 48 * 3_600_000;
export function fadeOf(state, hist, kind) {
  const since = seqSince(state, FADE_MS), last = hist.interactions.findLastIndex(i => hostileKinds(i.acts));
  return 1 / (1 + hist.interactions.slice(last + 1).filter(i => i.turn_seq >= since && (i.acts ?? []).includes(kind)).length);
}
/** v3.6: возмещения, между которыми прошло время, — разные; десять сцен за одну минуту — одно. */
const AMENDS_GAP_MS = 8 * 3_600_000;
function amendsCount(state, list) {
  const when = seq => { const t = state.turns[state.turn_order.find(k => state.turns[k].seq === seq)]; return t?.started_ms ?? state.clock.social_ms ?? 0; };
  let n = 0, last = -Infinity;
  for (const at of list.map(r => when(r.turn_seq)).sort((a, b) => a - b)) if (at - last >= AMENDS_GAP_MS) { n++; last = at; }
  return n;
}

/** Исполняемые действия, которые следуют из выбранной реакции, — только в пределах возможностей сцены. */
export function actionsFor({npcId, actorId, reaction, aff, role}) {
  const out = [];
  const leave = role === 'witness' ? reaction === 'leave' : reaction === 'withdraw';
  if (leave) {
    // Персонал на смене не покидает рабочее место: он отходит. Уйти совсем можно только через заданный выход.
    if (aff.exits.length && !aff.staff) out.push({kind: 'leave_scene', npc: npcId, because_of: actorId, via: aff.exits[0]});
    else out.push({kind: 'step_away', npc: npcId, because_of: actorId});
  }
  if (role === 'target' && aff.staff && ['end_conversation', 'stop_cooperation', 'withdraw', 'physical_resistance', 'break_relationship'].includes(reaction)) {
    out.push({kind: 'stop_service', npc: npcId, subject: actorId});
  }
  if (reaction === 'call_help') {
    const h = aff.help[0];
    // Попытка, а не результат: придёт ли помощь, движок не решает.
    out.push({kind: 'call_for_help', npc: npcId, about: actorId, to: h?.to ?? null, to_label: h?.label ?? null, outcome: 'attempted'});
  }
  return out.map(a => ({...a, label: ACTION_LABELS[a.kind]}));
}

function pick(candidates, tendencies, rng, impulsivity) {
  let best = null;
  for (const [kind, fit] of Object.entries(candidates)) {
    if (!(fit > 0)) continue;
    const noise = (rng() - 0.5) * (0.15 + 0.25 * impulsivity);
    const score = fit * (0.2 + (tendencies[kind] ?? 0)) + noise;
    if (!best || score > best.score) best = {kind, score: round(score, 4), fit: round(fit, 3)};
  }
  return best;
}

export function decisionReopen(p, permanent) {
  return {
    permanent,
    min_amends_scenes: 1 + Math.round(4 * p.grudge.holds),
    max_resentment: round(15 + 35 * p.grudge.forgiveness),
    min_trust: round(10 + 30 * (1 - p.grudge.forgiveness))
  };
}

/** Пересмотр устойчивых решений: только по основаниям из личности, не по подарку или броску убеждения. */
export function reconsider({state, npc, actorId, rel, rng, turnSeq, sceneSeq, newRepairs}) {
  const p = npc.personality;
  const revoked = [], kept = [];
  const repairs = [...pairHistory(state, npc.id, actorId).repairs, ...newRepairs];
  for (const d of activeDecisions(state, npc.id, actorId)) {
    if (d.kind === 'conversation_ended') { kept.push({id: d.id, why: 'разговор в этой сцене уже прекращён'}); continue; }
    if (d.reopen.permanent) { kept.push({id: d.id, why: 'решение окончательное для этой личности'}); continue; }
    const amends = repairs.filter(r => r.kind === 'make_amends' && r.turn_seq > d.created_turn_seq), byScene = new Set(amends.map(r => r.scene_seq)).size;
    const amendScenes = isV36(state) ? Math.min(byScene, amendsCount(state, amends)) : byScene;
    const unmet = [];
    if (amendScenes < d.reopen.min_amends_scenes) unmet.push(`нужны реальные возмещения в ${d.reopen.min_amends_scenes} разных сценах (есть ${amendScenes})`);
    if (rel.resentment > d.reopen.max_resentment) unmet.push(`обида ${rel.resentment} выше порога ${d.reopen.max_resentment}`);
    if (rel.trust < d.reopen.min_trust) unmet.push(`доверие ${rel.trust} ниже порога ${d.reopen.min_trust}`);
    if (unmet.length) { kept.push({id: d.id, why: unmet.join('; ')}); continue; }
    const roll = rng();
    if (roll < p.grudge.forgiveness) revoked.push({id: d.id, why: 'основания выполнены, личность допускает пересмотр', turn_seq: turnSeq, scene_seq: sceneSeq});
    else kept.push({id: d.id, why: 'основания выполнены, но персонаж не готов изменить решение'});
  }
  return {revoked, kept};
}

export function appraiseTarget({state, npc, actorId, acts, rng, turnSeq, audience, flirt = null}) {
  const p = npc.personality, T = p.temperament;
  const rel = relation(state, npc.id, actorId);
  const hist = pairHistory(state, npc.id, actorId);
  const priorDecisions = activeDecisions(state, npc.id, actorId);
  const blocked = priorDecisions.some(d => SOCIAL_BLOCKING.has(d.kind));
  const noCoop = priorDecisions.some(d => d.kind === 'no_cooperation' || d.kind === 'relationship_ended');
  const isPublic = state.scene.publicness === 'public' && audience > 0;
  const reasons = [], deltas = {}, triggers = new Set(), boundaryUpdates = [], repairs = [];
  let pressure = 0, positive = 0, physical = false, fearHit = 0, permanentHit = false, selfDefense = false, request = false;
  const violated = [];
  const seenBoundaries = new Set();
  const actPressures = [];
  let publicFactor = 1;
  const before = {...rel};
  const v36 = isV36(state);
  const rep = sceneRepeats(hist, state.clock.scene_seq, v36 ? seqSince(state, EPISODE_MS) : undefined);
  const aff = sceneAffordances(state, npc.id, actorId);
  const counted = new Set(), fade = {};

  for (const act of acts) {
    const def = ACTS[act.kind];
    // v3.6: пять извинений подряд в одном сообщении — одно извинение. Враждебное складывается, как и прежде.
    if (v36 && def.severity === 0 && !def.needsConsent) {
      if (counted.has(act.kind)) continue;
      counted.add(act.kind); fade[act.kind] = fadeOf(state, hist, act.kind);
    }
    if (def.repair) repairs.push({kind: act.kind, turn_seq: turnSeq, scene_seq: state.clock.scene_seq, check_success: act.check_success === true});
    if (def.needsConsent) request = true;
    if (def.positive) positive += 1;
    if (def.physical) physical = true;
    if (act.kind === 'strike' || act.kind === 'shove') { selfDefense = true; triggers.add('attacked'); }
    if (act.kind === 'threaten') triggers.add('threatened');
    if (['betray', 'break_promise', 'reveal_secret', 'lie_exposed'].includes(act.kind)) triggers.add('betrayed');
    if (v36 ? GOOD_DEEDS.has(act.kind) && CONFIRMED.has(act.outcome) : act.kind === 'help' || act.kind === 'defend') triggers.add('helped');
    if (act.kind === 'apology') triggers.add('apologized_to');
    let sev = def.severity;
    if (['tease', 'joke', 'flirt', 'mock'].includes(act.kind)) {
      sev *= clamp(1 + (rel.resentment + rel.dislike * 0.5 - rel.sympathy * 0.5 - rel.trust * 0.3 - rel.attraction * 0.3) / 100, 0.3, 2);
    }
    // v3.6: внимание тяготит, только если этому человеку оно неприятно.
    if (v36 && ['flirt', 'confess_feelings'].includes(act.kind)) sev = {wary: 1, repelled: 2}[flirt] ?? 0;
    let priorMax = 0;
    for (const b of p.boundaries) {
      if (!b.acts.includes(act.kind) || seenBoundaries.has(b.id)) continue;
      seenBoundaries.add(b.id);
      const bh = hist.boundary[b.id] ?? {violations: 0, warnings: 0};
      sev += b.severity * (1 + 0.6 * bh.violations);
      if (bh.warnings > 0) {
        sev += 1.5 * bh.warnings;
        reasons.push(`граница «${b.id}» уже была обозначена ${bh.warnings} раз(а), нарушение повторяется`);
      } else reasons.push(`нарушена личная граница «${b.id}»`);
      priorMax = Math.max(priorMax, bh.violations);
      violated.push({boundary: b, prior: bh});
      triggers.add('boundary_violated');
    }
    for (const v of p.values) {
      if (v36 && act.kind === 'refuse_help' && act.circumstances?.unable) continue; // помочь было невозможно — ценность не нарушена
      if (v.violated_by.includes(act.kind)) { sev += 2 * v.weight; reasons.push(`действие противоречит ценности «${v.id}»`); }
      if (v.upheld_by.includes(act.kind)) positive += v.weight;
    }
    for (const f of p.fears) if (f.triggers.includes(act.kind)) fearHit = Math.max(fearHit, f.weight);
    if (isPublic && def.severity >= 1 && HUMILIATING.has(act.kind)) {
      publicFactor = 1 + p.reputation_sensitivity * 0.8;
      triggers.add('humiliated_publicly');
      if (p.reputation_sensitivity >= 0.5) reasons.push('это происходит публично, при свидетелях');
    }
    if (p.grudge.permanent_on.includes(act.kind)) permanentHit = true;
    actPressures.push(sev);

    // Изменение измерений отношения: направление из акта, сила из личности и истории.
    const repeat = 1 + 0.5 * priorMax;
    // v3.6: сколько стоят поступок и обещание, решает оценка (lite/deeds.js, lite/obligations.js), а не сам факт акта.
    for (const [dim, base] of v36 && (APPRAISED_ELSEWHERE.has(act.kind) || HEART_ACTS.has(act.kind)) ? [] : Object.entries(def.effects)) {
      let k = base * (fade[act.kind] ?? 1);
      if (base < 0 || ['irritation', 'resentment', 'dislike', 'fear'].includes(dim)) k *= repeat;
      if (dim === 'resentment') k *= 0.5 + p.grudge.holds;
      if (dim === 'irritation') k *= 0.5 + T.volatility;
      if (dim === 'fear') k *= 1.2 - T.assertiveness;
      if (dim === 'sympathy' && base > 0) k *= clamp(1 - rel.resentment / 100, 0.1, 1);
      if (dim === 'trust' && base < 0) k *= 1 + rel.trust / 100; // чем выше доверие, тем глубже падение
      if (isPublic && base < 0 && dim === 'respect') k *= 1 + p.reputation_sensitivity * 0.5;
      addDelta(deltas, npc.id, actorId, dim, k);
    }
    if (fearHit) addDelta(deltas, npc.id, actorId, 'fear', 8 * fearHit);
    if (violated.length && act.kind !== 'tease') addDelta(deltas, npc.id, actorId, 'safety', -3 * (1 + priorMax));
  }

  // Восстановительные акты: их эффект зависит от личности и истории, но не отменяет решений сам по себе.
  for (const r of repairs) {
    const holdsK = 1 - p.grudge.holds, f = fade[r.kind] ?? 1;
    if (r.kind === 'apology') {
      addDelta(deltas, npc.id, actorId, 'irritation', -10 * T.warmth * p.grudge.forgiveness * f);
      addDelta(deltas, npc.id, actorId, 'resentment', -6 * p.grudge.forgiveness * holdsK * f);
      reasons.push('извинение принято к сведению; доверие от слов не восстанавливается');
    } else if (r.kind === 'gift') {
      if (rel.resentment >= 40 || p.preferences.dislikes.includes('gifts_as_bribes')) {
        addDelta(deltas, npc.id, actorId, 'irritation', 4);
        reasons.push('подарок воспринят как попытка откупиться');
      } else if (!v36) addDelta(deltas, npc.id, actorId, 'sympathy', 3); // v3.6: подарок оценивает courtship.js, повтор — слабее
    } else if (r.kind === 'make_amends') {
      addDelta(deltas, npc.id, actorId, 'resentment', -12 * p.grudge.forgiveness * f);
      addDelta(deltas, npc.id, actorId, 'trust', 3 * f);
      reasons.push('конкретное возмещение учтено');
    } else if (r.kind === 'persuade') {
      addDelta(deltas, npc.id, actorId, 'cooperation', r.check_success ? 3 * f : 0);
      if (r.check_success) reasons.push('успешный бросок убеждения влияет только на тон, не на принятые решения');
    }
  }

  // Давление хода: самый тяжёлый акт полностью, остальные частично; публичность — один раз.
  actPressures.sort((a, b) => b - a);
  pressure = actPressures.length ? (actPressures[0] + 0.3 * actPressures.slice(1).reduce((x, y) => x + y, 0)) * publicFactor : 0;
  // Повтор в той же сцене: давление растёт с каждым повтором, а не начинается заново.
  if (pressure > 0 && rep.hostile) {
    pressure *= 1 + 0.25 * rep.hostile;
    reasons.push(`враждебность в этой сцене повторяется (${rep.hostile + 1}-й раз)`);
  }
  const accumulated = rel.irritation / 20 + rel.resentment / 25 + rel.dislike / 40;
  const tolerance = 3 * Math.max(0.5, 1 + 4 * p.conflict_tolerance + 3 * T.patience - 2 * T.volatility);
  const ratio = (pressure + (pressure > 0 ? accumulated : 0)) / tolerance;
  const warningsGiven = violated.reduce((m, v) => Math.max(m, v.prior.warnings), 0);
  // Действовать можно, когда по какой-либо границе исчерпан индивидуальный запас предупреждений
  // либо давление чрезмерно для этой личности (импульсивные срываются раньше).
  // Проигнорированные явные ответы (отказ, предупреждение, раздражение): терпение у каждого своё.
  const signalsBefore = 1 + Math.round(2 * T.patience);
  const ignoredSignals = pressure > 0 && rep.signals >= signalsBefore;
  if (pressure > 0 && rep.signals) reasons.push(`прежние ответы (${rep.signals}) проигнорированы`);
  const canAct = violated.length
    ? violated.some(v => v.prior.warnings >= v.boundary.warnings_before_action) || ratio >= 3.2 - T.impulsivity || ignoredSignals
    : ratio >= 1.2 || blocked && pressure > 0 || ignoredSignals;
  const resentmentAfter = rel.resentment + (Object.values(deltas)[0]?.delta.resentment ?? 0);
  const bond = before.sympathy >= 60 || (v36 ? Math.max(before.romance ?? 0, before.love ?? 0, before.attachment ?? 0) : before.attraction) >= 50 || attachment(npc, actorId) >= 0.5;
  const hostile = pressure > 0;
  // v3.5, правка Б1: уровень агрессии; в сцене он не падает — после A2+ того же обидчика враждебный ход не ниже A2.
  let level = null;
  if (isV35(state)) {
    level = aggressionLevel(acts.map(a => a.kind), {isPublic});
    const before2 = hist.interactions.some(i => i.scene_seq === state.clock.scene_seq && aggressionLevel(i.acts ?? []) >= 2);
    if (hostile && before2 && level < 2) { level = 2; reasons.push('после нападения в этой сцене враждебность — продолжение драки'); }
    if (level >= 2) reasons.push(`нападение (уровень A${level}): мирный ответ невозможен`);
  }

  const fit = {};
  if (blocked && !hostile) {
    // Решение уже принято: вежливость, подарок или убеждение не возвращают разговор.
    fit.refuse = 1; fit.ignore = 0.6 + 0.4 * (1 - T.warmth); fit.withdraw = 0.5; fit.end_conversation = 0.5;
    reasons.push('ранее принятое решение о прекращении общения остаётся в силе');
  } else if (!hostile) {
    if (request && noCoop) { fit.refuse = 1; reasons.push('сотрудничество прекращено ранее'); }
    else if (request && rel.cooperation < 30) { fit.refuse = 0.9; fit.comply = 0.3; reasons.push('недостаточная готовность сотрудничать'); }
    else { fit.comply = 1; fit.ignore = rel.dislike > 40 ? 0.6 : 0.1; }
    if (repairs.length && (rel.resentment >= 30 || rel.irritation >= 40)) { fit.refuse = Math.max(fit.refuse ?? 0, 0.6 + 0.4 * p.grudge.holds); fit.comply = (fit.comply ?? 0) * p.grudge.forgiveness; }
  } else {
    fit.ignore = ratio < 0.6 ? 0.8 : ratio < 1 ? 0.3 * T.patience : 0;
    fit.irritation = ratio >= 0.4 && ratio < 2 ? 0.6 : ratio > 0 ? 0.15 : 0;
    fit.refuse = violated.length && warningsGiven === 0 ? 1 : ratio >= 0.3 && ratio < 1.5 ? 0.4 : 0;
    fit.warn = violated.length && warningsGiven >= 1 && !canAct ? 1.1 : violated.length && warningsGiven === 0 ? 0.35 : 0;
    if (canAct) {
      fit.withdraw = 0.7 * (1 - 0.5 * T.assertiveness) + 0.3 * fearHit;
      fit.end_conversation = 0.8;
      fit.confront = 0.6 + 0.4 * T.assertiveness;
      fit.physical_resistance = physical ? 1.2 * (1 - p.restraint.physical) : ratio > 2.5 && triggers.has('threatened') ? 0.4 * (1 - p.restraint.physical) : 0;
      if (selfDefense) fit.physical_resistance = Math.max(fit.physical_resistance, 0.9 * (1 - 0.6 * p.restraint.physical));
      if (aff.help.length) fit.call_help = 0.5 + 0.3 * fearHit;
      fit.stop_cooperation = before.cooperation > 20 && resentmentAfter >= 35 ? 0.7 : 0;
      fit.break_relationship = bond && resentmentAfter >= 50 ? 0.8 : bond && (permanentHit || triggers.has('betrayed')) ? 0.9 : 0;
      fit.ignore = 0; fit.refuse = 0.2;
    } else if (ratio >= 1) {
      fit.confront = 0.3 * T.assertiveness;
    }
    if (triggers.has('betrayed')) fit.stop_cooperation = Math.max(fit.stop_cooperation ?? 0, 0.8);
    // Реакция, уже испробованная против продолжающейся враждебности, теряет вес («не помогло»), но не запрещена:
    // несколько словесных ответов подряд возможны, бесконечный выбор одного и того же по весу — нет.
    for (const k of Object.keys(fit)) if (rep.tried[k]) fit[k] *= 0.55 ** rep.tried[k];
  }
  if (level >= 2) {
    // Правка Б1: мирные ветви исключены; «не помогло» ослабляет только словесный ответ — драка и зов на помощь от повторов не слабеют.
    for (const k of Object.keys(fit)) delete fit[k];
    Object.assign(fit, assaultFits({p, level, strength: relativeStrength(npc, state.characters[actorId]), fear: Math.max(fearHit, (rel.fear ?? 0) / 100), help: aff.help.length > 0}));
    if (fit.confront && rep.tried.confront) fit.confront *= 0.55 ** rep.tried.confront;
  }
  const chosen = pick(fit, {...p.reaction_tendencies, call_help: callHelpTendency(p)}, rng, T.impulsivity) ?? {kind: 'ignore', score: 0, fit: 0};
  const reaction = chosen.kind;

  // Учёт границ: если NPC явно отказал/предупредил/ответил, следующее нарушение — это игнорирование отказа.
  const explicit = EXPLICIT.has(reaction);
  for (const v of violated) {
    boundaryUpdates.push({npc: npc.id, subject: actorId, boundary: v.boundary.id, violations: 1, warnings: explicit ? 1 : 0});
  }

  // Устойчивые решения.
  const decisions = [];
  const totalViolations = Object.values(hist.boundary).reduce((s, b) => s + b.violations, 0) + violated.length;
  const permanent = permanentHit || p.grudge.holds >= 0.85;
  const mk = (kind, scope) => ({kind, npc: npc.id, subject: actorId, scope, reopen: decisionReopen(p, scope === 'scene' ? false : permanent)});
  const hasDurable = kind => priorDecisions.some(d => d.kind === kind);
  if (['end_conversation', 'withdraw', 'physical_resistance', 'break_relationship'].includes(reaction) && !hasDurable('conversation_ended')) {
    decisions.push(mk('conversation_ended', 'scene'));
  }
  if ((reaction === 'end_conversation' || reaction === 'withdraw' || reaction === 'physical_resistance')
    && p.grudge.holds >= 0.5 && (totalViolations >= 2 || resentmentAfter >= 40) && !hasDurable('no_contact')) decisions.push(mk('no_contact', 'durable'));
  if (reaction === 'stop_cooperation' && !hasDurable('no_cooperation')) decisions.push(mk('no_cooperation', 'durable'));
  if (reaction === 'break_relationship' && !hasDurable('relationship_ended')) {
    decisions.push(mk('relationship_ended', 'durable'));
    if (!hasDurable('no_cooperation') && before.cooperation > 20) decisions.push(mk('no_cooperation', 'durable'));
  }

  const actions = actionsFor({npcId: npc.id, actorId, reaction, aff, role: 'target'});
  if (actions.some(a => a.kind === 'stop_service') && !hasDurable('no_service')) decisions.push(mk('no_service', 'scene'));
  if (actions.some(a => a.kind === 'leave_scene') && !hasDurable('conversation_ended') && !decisions.some(d => d.kind === 'conversation_ended')) decisions.push(mk('conversation_ended', 'scene'));

  // Ответы на просьбы: у каждого акта, требующего согласия, свой исход. Согласие на одно не есть согласие на другое.
  const relAfter = applyRel(rel, deltas);
  const answers = [];
  const hostileOther = acts.some(a => !CONSENT_ACTS[a.kind] && ACTS[a.kind].severity >= 2);
  // Ранее принятое решение (прекращённый разговор, обслуживание, сотрудничество) простой просьбой не отменяется.
  const stoppedBefore = blocked || noCoop || priorDecisions.some(d => d.kind === 'no_service');
  for (const [i, act] of acts.entries()) {
    const kind = CONSENT_ACTS[act.kind];
    if (!kind) continue;
    const why = [];
    if (stoppedBefore) why.push(`ранее принятое решение в силе: ${priorDecisions.map(d => d.kind).join(', ')}`);
    if (decisions.some(d => SOCIAL_BLOCKING.has(d.kind))) why.push('прекращает общение в этом ходе');
    if (kind === 'service') {
      if (actions.some(a => a.kind === 'stop_service' || a.kind === 'leave_scene')) why.push('прекращает обслуживание сейчас');
      if (SERVICE_STOPPING.has(reaction) && hostileOther) why.push(`его ответ на ход — «${REACTION_LABELS[reaction]}»`);
      // Готовность выполнить просьбу: сотрудничество за вычетом накопленной обиды и раздражения (оскорбления сами
      // сотрудничество не меняют, но после них человеку не хочется помогать).
      const willing = round(relAfter.cooperation - 0.5 * relAfter.resentment - 0.25 * relAfter.irritation, 1);
      if (willing < 30) why.push(`готовность помочь ${willing} ниже 30 (сотрудничество ${round(relAfter.cooperation, 1)}, обида ${round(relAfter.resentment, 1)}, раздражение ${round(relAfter.irritation, 1)})`);
    } else {
      const close = (relAfter.trust >= 60 && relAfter.sympathy >= 60) || (v36 ? relAfter.attachment ?? 0 : relAfter.attraction) >= 40 || attachment(npc, actorId) >= 0.5;
      if (!close) why.push('недостаточно близки для личной просьбы');
      if (hostileOther) why.push('в том же ходе прозвучала враждебность');
    }
    answers.push({act_index: i, act: act.kind, consent: kind, quote: act.quote, outcome: why.length ? 'declined' : 'granted',
      reasons: why.length ? why : [kind === 'service' ? 'готов выполнить просьбу' : 'достаточно близки и расположен(а)']});
  }
  // Ответ, противоречащий исходам просьб, исправляется: «соглашается» не может стоять рядом с отказом во всём.
  let main = reaction;
  if (answers.length && main === 'comply' && answers.every(a => a.outcome === 'declined')) main = 'refuse';
  if (answers.length && main === 'refuse' && answers.every(a => a.outcome === 'granted')) main = 'comply';
  // Только просьбы и без устойчивых действий — ответ целиком выражен исходами просьб.
  // v3.6: предложения близости, ответы на них и слова о чувствах решает courtship.js — «соглашается» от общей реакции рядом с ними было бы ложью.
  const hearts = v36 ? acts.filter(a => CLOSENESS_ACTS.has(a.kind) || ['flirt', 'confess_feelings'].includes(a.kind)).length : 0;
  const answersOnly = (hearts ? true : answers.length === acts.length) && ['comply', 'refuse', 'ignore'].includes(main) && !actions.length && !decisions.length;

  const intentions = goalIntentions({npc, triggers, about: actorId, rng});
  return {
    npc: npc.id, role: 'target', subject: actorId, reaction: main, label: REACTION_LABELS[main],
    score: chosen.score, ratio: round(ratio, 3), tolerance: round(tolerance, 3), can_act: canAct, ...(level !== null ? {aggression: level} : {}),
    reasons: [...new Set(reasons)], deltas: Object.values(deltas), boundary_updates: boundaryUpdates,
    decisions, repairs, triggers: [...triggers], intentions, actions, answers, answers_only: answersOnly,
    repeats: {hostile: rep.hostile, ignored_signals: rep.signals, tried: rep.tried}
  };
}

function applyRel(rel, deltas) {
  const d = Object.values(deltas)[0]?.delta ?? {};
  const out = {...rel};
  for (const [k, v] of Object.entries(d)) out[k] = clamp((out[k] ?? 0) + v, 0, 100);
  return out;
}

export function goalIntentions({npc, triggers, about, rng}) {
  const out = [];
  for (const g of npc.personality.goal_triggers) {
    if (!triggers.has(g.on)) continue;
    const roll = rng();
    if (g.weight >= 0.5 || roll < g.weight) {
      out.push({npc: npc.id, kind: g.intention, about, priority: 1 + Math.round(4 * g.weight), origin: g.on});
    }
  }
  const unique = new Map(out.map(i => [i.kind + ':' + i.about, i]));
  return [...unique.values()];
}

/**
 * v3.4: слышимость реплики для одного слушателя. Громкость и адресат задаёт интерпретация хода (volume, адресат —
 * цель акта или fact.to); без них — прежнее правило (рядом или тихо вокруг — слышно). Адресат шёпота и тихой речи
 * слышит её; посторонний — только рядом и только случайно (естественное подслушивание): шанс зависит от шума,
 * громкости и внимательности самого слушателя (любопытство). Далеко шёпот и тихую речь не слышно.
 */
export const EAVESDROP = Object.freeze({quiet: 0.45, whisper: 0.12});
export function audible({state, presence, volume, addressee, rng, witness}) {
  const noise = state.scene.noise;
  const near = presence.distance === 'near';
  if (!volume || volume === 'normal') return near || noise < 0.5;
  if (volume === 'loud') return near || noise < 0.9;
  if (addressee && presence.id === addressee) return near;
  if (!near || !rng) return false;
  const attention = 0.5 + 0.5 * (witness?.personality?.cognition?.curiosity ?? 0.5);
  return rng() < EAVESDROP[volume] * (1 - noise) * attention;
}

export function perceive({state, witness, presence, acts, rng}) {
  const hears = presence.distance === 'near' || state.scene.noise < 0.5;
  const perceived = acts.filter(a => PHYSICAL.has(a.kind) || (isV36(state) && VISIBLE_DEEDS.has(a.kind)) || (a.volume && a.volume !== 'normal'
    ? audible({state, presence, volume: a.volume, addressee: a.target, rng, witness}) : hears));
  return {hears, perceived, missed: acts.filter(a => !perceived.includes(a))};
}

/** Ответ свидетеля нападения (правка Б2): из ценностей, привязанностей, напористости и боязни. */
export function witnessAssaultFits({T, maxAttach, neg, fearHit, actorAttach, help}) {
  const fit = {
    intervene: (0.3 + 0.7 * T.assertiveness) * (0.5 + 0.5 * maxAttach + 0.5 * Math.min(1, neg)) * (1 - 0.5 * fearHit),
    disapprove: 0.4 + 0.3 * Math.min(1, neg),
    leave: 0.3 + 0.7 * fearHit
  };
  if (help) fit.call_help = 0.4 + 0.3 * (1 - T.assertiveness) + 0.3 * fearHit;
  if (actorAttach > 0.3) fit.support_actor = 0.6 + 0.4 * actorAttach;
  return fit;
}

export function appraiseWitness({state, npc, presence, actorId, acts, targetResults, rng}) {
  const p = npc.personality, T = p.temperament;
  const {hears, perceived, missed} = perceive({state, witness: npc, presence, acts, rng});
  const deltas = {}, triggers = new Set(), reasons = [];
  const likesConflict = p.preferences.likes.some(x => ['conflict', 'drama', 'scandal'].includes(x));
  const actorAttach = attachment(npc, actorId);
  let worst = 0, valueScore = 0, fearHit = 0, maxAttach = 0;
  const v36 = isV36(state), counted = new Set();
  for (const act of perceived) {
    const def = ACTS[act.kind];
    if (v36 && def.severity === 0) { const k = `${act.kind}|${act.target}`; if (counted.has(k)) continue; counted.add(k); }
    worst = Math.max(worst, def.severity);
    const a = attachment(npc, act.target);
    maxAttach = Math.max(maxAttach, a);
    let vs = 0;
    for (const v of p.values) { if (v.violated_by.includes(act.kind)) vs -= v.weight; if (v.upheld_by.includes(act.kind)) vs += v.weight; }
    valueScore += vs;
    for (const f of p.fears) if (f.triggers.includes(act.kind)) fearHit = Math.max(fearHit, f.weight);
    const harm = def.severity / 3;
    if (vs < 0) {
      addDelta(deltas, npc.id, actorId, 'respect', -6 * -vs * harm);
      addDelta(deltas, npc.id, actorId, 'sympathy', -4 * -vs * harm);
      addDelta(deltas, npc.id, actorId, 'dislike', 5 * -vs * harm);
      addDelta(deltas, npc.id, actorId, 'trust', -3 * -vs * harm);
      reasons.push(`по своим ценностям осуждает «${act.kind}»`);
    } else if (vs > 0 && !(isV36(state) && APPRAISED_ELSEWHERE.has(act.kind) && !(act.kind === 'keep_promise' && CONFIRMED.has(act.outcome)))) {
      addDelta(deltas, npc.id, actorId, 'respect', 4 * vs);
      addDelta(deltas, npc.id, actorId, 'sympathy', 3 * vs);
    }
    if (a > 0 && def.severity >= 2) {
      addDelta(deltas, npc.id, actorId, 'resentment', 10 * a * harm);
      addDelta(deltas, npc.id, actorId, 'dislike', 6 * a * harm);
      triggers.add('witnessed_harm_to_attached');
      reasons.push(`пострадавший ему небезразличен`);
    }
    if (likesConflict && def.severity >= 1 && def.severity <= 3) {
      addDelta(deltas, npc.id, actorId, 'sympathy', 2);
      reasons.push('любит скандалы');
    }
    if (def.physical && def.severity >= 3) triggers.add('witnessed_violence');
    if (HUMILIATING.has(act.kind) && def.severity >= 2) triggers.add('witnessed_humiliation');
  }
  if (fearHit) { addDelta(deltas, npc.id, actorId, 'safety', -10 * fearHit); addDelta(deltas, npc.id, actorId, 'fear', 6 * fearHit); }

  // Оценка ответа адресата — тоже через собственные ценности свидетеля.
  const seenReactions = [];
  for (const tr of targetResults) {
    const asAct = REACTION_AS_ACT[tr.reaction];
    if (!asAct || (!hears && !PHYSICAL.has(asAct))) continue;
    seenReactions.push(tr);
    let vs = 0;
    for (const v of p.values) { if (v.violated_by.includes(asAct)) vs -= v.weight; if (v.upheld_by.includes(asAct)) vs += v.weight; }
    if (vs < 0) { addDelta(deltas, npc.id, tr.npc, 'respect', -5 * -vs); reasons.push(`не одобряет ответ ${tr.npc}`); }
    if (vs > 0) addDelta(deltas, npc.id, tr.npc, 'respect', 4 * vs);
    if (PHYSICAL.has(asAct)) {
      triggers.add('witnessed_violence');
      for (const f of p.fears) if (f.triggers.includes(asAct)) fearHit = Math.max(fearHit, f.weight);
    }
  }

  const fit = {};
  if (perceived.length || seenReactions.length) {
    const neg = Math.max(0, -valueScore);
    fit.ignore = worst <= 1 ? 0.8 : 0.3 * (1 - Math.min(1, neg));
    fit.disapprove = valueScore < 0 ? 0.7 + 0.3 * Math.min(1, neg) : 0;
    fit.laugh = likesConflict && worst <= 3 ? 0.9 : 0;
    fit.intervene = (maxAttach > 0.4 || valueScore < -0.5) && worst >= 2 ? (0.5 + 0.5 * maxAttach) * (0.4 + 0.6 * T.assertiveness) : 0;
    fit.support_target = maxAttach > 0.2 || valueScore < 0 ? 0.5 + 0.4 * maxAttach : 0;
    fit.support_actor = actorAttach > 0.3 || (valueScore > 0 && likesConflict) ? 0.6 : 0;
    fit.leave = fearHit > 0 ? 0.6 + 0.4 * fearHit : 0;
    // Позвать на помощь свидетель может, только если сам что-то воспринял и помощь в сцене действительно есть.
    const aff = sceneAffordances(state, npc.id, actorId);
    if (perceived.length && aff.help.length && worst >= 2 && (valueScore < 0 || maxAttach > 0.2)) fit.call_help = 0.4 + 0.3 * Math.min(1, -valueScore) + 0.3 * fearHit;
  } else fit.ignore = 1;
  // v3.5, правка Б2: нападение (A2+) или громкая враждебность в сцене обязательна для каждого незаметного свидетеля —
  // даже если он прекратил разговор с игроком. Безразличие недоступно: вмешаться, позвать на помощь, убежать,
  // осудить вслух; поддержать нападающего — только при привязанности к нему.
  // Уровень — тот же, что у адресата (в сцене он не падает: продолжение драки после нападения — тоже нападение);
  // драка на глазах (физический ответ адресата) — громкое событие.
  const forced = isV35(state) && !presence.concealed && (aggressionLevel(perceived.map(a => a.kind)) >= 2
    || perceived.some(a => a.volume === 'loud' && ACTS[a.kind].severity >= 2)
    || targetResults.some(tr => (tr.aggression ?? 0) >= 2 && perceived.some(a => a.target === tr.npc))
    || seenReactions.some(tr => PHYSICAL.has(REACTION_AS_ACT[tr.reaction])));
  if (forced) {
    const help = sceneAffordances(state, npc.id, actorId).help.length > 0;
    const neg = Math.max(0, -valueScore);
    for (const k of Object.keys(fit)) delete fit[k];
    Object.assign(fit, witnessAssaultFits({T, maxAttach, neg, fearHit, actorAttach, help}));
    reasons.push('на глазах нападение: остаться безучастным нельзя');
  }
  const chosen = pick(fit, {...p.reaction_tendencies, call_help: callHelpTendency(p)}, rng, T.impulsivity) ?? {kind: 'ignore', score: 0, fit: 0};
  const actions = actionsFor({npcId: npc.id, actorId, reaction: chosen.kind, aff: sceneAffordances(state, npc.id, actorId), role: 'witness'});

  // Знания: увиденное — наблюдение; неуслышанное — предположение, которое может быть ошибочным.
  const knowledge = [];
  if (perceived.length) {
    knowledge.push({npc: npc.id, kind: 'observation', about: actorId, acts: perceived.map(a => a.kind),
      targets: [...new Set(perceived.map(a => a.target))], content: perceived.map(a => `${a.kind} → ${a.target}: «${a.quote}»`).join('; '),
      source: 'witness', confidence: 0.95, accurate: true, severity: worst});
  }
  // v3.4: тихо сказанное посторонний не расслышал — он видел только, что говорили вполголоса; содержания и догадок о ссоре нет.
  const hushed = missed.filter(a => a.volume === 'quiet' || a.volume === 'whisper');
  for (const a of hushed.slice(0, 1)) {
    knowledge.push({npc: npc.id, kind: 'observation', about: actorId, acts: [], targets: [a.target],
      content: `видел(а), что ${actorId} что-то тихо сказал(а) ${a.target}; слов не расслышал(а)`, source: 'witness', confidence: 0.9, accurate: true, severity: 0});
  }
  const unheard = missed.filter(a => !hushed.includes(a));
  if (unheard.length) {
    const target = unheard[0].target;
    const favorsActor = relation(state, npc.id, actorId).sympathy > relation(state, npc.id, target).sympathy;
    knowledge.push(favorsActor
      ? {npc: npc.id, kind: 'false_belief', about: target, acts: ['provoke'], targets: [actorId],
        content: `не расслышал слов; решил, что ${target} первым начал ссору`, source: 'inference', confidence: 0.5, accurate: false, severity: 2}
      : {npc: npc.id, kind: 'assumption', about: actorId, acts: ['provoke'], targets: [target],
        content: `не расслышал слов; предполагает, что ${actorId} задирал ${target}`, source: 'inference', confidence: 0.5, accurate: true, severity: 2});
  }
  for (const tr of seenReactions) {
    knowledge.push({npc: npc.id, kind: 'observation', about: tr.npc, acts: [REACTION_AS_ACT[tr.reaction]], targets: [actorId],
      content: `${tr.npc} ${tr.label}`, source: 'witness', confidence: 0.95, accurate: true, severity: 1});
  }
  const intentions = goalIntentions({npc, triggers, about: actorId, rng});
  // v3.5, правки В1, В3, В4: воспринятое нападение на третьего — сведение о поступке, базовая оценка и намерение.
  const deeds = [];
  if (isV35(state) && !presence.concealed) {
    const isPublic = state.scene.publicness === 'public';
    for (const target of [...new Set(perceived.map(a => a.target))].sort()) {
      const d = deedOf(perceived.filter(a => a.target === target).map(a => a.kind), {isPublic});
      if (d) deeds.push({target, ...d});
    }
    const worstDeed = deeds.filter(d => d.level >= 2).sort((a, b) => b.level - a.level || b.severity - a.severity)[0];
    // В3: базовая оценка — независимо от ценностей; сторонник нападавшего её не получает.
    if (worstDeed && actorAttach <= 0.3) {
      const hist = state.history[worstDeed.target]?.[actorId]?.interactions ?? [];
      const provoked = hist.some(i => i.reaction === 'physical_resistance' && i.scene_seq === state.clock.scene_seq);
      const k = WITNESS_BASE[worstDeed.level] * (0.75 + 0.5 * T.warmth) * (presence.distance === 'far' ? WITNESS_BASE.far : 1)
        * (provoked ? WITNESS_BASE.provoked : 1);
      addDelta(deltas, npc.id, actorId, 'trust', -k);
      addDelta(deltas, npc.id, actorId, 'respect', -k);
      addDelta(deltas, npc.id, actorId, 'dislike', k);
      addDelta(deltas, npc.id, actorId, 'fear', k * (1 - T.assertiveness) * 0.5);
      reasons.push(provoked ? 'видел(а) ответный удар в драке' : 'видел(а) нападение на человека');
    }
    // В4: хранитель порядка или привязанный к пострадавшему предупреждает своих (A3).
    const grave = deeds.filter(d => d.level >= 3 && actorAttach <= 0.3 && (p.norm_keeper || attachment(npc, d.target) > 0.3))
      .sort((a, b) => b.severity - a.severity)[0];
    if (grave) {
      const pr = p.norm_keeper ? 4 : 3;
      const own = intentions.find(i => i.kind === 'warn_others' && i.about === actorId);
      if (own) Object.assign(own, {priority: Math.max(own.priority, pr), victim: grave.target});
      else intentions.push({npc: npc.id, kind: 'warn_others', about: actorId, priority: pr, origin: p.norm_keeper ? 'norm_keeper' : 'attached_to_victim', victim: grave.target});
    }
    // Намерение предупредить, возникшее из цели персонажа, тоже несёт поступок: исполняется пересказом при встречах.
    const anyDeed = [...deeds].sort((a, b) => b.severity - a.severity)[0];
    for (const i of intentions) if (i.kind === 'warn_others' && i.about === actorId && !i.victim && anyDeed) i.victim = anyDeed.target;
  }
  return {
    npc: npc.id, role: 'witness', subject: actorId, reaction: chosen.kind, label: REACTION_LABELS[chosen.kind],
    score: chosen.score, seen: perceived, perceived: perceived.map(a => a.kind), heard: hears, ...(forced ? {forced: true} : {}),
    reasons: [...new Set(reasons)], deltas: Object.values(deltas), knowledge, triggers: [...triggers], intentions, actions,
    ...(deeds.length ? {deeds} : {})
  };
}
