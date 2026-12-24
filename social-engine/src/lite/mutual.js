// v3.6, группы B и D между ходами: взаимность, забота и обязательства за один социальный период (8 ч).
//
// Отдельное событие журнала (mutual_period) после встреч и собственных дел: прежние шаги периода и их случайность не
// меняются. Каждое действие требует возможности: адресат жив, оба не заняты сценой игрока, встретились или NPC сам нашёл
// время дойти. Намерение не равно поступку: благодарность, забота и ответная помощь появляются только исполненными
// событиями. Движок не придумывает имущества: «ответить добром» — это предложение помощи и затраченное время, не подарок.
// С игроком NPC лишь обращается (contact_player): решения и слова игрока не моделируются.
import {activeDecisions, addDelta, attachment, isAlive, isNpc, relation} from '../social/state.js';
import {Mind} from '../cognition/mind.js';
import {propKey} from '../cognition/props.js';
import {clamp, hashOf, round, seededRandom} from '../util.js';
import {GOOD_WEIGHT, OUTCOME_K, appraiseGood, deedClaim, deedIntentions, deedName, foundClaim} from './deeds.js';
import {injuryClaim, notice} from './appearance.js';
import {knowsFate} from './peril.js';
import {accepts, effort, motiveOf, occasion, willingness} from './kindness.js';
import {trace} from './trace.js';
import {epochMs} from './time.js';
import {KIND_K, PENDING, keptDelta, upstream} from './obligations.js';
import {whereabouts} from './whereabouts.js';
import {SHARE, hear, toldKey, toldSet} from './share.js';

const H = 3_600_000, PERIOD_MS = 8 * H;
const pairKey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);
/** Сколько часов чужой работы снимает помощь за один раз. */
const HELP_HOURS = 2;
/** Сколько ещё ждут обещанной помощи после срока. */
const GOAL_GRACE_MS = 48 * H;
const BLOCKING = new Set(['no_contact', 'no_cooperation', 'relationship_ended']);
export const MUTUAL = Object.freeze({TRIES: 2, CLOSE: 0.3, FRIEND: 60, VISIT_EVERY_MS: 48 * H, NEWS_FRESH_MS: 14 * 24 * H, REPAY_DUE_MS: 7 * 24 * H, ERRAND_TTL_MS: 7 * 24 * H});

export function mutualPeriod({state, seed, period, weight = 1, met = []}) {
  const C = state.characters, tick = state.clock.tick_seq, endMs = (period + 1) * PERIOD_MS;
  const rngOf = key => seededRandom(`${seed}:mutual:${period}:${key}`);
  const deltas = {}, events = [], done = [], intentions = [], records = [], appraisals = [], updates = [], created = [], goalsSet = {};
  const mind = new Mind(state, {tick});
  mind.deltas = deltas;
  const push = e => events.push({tick, period, ...e});
  const alive = id => isAlive(C[id]);
  const npcOk = id => isNpc(C[id]) && alive(id) && C[id].personality;
  const W = whereabouts(state, Math.max(period * PERIOD_MS, state.life?.accounted_from ?? 0), endMs);
  const metNow = new Set(met);
  const nameOf = id => C[id]?.name ?? id;
  const blocked = (a, b) => activeDecisions(state, a, b).some(d => BLOCKING.has(d.kind));
  const told = toldSet(state.social_log);
  const byId = (a, b) => a.id.localeCompare(b.id, 'en', {numeric: true});
  const active = kind => state.intentions.filter(i => i.status === 'active' && i.kind === kind).sort(byId);
  const close = (i, status, outcome) => { done.push({id: i.id, status, outcome}); push({kind: 'intention_closed', from: i.npc, to: i.about ?? null, intention: i.id, status, what: i.kind}); };
  /** Увиделись в этом периоде или NPC сам нашёл время дойти — если за период был час, когда оба могли быть вместе. */
  const reach = (from, to, key, drive) => {
    if (metNow.has(pairKey(from, to))) return true;
    return rngOf(`reach:${key}`)() < clamp(drive, 0, 0.9) * W.together(from, to).share * weight;
  };
  const contact = (from, mode, extra = {}) => {
    const pl = Object.values(C).find(c => c.kind === 'player');
    if (!pl || !isAlive(pl) && knowsFate(state, from, pl.id) || blocked(from, pl.id) || state.intentions.some(i => i.status === 'active' && i.npc === from && i.kind === 'contact_player' && i.mode === mode)) return;
    const r = relation(state, from, pl.id);
    intentions.push({npc: from, kind: 'contact_player', about: pl.id, priority: 2, disclosure: 'message', mode, ...extra,
      basis: {sympathy: round(r.sympathy, 1), attraction: round(r.attraction, 1), trust: round(r.trust, 1), resentment: round(r.resentment, 1)}});
    push({kind: 'npc_contacts_player', from, to: pl.id, mode});
  };
  /** Поступок NPC для NPC вне сцены: та же запись, память и оценка, что у поступка игрока. */
  const deed = (kind, actor, beneficiary, scale = 1, need = null, outcome = 'succeeded', extra = {}) => {
    const d = {id: `p${period}:d${records.length + 1}`, actor, beneficiary, kind, good: true, outcome, weight: GOOD_WEIGHT[kind], ...extra, turn_id: null, period, at_ms: endMs, place: null, slot: null,
      scene_seq: null, observers: alive(beneficiary) && !extra.concealed ? [beneficiary] : [], value: deedName(kind, outcome, nameOf(beneficiary))};
    records.push(d);
    if (!npcOk(beneficiary)) return;
    if (extra.concealed) { // сделал незаметно: получатель находит результат и не знает, чей он
      mind.remember(beneficiary, {kind: 'observation', claim: foundClaim(d), source: 'self', reliability: 0.6, circumstances: 'обнаружил(а) сделанное', at: {}});
      return {d, a: null};
    }
    const recent = (state.deeds ?? []).filter(x => x.actor === actor && x.beneficiary === beneficiary && x.kind === kind && Object.hasOwn(x.appraisals, beneficiary) && endMs - x.at_ms < MUTUAL.VISIT_EVERY_MS).length;
    // Бытовая мелочь от того же человека скоро привычна: отношения меняет не их число.
    const usual = need === 'everyday' ? state.social_log.filter(e => e.kind === 'npc_helped' && e.need === 'everyday' && e.from === actor && e.to === beneficiary).length : 0;
    const a = appraiseGood({npc: C[beneficiary], deed: d, role: 'beneficiary', rel: relation(state, beneficiary, actor), factor: OUTCOME_K[outcome] * scale, novelty: 1 / (1 + recent + usual)});
    for (const [dim, v] of Object.entries(a.delta)) addDelta(deltas, beneficiary, actor, dim, v);
    appraisals.push({deed_id: d.id, npc: beneficiary, role: 'beneficiary', via: 'self', label: a.label, gratitude: a.gratitude, outcome});
    mind.remember(beneficiary, {kind: 'observation', claim: deedClaim(d), source: 'self', reliability: 0.9, circumstances: 'было со мной', at: {}});
    return {d, a};
  };

  // ---------- Благодарность и ответное добро между NPC ----------
  for (const i of active('thank')) {
    if (!npcOk(i.npc) || !npcOk(i.about)) continue;
    if (!reach(i.npc, i.about, i.id, 0.3 + 0.4 * C[i.npc].personality.temperament.warmth)) continue;
    addDelta(deltas, i.about, i.npc, 'sympathy', 2);
    push({kind: 'npc_thanked', from: i.npc, to: i.about, deed_id: i.deed_id});
    close(i, 'done', `поблагодарил(а) ${nameOf(i.about)}`);
  }
  let oN = (state.obligations ?? []).length;
  for (const i of active('repay')) {
    if (!npcOk(i.npc) || !npcOk(i.about)) continue;
    if (!reach(i.npc, i.about, i.id, 0.3 + 0.4 * C[i.npc].personality.temperament.assertiveness)) continue;
    push({kind: 'npc_offered_help', from: i.npc, to: i.about, deed_id: i.deed_id});
    created.push({id: `o${++oN}`, from: i.npc, to: i.about, kind: 'do', what: `помочь в ответ: ${nameOf(i.about)}`, quote: null, turn_id: null, made_ms: endMs, due_ms: endMs + MUTUAL.REPAY_DUE_MS, window_ms: 0,
      condition: null, recipient: null, message: null, place_id: null, known_to: [i.npc, i.about].sort(), status: 'open', result: null, act: 'help'});
    close(i, 'done', `предложил(а) помощь ${nameOf(i.about)}`);
  }

  // ---------- Обещания NPC: сделать, передать ----------
  const obligations = (state.obligations ?? []).filter(o => PENDING.has(o.status));
  const up = (o, status, extra = {}) => updates.push({id: o.id, status, at_ms: endMs, ...extra});
  for (const o of obligations) {
    if (o.status === 'conditional' || !npcOk(o.from) || o.made_ms >= endMs) continue;
    if (o.kind === 'deliver') {
      if (!npcOk(o.recipient)) { if (!alive(o.recipient) && C[o.recipient]?.status === 'dead') up(o, 'impossible', {result: 'получателя больше нет', creditor_knows: false}); continue; }
      if (endMs - o.made_ms > MUTUAL.ERRAND_TTL_MS) { up(o, 'cancelled', {result: 'случай так и не представился', creditor_knows: false}); continue; }
      if (!reach(o.from, o.recipient, o.id, 0.3 + 0.5 * (C[o.from].personality.cognition?.diligence ?? 0.5))) continue;
      deliverTo({mind, state, o, messenger: o.from});
      push({kind: 'npc_delivered', from: o.from, to: o.recipient, obligation: o.id});
      up(o, o.due_ms === null || endMs <= o.due_ms + o.window_ms || o.status !== 'overdue' ? 'fulfilled' : 'fulfilled_late', {result: `передано: ${nameOf(o.recipient)}`, creditor_knows: false});
      updates.push(...upstream(state, o, endMs));
    } else if (o.goal && npcOk(o.to)) {
      // Согласился помочь с делом — это ещё впереди: дойти, взяться и довести до конца. Чем кончится, решают его усердие и случай.
      if (o.status === 'overdue' && endMs > o.due_ms + GOAL_GRACE_MS) { up(o, 'broken', {result: 'так и не собрался(лась)', creditor_knows: true}); push({kind: 'npc_help_lapsed', from: o.from, to: o.to, obligation: o.id, goal: o.goal}); continue; }
      const r = relation(state, o.from, o.to), D = C[o.from].personality.cognition?.diligence ?? 0.5;
      if (blocked(o.from, o.to) || Math.max(r.resentment, r.dislike) >= 60) { up(o, 'broken', {result: 'передумал(а) помогать', creditor_knows: true}); push({kind: 'npc_help_lapsed', from: o.from, to: o.to, obligation: o.id, goal: o.goal}); continue; }
      if (!reach(o.from, o.to, o.id, 0.4 + 0.4 * D)) continue;
      const roll = rngOf(`goal-help:${o.id}:${o.tries ?? 0}`)(), good = 0.5 + 0.4 * D, tries = (o.tries ?? 0) + 1;
      const outcome = roll < good ? 'succeeded' : roll < good + (1 - good) / 2 ? 'partial' : 'failed';
      const {d, a} = deed('help', o.from, o.to, 1, 'goal', outcome, {quote: o.what, obligation: o.id});
      push({kind: 'npc_goal_help', from: o.from, to: o.to, goal: o.goal, result: outcome, obligation: o.id, deed_id: d.id});
      intentions.push(...deedIntentions({state, npc: C[o.to], deed: d, gratitude: a.gratitude, label: a.label, rng: rngOf(`thanks:${d.id}`)}));
      if (outcome === 'succeeded') up(o, o.status === 'overdue' ? 'fulfilled_late' : 'fulfilled', {tries, result: 'помог(ла), дело сделано', creditor_knows: true});
      else if (outcome === 'failed' && tries >= MUTUAL.TRIES) up(o, 'impossible', {tries, result: 'взялся(лась), но не вышло', creditor_knows: true});
      else up(o, outcome === 'partial' ? 'partial' : o.status, {tries, note: outcome});
    } else if (o.act === 'help' && npcOk(o.to) && reach(o.from, o.to, o.id, 0.4 + 0.3 * C[o.from].personality.temperament.warmth)) {
      deed('help', o.from, o.to);
      up(o, o.status === 'overdue' ? 'fulfilled_late' : 'fulfilled', {result: 'помог(ла) в ответ', creditor_knows: true});
      push({kind: 'npc_repaid', from: o.from, to: o.to, obligation: o.id});
    }
  }
  // Тот, кто просил передать, узнаёт об исполнении, когда сам видится с получателем или исполнителем.
  for (const o of (state.obligations ?? []).filter(x => x.kind === 'deliver' && x.status.startsWith('fulfilled') && x.creditor_knows === false && npcOk(x.to))) {
    if (!metNow.has(pairKey(o.to, o.recipient)) && !metNow.has(pairKey(o.to, o.from))) continue;
    const d = keptDelta(state, o, o.status === 'fulfilled' ? 1 : 0.3);
    if (d) for (const [dim, v] of Object.entries(d.delta)) addDelta(deltas, d.npc, d.subject, dim, v);
    updates.push({id: o.id, status: o.status, at_ms: endMs, creditor_knows: true});
  }

  // ---------- Ожидание: напомнить, встревожиться, перестать ждать ----------
  // Ждущий судит по тому, что знает сам: незаметно вернувшийся для него всё ещё не вернулся.
  const unseen = (state.obligations ?? []).filter(o => o.kind === 'return' && o.status.startsWith('fulfilled') && o.creditor_knows === false && o.due_ms !== null && endMs > o.due_ms + o.window_ms);
  for (const o of [...obligations, ...unseen]) {
    const late = o.status === 'overdue' || unseen.includes(o);
    if (!late || !npcOk(o.to) || updates.some(u => u.id === o.id) || o.excuse?.believed) continue;
    const npc = C[o.to], T = npc.personality.temperament, r = relation(state, o.to, o.from), waited = endMs - (o.due_ms + o.window_ms);
    const toPlayer = C[o.from]?.kind === 'player', closeOne = attachment(npc, o.from) >= MUTUAL.CLOSE || r.sympathy >= MUTUAL.FRIEND;
    if (!o.stage) {
      // Близкий и тёплый сначала тревожится, прямой — напоминает, остальные молча ждут.
      const stage = closeOne && T.warmth >= 0.5 ? 'worried' : T.assertiveness >= 0.5 ? 'reminded' : 'waiting';
      up(o, o.status, {stage, note: stage});
      if (stage !== 'waiting') { if (toPlayer) contact(o.to, stage === 'worried' ? 'worry' : 'remind', {obligation: o.id}); else push({kind: 'npc_reminded', from: o.to, to: o.from, obligation: o.id}); }
    } else if (o.stage !== 'gave_up' && waited >= 24 * H * (0.5 + 2 * T.patience)) {
      // Судит по тому, что знает: причины не услышал. Объяснение и исполнение позже это исправляют.
      const drop = round(8 * KIND_K[o.kind] * (0.5 + npc.personality.grudge.holds));
      addDelta(deltas, o.to, o.from, 'trust', -drop); addDelta(deltas, o.to, o.from, 'cooperation', -round(drop / 2));
      up(o, o.status, {stage: 'gave_up', note: 'gave_up', revised: drop});
      if (toPlayer && T.assertiveness >= 0.5) contact(o.to, 'ask_explanation', {obligation: o.id});
      push({kind: 'npc_gave_up_waiting', from: o.to, to: o.from, obligation: o.id});
    }
  }

  // ---------- Проведать того, кому плохо ----------
  for (const x of Object.values(C).filter(c => npcOk(c.id) && c.personality.cognition).sort((a, b) => a.id.localeCompare(b.id))) {
    const gone = mind.retracted(x.id);
    // Тревога держится на вестях: две недели ничего нового о болезни — и навещать «больного» уже незачем. Что человек
    // поправился, движок при этом не выдумывает: это скажет рассказчик, замеченное заживление или сам человек.
    const sick = new Map(), epoch = epochMs(state);
    for (const m of mind.memoriesOf(x.id)) if (m.claim.predicate === 'unwell' && !gone.has(m.id) && m.reliability >= SHARE.MIN_RELIABILITY) sick.set(m.claim.subject, !m.claim.negated && endMs - epoch - (m.at?.social_hours ?? 0) * H < MUTUAL.NEWS_FRESH_MS);
    for (const [id, ill] of [...sick].sort()) {
      if (!ill || id === x.id || !C[id] || C[id].status === 'dead' || blocked(x.id, id)) continue;
      const r = relation(state, x.id, id), T = x.personality.temperament;
      if (attachment(x, id) < MUTUAL.CLOSE && r.sympathy < MUTUAL.FRIEND) continue;
      const pending = state.intentions.some(i => i.npc === x.id && i.about === id && i.status === 'active' && (i.kind === 'care_visit' || i.mode === 'care'));
      const last = [...state.social_log, ...events].findLast(e => e.from === x.id && e.to === id && (e.kind === 'npc_visited' || (e.kind === 'npc_contacts_player' && e.mode === 'care')));
      if (pending || (last && endMs - (last.period + 1) * PERIOD_MS < MUTUAL.VISIT_EVERY_MS)) continue;
      if (rngOf(`care:${x.id}:${id}`)() >= (0.2 + 0.6 * T.warmth) * weight) continue;
      if (C[id].kind === 'player') contact(x.id, 'care'); else intentions.push({npc: x.id, kind: 'care_visit', about: id, priority: 3});
    }
  }
  for (const i of active('care_visit')) {
    if (!npcOk(i.npc) || !C[i.about] || C[i.about].status === 'dead') continue;
    if (!reach(i.npc, i.about, i.id, 0.4 + 0.5 * C[i.npc].personality.temperament.warmth)) continue;
    push({kind: 'npc_visited', from: i.npc, to: i.about});
    deed('care', i.npc, i.about);
    close(i, 'done', `проведал(а) ${nameOf(i.about)}`);
  }

  // ---------- Доброе дело по собственному почину: встретились, есть повод, и человек сам этого хочет ----------
  const helped = new Set(records.map(d => d.actor));
  for (const k of [...metNow].sort()) {
    const [a, b] = k.split('|');
    if (!npcOk(a) || !npcOk(b)) continue;
    const rng = rngOf(`kind:${k}`), first = rng() < 0.5, roll = rng(), will = rng();
    for (const [x, y] of first ? [[a, b], [b, a]] : [[b, a], [a, b]]) {
      if (helped.has(x) || blocked(x, y) || blocked(y, x)) continue;
      const o = occasion({state, x, y, at_ms: endMs, roll});
      if (!o) continue;
      trace(`need:${o.need}`);
      const can = willingness(state, x, y, o.kind);
      if (can <= 0) { trace('help:unable_or_hostile'); continue; }
      if (will >= can) { trace('help:unwilling'); continue; }
      trace('help:decided');
      helped.add(x);
      const motive = motiveOf(state, x, y, o.kind), P = C[x].personality, own = rngOf(`deed:${k}:${x}`), base = {from: x, to: y, need: o.need, ...(o.cause ? {cause: o.cause} : {}), motive};
      // Сдержанный иногда помогает так, чтобы не узнали; с участием к расстроенному так не бывает — оно и есть разговор.
      const hidden = o.need !== 'upset' && motive !== 'gain' && motive !== 'impress' && own() < 0.5 * Math.max(0, (P.cognition?.discretion ?? 0.5) - 0.5);
      if (!hidden && !accepts(state, y, x)) { trace('help:refused'); push({kind: 'npc_help_refused', ...base}); addDelta(deltas, x, y, 'sympathy', -1); break; }
      // Настоящее дело требует времени обоих; нет его сейчас — договорились на другой раз, и это обещание.
      if (!hidden && o.need === 'project' && W.together(x, y).share * weight * PERIOD_MS < H) {
        const what = `помочь с делом: ${(state.goals[y] ?? []).find(g => g.id === o.goal)?.text ?? ''}`.slice(0, 200);
        if (!(state.obligations ?? []).some(q => PENDING.has(q.status) && q.from === x && q.to === y && q.act === 'help')) {
          created.push({id: `o${++oN}`, from: x, to: y, kind: 'do', what, quote: null, turn_id: null, made_ms: endMs, due_ms: endMs + MUTUAL.REPAY_DUE_MS, window_ms: 0, condition: null, recipient: null, message: null, place_id: null,
            known_to: [x, y].sort(), status: 'open', result: null, act: 'help'});
          trace('help:postponed'); push({kind: 'npc_offered_help', ...base, postponed: true});
        }
        break;
      }
      const outcome = effort(C[x], o.need, own());
      trace(`help:${outcome}`);
      const {d, a: view} = deed(o.kind, x, y, o.scale, o.need, outcome, {motive, ...(hidden ? {concealed: true} : {})});
      push({kind: 'npc_helped', ...base, ...(outcome === 'succeeded' ? {} : {result: outcome}), ...(hidden ? {concealed: true} : {}), why: 'own_initiative', deed_id: d.id});
      // Помог из расчёта — просит взамен. Согласиться или нет, решает тот, кому помогли; согласие — его обязательство.
      if (motive === 'gain' && outcome === 'succeeded') {
        const yes = own() < Math.min(0.95, willingness(state, y, x) + 0.3);
        trace(yes ? 'return:agreed' : 'return:declined');
        push({kind: 'npc_asked_return', from: x, to: y, answer: yes ? 'agreed' : 'declined', deed_id: d.id});
        if (yes) created.push({id: `o${++oN}`, from: y, to: x, kind: 'do', what: `помочь в ответ: ${nameOf(x)}`, quote: null, turn_id: null, made_ms: endMs, due_ms: endMs + MUTUAL.REPAY_DUE_MS, window_ms: 0, condition: null, recipient: null, message: null, place_id: null,
          known_to: [x, y].sort(), status: 'open', result: null, act: 'help'});
        else addDelta(deltas, x, y, 'irritation', 4);
      }
      if (o.need === 'project' && outcome !== 'failed') {
        const list = goalsSet[y] ??= structuredClone(state.goals[y]), g = list.find(q => q.id === o.goal);
        g.progress.effort_h[o.key] = round((g.progress.effort_h[o.key] ?? 0) + HELP_HOURS * (outcome === 'partial' ? 0.5 : 1), 2);
      }
      // За мелочь говорят спасибо сразу; за настоящее участие благодарность — обычное намерение получателя, если она возникла.
      if (o.need !== 'everyday' && view) intentions.push(...deedIntentions({state, npc: C[y], deed: d, gratitude: view.gratitude, label: view.label, rng: rngOf(`thanks:${d.id}`)}));
      break;
    }
  }

  // ---------- Внешность: встретились — могли заметить, что в человеке изменилось ----------
  const look = notice({state, seed, at_ms: endMs, where: `p${period}`, pairs: [...metNow].sort().flatMap(k => { const [a, b] = k.split('|'); return [{a, b}, {a: b, b: a}]; })});
  for (const d of look.deltas) for (const [dim, v] of Object.entries(d.delta)) addDelta(deltas, d.npc, d.subject, dim, v);
  for (const q of look.knowledge) mind.remember(q.npc, {kind: 'observation', claim: injuryClaim(q), source: 'self', reliability: 0.8, circumstances: 'видел(а) при встрече', at: {}});

  // ---------- Добрая слава и заступничество ----------
  for (const i of active('pass_praise')) {
    if (!npcOk(i.npc)) continue;
    const listeners = met.filter(k => k.split('|').includes(i.npc)).map(k => k.split('|').find(z => z !== i.npc)).filter(z => npcOk(z) && z !== i.about).sort();
    for (const y of [...new Set(listeners)]) {
      const m = mind.memoriesOf(i.npc).findLast(q => q.claim.good && !q.claim.negated && (q.claim.deed_id === i.deed_id || q.claim.subject === i.about));
      if (!m || m.source === y || (m.claim.concerns ?? []).includes(y) || told.has(toldKey(i.npc, y, m.claim)) || relation(state, i.npc, y).trust < 40) continue;
      hear(mind, {teller: i.npc, listener: y, m, trust: relation(state, y, i.npc).trust, circumstances: `рассказал(а) ${nameOf(i.npc)}: хорошо отзывался(лась) о ${nameOf(i.about)}`});
      told.add(toldKey(i.npc, y, m.claim));
      push({kind: 'npc_told', from: i.npc, to: y, key: propKey(m.claim), subject: m.claim.subject, predicate: 'did', why: 'praise'});
      close(i, 'done', `хорошо отозвался(лась) о ${nameOf(i.about)}`);
      break;
    }
  }
  // Кто благодарен человеку, возражает, когда о нём говорят дурное; рассказчик слышит возражение, но не обязан соглашаться.
  for (const e of state.social_log.filter(q => q.period === period && q.kind === 'npc_told' && q.predicate === 'did' && npcOk(q.to) && npcOk(q.from))) {
    const m = mind.memoriesOf(e.to).find(q => propKey(q.claim) === e.key);
    if (!m || m.claim.good || m.claim.subject === e.to) continue;
    const g = Math.max(0, ...(state.deeds ?? []).filter(d => d.good && d.actor === e.subject).map(d => d.appraisals[e.to]?.gratitude ?? 0));
    const T = C[e.to].personality.temperament;
    if (g < 0.5 || (m.claim.concerns ?? []).includes(e.to) || rngOf(`stand:${e.id}`)() >= g * (0.3 + 0.7 * T.assertiveness)) continue;
    addDelta(deltas, e.from, e.subject, 'dislike', -1); addDelta(deltas, e.from, e.to, 'irritation', 2);
    push({kind: 'npc_stood_up', from: e.to, to: e.from, about: e.subject});
  }

  const changed = look.tried.length || events.length || intentions.length || records.length || updates.length || created.length || Object.keys(deltas).length;
  if (!changed) return null;
  const c = {origin: `mutual:p${period}`, tick, period, relation_deltas: Object.values(deltas), social_events: events, intentions: [...mind.intentions, ...intentions], intentions_done: done,
    decisions_created: mind.decisions, cognition: mind.patch(), ...(records.length || appraisals.length ? {deeds36: {records, appraisals}} : {}),
    ...(Object.keys(goalsSet).length ? {goals_set: goalsSet} : {}), ...(look.tried.length ? {noticed: {noticed: look.noticed, tried: look.tried, where: `p${period}`}} : {}),
    ...(updates.length || created.length ? {obligations: {updates, created}} : {})};
  c.hash = hashOf(c);
  return c;
}

/** Получатель узнаёт переданное — в этот момент и от передавшего. */
export function deliverTo({mind, state, o, messenger, circumstances}) {
  const claim = o.message ?? {subject: o.to, predicate: 'said', value: o.what.slice(0, 120)};
  const relay = mind.knowledgeOf(messenger, claim);
  return mind.remember(o.recipient, {kind: 'statement', claim, source: messenger, relay, reliability: round(relation(state, o.recipient, messenger).trust / 100 * (relay ? relay.reliability : 1), 3),
    circumstances: circumstances ?? `${state.characters[messenger]?.name ?? messenger} передал(а) от ${state.characters[o.to]?.name ?? o.to}`, ...(circumstances ? {} : {at: {}})});
}
