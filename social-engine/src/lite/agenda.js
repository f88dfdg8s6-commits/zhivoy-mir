// v3.4: собственные дела NPC за социальный период — жизненный цикл намерений и движение к целям.
//
// Намерения. У каждого — момент создания и личный срок (по виду и характеру: злопамятный дольше держит месть).
// Каждый период основание проверяется заново по нынешним чувствам и решениям самого NPC: обида улеглась —
// месть отменяется; расположение пропало — приглашение не отправляется; расследование закончено — намерение
// закрыто. Намерения, обращённые к другому NPC (месть, претензия, примирение, защита), исполняются при встрече
// или когда NPC сам ищет встречи; исход решает адресат по своей личности (appraiseTarget). Обращённые к игроку
// ждут встречи в сцене (scene.js) — решения игрока движок не моделирует.
//
// Цели-проекты (personality.goals[].aim или goal_set из канона). Проект — этапы, у этапа — требования:
//   help      — согласие конкретного персонажа (who) или одного из any_of; каждый решает сам; отказ — препятствие;
//   relation  — чувство who к самому NPC не ниже at_least (растёт только от проведённого вместе времени);
//   knowledge — NPC должен узнать сведение (about) — расспрашивает тех, кого знает; ему могут не ответить;
//   effort    — часы собственного труда в свободное от сцены время;
//   confirmed — объективное подтверждение (факт мира или факт канона с этим утверждением). Сам NPC его не создаёт:
//               желание не становится свершившимся фактом без основания.
// Цель достигнута только когда выполнены все требования всех этапов. Исчерпанная помощь, отказ, разрыв —
// провал цели; результат (outcome) NPC запоминает как собственное наблюдение лишь после достижения.
import {whereabouts} from './whereabouts.js';
import {appraiseTarget} from '../social/appraise.js';
import {knowsFate} from './peril.js';
import {NEUTRAL} from './talk.js';
import {activeDecisions, addDelta, attachment, isAlive, isNpc, pairHistory, relation} from '../social/state.js';
import {Mind} from '../cognition/mind.js';
import {sameFact} from '../cognition/props.js';
import {clamp, hashOf, round, seededRandom} from '../util.js';
import {hear} from './share.js';
import {PENDING} from './obligations.js';
import {matterOf, overlap} from './meaning.js';
import {CONTACT_STEP} from './courtship.js';
import {isV36} from './rules.js';

const H = 3_600_000;
const PERIOD_MS = 8 * H;
/** Базовый срок намерения в часах; личный срок — от характера (ttlMs). */
export const TTL_H = Object.freeze({avoid: 72, retaliate: 48, confront_later: 48, reconcile: 120, protect: 72, investigate: 336,
  warn_others: 24, spread_rumor: 24, seek_support: 24, complain_to_authority: 24,
  thank: 96, repay: 168, care_visit: 48, pass_praise: 168});
export const CONTACT_TTL_H = Object.freeze({small_talk: 8, message: 48, invite: 48, call: 24, confess: 96, confront: 72, apologize: 96,
  reconcile: 96, end_relationship: 168, ask_help: 96,
  date: 72, thank: 96, offer_help: 120, care: 48, worry: 24, remind: 48, ask_explanation: 72});
const HOSTILE = new Set(['avoid', 'retaliate', 'confront_later']);
const WARM = new Set(['invite', 'call', 'message', 'confess', 'small_talk', 'date']);
/** v3.6: намерения взаимности и ожидания (своё основание у каждого). */
const KIND = new Set(['thank', 'repay', 'care_visit', 'offer_help', 'care', 'worry', 'remind', 'ask_explanation']);
const GRATEFUL = new Set(['thank', 'repay', 'offer_help']);
const WAITING = new Set(['worry', 'remind', 'ask_explanation']);
const SEEKING = new Set(['retaliate', 'confront_later', 'reconcile', 'protect']);
const BLOCKING = new Set(['no_contact', 'no_cooperation', 'relationship_ended']);
/** Повторная просьба к тому же человеку по тому же требованию — не раньше чем через двое суток. */
export const ASK_COOLDOWN_MS = 48 * H;
export const GOAL = Object.freeze({MIN_FREE: 0.25, MIN_KNOWN: 0.4, WILLING: 40,
  // v3.6: за сколько согласившийся должен взяться за дело и сколько часов уходит у того, кто справляется один.
  HELP_DUE_MS: 72 * H, ALONE_H: 24});

const pairKey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);

/** Личный срок намерения: злопамятность продлевает враждебные, гибкость планов сокращает остальные. */
export function ttlMs(i, npc) {
  const p = npc.personality;
  const base = i.kind === 'contact_player' ? CONTACT_TTL_H[i.mode] ?? 48 : TTL_H[i.kind] ?? 72;
  const hostile = HOSTILE.has(i.kind) || i.mode === 'confront';
  return Math.round(base * (hostile ? 0.5 + 1.5 * p.grudge.holds : 0.75 + 0.5 * (1 - p.plan_flexibility)) * H);
}

/** Объективное подтверждение утверждения: факт мира или факт канона, установленный игрой (record_canon с proposition). */
export function confirmedFact(state, claim) {
  return (state.world?.facts ?? []).some(f => f.proposition && sameFact(claim, f.proposition))
    || (state.canon ?? []).some(e => e.kind === 'fact' && e.proposition && sameFact(claim, e.proposition));
}

/** Цели NPC в текущем состоянии (из личности, если ещё не менялись). */
export const goalsOf = (state, npc) => state.goals[npc.id] ?? (npc.personality?.goals ?? []).map(g => ({...g, status: 'active'}));

export function agendaPeriod({state, seed, period, weight = 1, met = []}) {
  const rng = seededRandom(`${seed}:agenda:period:${period}`);
  const tick = state.clock.tick_seq;
  const endMs = (period + 1) * PERIOD_MS;
  const deltas = {}, events = [], done = [], intentions = [], decisions = [], goalsSet = {}, agreed = [], dropped = [], facts = [];
  const mind = new Mind(state, {tick, rng}), v36 = isV36(state);
  mind.deltas = deltas;
  const C = state.characters;
  const push = e => events.push({tick, period, ...e});
  const cur = (a, b) => {
    const r = relation(state, a, b), d = deltas[`${a}→${b}`]?.delta ?? {};
    return Object.fromEntries(Object.entries(r).map(([k, v]) => [k, clamp(v + (d[k] ?? 0), 0, 100)]));
  };
  const change = (a, b, dim, v) => addDelta(deltas, a, b, dim, v);
  const nameOf = id => C[id]?.name ?? id;
  const blocked = (a, b) => activeDecisions(state, a, b).some(d => BLOCKING.has(d.kind));
  const P = state.life?.presence;
  const freeOf = id => clamp(1 - (P?.period === period ? P.ms[id] ?? 0 : 0) / (PERIOD_MS * Math.max(weight, 1e-6)), 0, 1);
  // v3.6: искать встречи и просить о помощи можно только того, с кем в этом периоде можно было увидеться; дела делаются в свободное время.
  const W = isV36(state) ? whereabouts(state, Math.max(period * PERIOD_MS, state.life?.accounted_from ?? 0), endMs) : null;
  const bothFree = (a, b) => (W ? W.together(a, b).share : freeOf(a) * freeOf(b));
  const ownTime = id => (W ? W.freeShare(id) : freeOf(id));
  const canMeet = (a, b) => (W ? W.together(a, b).share > 0 : freeOf(b) >= GOAL.MIN_FREE);
  const metNow = new Set(met);
  const closed = new Set();
  const close = (i, status, outcome, reason) => { closed.add(i.id); done.push({id: i.id, status, outcome, ...(reason ? {reason} : {})}); push({kind: 'intention_closed', from: i.npc, to: i.about ?? null, intention: i.id, status, what: i.kind === 'contact_player' ? `contact:${i.mode}` : i.kind}); };

  // ---------- 1. Пересмотр намерений: адресат, основание, срок ----------
  const active = state.intentions.filter(i => i.status === 'active').sort((a, b) => a.id.localeCompare(b.id, 'en', {numeric: true}));
  for (const i of active) {
    const npc = C[i.npc];
    if (!isAlive(npc) || !npc.personality) continue; // смерть NPC закрывает намерения сама (tick.js, reducer)
    const about = i.about ? C[i.about] : null;
    if (i.about && about && !isAlive(about) && (!isV36(state) || knowsFate(state, i.npc, i.about))) { close(i, 'abandoned', 'адресата больше нет', 'target_gone'); continue; }
    const r = about ? cur(i.npc, i.about) : null;
    const anger = r ? r.resentment + r.irritation + 0.5 * r.dislike : 0;
    const mode = i.kind === 'contact_player' ? i.mode : null;
    let cancel = null;
    if (r && (HOSTILE.has(i.kind) || mode === 'confront') && anger < 20) cancel = 'обида улеглась';
    else if (r && WARM.has(mode) && blocked(i.npc, i.about)) cancel = 'решил(а) больше не общаться';
    else if (r && WARM.has(mode) && r.sympathy < 30 && (isV36(state) ? Math.max(r.romance ?? 0, r.love ?? 0, r.attachment ?? 0) : r.attraction) < 40) cancel = 'расположение пропало';
    else if (r && isV36(state) && CONTACT_STEP[mode] && Math.max(r.romance ?? 0, r.love ?? 0) < 20) cancel = 'чувство остыло';
    else if (r && !isV36(state) && mode === 'confess' && r.attraction < 50) cancel = 'чувство остыло';
    else if (r && (i.kind === 'reconcile' || mode === 'apologize' || mode === 'reconcile') && r.resentment >= 50) cancel = 'снова слишком обижен(а), чтобы мириться';
    else if (mode === 'end_relationship' && !activeDecisions(state, i.npc, i.about).some(d => d.kind === 'relationship_ended')
      && !(isV36(state) && (state.bonds ?? []).some(b => b.status === 'ended' && b.ended_by === i.npc && [b.a, b.b].includes(i.about)))) cancel = 'решение о разрыве отменено';
    else if (mode === 'ask_help' && !goalsOf(state, npc).some(g => g.id === i.goal && g.status === 'active')) cancel = 'цель больше не актуальна';
    else if (r && KIND.has(mode ?? i.kind) && blocked(i.npc, i.about)) cancel = 'решил(а) больше не общаться';
    else if (r && GRATEFUL.has(mode ?? i.kind) && i.deed_id && r.resentment / 100 > ((state.deeds ?? []).find(d => d.id === i.deed_id)?.appraisals[i.npc]?.gratitude ?? 0)) cancel = 'обида перевесила благодарность';
    else if (WAITING.has(mode) && !(state.obligations ?? []).some(o => o.id === i.obligation && (PENDING.has(o.status) || (o.status.startsWith('fulfilled') && o.creditor_knows === false)) && !o.excuse?.believed)) cancel = 'повод отпал';
    else if (i.kind === 'investigate' && !(state.cognition?.investigations ?? []).some(x => x.npc === i.npc && x.status === 'active')) {
      close(i, 'done', 'расследование завершено', 'investigation_over'); continue;
    }
    if (cancel) { close(i, 'cancelled', cancel, 'basis_gone'); continue; }
    // Тёплое обращение, сменившееся сильной обидой: прежнее теряет смысл; напористый захочет высказать претензию.
    if (r && WARM.has(mode) && r.resentment + r.irritation >= 60 && r.resentment + r.irritation > r.sympathy) {
      close(i, 'superseded', 'вместо этого — обида', 'basis_changed');
      if (npc.personality.temperament.assertiveness >= 0.4) {
        intentions.push({npc: i.npc, kind: 'contact_player', about: i.about, priority: 1, disclosure: 'message', mode: 'confront',
          basis: {sympathy: round(r.sympathy, 1), attraction: round(r.attraction, 1), trust: round(r.trust, 1), resentment: round(r.resentment, 1)}});
        push({kind: 'npc_contacts_player', from: i.npc, to: i.about, mode: 'confront', replaces: i.id});
      }
      continue;
    }
    if (i.created_ms !== undefined && endMs - i.created_ms >= ttlMs(i, npc)) {
      // v3.5, В4: предупреждение о поступке (с пострадавшим) исполняется пересказами при встречах; к сроку оно исполнено, если было кому.
      const warned = i.kind === 'warn_others' && i.victim ? new Set((state.social_log ?? []).filter(e => e.kind === 'npc_told' && e.from === i.npc
        && e.subject === i.about && e.predicate === 'did' && e.to !== i.victim && (e.period + 1) * PERIOD_MS > i.created_ms).map(e => e.to)).size : 0;
      if (warned) close(i, 'done', `предупреждено: ${warned}`, 'warned');
      else close(i, 'expired', 'время прошло, намерение потеряло смысл', 'expired');
    }
  }

  // ---------- 2. Исполнение намерений, обращённых к другим NPC ----------
  for (const i of active) {
    if (closed.has(i.id) || !SEEKING.has(i.kind)) continue;
    const npc = C[i.npc], target = C[i.about];
    if (!isAlive(npc) || !isNpc(target) || !isAlive(target) || !target.personality) continue;
    let together = metNow.has(pairKey(i.npc, i.about));
    if (!together) {
      // Сам ищет встречи: напористость и свободное время обоих.
      const seek = 0.5 * npc.personality.temperament.assertiveness * bothFree(i.npc, i.about) * weight;
      if (rng() >= seek) continue;
      together = true;
      push({kind: 'npc_sought', from: i.npc, to: i.about, intention: i.id});
    }
    if (i.kind === 'protect') {
      change(i.about, i.npc, 'trust', 3); change(i.about, i.npc, 'sympathy', 2);
      push({kind: 'npc_protected', from: i.npc, to: i.about, intention: i.id});
      close(i, 'done', `поддержал(а) ${nameOf(i.about)}`);
      continue;
    }
    const act = i.kind === 'reconcile' ? 'apology' : i.kind === 'retaliate' ? 'provoke' : 'challenge';
    const res = appraiseTarget({state, npc: target, actorId: i.npc, acts: [{kind: act, target: i.about, quote: ''}], rng, turnSeq: state.turn_seq, audience: 0});
    for (const d of res.deltas) for (const [dim, v] of Object.entries(d.delta)) change(d.npc, d.subject, dim, v);
    // Вне сцены — только устойчивые решения адресата; сценовые действия (уход, отход) не применяются.
    for (const d of res.decisions.filter(x => x.scope === 'durable')) decisions.push({...d, basis: 'life:agenda'});
    if (i.kind === 'reconcile') {
      const accepted = ['comply', 'ignore'].includes(res.reaction);
      if (accepted) { change(i.npc, i.about, 'resentment', -3); change(i.npc, i.about, 'irritation', -3); }
      push({kind: 'npc_apologized', from: i.npc, to: i.about, response: res.reaction, accepted, intention: i.id});
      close(i, 'done', accepted ? 'извинение принято' : `извинение не принято: ${res.label}`);
    } else {
      const calm = ['comply', 'ignore', 'refuse'].includes(res.reaction);
      change(i.npc, i.about, 'irritation', calm ? -4 : 3);
      push({kind: 'npc_confronted', from: i.npc, to: i.about, response: res.reaction, intention: i.id});
      close(i, 'done', `высказал(а) претензию; ответ: ${res.label}`);
    }
  }

  // ---------- 3. Цели-проекты ----------
  const npcs = Object.values(C).filter(c => isNpc(c) && isAlive(c) && c.personality).sort((a, b) => a.id.localeCompare(b.id));
  const activeIntentions = state.intentions.filter(i => i.status === 'active' && !closed.has(i.id));
  for (const npc of npcs) {
    const before = goalsOf(state, npc);
    const list = structuredClone(before);
    let changed = false;
    // Отложенная цель возвращается, когда заботы, ради которых её отложили, закончились.
    for (const g of list.filter(x => x.status === 'postponed')) {
      const busy = activeIntentions.some(i => i.npc === npc.id && (g.postponed_by === 'private_matter' ? i.disclosure === 'hidden' : i.kind === g.postponed_by));
      if (!busy) { g.status = 'active'; delete g.postponed_by; changed = true; push({kind: 'goal_resumed', from: npc.id, goal: g.id}); }
    }
    const g = list.filter(x => x.status === 'active' && x.aim).sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id))[0];
    if (g && pursue(npc, g)) changed = true;
    if (changed) goalsSet[npc.id] = list;
  }

  // Дело оставлено или закрыто — обещанная для него помощь больше не нужна.
  if (v36) for (const o of state.obligations ?? []) if (o.goal && PENDING.has(o.status)) {
    const g = (goalsSet[o.to] ?? goalsOf(state, C[o.to])).find(x => x.id === o.goal);
    if (!g || !['active', 'postponed'].includes(g.status)) dropped.push({id: o.id, status: 'cancelled', at_ms: endMs, result: 'дело больше не нужно', creditor_knows: true});
  }

  /** Один шаг к цели за период (если NPC свободен и взялся за дело). Возвращает true, если цель изменилась. */
  function pursue(npc, g) {
    const p = npc.personality, cog = p.cognition;
    const free = ownTime(npc.id);
    const fresh = !g.progress;
    const prog = g.progress ??= {stage: 0, done: {}, attempts: {}, asked: {}, effort_h: {}, started_ms: endMs};
    let changed = fresh;
    const stages = g.aim.stages;
    const check = () => {
      while (prog.stage < stages.length) {
        const st = stages[prog.stage];
        st.requires.forEach((q, k) => {
          const key = `${st.id}:${k}`;
          if (!prog.done[key] && satisfied(npc, q, key, prog, g, st)) { prog.done[key] = {at_ms: endMs}; changed = true; }
        });
        if (!st.requires.every((q, k) => prog.done[`${st.id}:${k}`])) return;
        push({kind: 'goal_stage_done', from: npc.id, goal: g.id, stage: st.id});
        prog.stage += 1; changed = true;
      }
    };
    check();
    if (prog.stage >= stages.length) return achieve(npc, g) || changed;
    if (W ? free <= 0 : free < GOAL.MIN_FREE) return changed; // весь период в сцене — заняться своим не мог
    if (rng() >= (0.35 + 0.5 * cog.diligence) * free * weight) return changed;
    const st = stages[prog.stage];
    const k = st.requires.findIndex((q, j) => !prog.done[`${st.id}:${j}`]);
    const q = st.requires[k], key = `${st.id}:${k}`;
    const step = (action, result, extra = {}) => { push({kind: 'goal_step', from: npc.id, goal: g.id, stage: st.id, req: q.kind, action, result, ...extra}); changed = true; };
    const fail = reason => { g.status = 'failed'; g.failed_reason = reason; push({kind: 'goal_failed', from: npc.id, goal: g.id, stage: st.id, reason}); changed = true; };
    const maxAttempts = 1 + Math.round(3 * (1 - p.plan_flexibility));
    if (q.kind === 'help') {
      const helpers = q.any_of ?? [q.who];
      // v3.6: согласие — ещё не помощь. Кто-то взялся — ждём его дела; сорвалось — это такая же неудачная попытка, как отказ.
      const mine = v36 ? (state.obligations ?? []).filter(o => o.goal === g.id && o.goal_key === key && o.to === npc.id) : [];
      if (mine.some(o => ['open', 'partial', 'overdue'].includes(o.status))) return changed;
      const lost = h => mine.filter(o => o.from === h && ['broken', 'cancelled', 'impossible'].includes(o.status)).length;
      const usable = helpers.filter(h => C[h] && isAlive(C[h]) && (prog.attempts[`${key}:${h}`] ?? 0) + lost(h) < maxAttempts && !blocked(h, npc.id));
      if (v36 && !usable.length && cog.diligence >= 0.5) {
        // Помощи не дождался — усердный берётся сам: дольше, но без чужих рук.
        const was = prog.effort_h[key] ?? 0, now = round(was + 8 * weight * free * (0.4 + 0.6 * cog.diligence), 2);
        prog.effort_h[key] = now; changed = true;
        if (!was) step('works_alone', 'started');
        if (now >= GOAL.ALONE_H) { prog.done[key] = {at_ms: endMs, by: npc.id}; step('works_alone', 'done'); check(); if (prog.stage >= stages.length) achieve(npc, g); }
        return changed;
      }
      if (!usable.length) { fail(`никто не согласился помочь: ${q.label ?? st.label}`); return true; }
      const h = usable.find(x => prog.asked[`${key}:${x}`] === undefined || endMs - prog.asked[`${key}:${x}`] >= ASK_COOLDOWN_MS);
      if (!h) return changed; // ждёт, прежде чем просить снова
      if (C[h].kind === 'player') {
        if (activeIntentions.some(i => i.npc === npc.id && i.kind === 'contact_player' && i.mode === 'ask_help' && i.goal === g.id) || intentions.some(i => i.npc === npc.id && i.mode === 'ask_help')) return changed;
        const r = cur(npc.id, h);
        intentions.push({npc: npc.id, kind: 'contact_player', about: h, priority: g.priority, disclosure: 'message', mode: 'ask_help', goal: g.id, ...(v36 ? {need: q.label ?? st.label} : {}),
          basis: {sympathy: round(r.sympathy, 1), attraction: round(r.attraction, 1), trust: round(r.trust, 1), resentment: round(r.resentment, 1)}});
        prog.asked[`${key}:${h}`] = endMs; prog.asked_turn_seq = state.turn_seq;
        prog.attempts[`${key}:${h}`] = (prog.attempts[`${key}:${h}`] ?? 0) + 1;
        push({kind: 'npc_contacts_player', from: npc.id, to: h, mode: 'ask_help', goal: g.id});
        step('asks_player', 'asked', {with: h});
        return true;
      }
      if (!canMeet(npc.id, h)) return changed;
      const r = cur(h, npc.id);
      const willing = r.cooperation - 0.5 * r.resentment - 0.25 * r.irritation + 30 * attachment(C[h], npc.id) + 0.2 * r.trust + (rng() - 0.5) * 20;
      prog.asked[`${key}:${h}`] = endMs;
      if (willing >= GOAL.WILLING && v36) {
        agreed.push({id: `o${(state.obligations ?? []).length + agreed.length + 1}`, from: h, to: npc.id, kind: 'do', what: q.label ?? st.label, quote: null, turn_id: null, made_ms: endMs, due_ms: endMs + GOAL.HELP_DUE_MS, window_ms: 0,
          condition: null, recipient: null, message: null, place_id: null, known_to: [h, npc.id].sort(), status: 'open', result: null, act: 'help', goal: g.id, goal_key: key});
        step('asks_help', 'agreed', {with: h});
      } else if (willing >= GOAL.WILLING) {
        prog.done[key] = {at_ms: endMs, by: h};
        change(npc.id, h, 'sympathy', 2); change(npc.id, h, 'trust', 2);
        step('asks_help', 'agreed', {with: h});
      } else {
        prog.attempts[`${key}:${h}`] = (prog.attempts[`${key}:${h}`] ?? 0) + 1;
        change(npc.id, h, 'irritation', 2);
        step('asks_help', 'refused', {with: h});
      }
    } else if (q.kind === 'relation') {
      if (!C[q.who] || !isAlive(C[q.who])) { fail('того, чьё расположение нужно, больше нет'); return true; }
      if (blocked(q.who, npc.id) || cur(q.who, npc.id).dislike >= 60) { fail(`${nameOf(q.who)} не хочет иметь дела`); return true; }
      if (C[q.who].kind === 'player' || !canMeet(npc.id, q.who)) return changed; // чувства игрока не моделируются; занятый недоступен
      const r = cur(q.who, npc.id);
      const mood = (r.sympathy - (v36 ? NEUTRAL : 0) - r.dislike - r.resentment) / 100 + (C[q.who].personality.temperament.warmth - 0.5) + (rng() - 0.5) * 0.6;
      const dim = ['trust', 'sympathy', 'respect', 'cooperation'].includes(q.dim) ? q.dim : 'sympathy'; // влечение намеренно не «добывается»
      if (mood > -0.2) { change(q.who, npc.id, dim, 3); step('spends_time', 'warmer', {with: q.who}); }
      else { change(q.who, npc.id, 'irritation', 2); prog.attempts[key] = (prog.attempts[key] ?? 0) + 1; step('spends_time', 'cool', {with: q.who}); }
      if ((prog.attempts[key] ?? 0) >= 2 * maxAttempts) fail(`не удалось сблизиться с ${nameOf(q.who)}`);
    } else if (q.kind === 'knowledge') {
      const tried = prog.attempts[key] ?? 0;
      if (tried >= 2 + Math.round(3 * cog.diligence)) { fail('никто не знает или не хочет говорить'); return true; }
      const known = Object.values(C).filter(c => isNpc(c) && isAlive(c) && c.id !== npc.id && c.personality?.cognition
        && (state.relations[npc.id]?.[c.id] || npc.initial_relations?.[c.id] || attachment(npc, c.id) > 0) && canMeet(npc.id, c.id)
        && (prog.asked[`${key}:${c.id}`] === undefined || endMs - prog.asked[`${key}:${c.id}`] >= ASK_COOLDOWN_MS))
        .sort((a, b) => cur(npc.id, b.id).trust - cur(npc.id, a.id).trust || a.id.localeCompare(b.id));
      const c = known[0];
      if (!c) return changed;
      prog.asked[`${key}:${c.id}`] = endMs; prog.attempts[key] = tried + 1;
      // Ответ — из памяти спрошенного и по его готовности говорить; чужая память спрашивающему не доступна.
      const withdrawn = mind.retracted(c.id);
      const m = mind.memoriesOf(c.id).filter(x => !withdrawn.has(x.id) && x.claim.subject === q.about.subject && x.claim.predicate === q.about.predicate && x.reliability >= 0.3)
        .sort((a, b) => b.reliability - a.reliability)[0];
      const willing = cur(c.id, npc.id).trust >= 35 && rng() < 1 - 0.6 * c.personality.cognition.discretion;
      if (m && willing) {
        hear(mind, {teller: c.id, listener: npc.id, m, trust: cur(npc.id, c.id).trust, circumstances: `${nameOf(c.id)} ответил(а), когда я расспрашивал(а)`});
        step('asks_around', 'answered', {with: c.id});
      } else step('asks_around', 'no_answer', {with: c.id});
    } else if (q.kind === 'effort') {
      const was = prog.effort_h[key] ?? 0;
      const add = round(8 * weight * free * (0.4 + 0.6 * cog.diligence), 2);
      prog.effort_h[key] = round(was + add, 2); changed = true;
      const quarter = h => Math.floor(4 * Math.min(1, h / q.hours));
      if (quarter(prog.effort_h[key]) > quarter(was)) step('works', `${25 * quarter(prog.effort_h[key])}%`);
    } else if (q.kind === 'confirmed') {
      // Свершившимся факт делает только мир или игра (канон), не желание NPC.
      if (prog.waiting_on !== key) { prog.waiting_on = key; step('waits', 'needs_confirmation'); }
    }
    check();
    if (g.status === 'active' && prog.stage >= stages.length) achieve(npc, g);
    return changed;
  }

  function satisfied(npc, q, key, prog, g, st) {
    switch (q.kind) {
      case 'relation': return C[q.who] ? cur(q.who, npc.id)[q.dim] >= q.at_least : false;
      case 'knowledge': {
        const withdrawn = mind.retracted(npc.id);
        return mind.memoriesOf(npc.id).some(m => !withdrawn.has(m.id) && m.claim.subject === q.about.subject && m.claim.predicate === q.about.predicate
          && !m.claim.negated && m.reliability >= GOAL.MIN_KNOWN);
      }
      case 'effort': return (prog.effort_h[key] ?? 0) >= q.hours;
      case 'confirmed': return confirmedFact(state, q.claim);
      case 'help': if (v36) {
        // Только настоящее дело, доведённое до конца, и именно это: зонтик над головой насоса не чинит, половина ремонта — не ремонт.
        const who = q.any_of ?? [q.who], names = Object.values(C).map(c => c.name);
        const topic = new Set([...matterOf(q.label ?? '', names), ...(q.label ? [] : matterOf(`${st.label ?? ''} ${g.text}`, names))]);
        const about = text => !topic.size || overlap(matterOf(text, names), topic).length > 0;
        return (state.deeds ?? []).some(d => d.kind === 'help' && d.outcome === 'succeeded' && who.includes(d.actor) && d.beneficiary === npc.id && d.at_ms >= prog.started_ms
            && d.quote && about([d.quote, d.confirmed?.quote, d.circumstances?.quote].filter(Boolean).join(' ')))
          || (state.obligations ?? []).some(o => who.includes(o.from) && o.to === npc.id && o.kind === 'do' && o.status.startsWith('fulfilled') && (o.goal ? o.goal === g.id && o.goal_key === key : o.made_ms >= prog.started_ms && about(`${o.what} ${o.quote ?? ''}`)));
      } else {
        // Помощь игрока — только его поступком в игре (акт help/keep_promise к этому NPC после просьбы).
        const players = (q.any_of ?? [q.who]).filter(h => C[h]?.kind === 'player');
        return players.some(h => prog.asked_turn_seq !== undefined && pairHistory(state, npc.id, h).interactions
          .some(x => x.turn_seq >= prog.asked_turn_seq && x.acts.some(a => a === 'help' || a === 'keep_promise')));
      }
      default: return false;
    }
  }

  function achieve(npc, g) {
    if (g.status !== 'active') return false;
    g.status = 'achieved'; g.achieved_ms = endMs;
    // Сначала случившееся в мире, потом — память того, кто это сделал: воспоминания без события не бывает.
    if (g.aim.outcome && v36 && !confirmedFact(state, g.aim.outcome)) facts.push({id: `goal:${npc.id}:${g.id}:${period}`, proposition: g.aim.outcome, source: `goal:${npc.id}:${g.id}`});
    if (g.aim.outcome) mind.remember(npc.id, {kind: 'observation', claim: g.aim.outcome, source: 'self', reliability: 0.95, circumstances: `добился(лась) своего: ${g.text}`});
    push({kind: 'goal_achieved', from: npc.id, goal: g.id});
    return true;
  }

  const c = {origin: `agenda:p${period}`, tick, period, relation_deltas: Object.values(deltas), social_events: events,
    intentions: [...mind.intentions, ...intentions], intentions_done: done, decisions_created: [...mind.decisions, ...decisions],
    cognition: mind.patch(), goals_set: goalsSet, ...(agreed.length || dropped.length ? {obligations: {created: agreed, updates: dropped}} : {}), ...(facts.length ? {world_facts: facts} : {})};
  c.hash = hashOf(c);
  return c;
}
