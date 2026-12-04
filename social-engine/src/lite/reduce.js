import {reduceLiteTime} from './time.js';
// Чистые изменения состояния для событий режима «Живой мир Lite» (без времени, случайности и сети).
/** Изменения редьюсера для событий режима Lite. */
export function reduceLite(state, type, p) {
  if (reduceLiteTime(state, type, p)) return true;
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
      Object.assign(i, {status: p.outcome === 'delivered' ? 'done' : 'abandoned', outcome: p.outcome, closed_turn_seq: p.turn_seq});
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

