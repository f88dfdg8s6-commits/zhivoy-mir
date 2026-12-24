// v3.6, группы E и F: инструменты планов, внешности и сцены-места. Всё — только подтверждённое сохранённым ходом.
import {arr, bool, id, int, obj, oneOf, str} from '../schema.js';
import {appearanceChangeSchema} from '../model/appearance.js';
import {isAlive, isNpc} from '../social/state.js';
import {Mind} from '../cognition/mind.js';
import {fail, normalizeText} from '../util.js';
import {WINDOW_PATTERN, parseWindow} from './ambience.js';
import {changeProblem, sameLook, visibleOf} from './appearance.js';
import {absMs} from './rules.js';
import {epochMs} from './time.js';
import {groundedThemes, healedIn, supportsLook, supportsPlan} from './evidence.js';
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
      const npc = state.characters[input.npc], normal = x => normalizeText(x);
      if (!isNpc(npc)) fail('UNKNOWN_CHARACTER', 'Планы ведутся только у NPC.');
      const t = this.confirmedTurn(state, input, true), source = {turn_id: t.turn_id, quote: input.quote, by: principal.id}, p = input.plan ?? input.habit;
      requireAbout(state, t.final.narration, input.quote, input.npc, 'План');
      if (p.place_id && !state.places?.[p.place_id]) fail('UNKNOWN_PLACE', `Место ${p.place_id} не описано.`);
      if (input.plan && !!p.place_id === !!p.away) fail('INVALID_INPUT', 'plan: либо place_id, либо away=true.');
      const P = p.place_id && state.places[p.place_id].profile, why = supportsPlan(state, t.final.narration, input.quote, npc, {place: P ? `${P.title} ${P.kind}` : null, lasts_minutes: input.plan?.lasts_minutes, ends: !!input.habit?.ends});
      if (why) fail('EVIDENCE_UNRELATED', `План не подтверждён словами «${input.quote.slice(0, 160)}»: ${why}. Неизвестное остаётся неизвестным.`);
      if (input.plan) {
        // Время отсчитывается от самого события, а не от вызова: вчерашний уход сегодня не повторяется.
        const from_ms = epochMs(state) + (t.ends_ms ?? t.started_ms) + (p.in_minutes ?? 0) * 60_000, q = normal(input.quote);
        if ((state.plans ?? []).some(x => x.npc === input.npc && x.source?.turn_id === t.turn_id && (normal(x.source.quote).includes(q) || q.includes(normal(x.source.quote))))) fail('ALREADY_RECORDED', 'Этот уход уже записан: одно событие записывается один раз.');
        if (from_ms + p.lasts_minutes * 60_000 <= absMs(state)) fail('EVENT_PAST', 'Это уже закончилось: срок отсчитывается от хода, где об этом сказано.');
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
      const text = isNpc(c) ? t.final.narration : `${t.player_text}\n${t.final.narration}`, ch = input.change, prior = visibleOf(c).find(f => f.id === (ch.feature_id ?? ch.feature?.id)), gone = ['remove', 'hide'].includes(ch.kind);
      const change = ch.feature ? {...ch, feature: {...ch.feature, ...(ch.feature.themes ? {themes: groundedThemes(ch.feature.themes, ch.feature.label, input.quote)} : {})}} : ch;
      const dropped = (ch.feature?.themes ?? []).filter(x => !change.feature.themes.includes(x));
      // Та же вещь, описанная снова, — не новая: ни версии, ни нового взгляда на неё.
      if (ch.kind === 'update' && sameLook(prior, change.feature)) return {character_id: c.id, unchanged: true, visible: visibleOf(c).map(f => f.label)};
      const why = supportsLook(state, text, input.quote, c, {label: gone ? prior.label : ch.feature.label, gone});
      if (why) fail('EVIDENCE_UNRELATED', `Внешность не подтверждена словами «${input.quote.slice(0, 160)}»: ${why}.`);
      const healed = ['remove', 'update'].includes(input.change.kind) ? visibleOf(c).find(f => f.id === (input.change.feature_id ?? input.change.feature?.id) && f.kind === 'injury' && input.change.feature?.kind !== 'injury') : null;
      emit('appearance_changed', {character_id: c.id, change, source: {turn_id: t.turn_id, quote: input.quote, by: principal.id}});
      // Выздоровление видит тот, кто был при этом вместе с самим человеком; снятая повязка о здоровье ещё не говорит.
      if (healed && healedIn(text, input.quote)) {
        const there = new Set([t.actor, ...(t.present ?? [])]), saw = there.has(c.id) ? (t.present ?? []).filter(x => !(t.senseless ?? []).includes(x) && !(t.asleep ?? []).includes(x)) : [];
        const mind = new Mind(state), claim = {subject: c.id, predicate: 'unwell', value: healed.label.slice(0, 120)};
        for (const id of saw) if (id !== c.id && isNpc(state.characters[id]) && isAlive(state.characters[id]) && mind.memoriesOf(id).some(m => m.claim.predicate === 'unwell' && m.claim.subject === c.id))
          mind.remember(id, {kind: 'observation', claim: {...claim, negated: true}, source: 'self', reliability: 0.9, circumstances: 'видно, что прошло'});
        emit('cognition_updated', {consequences: mind.consequences()});
      }
      return {character_id: c.id, visible: visibleOf(c).map(f => f.label), ...(dropped.length ? {themes_without_grounds: dropped} : {})};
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
