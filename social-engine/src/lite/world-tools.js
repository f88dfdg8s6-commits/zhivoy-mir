// v3.6, группы E и F: инструменты планов, внешности и сцены-места. Всё — только подтверждённое сохранённым ходом.
import {arr, bool, id, int, obj, oneOf, str} from '../schema.js';
import {appearanceChangeSchema} from '../model/appearance.js';
import {isAlive, isNpc} from '../social/state.js';
import {Mind} from '../cognition/mind.js';
import {fail, normalizeText} from '../util.js';
import {WINDOW_PATTERN, parseWindow} from './ambience.js';
import {changeProblem, visibleOf} from './appearance.js';
import {absMs} from './rules.js';
import {requireAbout} from './meaning.js';
import {cannotBeHere, peopleAt} from './whereabouts.js';
import {accessOf} from './visibility.js';

const base = {operation_id: id, universe_id: id, expected_revision: int(0, 1e9)};
const window = {type: 'string', minLength: 11, maxLength: 11, pattern: WINDOW_PATTERN};
export const planSchema = obj({place_id: id, away: bool, in_minutes: int(0, 525600), lasts_minutes: int(1, 525600), activity: str(120, 1)}, ['lasts_minutes']);
export const habitSchema = obj({place_id: id, role: oneOf(['lives', 'works', 'frequents']), when: arr(window, 4), days: arr(int(1, 7), 7, 1), activity: str(120, 1), rest: window, ends: bool}, ['place_id', 'role']);

export function worldToolDefs() {
  return [
    ['record_plan', 'turn.narrate', obj({...base, npc: id, turn_id: id, quote: str(2000, 1), plan: planSchema, habit: habitSchema}, ['operation_id', 'universe_id', 'expected_revision', 'npc', 'turn_id', 'quote']), true,
      'Lite v3.6: где NPC будет или обычно бывает, если это прямо сказано в повествовании сохранённого хода (quote). plan — разовое изменение: place_id или away=true (уехал), через in_minutes, на lasts_minutes. '
      + 'habit — дом, работа или привычное место с часами (ends=true — больше не так). Не заполняйте за NPC то, чего в игре не звучало: неизвестное остаётся неизвестным.'],
    ['record_appearance', 'turn.narrate', obj({...base, character_id: id, turn_id: id, quote: str(2000, 1), change: appearanceChangeSchema}, ['operation_id', 'universe_id', 'expected_revision', 'character_id', 'turn_id', 'quote', 'change']), true,
      'Lite v3.6: изменилось то, что видно в человеке (переоделся, ранен, повязка снята, вещь убрана в карман), — по цитате сохранённого хода; о NPC — из повествования. change.kind: add|update|reveal с полным feature, remove|hide с feature_id. '
      + 'Лечение, потерю и покупку не придумывайте. Кто что заметил, решает сервер.'],
    ['get_social_log', 'read.hidden', obj({universe_id: id, npc: id, access: oneOf(['observed', 'learnable', 'hidden']), limit: int(1, 500)}, ['universe_id']), false,
      'Владелец и контролёр: журнал жизни NPC с отметкой, что из этого игрок видел (observed), мог бы узнать от людей (learnable) и что от него скрыто (hidden).']
  ];
}

export const worldHandlers = {
  /** Сохранённый ход и цитата из него; onlyNarration — слова игрока не считаются. */
  confirmedTurn(state, input, onlyNarration) {
    this.noPendingTurn(state);
    const t = state.turns[input.turn_id] ?? fail('TURN_NOT_FOUND', 'Ход не найден.');
    if (t.status !== 'committed') fail('INVALID_STATE', 'Подтверждает только сохранённый ход.');
    if (!normalizeText(onlyNarration ? t.final.narration : `${t.player_text}\n${t.final.narration}`).includes(normalizeText(input.quote))) fail('QUOTE_NOT_IN_SOURCE', 'Цитаты нет в этом ходе.');
    return t;
  },
  t_record_plan(principal, input) {
    return this.mutate(principal, input, (state, emit) => {
      this.needsV36(state, 'record_plan');
      if (!!input.plan === !!input.habit) fail('INVALID_INPUT', 'Укажите одно: plan или habit.');
      const npc = state.characters[input.npc];
      if (!isNpc(npc)) fail('UNKNOWN_CHARACTER', 'Планы ведутся только у NPC.');
      const t = this.confirmedTurn(state, input, true), source = {turn_id: t.turn_id, quote: input.quote, by: principal.id}, p = input.plan ?? input.habit;
      requireAbout(state, t.final.narration, input.quote, input.npc, 'План');
      if (p.place_id && !state.places?.[p.place_id]) fail('UNKNOWN_PLACE', `Место ${p.place_id} не описано.`);
      if (input.plan) {
        if (!!p.place_id === !!p.away) fail('INVALID_INPUT', 'plan: либо place_id, либо away=true.');
        const from_ms = absMs(state) + (p.in_minutes ?? 0) * 60_000;
        emit('plan_recorded', {plan: {npc: input.npc, place_id: p.place_id ?? null, from_ms, until_ms: from_ms + p.lasts_minutes * 60_000, ...(p.activity ? {activity: p.activity} : {}), source}});
        return {npc: input.npc, recorded: 'plan'};
      }
      const {place_id, ends, ...entry} = p;
      const has = (state.places[place_id].profile.associated_npcs ?? []).some(a => a.id === input.npc && a.role === entry.role);
      if (ends && !has) fail('INVALID_INPUT', 'Такой привычки у этого места нет.');
      for (const w of [...(entry.when ?? []), ...(entry.rest ? [entry.rest] : [])]) if (!parseWindow(w)) fail('INVALID_INPUT', `Неверное окно ${w}.`);
      emit('habit_recorded', {place_id, npc: input.npc, role: entry.role, entry: ends ? null : {id: input.npc, ...entry}, at_ms: absMs(state), source});
      return {npc: input.npc, recorded: ends ? 'habit_ended' : 'habit'};
    });
  },
  t_record_appearance(principal, input) {
    return this.mutate(principal, input, (state, emit) => {
      this.needsV36(state, 'record_appearance');
      const c = state.characters[input.character_id] ?? fail('UNKNOWN_CHARACTER', 'Персонаж не найден.');
      const t = this.confirmedTurn(state, input, isNpc(c)), problem = changeProblem(c, input.change);
      if (problem) fail('INVALID_INPUT', `Внешность: ${problem}.`);
      requireAbout(state, isNpc(c) ? t.final.narration : `${t.player_text}\n${t.final.narration}`, input.quote, c.id, 'Внешность');
      const healed = ['remove', 'update'].includes(input.change.kind) ? visibleOf(c).find(f => f.id === (input.change.feature_id ?? input.change.feature?.id) && f.kind === 'injury' && input.change.feature?.kind !== 'injury') : null;
      emit('appearance_changed', {character_id: c.id, change: input.change, source: {turn_id: t.turn_id, quote: input.quote, by: principal.id}});
      if (healed) { // кто рядом и знал о ране, видит, что её больше нет
        const mind = new Mind(state), claim = {subject: c.id, predicate: 'unwell', value: healed.label.slice(0, 120)};
        for (const p of state.scene.present) if (p.id !== c.id && isNpc(state.characters[p.id]) && isAlive(state.characters[p.id]) && mind.memoriesOf(p.id).some(m => m.claim.predicate === 'unwell' && m.claim.subject === c.id))
          mind.remember(p.id, {kind: 'observation', claim: {...claim, negated: true}, source: 'self', reliability: 0.9, circumstances: 'видно, что прошло'});
        emit('cognition_updated', {consequences: mind.consequences()});
      }
      return {character_id: c.id, visible: visibleOf(c).map(f => f.label)};
    });
  },
  t_get_social_log(principal, input) {
    const s = this.store.universe(input.universe_id).state;
    const list = s.social_log.filter(e => !input.npc || [e.from, e.to].includes(input.npc)).map(e => ({...e, ...accessOf(s, e)})).filter(e => !input.access || e.access === input.access);
    return {total: list.length, events: list.slice(-(input.limit ?? 100))};
  },

  /**
   * v3.6, вход в место. Кто назван рассказчиком, обязан был мочь здесь оказаться; кто здесь по расписанию — здесь и есть, даже
   * если не назван. lenient — для второй части хода с переходом: невозможные просто не приходят, действие не теряется.
   */
  placePeople(state, scene, atMs, lenient) {
    const missing = [];
    const present = scene.present.filter(p => {
      const c = state.characters[p.id];
      if (!isNpc(c)) return true;
      const why = cannotBeHere(state, p.id, scene.place_id, atMs);
      if (!why) return true;
      if (!lenient) fail('NPC_ELSEWHERE', `${c.name} сейчас не может быть здесь: ${why}. Не ставьте персонажа в сцену: придёт сам — сервер сообщит.`, {details: {npc: p.id}});
      missing.push({npc: p.id, name: c.name, why});
      return false;
    });
    return {present, missing};
  },
  addLocals(state, scene) {
    const here = peopleAt(state, scene.place_id, absMs(state)), by = new Map(here.map(x => [x.id, x]));
    const mark = p => { const x = by.get(p.id); return x ? {...p, ...(x.activity ? {activity: x.activity} : {}), ...(x.rest ? {resting: true} : {})} : p; };
    const extra = here.filter(x => !scene.present.some(p => p.id === x.id)).map(x => ({id: x.id, distance: scene.publicness === 'private' ? 'near' : 'far', ...(x.role === 'works' ? {role: 'staff'} : {})}));
    return {scene: {...scene, present: [...scene.present, ...extra].map(mark)}, also: extra.map(x => ({id: x.id, name: state.characters[x.id].name, ...(by.get(x.id).activity ? {activity: by.get(x.id).activity} : {}), ...(by.get(x.id).rest ? {resting: true} : {})}))};
  }
};
