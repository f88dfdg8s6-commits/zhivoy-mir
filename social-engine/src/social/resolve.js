// Сборка социальных последствий хода и их применение к состоянию.
// resolveTurn — чистая функция: состояние + интерпретация + зерно → запечатанные последствия.
// applyConsequences — единственный путь изменения социального состояния по ходу.
import {appraiseTarget, appraiseWitness, reconsider} from './appraise.js';
import {applyDelta, isAlive, isNpc, presentNpcs, relation} from './state.js';
import {ACTS, REACTION_LABELS} from '../model/acts.js';
import {applyCognition} from '../cognition/mind.js';
import {fail, hashOf, seededRandom} from '../util.js';

export function validateActs(state, actorId, acts) {
  const actor = state.characters[actorId];
  if (!actor) fail('UNKNOWN_CHARACTER', `Персонаж ${actorId} не найден.`);
  if (!isAlive(actor)) fail('ACTOR_NOT_ALIVE', `${actor.name} не может действовать: статус ${actor.status}.`);
  for (const act of acts) {
    const target = state.characters[act.target];
    if (!target) fail('UNKNOWN_CHARACTER', `Цель ${act.target} не найдена.`);
    if (act.target === actorId) fail('INVALID_INPUT', 'Акт не может быть направлен на самого действующего.');
    if (!isAlive(target)) fail('TARGET_NOT_ALIVE', `${target.name} не может участвовать в социальном взаимодействии: статус ${target.status}.`);
    if (!state.scene.present.some(p => p.id === act.target)) fail('TARGET_NOT_PRESENT', `${target.name} нет в текущей сцене.`);
  }
  if (!state.scene.present.some(p => p.id === actorId)) fail('ACTOR_NOT_PRESENT', `${actor.name} нет в текущей сцене.`);
}

export function resolveTurn({state, turnId, actorId, acts, seed}) {
  const rngFor = npcId => seededRandom(`${seed}:${state.turn_seq}:${npcId}`);
  const turnSeq = state.turn_seq;
  const targets = [...new Set(acts.map(a => a.target))].filter(t => isNpc(state.characters[t]) && isAlive(state.characters[t]));
  const witnesses = !acts.length ? [] : presentNpcs(state).filter(p => p.id !== actorId && !targets.includes(p.id) && isAlive(state.characters[p.id]));
  const audience = witnesses.length;
  const targetResults = [];
  const revoked = [], kept = [];
  for (const t of targets) {
    const npc = state.characters[t];
    const rng = rngFor(t);
    const own = acts.filter(a => a.target === t);
    const res = appraiseTarget({state, npc, actorId, acts: own, rng, turnSeq, audience});
    if (res.repairs.length) {
      const rel = applyDelta(relation(state, t, actorId), res.deltas[0]?.delta ?? {});
      const r = reconsider({state, npc, actorId, rel, rng, turnSeq, sceneSeq: state.clock.scene_seq, newRepairs: res.repairs});
      revoked.push(...r.revoked.map(x => ({...x, npc: t}))); kept.push(...r.kept.map(x => ({...x, npc: t})));
    }
    res.knowledge = [{npc: t, kind: 'observation', about: actorId, acts: own.map(a => a.kind), targets: [t],
      content: own.map(a => `${a.kind}: «${a.quote}»`).join('; '), source: 'direct', confidence: 1, accurate: true,
      severity: Math.max(0, ...own.map(a => ACTS[a.kind].severity))}];
    targetResults.push(res);
  }
  const witnessResults = witnesses.map(w => appraiseWitness({state, npc: state.characters[w.id], presence: w, actorId,
    acts, targetResults, rng: rngFor('w:' + w.id)}));

  let n = 0;
  const reactions = [...targetResults, ...witnessResults].map(r => ({
    id: `${turnId}:r${++n}`, npc: r.npc, npc_name: state.characters[r.npc].name, role: r.role, subject: r.subject,
    reaction: r.reaction, label: REACTION_LABELS[r.reaction], reasons: r.reasons,
    ...(r.role === 'witness' ? {perceived: r.perceived, heard: r.heard} : {can_act: r.can_act})
  }));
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
    interactions: targetResults.map(r => ({npc: r.npc, subject: actorId, acts: acts.filter(a => a.target === r.npc).map(a => a.kind), reaction: r.reaction, turn_seq: turnSeq, scene_seq: state.clock.scene_seq})),
    diagnostics: targetResults.map(r => ({npc: r.npc, ratio: r.ratio, tolerance: r.tolerance, score: r.score, triggers: r.triggers}))
  };
  consequences.hash = hashOf({...consequences, hash: undefined});
  return consequences;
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
  for (const i of c.intentions ?? []) {
    const dup = state.intentions.find(x => x.status === 'active' && x.npc === i.npc && x.kind === i.kind && x.about === i.about);
    if (dup) { dup.priority = Math.max(dup.priority, i.priority); continue; }
    state.intentions.push({id: `i${++state.counters.intention}`, ...i, status: 'active', origin: c.turn_id ?? c.origin ?? i.origin});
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
    if (it) Object.assign(it, {status: done.status, outcome: done.outcome});
  }
  for (const s of c.social_events ?? []) state.social_log.push({id: `s${++state.counters.social}`, ...s});
  if (c.cognition) applyCognition(state, c.cognition);
  for (const f of c.world_facts ?? []) { state.world ??= {facts: [], evidence: []}; state.world.facts.push(f); }
}
