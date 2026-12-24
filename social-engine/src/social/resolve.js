// Сборка социальных последствий хода и их применение к состоянию.
// resolveTurn — чистая функция: состояние + интерпретация + зерно → запечатанные последствия.
// applyConsequences — единственный путь изменения социального состояния по ходу.
import {applyNotice} from '../lite/appearance.js';
import {appraiseTarget, appraiseWitness, deedOf, reconsider} from './appraise.js';
import {applyDelta, isAlive, isNpc, presentNpcs, relation} from './state.js';
import {ACTS, REACTION_LABELS} from '../model/acts.js';
import {applyCognition} from '../cognition/mind.js';
import {fail, hashOf, seededRandom} from '../util.js';
import {absMs, isV34, isV35, isV36} from '../lite/rules.js';
import {GOOD_DEEDS, GOOD_WEIGHT, OUTCOME_K, actOutcome, applyDeeds, deedIntentions, turnDeeds} from '../lite/deeds.js';
import {applyObligations, turnObligations} from '../lite/obligations.js';
import {applyPerils} from '../lite/peril.js';

const ANSWER_LABELS = {
  service: {granted: 'соглашается выполнить просьбу', declined: 'отказывает в просьбе'},
  personal: {granted: 'соглашается на личную просьбу', declined: 'отказывает в личной просьбе'}
};

import {applyCloseness, flirtOf, turnHearts} from '../lite/courtship.js';

export function validateActs(state, actorId, acts) {
  const actor = state.characters[actorId];
  if (!actor) fail('UNKNOWN_CHARACTER', `Персонаж ${actorId} не найден.`);
  if (!isAlive(actor)) fail('ACTOR_NOT_ALIVE', `${actor.name} не может действовать: статус ${actor.status}.`);
  for (const act of acts) {
    const target = state.characters[act.target];
    if (!target) fail('UNKNOWN_CHARACTER', `Цель ${act.target} не найдена.`);
    if (act.target === actorId) fail('INVALID_INPUT', 'Акт не может быть направлен на самого действующего.');
    // v3.6: потерявшему сознание можно помочь; сам он об этом не знает.
    if (!isAlive(target) && !(isV36(state) && target.status === 'unconscious' && GOOD_DEEDS.has(act.kind))) fail('TARGET_NOT_ALIVE', `${target.name} не может участвовать в социальном взаимодействии: статус ${target.status}.`);
    if (!state.scene.present.some(p => p.id === act.target)) fail('TARGET_NOT_PRESENT', `${target.name} нет в текущей сцене.`);
  }
  if (!state.scene.present.some(p => p.id === actorId)) fail('ACTOR_NOT_PRESENT', `${actor.name} нет в текущей сцене: добавьте его в set_scene.scene.present (id ${actorId}).`);
}

export function resolveTurn({state, turnId, actorId, acts, seed}) {
  const rngFor = npcId => seededRandom(`${seed}:${state.turn_seq}:${npcId}`);
  const turnSeq = state.turn_seq;
  const targets = [...new Set(acts.map(a => a.target))].filter(t => isNpc(state.characters[t]) && isAlive(state.characters[t]));
  const witnesses = !acts.length ? [] : presentNpcs(state).filter(p => p.id !== actorId && !targets.includes(p.id) && isAlive(state.characters[p.id]));
  const v36 = isV36(state);
  // v3.6: адресат одной реплики — такой же очевидец всего остального, что происходит при нём. Зрители — для каждого свои.
  // Игрок — такой же зритель, как остальные: унижение при нём публично не меньше.
  const onlookers = t => (v36 ? state.scene.present.filter(p => p.id !== actorId && p.id !== t && !p.concealed && isAlive(state.characters[p.id])).length : witnesses.length);
  // v3.6: совершённое и не совершённое различаются и в памяти, и в истории: попытка помочь — не помощь.
  const done = a => !v36 || !(GOOD_DEEDS.has(a.kind) || a.kind === 'keep_promise') || ['succeeded', 'partial'].includes(actOutcome(a));
  const weightOf = list => v36 ? Math.max(0, ...list.filter(a => GOOD_DEEDS.has(a.kind)).map(a => Math.max(1, Math.round(GOOD_WEIGHT[a.kind] * OUTCOME_K[actOutcome(a)])))) : 0;
  const said = a => `${a.kind}${done(a) ? '' : ` (${actOutcome(a)})`}: «${a.quote}»`;
  const targetResults = [];
  const revoked = [], kept = [];
  for (const t of targets) {
    const npc = state.characters[t];
    const rng = rngFor(t);
    const own = acts.filter(a => a.target === t);
    const flirt = v36 ? flirtOf({state, seed, npc, actorId, acts: own, turnId}) : null;
    const res = appraiseTarget({state, npc, actorId, acts: own, rng, turnSeq, audience: onlookers(t), flirt});
    if (flirt) res.flirt = flirt;
    if (res.repairs.length) {
      const rel = applyDelta(relation(state, t, actorId), res.deltas[0]?.delta ?? {});
      const r = reconsider({state, npc, actorId, rel, rng, turnSeq, sceneSeq: state.clock.scene_seq, newRepairs: res.repairs});
      revoked.push(...r.revoked.map(x => ({...x, npc: t}))); kept.push(...r.kept.map(x => ({...x, npc: t})));
    }
    res.knowledge = [{npc: t, kind: 'observation', about: actorId, acts: own.map(a => a.kind), targets: [t],
      content: own.map(said).join('; '), source: 'direct', confidence: 1, accurate: true,
      severity: Math.max(0, ...own.map(a => ACTS[a.kind].severity)), ...(weightOf(own) ? {weight: weightOf(own)} : {})}];
    targetResults.push(res);
  }
  const witnessResults = witnesses.map(w => appraiseWitness({state, npc: state.characters[w.id], presence: w, actorId,
    acts, targetResults, rng: rngFor('w:' + w.id)}));
  if (v36) for (const t of targets.filter(x => acts.some(a => a.target !== x))) {
    const w = appraiseWitness({state, npc: state.characters[t], presence: state.scene.present.find(p => p.id === t), actorId, acts: acts.filter(a => a.target !== t),
      targetResults: targetResults.filter(r => r.npc !== t), rng: rngFor('w:' + t)});
    if (!w.seen.length && !w.knowledge.length) continue;
    // Отвечает адресат по-прежнему на своё; отдельная реакция очевидца обязательна, только когда на глазах нападение.
    witnessResults.push(w.forced ? w : {...w, silent: true, actions: []});
  }
  if (v36) for (const r of witnessResults) for (const k of r.knowledge) if (k.about === actorId && k.kind === 'observation' && weightOf(r.seen)) k.weight = weightOf(r.seen);

  let n = 0, m = 0;
  const prevWitness = previousWitnessReactions(state);
  const reactions = [];
  for (const r of [...targetResults, ...witnessResults]) {
    const name = state.characters[r.npc].name;
    const acted = (r.actions ?? []).map(a => a.label);
    if (!r.answers_only && !r.silent) {
      // Неизменная реакция свидетеля (та же, что в прошлом ходе этой сцены, без новых действий) повторно изображать не обязательно.
      // v3.5 (правка Б2): ответ свидетеля на нападение изображается всегда.
      const optional = r.role === 'witness' && !r.forced && !acted.length && prevWitness[r.npc] === r.reaction;
      reactions.push({
        id: `${turnId}:r${++n}`, npc: r.npc, npc_name: name, role: r.role, subject: r.subject,
        reaction: r.reaction, label: [REACTION_LABELS[r.reaction], ...acted].join(' и '), reasons: r.reasons,
        ...(acted.length ? {actions: r.actions.map(a => a.kind)} : {}), ...(optional ? {optional: true} : {}),
        ...(r.role === 'witness' ? {perceived: r.perceived, heard: r.heard} : {can_act: r.can_act})
      });
    }
    for (const a of r.answers ?? []) {
      const label = `${ANSWER_LABELS[a.consent][a.outcome]} «${a.quote}»`;
      reactions.push({id: `${turnId}:a${++m}`, npc: r.npc, npc_name: name, role: 'answer', subject: r.subject, reaction: a.outcome === 'granted' ? 'grant' : 'decline',
        act: a.act, act_index: a.act_index, consent: a.consent, quote: a.quote, label: label + (r.answers_only && acted.length ? ' и ' + acted.join(' и ') : ''), reasons: a.reasons});
    }
  }
  const all = [...targetResults, ...witnessResults];
  const consequences = {
    turn_id: turnId, turn_seq: turnSeq, actor: actorId, scene_seq: state.clock.scene_seq,
    reactions,
    relation_deltas: all.flatMap(r => r.deltas),
    boundary_updates: targetResults.flatMap(r => r.boundary_updates),
    decisions_created: targetResults.flatMap(r => r.decisions),
    decisions_revoked: revoked, decisions_kept: kept,
    repairs: targetResults.flatMap(r => r.repairs.map(x => ({...x, npc: r.npc, subject: actorId}))),
    knowledge: all.flatMap(r => r.knowledge ?? []),
    intentions: all.flatMap(r => r.intentions),
    interactions: targetResults.map(r => ({npc: r.npc, subject: actorId, acts: acts.filter(a => a.target === r.npc && done(a)).map(a => a.kind),
      ...(acts.some(a => a.target === r.npc && !done(a)) ? {attempted: acts.filter(a => a.target === r.npc && !done(a)).map(a => a.kind)} : {}), reaction: r.reaction, turn_seq: turnSeq, scene_seq: state.clock.scene_seq,
      ...(r.answers?.length ? {answers: r.answers.map(a => ({act: a.act, outcome: a.outcome}))} : {})})),
    // v3.2: исполняемые действия (уход, отход, прекращение обслуживания, попытка позвать на помощь) — применяются редьюсером.
    actions: all.flatMap(r => (r.actions ?? []).map(a => ({...a, turn_seq: turnSeq, scene_seq: state.clock.scene_seq}))),
    diagnostics: targetResults.map(r => ({npc: r.npc, ratio: r.ratio, tolerance: r.tolerance, score: r.score, triggers: r.triggers, repeats: r.repeats}))
  };
  // v3.5, правка В1: поступки, ставшие сведениями (пострадавший и воспринявшие очевидцы). Записывает в память engine.resolve.
  if (isV35(state) && !state.scene.present.find(p => p.id === actorId)?.concealed) {
    const deeds = [];
    for (const t of targets) {
      const isPublic = state.scene.publicness === 'public' && onlookers(t) > 0;
      const d = deedOf(acts.filter(a => a.target === t).map(a => a.kind), {isPublic});
      if (d) deeds.push({npc: t, target: t, ...d, far: false});
    }
    for (const w of witnessResults) for (const d of w.deeds ?? [])
      deeds.push({npc: w.npc, ...d, far: state.scene.present.find(x => x.id === w.npc)?.distance === 'far'});
    if (deeds.length) consequences.deeds = deeds;
  }
  // v3.6: поступки (в обе стороны), их оценка каждым, кто воспринял, и обязательства.
  if (v36) {
    const d = turnDeeds({state, turnId, actorId, acts, witnessResults, hostile: consequences.deeds, isPresent: new Map(state.scene.present.map(p => [p.id, p]))});
    if (d.records.length) consequences.deeds36 = {records: d.records, appraisals: d.appraisals};
    consequences.relation_deltas.push(...d.deltas);
    for (const a of d.appraisals) consequences.intentions.push(...deedIntentions({state, npc: state.characters[a.npc], deed: d.records.find(r => r.id === a.deed_id), gratitude: a.gratitude, label: a.label,
      rng: rngFor(`deed:${a.npc}:${a.deed_id}`)}));
    const granted = i => {
      const own = acts.filter(a => a.target === acts[i].target);
      return targetResults.find(r => r.npc === acts[i].target)?.answers.find(x => x.act_index === own.indexOf(acts[i]))?.outcome === 'granted';
    };
    const {deltas, ...o} = turnObligations({state, turnId, actorId, acts, granted, hearers: a => witnessResults.filter(w => w.seen.includes(a)).map(w => w.npc)});
    if (o.created.length || o.updates.length) consequences.obligations = o;
    consequences.relation_deltas.push(...deltas);
    // Группа C: чувства и решения о близости — по каждому адресату и каждому акту отдельно.
    const h = turnHearts({state, seed, turnId, actorId, acts, results: targetResults, witnessed: a => witnessResults.filter(w => w.seen?.includes(a)).map(w => w.npc),
      gratitude: Object.fromEntries(d.appraisals.filter(a => a.role === 'beneficiary').map(a => [a.npc, a.gratitude]))});
    consequences.relation_deltas.push(...h.deltas);
    consequences.reactions.push(...h.reactions.map((r, i) => ({id: `${turnId}:h${i + 1}`, ...r})));
    consequences.diagnostics.push(...h.diagnostics);
    if (h.closeness) consequences.closeness = h.closeness;
    if (h.observed.length) consequences.observed_hearts = h.observed;
  }
  consequences.hash = hashOf({...consequences, hash: undefined});
  return consequences;
}

/** Реакции свидетелей в последнем сохранённом ходе текущей сцены (для необязательного изображения неизменного бездействия). */
function previousWitnessReactions(state) {
  const last = state.turn_order.map(t => state.turns[t]).filter(t => t.status === 'committed' && t.consequences?.scene_seq === state.clock.scene_seq).at(-1);
  return Object.fromEntries((last?.consequences.reactions ?? []).filter(r => r.role === 'witness').map(r => [r.npc, r.reaction]));
}

/** Применение запечатанных последствий (общая функция для ходов и самостоятельной жизни NPC). */
export function applyConsequences(state, c) {
  for (const {npc, subject, delta} of c.relation_deltas ?? []) {
    state.relations[npc] ??= {};
    state.relations[npc][subject] = applyDelta(relation(state, npc, subject), delta);
  }
  const hist = (npc, subject) => {
    state.history[npc] ??= {};
    return (state.history[npc][subject] ??= {interactions: [], boundary: {}, repairs: []});
  };
  for (const b of c.boundary_updates ?? []) {
    const h = hist(b.npc, b.subject);
    const cur = h.boundary[b.boundary] ?? {violations: 0, warnings: 0};
    h.boundary[b.boundary] = {violations: cur.violations + b.violations, warnings: cur.warnings + b.warnings, last_turn_seq: c.turn_seq};
  }
  for (const i of c.interactions ?? []) hist(i.npc, i.subject).interactions.push(i);
  for (const r of c.repairs ?? []) hist(r.npc, r.subject).repairs.push({kind: r.kind, turn_seq: r.turn_seq, scene_seq: r.scene_seq, check_success: r.check_success});
  for (const d of c.decisions_created ?? []) {
    state.decisions.push({id: `d${++state.counters.decision}`, ...d, status: 'active', created_turn_seq: c.turn_seq ?? state.turn_seq,
      scene_seq: state.clock.scene_seq, origin: c.turn_id ?? c.origin});
  }
  for (const r of c.decisions_revoked ?? []) {
    const d = state.decisions.find(x => x.id === r.id);
    if (d && d.status === 'active') Object.assign(d, {status: 'revoked', revoked_reason: r.why, revoked_turn_seq: r.turn_seq});
  }
  for (const k of c.knowledge ?? []) {
    state.knowledge[k.npc] ??= [];
    state.knowledge[k.npc].push({id: `k${++state.counters.knowledge}`, ...k, origin: c.turn_id ?? c.origin});
  }
  const v34 = isV34(state), v36 = isV36(state), now = v34 ? absMs(state) : null;
  for (const i of c.intentions ?? []) {
    const dup = state.intentions.find(x => x.status === 'active' && x.npc === i.npc && x.kind === i.kind && x.about === i.about
      && (i.kind !== 'contact_player' || !v36 || x.mode === i.mode));
    if (dup) { dup.priority = Math.max(dup.priority, i.priority); continue; }
    // v3.4: момент создания — для срока действия и пересмотра основания; источник (расследование, цель) сохраняется отдельно.
    state.intentions.push({id: `i${++state.counters.intention}`, ...i, status: 'active', origin: c.turn_id ?? c.origin ?? i.origin,
      ...(v34 ? {created_ms: now} : {}), ...(v36 && i.kind === 'contact_player' ? {contact_status: 'planned', contact_log: [{status: 'planned', at_ms: now}]} : {})});
    const npc = state.characters[i.npc];
    // Способность менять планы: гибкий персонаж откладывает текущую цель ради нового намерения.
    if (npc?.personality && npc.personality.plan_flexibility >= 0.5) {
      const goals = (state.goals[i.npc] ??= structuredClone(npc.personality.goals).map(g => ({...g, status: 'active'})));
      const top = goals.filter(g => g.status === 'active').sort((a, b) => b.priority - a.priority)[0];
      if (top && i.priority >= top.priority) {
        top.status = 'postponed';
        // Причина из скрытого намерения не раскрывается: видно лишь, что у персонажа появились другие заботы.
        top.postponed_by = i.disclosure === 'hidden' ? 'private_matter' : i.kind;
      }
    }
  }
  for (const done of c.intentions_done ?? []) {
    const it = state.intentions.find(x => x.id === done.id);
    if (it) Object.assign(it, {status: done.status, outcome: done.outcome, ...(v34 ? {closed_ms: now, closed_turn_seq: state.turn_seq, ...(done.reason ? {reason: done.reason} : {})} : {})});
  }
  // v3.6: обращение к игроку проходит путь: замысел → попытка → доставлено → ответ; либо истекло или отменено.
  if (v36) for (const d of c.intentions_done ?? []) {
    const it = state.intentions.find(x => x.id === d.id && x.contact_log);
    if (it) { it.contact_status = d.status === 'done' ? 'delivered' : d.status === 'expired' ? 'expired' : 'cancelled'; it.contact_log.push({status: it.contact_status, at_ms: now}); }
  }
  // v3.4: пересмотр намерений и целей (поля появляются только в новых событиях).
  for (const u of c.intentions_updated ?? []) {
    const it = state.intentions.find(x => x.id === u.id);
    if (it) Object.assign(it, u.patch);
  }
  for (const [npc, list] of Object.entries(c.goals_set ?? {})) state.goals[npc] = structuredClone(list);
  for (const s of c.social_events ?? []) state.social_log.push({id: `s${++state.counters.social}`, ...s});
  for (const a of c.actions ?? []) applyAction(state, a, c);
  if (c.deeds36) applyDeeds(state, c.deeds36);
  if (c.obligations) applyObligations(state, c.obligations);
  if (c.closeness) applyCloseness(state, c.closeness);
  if (c.perils) applyPerils(state, c.perils);
  if (c.noticed) applyNotice(state, c.noticed);
  if (c.cognition) applyCognition(state, c.cognition);
  for (const f of c.world_facts ?? []) { state.world ??= {facts: [], evidence: []}; state.world.facts.push(f); }
}

/** Исполнение действия NPC в состоянии сцены. Уход — новое событие; вернуть ушедшего может только явный вход (set_scene.returns). */
function applyAction(state, a, c) {
  const sc = state.scene;
  if (a.kind === 'leave_scene') {
    if (!sc.present.some(p => p.id === a.npc)) return;
    sc.present = sc.present.filter(p => p.id !== a.npc);
    if (state.scene_entered) delete state.scene_entered[a.npc];
    state.departures ??= [];
    state.departures.push({npc: a.npc, scene_id: sc.id, scene_seq: state.clock.scene_seq, because_of: a.because_of, via: a.via ?? null,
      turn_seq: c.turn_seq ?? state.turn_seq, origin: c.turn_id ?? c.origin, status: 'away', ...(isV36(state) ? {at_ms: a.at_ms ?? absMs(state), place_id: sc.place_id ?? null} : {})});
  } else if (a.kind === 'step_away') {
    const p = sc.present.find(x => x.id === a.npc);
    if (p) p.distance = 'far';
  } else if (a.kind === 'call_for_help') {
    state.social_log.push({id: `s${++state.counters.social}`, kind: 'call_for_help', npc: a.npc, about: a.about, to: a.to, to_label: a.to_label,
      outcome: 'attempted', turn_seq: c.turn_seq ?? state.turn_seq, scene_seq: state.clock.scene_seq});
    // Позванный персонал (если он в сцене) узнаёт о просьбе — это не гарантия, что он придёт или поможет.
    if (a.to && sc.present.some(p => p.id === a.to)) {
      state.knowledge[a.to] ??= [];
      state.knowledge[a.to].push({id: `k${++state.counters.knowledge}`, npc: a.to, kind: 'statement', about: a.about, acts: [], targets: [a.npc],
        content: `${a.npc} просит помочь из-за ${a.about}`, source: a.npc, confidence: 0.9, accurate: true, severity: 1, origin: c.turn_id ?? c.origin});
    }
  }
}
