import {reduceLiteTime} from './time.js';
import {applyConsequences} from '../social/resolve.js';
import {absMs, isV34, isV36} from './rules.js';
import {applyDeeds} from './deeds.js';
import {CONTACT_STEP, applyCloseness, offer} from './courtship.js';
import {applyScene} from './scene.js';
import {changeAppearance} from './appearance.js';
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
      if (isV36(state)) {
        // Попытка и доставка — разные вещи; ответ возможен только на доставленное.
        i.contact_status = p.outcome;
        (i.contact_log ??= []).push({status: p.outcome, at_ms: absMs(state)});
        if (p.outcome === 'attempted' || p.outcome === 'answered') return true;
        // Приглашение или признание дошло: теперь это предложение, на которое игрок может ответить (или не отвечать).
        if (p.outcome === 'delivered' && CONTACT_STEP[i.mode]) applyCloseness(state, {created: [offer({state, id: `${i.id}:c1`, from: i.npc, to: i.about, step: CONTACT_STEP[i.mode], at_ms: absMs(state)})]});
      }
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
    // v3.6: взаимность и ожидание между ходами; ход обязательств по времени и присутствию; подтверждённый исход; обоснованный разбор.
    case 'mutual_period': applyConsequences(state, p.mutual); return true;
    // v3.6, группа C: чувства и шаги между людьми; установленный в игре возраст; подтверждённый шаг.
    case 'courtship_period': applyConsequences(state, p.court); return true;
    case 'peril_period': applyConsequences(state, p.perils); return true;
    case 'closeness_confirmed': applyConsequences(state, p.consequences); return true;
    case 'age_established': state.characters[p.character_id].age = p.age; return true;
    case 'obligations_updated': applyConsequences(state, {relation_deltas: p.deltas, obligations: {updates: p.updates}}); return true;
    case 'outcome_confirmed': {
      if (p.deed) {
        Object.assign(state.deeds.find(d => d.id === p.deed.id), {outcome: p.deed.outcome, value: p.deed.value, ...(p.discovered ? {} : {confirmed: p.source})});
        applyDeeds(state, {appraisals: p.appraisals, found: p.found ?? []});
        // Попытка, ставшая помощью, в истории отношений — помощь: так же, как если бы исход был известен сразу.
        // Запись заменяется новой, а не правится на месте: при пересчёте по журналу тот же объект лежит и в последствиях хода.
        const list = p.settled && state.history[p.settled.npc]?.[p.settled.subject]?.interactions, at = (list ?? []).findIndex(i => i.turn_seq === p.settled.turn_seq && i.attempted?.includes(p.settled.kind));
        if (at >= 0) { const {attempted, ...h} = list[at], rest = attempted.filter(k => k !== p.settled.kind); list[at] = {...h, acts: [...h.acts, p.settled.kind], ...(rest.length ? {attempted: rest} : {})}; }
      }
      applyConsequences(state, p.consequences);
      return true;
    }
    // v3.6, группы E и F: планы и привычки NPC, переход внутри хода, изменение внешности.
    case 'plan_recorded': state.plans = [...(state.plans ?? []).filter(x => x.until_ms > absMs(state) - 7 * 86_400_000), p.plan]; return true;
    case 'habit_recorded': {
      const P = state.places[p.place_id], list = (P.profile.associated_npcs ?? []).filter(a => !(a.id === p.npc && a.role === p.role));
      P.version++; P.profile = {...P.profile, associated_npcs: p.entry ? [...list, p.entry] : list};
      P.history.push({version: P.version, at_ms: p.at_ms, profile: P.profile, cause: {kind: 'turn', ...p.source}});
      return true;
    }
    case 'move_finished': state.turns[p.turn_id].move.status = p.status; return true;
    case 'appearance_changed': changeAppearance(state.characters[p.character_id], p.change); return true;
    case 'interpretation_overridden':
      (state.interpretation_overrides ??= []).push(...p.items.map(x => ({turn_id: p.turn_id, by: p.by, ...x})));
      return true;
    // Правка испорченной истории на копии (tools/repair-save.mjs): память остаётся, но перестаёт выдавать себя за личное свидетельство.
    case 'history_marked':
      for (const x of p.memories) Object.assign(state.cognition.memories.find(m => m.id === x.id), x.change, {origin: 'unknown'});
      return true;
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

