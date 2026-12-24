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
import {hostility} from './friction.js';
import {Mind} from '../cognition/mind.js';
import {propKey, render} from '../cognition/props.js';
import {audible} from '../social/appraise.js';
import {activeDecisions, isAlive, isNpc, relation} from '../social/state.js';
import {applyConsequences} from '../social/resolve.js';
import {round, seededRandom} from '../util.js';
import {absMs, isV36} from './rules.js';
import {APPROACH_LABEL, CONTACT_STEP, OFFER_LABEL, offer, sceneApproach, sceneNpcWishes, sceneTalk, sceneWishes} from './courtship.js';
import {compatibility, knows} from './life.js';
import {GOOD_WEIGHT, OUTCOME_K, appraiseGood, deedClaim, deedName} from './deeds.js';
import {willingness} from './kindness.js';
import {knownFeatures} from './appearance.js';
import {BAD_AT, GOOD_AT, TALK, WARM_AT, applyTalks, talkCount, talkMood, talkWeight, tallyTalk} from './talk.js';
import {wouldTell} from './visibility.js';
import {pointOf, whereabouts} from './whereabouts.js';
import {hear, shareCandidates, shareChance, toldKey, toldSet} from './share.js';

const MIN = 60_000;
export const SCENE = Object.freeze({COOL_MIN: 12, COOL_MAX: 40, STAY_MIN: 40, STAY_SPAN: 120, LEAVE_PER_H: 0.6, RETURN_AFTER_MIN: 60,
  RETURN_PER_H: 0.5, MAX_PER_TURN: 6, RECAP_MAX: 12,
  // v3.6: двое общительных рядом заговаривают примерно раз в час-полтора; на отношения это влияет не чаще раза за период.
  CHAT_PER_H: 1.5, AID_PER_H: 6, HOME_PER_H: 3});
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
  // v3.6: к лежащему без сознания и к погибшему не обращаются, и сам он ничего не слышит.
  const player = state.scene.present.find(p => C[p.id]?.kind === 'player' && (isAlive(C[p.id]) || !isV36(state)))?.id ?? null;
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

  // v3.6: кто здесь по своим делам, кому пора и кто подходит — по расписанию; незаписанное расписание ничего не решает.
  const place = v36 && state.places?.[state.scene.place_id] ? state.scene.place_id : null;
  const W = place ? whereabouts(state, from * MIN, (last + 1) * MIN) : null;
  const locals = W ? Object.values(C).filter(c => isNpc(c) && isAlive(c) && c.personality && W.segments(c.id).some(s => s.place_id === place)).map(c => c.id).sort() : [];
  const leftAt = {};
  for (const d of state.departures ?? []) if (d.status === 'away' && d.place_id === place) leftAt[d.npc] = Math.max(leftAt[d.npc] ?? -Infinity, d.at_ms ?? -Infinity);
  /** Должен быть здесь и сам отсюда в этот раз не уходил. */
  const belongs = (id, t) => W?.at(id, t)?.place_id === place && !(leftAt[id] >= pointOf(state, id, t).from);
  const asleep = (id, t) => !!W?.at(id, t)?.rest && !(state.history[id]?.[player]?.interactions ?? []).some(i => i.scene_seq === state.clock.scene_seq);
  /** Пора уходить: началась работа в другом месте или дорога туда, где ждут; домой после смены — не минута в минуту. */
  const due = (id, t) => {
    const s = W?.at(id, t);
    if (!s?.known || s.place_id === place) return 0;
    if (s.away || s.role === 'works') return Infinity;
    // Его дела здесь кончились, пока он был тут (вышло время, пора спать): не минута в минуту, но уходит. Пришёл позже — в гостях.
    if (!s.moving) return pointOf(state, id, t).from > (entered[id] ?? L.cursor * MIN) ? SCENE.HOME_PER_H : 0;
    // Отрезок целиком, а не до конца рассчитываемых минут: выход не зависит от того, как время нарезано на вызовы.
    const next = pointOf(state, id, pointOf(state, id, t).to);
    if (next?.place_id === place) return 0; // дорога ведёт сюда же
    return next?.timed ? Infinity : SCENE.HOME_PER_H;
  };
  const wishes = new Map();
  const npcWishes = (id, y, t) => { const key = `${id}|${y}`; if (!wishes.has(key)) wishes.set(key, sceneNpcWishes({state, x: id, y, at_ms: t})); return wishes.get(key); };
  /** Видимая рана или известное недомогание y, с которым x ещё не подходил(а) за последние сутки. */
  const trouble = (id, y, t) => {
    if (state.social_log.concat(out.social_events).some(e => e.kind === 'npc_offered_aid' && e.from === id && e.to === y && t - e.at_ms < 24 * 60 * MIN)) return null;
    return knownFeatures(state, id, y).find(f => f.kind === 'injury')?.label ?? null;
  };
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
      // v3.6: видит, что человеку плохо, — может подойти сам, без счёта прежних услуг.
      const hurt = v36 ? trouble(id, player, t) : null;
      if (hurt) list.push({kind: 'aid', about: player, rate: SCENE.AID_PER_H * willingness(state, id, player, 'care'), toPlayer: true, hurt, label: `подходит к игроку и предлагает помощь: ${hurt}`});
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
      // v3.6: у NPC есть и своя жизнь рядом с игроком: помочь, проявить интерес, просто поговорить друг с другом.
      if (v36 && !asleep(y, t) && ![[id, y], [y, id]].some(([p, q]) => activeDecisions(state, p, q).some(d => PLAYER_BLOCKING.has(d.kind)))) {
        const hurt = trouble(id, y, t);
        if (hurt) list.push({kind: 'aid', about: y, rate: SCENE.AID_PER_H * willingness(state, id, y, 'care'), hurt, label: `помогает (${nameOf(y)}): ${hurt}`});
        if (!wished.has(id) && !wished.has(y)) for (const w of npcWishes(id, y, t)) list.push({kind: 'court', about: y, key: w.step, step: w.step, rate: 1.5 * w.drive, label: `${APPROACH_LABEL[w.step]} ${nameOf(y)}`});
        const soc2 = C[y].personality.social?.sociability ?? 0.4;
        list.push({kind: 'chat', about: y, rate: SCENE.CHAT_PER_H * (soc + soc2) / 2 * (knows(state, npc, C[y]) ? 1 : 0.35), label: `разговаривает (${nameOf(y)})`});
      }
    }
    const time = due(id, t);
    if (time) list.unshift({kind: 'leave', about: null, key: 'due', rate: time, label: 'уходит: пора по своим делам'});
    else if (me.role !== 'staff' && !(belongs(id, t) && W.at(id, t).role !== 'frequents')) {
      const stayed = (t - (entered[id] ?? L.cursor * MIN)) / MIN;
      const busyWith = active.some(i => i.npc === id && i.about !== player && i.about && !present.has(i.about) && ['retaliate', 'confront_later', 'reconcile', 'protect'].includes(i.kind));
      const project = (state.goals[id] ?? []).some(g => g.status === 'active' && g.aim);
      const stay = (SCENE.STAY_MIN + SCENE.STAY_SPAN * soc) * (project || busyWith ? 0.6 : 1);
      if (stayed >= stay) list.push({kind: 'leave', about: null, rate: SCENE.LEAVE_PER_H * (1 + (project ? 0.5 : 0) + (busyWith ? 0.5 : 0)), label: 'уходит по своим делам'});
    }
    return list;
  }

  const deeds = {records: [], appraisals: []}, hearts = [], talked = {};
  const overhears = (id, y, volume, t) => !!player && ![id, y].includes(player) && audible({state, presence: present.get(player), volume, addressee: y, rng: seededRandom(`${seed}:scene:${minuteOf(t)}:${id}:overhear`), witness: C[player]});
  /** Обычный разговор двух NPC: настроение и расположение у каждого своё. На отношения влияет не чаще раза за период. */
  function chat(x, y, t, rec) {
    const k = Math.floor(t / PERIOD_MS), pair = e => [e.from, e.to].includes(x) && [e.from, e.to].includes(y);
    const again = state.social_log.concat(out.social_events).some(e => e.kind === 'npc_chat' && pair(e) && Math.floor(e.at_ms / PERIOD_MS) === k);
    const rng = seededRandom(`${seed}:scene:${minuteOf(t)}:${x}:${y}:chat`), comp = compatibility(C[x], C[y]), mood = {};
    for (const [a, b] of [[x, y], [y, x]]) {
      const r = relation(state, a, b), T = C[a].personality.temperament;
      mood[a] = v36 ? talkMood({comp, T, r, roll: rng()}) : comp * 0.5 + (T.warmth - 0.5) + (r.sympathy - r.resentment - r.dislike) / 100 + (rng() - 0.5) * (0.4 + 0.8 * T.volatility);
      if (again) continue;
      if (mood[a] <= GOOD_AT && mood[a] >= BAD_AT) continue;
      const sign = mood[a] > 0 ? 1 : -1, w = talkWeight(talkCount(state, a, b, sign) + (talked[`${a}>${b}`]?.[sign > 0 ? 0 : 1] ?? 0));
      out.relation_deltas.push({npc: a, subject: b, delta: Object.fromEntries(Object.entries(sign > 0 ? TALK.GOOD : TALK.BAD).map(([d, v]) => [d, round(v * w)]))});
      tallyTalk(talked, a, b, sign);
    }
    const low = Math.min(mood[x], mood[y]), quarrel = !again && low < (v36 ? BAD_AT : -0.25) && [[x, y], [y, x]].some(([a, b]) => relation(state, a, b).irritation > 50) && [[x, y], [y, x]].some(([a, b]) => relation(state, a, b).sympathy < 40);
    if (!again && !knows(state, C[x], C[y])) out.social_events.push({kind: 'npc_met', from: x, to: y, at_ms: t, where: 'scene', seen_by_player: true});
    if (!again && low > WARM_AT) { const s = sceneTalk({state, seed, x, y, at_ms: t}); out.relation_deltas.push(...s.deltas); hearts.push(s.closeness); }
    out.social_events.push({kind: 'npc_chat', from: x, to: y, at_ms: t, where: 'scene', seen_by_player: true}, ...(quarrel ? [{kind: 'npc_quarrel', from: x, to: y, at_ms: t, where: 'scene', seen_by_player: true, ...(v36 ? hostility([{id: x, r: relation(state, x, y), mood: mood[x]}, {id: y, r: relation(state, y, x), mood: mood[y]}], BAD_AT) : {})}] : []));
    rec.label = quarrel ? `ссорится (${nameOf(y)})` : `разговаривает (${nameOf(y)})${low > GOOD_AT ? ', оба увлечены' : low < (v36 ? BAD_AT : -0.25) ? ', разговор не клеится' : ''}`;
    cool[y] = t + coolMs(C[y]);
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
    if (c.kind === 'aid') {
      out.social_events.push({kind: 'npc_offered_aid', from: id, to: c.about, at_ms: t, where: 'scene', seen_by_player: true});
      // Игрок решает сам; NPC — принимает заботу, и это поступок с той же записью и оценкой, что у игрока.
      if (isNpc(C[c.about])) {
        const seen = [...present].filter(([z, p]) => z !== id && z !== c.about && isNpc(C[z]) && !p.concealed).map(([z]) => z).sort();
        const d = {id: `${rec.id}:d`, actor: id, beneficiary: c.about, kind: 'care', good: true, outcome: 'succeeded', weight: GOOD_WEIGHT.care, turn_id: null, at_ms: t, place: state.scene.place ?? null,
          slot: state.scene.time_slot ?? null, scene_seq: state.clock.scene_seq, observers: [c.about, ...seen].sort(), value: deedName('care', 'succeeded', nameOf(c.about))};
        const a = appraiseGood({npc: C[c.about], deed: d, role: 'beneficiary', rel: relation(state, c.about, id), factor: OUTCOME_K.succeeded});
        deeds.records.push(d);
        deeds.appraisals.push({deed_id: d.id, npc: c.about, role: 'beneficiary', via: 'self', label: a.label, gratitude: a.gratitude, outcome: 'succeeded'});
        out.relation_deltas.push({npc: c.about, subject: id, delta: a.delta});
        for (const z of d.observers) mind.remember(z, {kind: 'observation', claim: deedClaim(d), source: 'self', reliability: 0.9, circumstances: `${z === c.about ? 'было со мной' : 'видел(а)'} в сцене «${state.scene.title || state.scene.id}»`});
      }
    }
    if (c.kind === 'court') {
      wished.add(id); wished.add(c.about);
      const res = sceneApproach({state, seed, mind, x: id, y: c.about, step: c.step, prefix: rec.id, at_ms: t});
      // Слова вполголоса слышит только тот, кто рядом и прислушался; объятие и поцелуй видны и без слов.
      const heard = overhears(id, c.about, 'quiet', t), open = ['embrace', 'kiss'].includes(c.step);
      rec.label = heard || open ? `${c.label}; ${nameOf(c.about)} ${res.response}` : `негромко говорит (${nameOf(c.about)}; слов не слышно)`;
      out.social_events.push(...res.events.map(e => ({...e, ...(heard || open ? {seen_by_player: true} : {})})));
      out.relation_deltas.push(...res.deltas); hearts.push(res.closeness);
      cool[c.about] = t + coolMs(C[c.about]);
    }
    if (c.kind === 'chat') chat(id, c.about, t, rec);
    if (c.kind === 'leave') {
      present.delete(id); leftAt[id] = t;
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
      if (W && (due(id, t) || W.at(id, t)?.rest)) continue;
      if (!active.some(i => i.npc === id && i.about === player && !closed.has(i.id) && ['contact_player', 'retaliate', 'confront_later', 'reconcile'].includes(i.kind))) continue;
      const r = seededRandom(`${seed}:scene:${m}:${id}:return`)();
      if (r >= 1 - Math.exp(-SCENE.RETURN_PER_H / 60)) continue;
      departed.delete(id);
      present.set(id, {id, distance: 'near'}); entered[id] = t; cool[id] = t + coolMs(C[id]);
      out.actions.push({kind: 'return_scene', npc: id, label: 'возвращается', at_ms: t});
      out.initiatives.push({id: `${prefix}:i${++k}`, npc: id, npc_name: C[id].name, kind: 'return', about: null, at_ms: t, label: 'возвращается'});
    }
    // v3.6: пришёл по своим делам — туда, где ему и положено быть в это время, со своей дорогой позади.
    for (const id of locals) {
      // Ушёл в этот раз — не вернётся (belongs); завтра в свой час — придёт снова, даже если сцена та же.
      if (present.has(id) || out.initiatives.length >= cap || !belongs(id, t)) continue;
      departed.delete(id);
      const distance = state.scene.publicness === 'private' ? 'near' : 'far';
      present.set(id, {id, distance}); entered[id] = t; cool[id] = t + coolMs(C[id]);
      out.actions.push({kind: 'arrive_scene', npc: id, distance, label: 'приходит', at_ms: t});
      out.initiatives.push({id: `${prefix}:i${++k}`, npc: id, npc_name: C[id].name, kind: 'arrive', about: null, at_ms: t, label: 'приходит'});
    }
    for (const id of [...present.keys()].sort()) {
      const npc = C[id];
      if (!present.has(id) || !isNpc(npc) || !isAlive(npc) || !npc.personality || busy.has(id) || present.get(id).concealed) continue;
      // Пора — значит пора: личная пауза между репликами уходу по делам не мешает.
      if ((cool[id] ?? -1) > t && !due(id, t) || asleep(id, t)) continue;
      for (const c of (cool[id] ?? -1) > t ? candidates(id, t).filter(q => q.key === 'due') : candidates(id, t)) {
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
  const effects = {relation_deltas: out.relation_deltas, social_events: out.social_events, intentions_done: out.intentions_done, actions: out.actions, ...(Object.keys(talked).length ? {talked} : {}), ...(deeds.records.length ? {deeds36: deeds} : {}),
    ...(offers.length || hearts.length ? {closeness: {created: [...offers, ...hearts.flatMap(h => h.created)], ...(hearts.length ? {updates: hearts.flatMap(h => h.updates), bonds: hearts.flatMap(h => h.bonds), marks: hearts.flatMap(h => h.marks)} : {})}} : {})};
  return {from, cursor: Math.max(from, end), mode, ...(movedAt !== undefined ? {event_at: movedAt} : {}), initiatives: out.initiatives, deferred: out.deferred, effects,
    cool: Object.fromEntries(Object.entries(cool).filter(([, v]) => v > end * MIN).sort())};
}

/** Применение результата сцены (из turn_committed или scene_minutes). */
export function applyScene(state, s, cognition = null) {
  const L = state.scene_life = sceneLife(state);
  const actions = s.effects.actions.filter(a => !['return_scene', 'arrive_scene'].includes(a.kind));
  applyConsequences(state, {...s.effects, actions, origin: s.origin, ...(cognition ? {cognition} : {})});
  for (const a of s.effects.actions) {
    if (a.kind === 'leave_scene') {
      const d = (state.departures ?? []).filter(x => x.npc === a.npc && x.status === 'away').at(-1);
      if (d) Object.assign(d, {via: 'own_business', at_ms: a.at_ms});
    }
    if (a.kind === 'arrive_scene' && !state.scene.present.some(p => p.id === a.npc)) {
      state.scene.present.push({id: a.npc, distance: a.distance});
      (state.scene_entered ??= {})[a.npc] = a.at_ms;
      for (const d of (state.departures ?? []).filter(x => x.npc === a.npc && x.status === 'away')) Object.assign(d, {status: 'returned', returned: {reason: 'пришёл(шла) по своим делам', via: 'schedule', turn_seq: state.turn_seq, scene_seq: state.clock.scene_seq}});
    }
    if (a.kind === 'return_scene') {
      if (!state.scene.present.some(p => p.id === a.npc)) state.scene.present.push({id: a.npc, distance: 'near'});
      (state.scene_entered ??= {})[a.npc] = a.at_ms;
      for (const d of (state.departures ?? []).filter(x => x.npc === a.npc && x.status === 'away'))
        Object.assign(d, {status: 'returned', returned: {reason: 'вернулся(лась): остались дела', via: 'scene_initiative', turn_seq: state.turn_seq, scene_seq: state.clock.scene_seq}});
    }
  }
  applyTalks(state, s.effects.talked);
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

/** v3.6: и хорошее тоже — новость. Слово — от лица рассказывающего: кому помог, с кем виделся. Личное — только при доверии (visibility.js). */
const NEWS_V36 = {...NEWS, npc_met: 'познакомился(лась):', npc_helped: 'помощь по-соседски:', npc_outing: 'провели время вместе:', npc_goal_help: 'помощь с делом:', npc_visited: 'проведывание:', npc_thanked: 'благодарность:', npc_repaid: 'ответная помощь:', npc_stood_up: 'заступничество в разговоре:',
  npc_date: 'провёл(а) время вдвоём:', npc_couple: 'теперь вместе:', npc_breakup: 'расставание:'};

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
  const since = last === undefined ? [] : state.social_log.filter(e => e.period !== undefined && (e.period + 1) * PERIOD_MS > last && (e.from === cid || e.to === cid) && (isV36(state) ? NEWS_V36[e.kind] && wouldTell(state, cid, player, e) : NEWS[e.kind]))
    .slice(-4).map(e => {
      const other = e.from === cid ? e.to : e.from;
      return `${(isV36(state) ? NEWS_V36 : NEWS)[e.kind]}${other && C[other] && !e.kind.startsWith('goal') ? ' ' + C[other].name : ''}`;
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
