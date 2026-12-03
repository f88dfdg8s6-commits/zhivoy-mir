// Планировщик самостоятельных расследований NPC в пределах прошедшего игрового времени.
// Решение «стоит ли разбираться» принимает личность: интерес, ставки, отношения, риск, время.
// Доступные действия: расспросить другого NPC, обыскать доступное место, решить спросить подозреваемого
// при встрече. Поиск только находит уже существующие улики: создать или изменить улику отсюда нельзя.
import {Mind} from './mind.js';
import {propKey, render} from './props.js';
import {attachment, isAlive, isNpc, relation} from '../social/state.js';
import {clamp, round, seededRandom} from '../util.js';

const COST = {ask: 2, search: 3, confront: 0};

/** Первоисточники, на которых основана гипотеза (служебно): вывод, переданный дальше, несёт их с собой. */
function supportRoots(mind, h) {
  return (mind.work.provenance.hypotheses[h.id]?.counted_support ?? []).flatMap(c => c.roots);
}
function groupView(mind, npcId, group) { return mind.work.hypotheses.filter(h => h.npc === npcId && h.group === group); }
function personsIn(hs) {
  return [...new Set(hs.flatMap(h => [h.kind === 'culprit' ? h.proposition.subject : null, h.blames]).filter(Boolean))];
}
function placesIn(mind, npcId, hs) {
  const out = new Set();
  for (const h of hs) {
    if (h.proposition.place) out.add(h.proposition.place);
    if (h.proposition.predicate === 'location') out.add(h.proposition.value);
    for (const id of h.origin.memories ?? []) {
      const m = mind.work.memories.find(x => x.id === id);
      if (m?.claim.place) out.add(m.claim.place);
      if (m?.claim.predicate === 'location') out.add(m.claim.value);
    }
  }
  return [...out];
}

export function interestIn(mind, npcId, group) {
  const state = mind.state, npc = state.characters[npcId], p = npc.personality, cog = p.cognition;
  const hs = groupView(mind, npcId, group).filter(h => h.status === 'open' || h.kind === 'unknown_culprit' && h.status === 'open');
  if (!hs.length || !hs.some(h => h.status === 'open')) return {interest: 0, stake: 0};
  let stake = 0;
  for (const h of hs) {
    const sev = h.proposition.severity ?? 1;
    const conc = h.proposition.concerns ?? [];
    const personal = conc.includes(npcId) ? 1 : Math.max(0, ...conc.map(x => attachment(npc, x)));
    stake = Math.max(stake, sev / 5 * Math.max(personal, 0.25));
  }
  const persons = personsIn(hs).filter(x => state.characters[x]);
  let bias = 0, risk = 0, care = 0;
  for (const x of persons) {
    const r = relation(state, npcId, x);
    bias = Math.max(bias, (r.dislike + r.resentment) / 200);
    risk = Math.max(risk, r.fear / 100);
    care = Math.max(care, r.sympathy >= 60 || attachment(npc, x) >= 0.5 ? 0.15 : 0);
  }
  const top = Math.max(0, ...hs.filter(h => h.kind !== 'unknown_culprit').map(h => h.credence), hs.some(h => h.kind === 'unknown_culprit') ? 0.5 : 0);
  const busy = p.goals.some(g => g.priority >= 5) && p.plan_flexibility < 0.3 ? 0.15 : 0;
  const interest = 0.45 * stake + 0.25 * cog.curiosity + 0.25 * cog.suspicion * top + 0.2 * bias + care - 0.4 * risk - busy;
  return {interest: round(interest, 3), stake: round(stake, 3), threshold: round(0.55 - 0.25 * cog.diligence, 3)};
}

function relevantMemories(mind, holder, hs, places) {
  const subjects = new Set([...personsIn(hs), ...hs.map(h => h.proposition.subject)]);
  const values = new Set(hs.map(h => h.proposition.value));
  return mind.work.memories.filter(m => m.npc === holder && m.reliability >= 0.2 && (
    subjects.has(m.claim.subject) || values.has(m.claim.value) || (m.claim.predicate === 'location' && places.includes(m.claim.value))));
}

function ask(mind, inv, asker, asked, rng) {
  const state = mind.state, A = state.characters[asker], B = state.characters[asked], cogB = B.personality.cognition;
  const hs = groupView(mind, asker, inv.group);
  const places = placesIn(mind, asker, hs);
  const willing = relation(state, asked, asker).trust / 100 + 0.5 * attachment(B, asker) + 0.3 * cogB.gossip - 0.6 * cogB.discretion + (rng() - 0.5) * 0.1;
  let shared = 0, concealed = 0;
  for (const m of relevantMemories(mind, asked, hs, places)) {
    const protects = m.claim.subject !== asked && attachment(B, m.claim.subject) >= 0.5;
    if (willing < 0.3 || protects) { concealed++; continue; }
    const r = relation(state, asker, asked).trust / 100 * m.reliability * 1.1;
    mind.remember(asker, {kind: 'testimony', relay: m, claim: m.claim, source: asked, reliability: r,
      circumstances: `рассказал(а) ${B.name} в ходе расспросов`});
    shared++;
  }
  // Расспрос — это тоже сведения: спрошенный узнаёт, что спрашивающий подозревает.
  const top = hs.filter(h => h.status === 'open' && h.kind !== 'unknown_culprit').sort((a, b) => b.credence - a.credence)[0];
  if (top && top.credence >= 0.3) {
    mind.remember(asked, {kind: 'statement', claim: top.proposition, source: asker, roots: supportRoots(mind, top), basis: 'suspects',
      reliability: relation(state, asked, asker).trust / 100 * top.credence, circumstances: `${A.name} расспрашивал(а) об этом`});
  }
  mind.log({type: concealed && !shared ? 'information_concealed' : 'questioned', npc: asker, asked, investigation: inv.id, shared, concealed});
  return {shared, concealed};
}

function search(mind, inv, npcId, place, rng) {
  const npc = mind.state.characters[npcId], cog = npc.personality.cognition;
  const found = [];
  for (const e of (mind.state.world?.evidence ?? []).filter(e => e.place === place)) {
    if (inv.found.includes(e.id) || mind.work.memories.some(m => m.npc === npcId && m.source === 'evidence:' + e.id)) continue;
    const chance = clamp(0.25 + 0.7 * cog.diligence - e.difficulty, 0, 0.95);
    const roll = rng();
    if (roll < chance) {
      found.push(e.id);
      mind.remember(npcId, {kind: 'evidence', claim: e.indicates, source: 'evidence:' + e.id, reliability: e.strength, circumstances: `найдено при осмотре: ${e.description ?? place}`});
    }
  }
  inv.found.push(...found);
  mind.log({type: 'searched', npc: npcId, place, investigation: inv.id, found: found.length});
  return found;
}

function nextStep(mind, inv, npcId) {
  const state = mind.state, npc = state.characters[npcId], cog = npc.personality.cognition;
  const hs = groupView(mind, npcId, inv.group);
  const suspects = personsIn(hs.filter(h => h.status === 'open'));
  const places = placesIn(mind, npcId, hs);
  const knowers = new Set();
  for (const m of mind.work.memories.filter(x => x.npc === npcId && x.claim.predicate === 'location' && places.includes(x.claim.value))) knowers.add(m.claim.subject);
  for (const h of hs) for (const id of h.origin.memories ?? []) { const m = mind.work.memories.find(x => x.id === id); if (m && state.characters[m.source]) knowers.add(m.source); }
  for (const a of npc.personality.attachments) if (a.strength >= 0.3) knowers.add(a.to);
  const askable = [...knowers].filter(x => x !== npcId && !suspects.includes(x) && isNpc(state.characters[x]) && isAlive(state.characters[x])
    && state.characters[x].personality?.cognition && !inv.asked.includes(x)).sort();
  if (askable.length) return {action: 'ask', target: askable[0]};
  // Усердный персонаж может осмотреть место повторно (второй раз), если первый осмотр мог что-то упустить.
  const visits = pl => inv.searched.filter(x => x === pl).length;
  const searchable = places.filter(pl => cog.access.includes(pl) && visits(pl) < (cog.diligence >= 0.6 ? 2 : 1)).sort((a, b) => visits(a) - visits(b) || a.localeCompare(b));
  if (searchable.length) return {action: 'search', target: searchable[0]};
  const top = hs.filter(h => h.status === 'open' && h.kind !== 'unknown_culprit').sort((a, b) => b.credence - a.credence)[0];
  const suspect = top && (top.kind === 'culprit' ? top.proposition.subject : top.blames);
  if (suspect && state.characters[suspect] && !inv.confronted && npc.personality.temperament.assertiveness >= 0.5 && top.credence >= 0.3) return {action: 'confront', target: suspect, topic: top.proposition};
  return null;
}

/** Подозрение меняет отношение к каждому, кто впервые попал под него в ходе расследования (один раз на человека). */
function markSuspects(mind, inv, npc) {
  inv.suspected ??= [];
  const cog = npc.personality.cognition;
  for (const s of personsIn(groupView(mind, npc.id, inv.group).filter(h => h.status === 'open'))) {
    if (!mind.state.characters[s] || s === npc.id || inv.suspected.includes(s)) continue;
    inv.suspected.push(s);
    mind.deltas[npc.id + '→' + s] ??= {npc: npc.id, subject: s, delta: {}};
    const d = mind.deltas[npc.id + '→' + s].delta;
    d.trust = round((d.trust ?? 0) - 4 * cog.suspicion); d.cooperation = round((d.cooperation ?? 0) - 3 * cog.suspicion);
  }
}

function resolved(mind, npcId, group) {
  const hs = groupView(mind, npcId, group).filter(h => h.kind !== 'unknown_culprit');
  return hs.some(h => h.status === 'confirmed') || (hs.length > 0 && hs.every(h => h.status !== 'open'));
}

/** Самостоятельная познавательная жизнь всех NPC за `hours` игровых часов. */
export function cognitionTick({state, hours, seed, tick}) {
  const rng = seededRandom(`${seed}:cognition:${tick}`);
  const mind = new Mind(state, {tick, rng});
  const npcs = Object.values(state.characters).filter(c => isNpc(c) && isAlive(c) && c.personality?.cognition).sort((a, b) => a.id.localeCompare(b.id));
  const names = Object.fromEntries(Object.values(state.characters).map(c => [c.id, c.name]));
  const goalChanges = [];

  // 1. Подтверждённые выводы распространяются (если личность склонна делиться или дело касается её лично).
  for (const h of mind.work.hypotheses.filter(x => x.share_pending && x.status === 'confirmed')) {
    const npc = state.characters[h.npc];
    if (!isAlive(npc)) continue;
    const recipients = new Set(npc.personality.attachments.filter(a => a.strength >= 0.3).map(a => a.to));
    if ((h.proposition.severity ?? 0) >= 3) for (const c of npcs) if (c.authority) recipients.add(c.id);
    for (const r of [...recipients].sort()) {
      const R = state.characters[r];
      if (!isNpc(R) || !isAlive(R) || r === h.npc || r === h.proposition.subject) continue;
      mind.remember(r, {kind: 'testimony', roots: supportRoots(mind, h), basis: 'concluded', claim: h.proposition, source: h.npc,
        reliability: relation(state, r, h.npc).trust / 100 * 0.9, circumstances: `${npc.name} поделился(ась) выводом`});
      mind.log({type: 'conclusion_shared', npc: h.npc, to: r, hypothesis: h.id});
    }
    h.share_pending = false;
  }

  for (const npc of npcs) {
    const p = npc.personality, cog = p.cognition;
    let budgetLeft = hours;
    let inv = mind.work.investigations.find(i => i.npc === npc.id && i.status === 'active');
    // 2. Выбор: стоит ли подозрение внимания.
    const groups = [...new Set(mind.work.hypotheses.filter(h => h.npc === npc.id && h.status === 'open').map(h => h.group))];
    const ranked = groups.map(g => ({group: g, ...interestIn(mind, npc.id, g)})).sort((a, b) => b.interest - a.interest);
    for (const r of ranked) {
      if (r.interest < r.threshold) {
        if (!mind.work.log.some(l => l.type === 'not_worth_attention' && l.npc === npc.id && l.group === r.group)) mind.log({type: 'not_worth_attention', npc: npc.id, group: r.group, interest: r.interest, threshold: r.threshold});
      }
    }
    // Возобновление: убеждение по делу пересмотрено после того, как расследование завершилось.
    if (!inv) for (const old of mind.work.investigations.filter(i => i.npc === npc.id && i.reopen_requested && i.status !== 'active')) {
      const r = ranked.find(x => x.group === old.group);
      const req = old.reopen_requested;
      delete old.reopen_requested;
      if (!r || r.interest < r.threshold) { mind.log({type: 'reopen_declined', npc: npc.id, investigation: old.id, interest: r?.interest ?? 0}); continue; }
      old.rounds.push({status: old.status, end_reason: old.end_reason, ended_tick: old.ended_tick, asked: old.asked, searched: old.searched,
        found: old.found, steps: old.steps, spent_hours: old.spent_hours});
      old.history.push({tick, from: old.status, to: 'active', reason: req.reason});
      Object.assign(old, {status: 'active', asked: [], searched: [], found: [], steps: [], confronted: false, ended_tick: null, end_reason: null,
        interest: r.interest, budget_hours: round(old.spent_hours + 6 + 30 * cog.diligence * (0.5 + r.stake), 1)});
      mind.log({type: 'investigation_reopened', npc: npc.id, investigation: old.id, reason: req.reason});
      inv = old;
      break;
    }
    const best = ranked.find(r => r.interest >= r.threshold && !mind.work.investigations.some(i => i.npc === npc.id && i.group === r.group));
    if (inv && best && best.interest > inv.interest + 0.25) {
      Object.assign(inv, {status: 'superseded', ended_tick: tick, end_reason: 'появилась более важная цель'});
      mind.log({type: 'investigation_ended', npc: npc.id, investigation: inv.id, reason: inv.end_reason});
      inv = null;
    }
    if (!inv && best) {
      inv = {id: mind.next('inv'), npc: npc.id, group: best.group, status: 'active', interest: best.interest, stake: best.stake,
        budget_hours: round(6 + 30 * cog.diligence * (0.5 + best.stake), 1), spent_hours: 0, asked: [], searched: [], found: [], confronted: false,
        steps: [], rounds: [], history: [{tick, from: null, to: 'active', reason: 'подозрение сочтено стоящим внимания'}], started_tick: tick, goal: 'выяснить: ' + groupView(mind, npc.id, best.group).filter(h => h.status === 'open').map(h => render(h.proposition, names)).join(' / ')};
      mind.work.investigations.push(inv);
      mind.log({type: 'investigation_started', npc: npc.id, investigation: inv.id, interest: best.interest});
      const priority = 1 + Math.round(4 * clamp(best.interest, 0, 1));
      mind.intentions.push({npc: npc.id, kind: 'investigate', about: personsIn(groupView(mind, npc.id, best.group))[0] ?? null, priority, origin: inv.id, disclosure: 'hidden'});
    }
    if (!inv) continue;
    markSuspects(mind, inv, npc);
    // 3. Действия в пределах прошедшего времени и бюджета.
    while (inv.status === 'active') {
      if (resolved(mind, npc.id, inv.group)) { Object.assign(inv, {status: 'concluded', ended_tick: tick, end_reason: 'гипотеза подтверждена или опровергнута'}); break; }
      if (inv.spent_hours >= inv.budget_hours) { Object.assign(inv, {status: 'abandoned', ended_tick: tick, end_reason: 'исчерпано время, которое персонаж готов потратить'}); break; }
      const step = nextStep(mind, inv, npc.id);
      if (!step) { Object.assign(inv, {status: 'abandoned', ended_tick: tick, end_reason: 'нет доступных зацепок и доказательств'}); break; }
      const cost = COST[step.action];
      if (cost > budgetLeft) break; // продолжит, когда пройдёт время
      budgetLeft -= cost; inv.spent_hours = round(inv.spent_hours + cost, 1);
      let result;
      if (step.action === 'ask') { inv.asked.push(step.target); result = ask(mind, inv, npc.id, step.target, rng); }
      else if (step.action === 'search') { inv.searched.push(step.target); result = {found: search(mind, inv, npc.id, step.target, rng).length}; }
      else {
        inv.confronted = true;
        mind.intentions.push({npc: npc.id, kind: 'confront_later', about: step.target, priority: 3, origin: inv.id, disclosure: 'on_encounter', topic: step.topic});
        result = {planned: 'расспросить при встрече'};
      }
      inv.steps.push({tick, action: step.action, target: step.target, result});
      mind.evaluate(npc.id);
      markSuspects(mind, inv, npc);
      const top = Math.max(0, ...groupView(mind, npc.id, inv.group).filter(h => h.status === 'open' && h.kind !== 'unknown_culprit').map(h => h.credence));
      if (inv.steps.length >= 3 && top < 0.2 && !resolved(mind, npc.id, inv.group)) {
        Object.assign(inv, {status: 'abandoned', ended_tick: tick, end_reason: 'интерес угас: подозрение не подкрепляется'}); break;
      }
    }
    if (inv.status !== 'active') mind.log({type: 'investigation_ended', npc: npc.id, investigation: inv.id, reason: inv.end_reason});
  }
  return mind.consequences({goal_changes: goalChanges});
}

export {propKey};
