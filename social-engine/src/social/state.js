// Форма состояния вселенной и чистые функции доступа к нему (без побочных эффектов).
import {RELATION_DIMS} from '../model/acts.js';
import {relationFrom} from '../model/character.js';
import {clamp, round} from '../util.js';

export const emptyCognition = () => ({memories: [], hypotheses: [], investigations: [], log: [], counters: {m: 0, h: 0, g: 0, inv: 0, log: 0},
  provenance: {memories: {}, roots: {}, hypotheses: {}}, applied: []});

export function emptyUniverse({id, title, mode, owner, created_at}) {
  return {
    id, title, mode, owner, created_at,
    clock: {social_hours: 0, scene_seq: 0, tick_seq: 0},
    scene: {id: 'scene-0', title: '', publicness: 'private', noise: 0, present: [], tags: []},
    characters: {},
    relations: {},       // npcId -> subjectId -> вектор
    history: {},         // npcId -> subjectId -> {interactions, boundary, repairs}
    decisions: [],       // устойчивые и сценовые решения NPC
    knowledge: {},       // npcId -> [записи знаний]
    intentions: [],      // самостоятельные намерения NPC
    goals: {},           // npcId -> [цели]
    turns: {}, turn_order: [], pending_turn: null, turn_seq: 0,
    violations: [],
    social_log: [],
    cognition: emptyCognition(),   // скрытая познавательная деятельность NPC
    world: {facts: [], evidence: []}, // объективный слой: только владелец/сервер мира
    counters: {decision: 0, knowledge: 0, intention: 0, violation: 0, social: 0}
  };
}

export const isAlive = ch => ch && ch.status === 'alive';
export const isNpc = ch => ch && ch.kind === 'npc';

export function relation(state, npcId, subjectId) {
  const stored = state.relations[npcId]?.[subjectId];
  if (stored) return {...stored};
  const npc = state.characters[npcId];
  return npc ? relationFrom(npc, subjectId) : Object.fromEntries(RELATION_DIMS.map(d => [d, 0]));
}

export function pairHistory(state, npcId, subjectId) {
  return state.history[npcId]?.[subjectId] ?? {interactions: [], boundary: {}, repairs: []};
}

export function activeDecisions(state, npcId, subjectId) {
  return state.decisions.filter(d => d.npc === npcId && d.subject === subjectId && d.status === 'active');
}

export function attachment(npc, toId) {
  return npc?.personality?.attachments?.find(a => a.to === toId)?.strength ?? 0;
}

export function applyDelta(vector, delta) {
  const out = {...vector};
  for (const [dim, d] of Object.entries(delta)) out[dim] = round(clamp((out[dim] ?? 0) + d, 0, 100));
  return out;
}

export function addDelta(acc, npc, subject, dim, value) {
  if (!value || !Number.isFinite(value)) return;
  const key = npc + '→' + subject;
  acc[key] ??= {npc, subject, delta: {}};
  acc[key].delta[dim] = round((acc[key].delta[dim] ?? 0) + value);
}

export function presentNpcs(state) {
  return state.scene.present.filter(p => isNpc(state.characters[p.id]));
}
