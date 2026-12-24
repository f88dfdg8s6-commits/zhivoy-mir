// v3.4: инициатива NPC в сцене — по игровому времени, а не по числу сообщений.
//
// Время сцены делится на абсолютные игровые минуты (от полуночи дня начала календаря). Каждая минута
// обрабатывается ровно один раз (курсор state.scene_life.cursor): десять коротких ходов в пределах одной минуты
// не ускоряют жизнь, а сутки одним шагом и сутки по часу дают одно и то же. Случайность минуты — от зерна
// вселенной, номера минуты, NPC и вида инициативы, поэтому результат не зависит от того, как время нарезано.
//
// У NPC в сцене есть поводы действовать самому — только из его собственного состояния:
//   approach   — сказать игроку лично то, что он собирался (активное обращение contact_player);
//   confront   — высказать игроку претензию (намерение retaliate / confront_later к игроку);
//   reconcile  — подойти помириться (reconcile к игроку);
//   avoid      — отойти подальше (avoid к игроку, пока рядом);
//   tell       — рассказать игроку новость из собственной памяти (что знает сам и откуда — share.js);
//   talk       — заговорить с другим NPC и рассказать ему что-то (присутствующие могут расслышать);
//   leave      — уйти по своим делам, когда засиделся (не персонал); дела и цели торопят;
//   return     — вернуться, если ушёл по делам и у него остались дела к игроку.
// Частота — в час и зависит от характера и срочности; после инициативы — личная пауза (от импульсивности).
// Повтор требует текущего основания: исполненное намерение закрыто, рассказанное не пересказывается тому же,
// ушедший уходит один раз. Решения NPC не подстраиваются под желания игрока.
//
// В ходе (submit_action) окно — длительность хода; инициативы запечатываются вместе с реакциями
// (consequences.scene), их изображение обязательно, повтор повествования их не пересчитывает, применяются они
// при сохранении. Сверх лимита на ход — откладываются движком с причиной (основание остаётся, не теряется).
// При ожидании (advance_time) обращённое к игроку не исполняется (игрок не отвечает), а уходы, возвращения и
// разговоры NPC между собой происходят и попадают в обязательную сводку следующего хода.
import {Mind} from '../cognition/mind.js';
import {propKey, render} from '../cognition/props.js';
import {audible} from '../social/appraise.js';
import {activeDecisions, isAlive, isNpc, relation} from '../social/state.js';
import {applyConsequences} from '../social/resolve.js';
import {seededRandom} from '../util.js';
import {absMs, isV36} from './rules.js';
import {CONTACT_STEP, OFFER_LABEL, offer, sceneWishes} from './courtship.js';
import {hear, shareCandidates, shareChance, toldKey, toldSet} from './share.js';

const MIN = 60_000;
export const SCENE = Object.freeze({COOL_MIN: 12, COOL_MAX: 40, STAY_MIN: 40, STAY_SPAN: 120, LEAVE_PER_H: 0.6, RETURN_AFTER_MIN: 60,
  RETURN_PER_H: 0.5, MAX_PER_TURN: 6, RECAP_MAX: 12});
const PLAYER_BLOCKING = new Set(['no_contact', 'relationship_ended', 'conversation_ended']);
const CONTACT_LABEL = {small_talk: 'заводит с игроком разговор', message: 'подходит к игроку сказать то, что собирался(лась)', invite: 'зовёт игрока',
  call: 'обращается к игроку', confess: 'решается признаться игроку в чувствах', date: 'зовёт игрока провести время вдвоём', confront: 'подходит к игроку с претензией',
  apologize: 'подходит к игроку извиниться', reconcile: 'подходит к игроку помириться', end_relationship: 'говорит игроку, что всё кончено',
  ask_help: 'просит игрока о помощи', thank: 'подходит к игроку поблагодарить', offer_help: 'предлагает игроку помощь', care: 'подходит узнать, как игрок себя чувствует',
  worry: 'подходит к игроку с тревогой: ждал(а) его', remind: 'напоминает игроку об обещанном', ask_explanation: 'спрашивает игрока, почему обещанное не сделано'};

/** Сколько инициатив может случиться за ход: короткий ход — не больше двух, длинный — до шести. */
export const turnCap = ms => Math.min(SCENE.MAX_PER_TURN, Math.max(2, Math.floor(ms / (20 * MIN)) + 1));
const minuteOf = ms => Math.floor(ms / MIN);
/** Состояние сцены v3.4 (создаётся при смене сцены; для старых сцен — с текущего момента). */
export const sceneLife = state => state.scene_life ?? {scene_seq: state.clock.scene_seq, cursor: minuteOf(absMs(state)), cool: {}, recap: []};

/**
 * Обработать минуты сцены до момента toMs (абсолютные мс). Чистая функция: возвращает запечатываемый результат.
 * mode: 'turn' (ход игрока) или 'wait' (время без хода). busy — NPC, занятые ответом игроку в этом ходе;
 * noPlayer — NPC, которые в этом ходе решили не иметь дела с игроком. mind — общий Mind хода (одна нумерация).
 */
export function sceneStep({state, seed, toMs, fromMinute = null, stopOnEvent = false, mode, busy = new Set(), noPlayer = new Set(), mind = new Mind(state), cap = Infinity, prefix = 'scene'}) {
  const L = sceneLife(state);
  const C = state.characters;
  const player = state.scene.present.find(p => C[p.id]?.kind === 'player')?.id ?? null;
  const present = new Map(state.scene.present.map(p => [p.id, {...p}]));
  const entered = {...(state.scene_entered ?? {})};
  const cool = {...L.cool};
  const told = toldSet(state.social_log);
  const closed = new Set();
  // Возвращается один раз за сцену: ушёл снова — значит, дела важнее.
  const cameBack = new Set((state.departures ?? []).filter(d => d.status === 'returned' && d.scene_seq === state.clock.scene_seq && d.returned?.via === 'scene_initiative').map(d => d.npc));
  const departed = new Map((state.departures ?? []).filter(d => d.status === 'away' && d.scene_id === state.scene.id && d.scene_seq === state.clock.scene_seq
    && d.via === 'own_business' && !cameBack.has(d.npc)).map(d => [d.npc, d]));
  const out = {initiatives: [], deferred: [], relation_deltas: [], social_events: [], intentions_done: [], actions: []};
  const v36 = isV36(state), offers = [], wished = new Set(); // v3.6: предложения близости — по одному от каждого за окно
  const deferredKeys = new Set();
  const from = fromMinute ?? L.cursor, last = minuteOf(toMs);
  const names = Object.fromEntries(Object.values(C).map(c => [c.id, c.name]));
  const nameOf = id => C[id]?.name ?? id;
  const active = state.intentions.filter(i => i.status === 'active');
  let k = 0;

  const coolMs = npc => Math.round((SCENE.COOL_MIN + (SCENE.COOL_MAX - SCENE.COOL_MIN) * (1 - npc.personality.temperament.impulsivity)) * MIN);
  const trust = (a, b) => relation(state, a, b).trust;
  const basisOf = m => m.kind === 'observation' ? 'видел(а) сам(а)' : String(m.source).startsWith('place:') ? 'слышал(а) от соседей' : m.source && m.source !== 'self' ? `слышал(а) от ${nameOf(m.source)}` : 'знает';
  const reveal = (holder, m) => ({holder, holder_name: nameOf(holder), claim: m.claim, text: render(m.claim, names), basis: basisOf(m),
    reliability: m.reliability, memory: m.id});

  /** Поводы NPC в момент t — по порядку срочности. */
  function candidates(id, t) {
    const npc = C[id], p = npc.personality, T = p.temperament, soc = p.social?.sociability ?? 0.4;
    const me = present.get(id);
    const list = [];
    const toPlayer = player && mode === 'turn' && !noPlayer.has(id) && !activeDecisions(state, id, player).some(d => PLAYER_BLOCKING.has(d.kind));
    if (toPlayer) {
      for (const i of active.filter(x => x.npc === id && x.about === player && !closed.has(x.id))) {
        if (i.kind === 'contact_player') {
          const rate = i.mode === 'confront' ? 1 + 6 * T.assertiveness : ['confess', 'date'].includes(i.mode) ? 0.5 + 2 * T.impulsivity
            : ['apologize', 'reconcile'].includes(i.mode) ? 1 + 3 * T.warmth : 1.5 + 4 * soc;
          list.push({kind: 'approach', about: player, rate, toPlayer: true, i, label: CONTACT_LABEL[i.mode] ?? 'обращается к игроку'});
        } else if (['retaliate', 'confront_later'].includes(i.kind)) {
          list.push({kind: 'confront', about: player, rate: 0.5 + 4 * T.assertiveness, toPlayer: true, i,
            label: i.kind === 'retaliate' ? 'отвечает игроку на прошлую обиду' : 'высказывает игроку давнюю претензию'});
        } else if (i.kind === 'reconcile') {
          list.push({kind: 'reconcile', about: player, rate: 0.5 + 3 * T.warmth, toPlayer: true, i, label: 'подходит к игроку помириться'});
        } else if (i.kind === 'avoid' && me.distance === 'near') {
          list.push({kind: 'avoid', about: player, rate: 4, toPlayer: true, i, label: 'отходит подальше от игрока'});
        }
      }
      // v3.6: собственное желание NPC — по тем же правилам, что и к другому NPC. Предлагает; отвечает игрок.
      if (v36 && me.distance === 'near' && !wished.has(id)) for (const w of sceneWishes({state, x: id, player, present}))
        list.push({kind: 'offer', about: player, key: w.step, step: w.step, rate: 1.5 * w.drive, toPlayer: true, label: OFFER_LABEL[w.step]});
      if (me.distance === 'near' && trust(id, player) >= 30) {
        const m = shareCandidates({mind, x: npc, listenerId: player, told})[0];
        if (m) list.push({kind: 'tell', about: player, rate: 1.2 * shareChance(npc, m, trust(id, player)) * (0.5 + soc), toPlayer: true, m,
          label: 'рассказывает игроку новость'});
      }
    }
    for (const [y] of [...present].sort(([a], [b]) => a.localeCompare(b))) {
      // Разговор — с тем, кто в той же части сцены (оба рядом с игроком или оба поодаль).
      if (y === id || !isNpc(C[y]) || !isAlive(C[y]) || !C[y].personality || busy.has(y) || (cool[y] ?? -1) > t || present.get(y).distance !== me.distance || present.get(y).concealed) continue;
      const m = shareCandidates({mind, x: npc, listenerId: y, told})[0];
      if (m) list.push({kind: 'talk', about: y, rate: 2 * shareChance(npc, m, trust(id, y)) * (0.5 + soc), m, label: `заводит разговор (собеседник — ${nameOf(y)})`});
    }
    if (me.role !== 'staff') {
      const stayed = (t - (entered[id] ?? L.cursor * MIN)) / MIN;
      const busyWith = active.some(i => i.npc === id && i.about !== player && i.about && !present.has(i.about) && ['retaliate', 'confront_later', 'reconcile', 'protect'].includes(i.kind));
      const project = (state.goals[id] ?? []).some(g => g.status === 'active' && g.aim);
      const stay = (SCENE.STAY_MIN + SCENE.STAY_SPAN * soc) * (project || busyWith ? 0.6 : 1);
      if (stayed >= stay) list.push({kind: 'leave', about: null, rate: SCENE.LEAVE_PER_H * (1 + (project ? 0.5 : 0) + (busyWith ? 0.5 : 0)), label: 'уходит по своим делам'});
    }
    return list;
  }

  function fire(id, c, t) {
    const npc = C[id];
    const rec = {id: `${prefix}:i${++k}`, npc: id, npc_name: npc.name, kind: c.kind, about: c.about, at_ms: t, label: c.label};
    if (c.i) {
      closed.add(c.i.id);
      if (c.kind !== 'avoid') out.intentions_done.push({id: c.i.id, status: 'done', outcome: c.kind === 'approach' ? 'сказал(а) лично' : 'высказал(а) в лицо', reason: 'in_person'});
      rec.intention = c.i.id;
      if (c.i.mode) rec.mode = c.i.mode;
    }
    const step = c.kind === 'offer' ? c.step : v36 && c.kind === 'approach' ? CONTACT_STEP[c.i.mode] : null;
    if (step) {
      wished.add(id);
      if (step === 'flirt') out.social_events.push({kind: 'npc_flirt', from: id, to: c.about, at_ms: t});
      else {
        offers.push(offer({state, id: `${rec.id}:c`, from: id, to: c.about, step, at_ms: t}));
        rec.closeness_id = `${rec.id}:c`; rec.step = step;
        if (c.kind === 'offer') out.social_events.push({kind: 'npc_closeness', from: id, to: c.about, step, closeness: `${rec.id}:c`, at_ms: t});
      }
    }
    if (c.kind === 'avoid') { present.get(id).distance = 'far'; out.actions.push({kind: 'step_away', npc: id, label: c.label, via: 'scene_initiative'}); }
    if (c.kind === 'confront') out.relation_deltas.push({npc: id, subject: c.about, delta: {irritation: -3}});
    if (['approach', 'confront', 'reconcile'].includes(c.kind)) out.social_events.push({kind: 'npc_approached', from: id, to: c.about, what: c.kind, mode: c.i?.mode ?? null, at_ms: t});
    if (c.kind === 'tell') {
      told.add(toldKey(id, c.about, c.m.claim));
      rec.reveal = reveal(id, c.m);
      out.social_events.push({kind: 'told_player', from: id, to: c.about, key: propKey(c.m.claim), subject: c.m.claim.subject, predicate: c.m.claim.predicate,
        basis: rec.reveal.basis, at_ms: t});
    }
    if (c.kind === 'talk') {
      const y = c.about;
      told.add(toldKey(id, y, c.m.claim));
      hear(mind, {teller: id, listener: y, m: c.m, trust: trust(y, id), circumstances: `${npc.name} рассказал(а) в сцене «${state.scene.title || state.scene.id}»`});
      out.social_events.push({kind: 'npc_told', from: id, to: y, key: propKey(c.m.claim), subject: c.m.claim.subject, predicate: c.m.claim.predicate, where: 'scene', at_ms: t});
      // Окружающие слышат по громкости и расстоянию: об обвинениях говорят вполголоса.
      const volume = c.m.claim.predicate === 'did' && !c.m.claim.good ? 'quiet' : 'normal';
      const rng = seededRandom(`${seed}:scene:${minuteOf(t)}:${id}:overhear`);
      const overheard = [];
      for (const [z, pz] of [...present].sort(([a], [b]) => a.localeCompare(b))) {
        if (z === id || z === y || !audible({state, presence: pz, volume, addressee: y, rng, witness: C[z]})) continue;
        overheard.push(z);
        if (C[z]?.kind === 'player') continue;
        hear(mind, {teller: id, listener: z, m: c.m, trust: trust(z, id), factor: 0.8, circumstances: `слышал(а), как ${npc.name} рассказывал(а) это ${nameOf(y)}`});
      }
      rec.volume = volume;
      if (player && overheard.includes(player)) {
        rec.reveal = reveal(id, c.m);
        // Оба собеседника видят, что игрок рядом и слышал: пересказывать ему это ни тот, ни другой не станет.
        told.add(toldKey(id, player, c.m.claim)); told.add(toldKey(y, player, c.m.claim));
        out.social_events.push({kind: 'player_overheard', from: id, to: player, also: y, key: propKey(c.m.claim), subject: c.m.claim.subject, predicate: c.m.claim.predicate, at_ms: t});
      } else rec.label = rec.label.replace(/\)$/, '; слов не слышно)');
      cool[y] = t + coolMs(C[y]);
    }
    if (c.kind === 'leave') {
      present.delete(id);
      out.actions.push({kind: 'leave_scene', npc: id, label: c.label, because_of: null, via: 'own_business', at_ms: t});
    }
    cool[id] = t + coolMs(npc);
    out.initiatives.push(rec);
  }

  let end = last, movedAt;
  for (let m = from; m < last; m++) {
    const t = m * MIN;
    // Возвращение ушедшего по делам: у него остались дела к игроку.
    for (const [id, d] of [...departed].sort(([a], [b]) => a.localeCompare(b))) {
      if (!player || !isAlive(C[id]) || t - (d.at_ms ?? t) < SCENE.RETURN_AFTER_MIN * MIN) continue;
      if (!active.some(i => i.npc === id && i.about === player && !closed.has(i.id) && ['contact_player', 'retaliate', 'confront_later', 'reconcile'].includes(i.kind))) continue;
      const r = seededRandom(`${seed}:scene:${m}:${id}:return`)();
      if (r >= 1 - Math.exp(-SCENE.RETURN_PER_H / 60)) continue;
      departed.delete(id);
      present.set(id, {id, distance: 'near'}); entered[id] = t; cool[id] = t + coolMs(C[id]);
      out.actions.push({kind: 'return_scene', npc: id, label: 'возвращается', at_ms: t});
      out.initiatives.push({id: `${prefix}:i${++k}`, npc: id, npc_name: C[id].name, kind: 'return', about: null, at_ms: t, label: 'возвращается'});
    }
    for (const id of [...present.keys()].sort()) {
      const npc = C[id];
      if (!present.has(id) || !isNpc(npc) || !isAlive(npc) || !npc.personality || busy.has(id) || (cool[id] ?? -1) > t || present.get(id).concealed) continue;
      for (const c of candidates(id, t)) {
        if (c.rate <= 0) continue;
        const r = seededRandom(`${seed}:scene:${m}:${id}:${c.kind}:${c.about ?? ''}${c.key ? `:${c.key}` : ''}`)();
        if (r >= 1 - Math.exp(-c.rate / 60)) continue;
        if (out.initiatives.length >= cap) {
          // Сверх лимита хода: откладывается движком; основание (намерение, несказанное) остаётся.
          const key = `${id}:${c.kind}:${c.about ?? ''}`;
          if (!deferredKeys.has(key)) { deferredKeys.add(key); out.deferred.push({npc: id, kind: c.kind, about: c.about, at_ms: t, reason: 'turn_cap'}); }
          break;
        }
        fire(id, c, t);
        break;
      }
    }
    if (stopOnEvent && out.initiatives.length) { end = m + 1; movedAt = t; break; }
  }
  const effects = {relation_deltas: out.relation_deltas, social_events: out.social_events, intentions_done: out.intentions_done, actions: out.actions, ...(offers.length ? {closeness: {created: offers}} : {})};
  return {from, cursor: Math.max(from, end), mode, ...(movedAt !== undefined ? {event_at: movedAt} : {}), initiatives: out.initiatives, deferred: out.deferred, effects,
    cool: Object.fromEntries(Object.entries(cool).filter(([, v]) => v > end * MIN).sort())};
}

/** Применение результата сцены (из turn_committed или scene_minutes). */
export function applyScene(state, s, cognition = null) {
  const L = state.scene_life = sceneLife(state);
  const actions = s.effects.actions.filter(a => a.kind !== 'return_scene');
  applyConsequences(state, {...s.effects, actions, origin: s.origin, ...(cognition ? {cognition} : {})});
  for (const a of s.effects.actions) {
    if (a.kind === 'leave_scene') {
      const d = (state.departures ?? []).filter(x => x.npc === a.npc && x.status === 'away').at(-1);
      if (d) Object.assign(d, {via: 'own_business', at_ms: a.at_ms});
    }
    if (a.kind === 'return_scene') {
      if (!state.scene.present.some(p => p.id === a.npc)) state.scene.present.push({id: a.npc, distance: 'near'});
      (state.scene_entered ??= {})[a.npc] = a.at_ms;
      for (const d of (state.departures ?? []).filter(x => x.npc === a.npc && x.status === 'away'))
        Object.assign(d, {status: 'returned', returned: {reason: 'вернулся(лась): остались дела', via: 'scene_initiative', turn_seq: state.turn_seq, scene_seq: state.clock.scene_seq}});
    }
  }
  L.cursor = s.cursor;
  L.cool = s.cool;
  if (s.mode === 'wait') L.recap = [...L.recap, ...s.initiatives.map(i => ({npc: i.npc, npc_name: i.npc_name, kind: i.kind, label: i.label, at_ms: i.at_ms,
    ...(i.reveal ? {reveal: i.reveal} : {})}))].slice(-SCENE.RECAP_MAX);
  state.scene_life = L;
}

/** Реакции для обязательного изображения: сводка ожидания (recap) и инициативы окна хода. */
export function sceneReactions(turnId, recap, s) {
  const out = [];
  recap.forEach((r, j) => out.push({id: `${turnId}:w${j + 1}`, npc: r.npc, npc_name: r.npc_name, role: 'recap', reaction: r.kind, label: `${r.label}, пока шло время`,
    ...(r.reveal ? {reveal: r.reveal} : {})}));
  for (const i of s?.initiatives ?? []) out.push({id: i.id, npc: i.npc, npc_name: i.npc_name, role: 'initiative', reaction: i.kind, subject: i.about, label: i.label, ...(i.closeness_id ? {closeness_id: i.closeness_id} : {}),
    ...(i.reveal ? {reveal: i.reveal} : {}), ...(i.volume ? {volume: i.volume} : {})});
  return out;
}


// ---------- Представление для рассказчика (компактно) ----------
const PERIOD_MS = 8 * 3_600_000;
const NEWS = {npc_quarrel: 'поссорился(лась) с', npc_bonding: 'сблизился(лась) с', npc_confronted: 'высказал(а) претензию', npc_apologized: 'извинился(лась) перед',
  npc_protected: 'поддержал(а)', goal_stage_done: 'продвинулся(лась) в своём деле', goal_achieved: 'добился(лась) своего', goal_failed: 'не добился(лась) своего'};

/**
 * Что NPC может рассказать игроку, если зайдёт речь: только из собственной памяти, с основанием (видел сам / слышал от
 * кого — без скрытой цепочки первоисточников), не больше трёх. Это возможность, а не факт: рассказанным становится
 * только то, что NPC действительно сказал (инициатива tell или submit_narration.told).
 */
export function mayTell(state, cid, limit = 3) {
  const C = state.characters, npc = C[cid];
  const player = state.scene.present.find(p => C[p.id]?.kind === 'player')?.id;
  if (!player || !npc?.personality || !isNpc(npc) || !isAlive(npc)) return [];
  if (relation(state, cid, player).trust < 20 || activeDecisions(state, cid, player).some(d => PLAYER_BLOCKING.has(d.kind))) return [];
  const names = Object.fromEntries(Object.values(C).map(c => [c.id, c.name]));
  const nameOf = id => C[id]?.name ?? id;
  return shareCandidates({mind: new Mind(state), x: npc, listenerId: player, told: toldSet(state.social_log)}).slice(0, limit).map(m => ({
    ref: `${cid}:${m.id}`, text: render(m.claim, names), claim: m.claim, key: propKey(m.claim), reliability: m.reliability,
    basis: m.kind === 'observation' ? 'видел(а) сам(а)' : String(m.source).startsWith('place:') ? 'слышал(а) от соседей' : m.source && m.source !== 'self' ? `слышал(а) от ${nameOf(m.source)}` : 'знает',
    willingness: shareChance(npc, m, relation(state, cid, player).trust)}));
}

/** Новости NPC: что можно рассказать и что случилось в его собственной жизни с последней встречи с игроком. */
export function npcNews(state, cid) {
  const C = state.characters;
  const player = state.scene.present.find(p => C[p.id]?.kind === 'player')?.id;
  if (!player || !state.scene.present.some(p => p.id === cid)) return {};
  const tell = mayTell(state, cid).map(({claim, key, ...x}) => x);
  const last = state.life?.last_together?.[`${cid}|${player}`];
  const since = last === undefined ? [] : state.social_log.filter(e => e.period !== undefined && (e.period + 1) * PERIOD_MS > last && (e.from === cid || e.to === cid) && NEWS[e.kind])
    .slice(-4).map(e => {
      const other = e.from === cid ? e.to : e.from;
      return `${NEWS[e.kind]}${other && C[other] && !e.kind.startsWith('goal') ? ' ' + C[other].name : ''}`;
    });
  return {...(tell.length ? {may_tell: tell} : {}), ...(since.length ? {since_last_seen: [...new Set(since)]} : {})};
}

/** Цели — кратко: текст, статус, текущий этап (без внутренностей проекта). */
export function goalsView(state, c) {
  const list = state.goals[c.id] ?? (c.personality?.goals ?? []).map(g => ({...g, status: 'active'}));
  return list.map(g => ({id: g.id, text: g.text, priority: g.priority, status: g.status,
    ...(g.aim && g.status === 'active' ? {stage: g.aim.stages[g.progress?.stage ?? 0]?.label, stages: g.aim.stages.length, done: g.progress?.stage ?? 0} : {}),
    ...(g.failed_reason ? {failed_reason: g.failed_reason} : {}), ...(g.postponed_by ? {postponed: true} : {})}));
}
