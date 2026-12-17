import {reduceLiteTime} from './time.js';
import {applyConsequences} from '../social/resolve.js';
import {absMs, isV34} from './rules.js';
import {applyScene} from './scene.js';
import {reduceAmbience} from './ambience.js';
// Чистые изменения состояния для событий режима «Живой мир Lite» (без времени, случайности и сети).
/** Изменения редьюсера для событий режима Lite. */
export function reduceLite(state, type, p) {
  if (reduceLiteTime(state, type, p)) return true;
  if (reduceAmbience(state, type, p)) return true;
  switch (type) {
    case 'canon_recorded':
      state.canon ??= [];
      state.canon.push({...p.entry, source: p.source, history: [], recorded_turn_seq: state.turn_seq});
      return true;
    case 'canon_amended': {
      const e = state.canon.find(x => x.id === p.entry_id);
      e.history.push({text: e.text, kind: e.kind, reason: p.reason, by: p.by, turn_seq: p.turn_seq});
      e.text = p.text; e.kind = p.kind;
      return true;
    }
    case 'contact_marked': {
      const i = state.intentions.find(x => x.id === p.intention_id);
      Object.assign(i, {status: p.outcome === 'delivered' ? 'done' : 'abandoned', outcome: p.outcome, closed_turn_seq: p.turn_seq, ...(isV34(state) ? {closed_ms: absMs(state)} : {})});
      return true;
    }
    case 'rules_upgraded': {
      // v3.4: добровольный перевод. Действующим намерениям — момент начала учёта их срока; присутствующим — время входа в сцену.
      state.rules = p.rules;
      for (const i of state.intentions) if (i.status === 'active' && i.created_ms === undefined) i.created_ms = p.at_ms;
      state.scene_entered = Object.fromEntries(state.scene.present.map(x => [x.id, p.at_ms]));
      return true;
    }
    case 'agenda_period': applyConsequences(state, p.agenda); return true;
    case 'scene_minutes': applyScene(state, p.scene); if (p.hidden) applyConsequences(state, p.hidden); return true;
    case 'goal_set': {
      const npc = state.characters[p.npc];
      const list = (state.goals[p.npc] ??= structuredClone(npc.personality.goals).map(g => ({...g, status: 'active'})));
      const i = list.findIndex(g => g.id === p.goal.id);
      const g = {...p.goal, status: 'active', set_by: p.source};
      if (i >= 0) { const {progress, failed_reason, achieved_ms, postponed_by, ...prev} = list[i]; list[i] = {...prev, ...g}; } else list.push(g);
      return true;
    }
    case 'narration_rewritten': {
      const t = state.turns[p.turn_id];
      t.final_history ??= [];
      t.final_history.push(t.final);
      t.final = {...t.final, source: 'rewrite', narration: p.narration, reaction_spans: p.reaction_spans, rewritten_by: p.by, unverified_constitution: p.unverified_constitution};
      return true;
    }
    default: return false;
  }
}

