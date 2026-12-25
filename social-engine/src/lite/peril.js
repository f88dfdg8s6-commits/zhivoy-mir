// v3.6: опасные события, их телесный исход и смерть. Три уровня в разных руках:
//   1. Опасность возникает из зарегистрированного насилия: действия игрока (его дословные слова), телесного отпора, который
//      решил дать сам NPC, или нападения NPC, у которого есть записанный движком повод (grounds). Повествование — не источник.
//   2. Исход считает только этот модуль — от зерна вселенной и номера происшествия. Числа одни для игрока и NPC, кто из них
//      главный герой, модуль не знает. Рассказчик исход не передаёт, не выбирает и не может перебросить.
//   3. Рассказчик описывает готовый исход; расхождение ловит guard.js.
//
// Честная граница. Движок не знает анатомии, обстановки и оружия, о котором не записано заранее (armed в карточке). Числа FORCE и LIMIT —
// грубая модель, а не медицина. Падения, огонь, яд, болезни и казни сюда не входят: независимо рассудить их нечем.
import {addDelta, attachment, isAlive, isNpc, relation} from '../social/state.js';
import {clamp, round, seededRandom} from '../util.js';
import {gameTime} from './calendar.js';
import {absMs} from './rules.js';
import {meansIn} from './evidence.js';
import {willingness} from './kindness.js';
import {whereabouts} from './whereabouts.js';

const HOUR = 3_600_000, PERIOD_MS = 8 * HOUR;
/** Вред от одного действия, по шкале LIMIT: [от, до]. */
export const FORCE = Object.freeze({shove: [2, 10], strike: [6, 22], blade: [25, 65], firearm: [40, 130]});
/** OUT — теряет сознание, CRITICAL — без помощи сам не выкарабкается, DEAD — смерть, WAKE — приходит в себя. */
export const LIMIT = Object.freeze({WAKE: 50, OUT: 60, CRITICAL: 80, DEAD: 100});
/** За час: заживает сам или при помощи; ухудшается, если критическое состояние оставлено без помощи. */
export const HOURLY = Object.freeze({HEAL: 1, WORSE: 1.5});
const VIOLENT = new Set(['shove', 'strike']), AID = new Set(['help', 'care', 'rescue']);

export const FATE = Object.freeze({unconscious: 'лежит без сознания', dead: 'погиб(ла)'});
export const fateClaim = (id, status, slot) => ({subject: id, predicate: 'status', value: FATE[status], ...(slot ? {slot} : {}), concerns: [id]});
const killing = (by, id, name, slot) => ({subject: by, predicate: 'did', value: `убийство — ${name}`.slice(0, 120), severity: 5, ...(slot ? {slot} : {}), concerns: [id]});

/** Вред к моменту ms: одно и то же число, как бы ни делили ожидание. */
export function harmAt(body, ms) {
  const h = Math.max(0, ms - body.at_ms) / HOUR;
  return round(body.harm >= LIMIT.CRITICAL && !body.aided ? body.harm + HOURLY.WORSE * h : Math.max(0, body.harm - HOURLY.HEAL * h), 4);
}
const bodyOf = (state, id, ms) => { const b = state.bodies?.[id]; return b ? {...b, harm: harmAt(b, ms), at_ms: ms} : {harm: 0, at_ms: ms}; };
/** Может ли после n таких ударов без оружия человек упасть — по верхней границе, без броска. */
export const couldFell = (state, id, kind, n = 1) => bodyOf(state, id, absMs(state)).harm + FORCE[kind][1] * n >= LIMIT.OUT;
const resultOf = harm => (harm >= LIMIT.DEAD ? 'dead' : harm >= LIMIT.OUT ? 'unconscious' : 'hurt');

/** Повод NPC напасть, записанный движком раньше этого хода: null — повода нет, и телесного исхода у нападения не будет. */
export function grounds(state, x, y) {
  const last = state.turn_order.map(t => state.turns[t]).filter(t => t.status === 'committed' && t.consequences?.scene_seq === state.clock.scene_seq);
  if (last.some(t => t.consequences.reactions.some(r => r.npc === x && r.subject === y && r.reaction === 'physical_resistance'))) return 'resisting';
  if (state.intentions.some(i => i.status === 'active' && i.npc === x && i.about === y && i.kind === 'retaliate')) return 'retaliation';
  if ((state.perils ?? []).some(p => p.attacker === y && p.target === x && absMs(state) - p.at_ms <= 7 * 24 * HOUR) && relation(state, x, y).resentment >= 50) return 'struck_before';
  return null;
}
/** Чем бьют: оружие считается, только если оно записано за человеком заранее и пущено в ход (evidence.js); в отпоре NPC — по его несдержанности. */
function forceOf(C, c, kind, act) {
  if (kind !== 'strike' || !c.armed) return kind;
  // Свой ход — по словам хода, одинаково для игрока и NPC; NPC ещё и должен быть на это способен. Отпор описан не словами, а решением.
  const used = act ? (act.means ?? meansIn(act.quote ?? '', c, C)) === c.armed : isNpc(c);
  return used && (!isNpc(c) || c.personality.restraint.physical < 0.4) ? c.armed : kind;
}
/** Один ли раз и навсегда NPC решает помочь лежащему: характер и отношение. Повторный вопрос ответа не меняет. */
export const comesToAid = (state, seed, x, id, peril) => seededRandom(`${seed}:aid:${peril}:${x}`)() < willingness(state, x, id, 'rescue');

/** Насилие хода → происшествия с готовым исходом. acts — запечатанный разбор, reactions — решения NPC, уже принятые движком. */
export function turnPerils({state, seed, turnId, actorId, acts, reactions, observers}) {
  const C = state.characters, now = absMs(state), records = [], bodies = {}, statuses = {}, unfounded = [], place_id = state.scene.place_id ?? null;
  const base = (state.perils ?? []).length, out = id => !!statuses[id] || !isAlive(C[id]);
  const hit = (attacker, target, kind, basis, act) => {
    const n = base + records.length, id = `x${n + 1}`, force = forceOf(C, C[attacker], kind, act), [lo, hi] = FORCE[force];
    const was = bodies[target] ?? bodyOf(state, target, now), dealt = round(lo + (hi - lo) * seededRandom(`${seed}:peril:${n}:${attacker}>${target}`)(), 2);
    const harm = round(clamp(was.harm + dealt, 0, LIMIT.DEAD)), result = resultOf(harm);
    bodies[target] = {harm, at_ms: now, place_id, peril: id, slot: gameTime(state).slot, aided: false};
    if (result !== 'hurt') statuses[target] = result;
    records.push({id, turn_id: turnId, attacker, target, kind, force, basis, dealt, harm, result, at_ms: now, place_id, observers: observers.filter(o => o !== target)});
  };
  for (const a of acts.filter(q => VIOLENT.has(q.kind))) {
    const basis = isNpc(C[actorId]) ? grounds(state, actorId, a.target) : 'own_words';
    if (!basis) { unfounded.push({attacker: actorId, target: a.target}); continue; }
    if (statuses[a.target] !== 'dead') hit(actorId, a.target, a.kind, basis, a);
  }
  // Отпор: решение самого NPC, принятое до исхода. Упавший ответить не успевает.
  for (const r of reactions.filter(q => q.reaction === 'physical_resistance' && q.subject === actorId && !out(q.npc))) {
    const provoked = acts.filter(a => a.target === r.npc);
    if (!out(actorId)) hit(r.npc, actorId, provoked.some(a => a.kind === 'strike') ? 'strike' : 'shove', 'resisting');
  }
  // Помощь лежащему. Игрок решает за себя; NPC — его собственным решением, а не словами рассказчика.
  for (const a of acts.filter(q => AID.has(q.kind) && ['succeeded', 'partial'].includes(q.outcome ?? 'attempted') && C[q.target]?.status === 'unconscious' && state.bodies?.[q.target])) {
    const b = state.bodies[a.target];
    if (!b.aided && !bodies[a.target] && (!isNpc(C[actorId]) || comesToAid(state, seed, actorId, a.target, b.peril))) bodies[a.target] = {...bodyOf(state, a.target, now), aided: true};
  }
  return records.length || Object.keys(bodies).length || unfounded.length ? {records, bodies, statuses, ...(unfounded.length ? {unfounded} : {})} : null;
}

/** Как x принимает случившееся с id: чем ближе был человек, тем тяжелее; о смерти врага не горюют. */
export function shaken(state, x, id, by, deltas) {
  if (!by || by === x || by === id) return;
  const npc = state.characters[x], r = relation(state, x, id), near = clamp(Math.max(attachment(npc, id), (r.sympathy - 50) / 50), 0, 1), k = Math.max(r.resentment, r.dislike) >= 50 ? 0.4 : 1;
  for (const [dim, v] of Object.entries({trust: -(15 + 25 * near), resentment: 5 + 55 * near, dislike: 10 + 30 * near, sympathy: -(10 + 30 * near), fear: 10 + 20 * (1 - npc.personality.temperament.assertiveness)})) addDelta(deltas, x, by, dim, round(k * v));
}
/** Что запоминают очевидцы: только то, что видели, — исход и, если это смерть, чьих она рук. */
export function witnessFate({state, mind, perils, observers, deltas}) {
  for (const [id, status] of Object.entries(perils.statuses)) {
    const p = perils.records.findLast(x => x.target === id);
    for (const o of observers) {
      if (o === id || !isNpc(state.characters[o]) || !isAlive(state.characters[o]) || perils.statuses[o]) continue;
      const seen = {kind: 'observation', source: 'self', reliability: 0.95, circumstances: 'видел(а) своими глазами'};
      mind.remember(o, {...seen, claim: fateClaim(id, status, perils.bodies[id].slot)});
      if (status === 'dead' && p.attacker !== o) { mind.remember(o, {...seen, claim: killing(p.attacker, id, state.characters[id].name, perils.bodies[id].slot)}); shaken(state, o, id, p.attacker, deltas); }
    }
  }
}
/** Состояние установил владелец: бывшие рядом это видели, остальные — нет. */
export function seenByPresent(state, id, status, mind) {
  if (status === 'alive') return null;
  const who = state.scene.present.some(p => p.id === id) ? state.scene.present.filter(p => p.id !== id && !p.concealed && isNpc(state.characters[p.id]) && isAlive(state.characters[p.id])) : [];
  for (const p of who) mind.remember(p.id, {kind: 'observation', source: 'self', reliability: 0.95, claim: fateClaim(id, status, state.bodies?.[id]?.slot), circumstances: 'видел(а) своими глазами'});
  return who.length ? {origin: `status:${id}`, cognition: mind.patch()} : null;
}
/** Знает ли npc, что с id: только из собственной памяти — и именно об этом случае, а не о прошлогоднем обмороке. */
export function knowsFate(state, npc, id, value = null) {
  if (npc === id) return true;
  return (state.cognition?.memories ?? []).findLast(m => m.npc === npc && m.claim.subject === id && m.claim.predicate === 'status' && (value ? m.claim.value === value : Object.values(FATE).includes(m.claim.value)) && !m.claim.negated && (m.claim.slot ?? null) === (state.bodies?.[id]?.slot ?? null)) !== undefined;
}

/** Период между ходами: лежащих могут найти те, кто бывает в этом месте; кому-то становится лучше, кому-то — нет. */
export function perilPeriod({state, seed, period, mind}) {
  const C = state.characters, endMs = (period + 1) * PERIOD_MS, from = period * PERIOD_MS, bodies = {}, statuses = {}, events = [];
  const down = Object.entries(state.bodies ?? {}).filter(([id]) => C[id] && (!isAlive(C[id]) || harmAt(state.bodies[id], endMs) >= LIMIT.CRITICAL));
  const W = down.length ? whereabouts(state, Math.max(from, state.life?.accounted_from ?? 0), endMs) : null;
  // Кто за это время побывал в сцене с лежащим, тот его видел, даже если уже ушёл.
  const spent = state.life?.presence?.period === period ? state.life.presence.ms : {};
  for (const [id, b] of down) {
    const finders = Object.keys(C).sort().filter(o => o !== id && isNpc(C[o]) && isAlive(C[o]) && C[o].personality && (b.place_id && W.couldSee(o, b.place_id, Math.max(from, b.at_ms), endMs) > 0
      || state.scene.place_id === b.place_id && (spent[o] ?? 0) > 0));
    let harm = harmAt(b, endMs), aided = b.aided;
    const dead = C[id].status === 'dead' || harm >= LIMIT.DEAD;
    for (const o of finders) {
      const status = dead ? 'dead' : 'unconscious';
      if (C[id].status === 'alive' || state.cognition.memories.some(m => m.npc === o && m.claim.subject === id && m.claim.predicate === 'status' && m.claim.value === FATE[status] && (m.claim.slot ?? null) === (b.slot ?? null))) continue;
      mind.remember(o, {kind: 'observation', source: 'self', reliability: 0.9, claim: fateClaim(id, status, b.slot), circumstances: 'нашёл(ла)'});
      events.push({kind: 'npc_found', from: o, to: id, what: status, period, place_id: b.place_id});
    }
    if (C[id].status === 'dead') continue;
    if (dead) { statuses[id] = 'dead'; bodies[id] = {...b, harm: LIMIT.DEAD, at_ms: endMs}; events.push({kind: 'died', from: id, period, of: b.peril}); continue; }
    const helper = aided ? null : finders.find(o => comesToAid(state, seed, o, id, b.peril));
    if (helper) { aided = true; bodies[id] = {...b, harm, at_ms: endMs, aided}; events.push({kind: 'npc_aided', from: helper, to: id, period, place_id: b.place_id}); }
    if (C[id].status === 'unconscious' && harm <= LIMIT.WAKE) { statuses[id] = 'alive'; bodies[id] = {...b, harm, at_ms: endMs, aided}; events.push({kind: 'came_round', from: id, period}); }
  }
  return events.length || Object.keys(bodies).length || Object.keys(statuses).length ? {records: [], bodies, statuses, events} : null;
}

/** Применение исхода к состоянию. Установленную смерть игра не отменяет. */
export function applyPerils(state, p) {
  if (p.records.length) (state.perils ??= []).push(...p.records.map(r => ({...r})));
  for (const [id, b] of Object.entries(p.bodies)) (state.bodies ??= {})[id] = {...b};
  for (const [id, status] of Object.entries(p.statuses)) {
    if (state.characters[id].status === 'dead') continue;
    state.characters[id].status = status;
    if (status === 'dead') for (const i of state.intentions) if (i.npc === id && i.status === 'active') Object.assign(i, {status: 'abandoned', outcome: 'персонаж погиб'});
  }
}
/** Готовая строка исхода: её достаточно, чтобы показать случившееся. */
export const fateLine = (name, status) => `${name} ${status === 'dead' ? 'погибает' : 'теряет сознание'}.`;
/** Что рассказчик обязан изобразить: готовый исход словами, без чисел. */
export function outcomeView(perils, names) {
  if (!perils) return null;
  const list = Object.values(Object.fromEntries(perils.records.map(r => [r.target, r]))).map(r => ({who: names(r.target), result: r.result,
    must: {hurt: 'ему (ей) больно, но сознание не потеряно: ни обморока, ни смерти', unconscious: 'теряет сознание в этом ходе; сам(а) больше не говорит и не действует', dead: 'погибает в этом ходе; это окончательно'}[r.result], ...(r.result === 'hurt' ? {} : {line: fateLine(names(r.target), r.result)})}));
  return {...(list.length ? {list, note: 'Исход установил сервер: описывайте его, не смягчая и не усиливая. Спасение, которого нет в ответе, не дописывайте.'} : {}),
    ...(perils.unfounded ? {unfounded: perils.unfounded.map(u => `${names(u.attacker)} → ${names(u.target)}: у нападения нет записанного повода, телесного исхода у него нет — ран, обморока и смерти не пишите`)} : {})};
}
