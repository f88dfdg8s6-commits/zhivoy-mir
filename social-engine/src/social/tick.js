// Самостоятельная социальная жизнь NPC вне внимания игрока: распространение слухов,
// жалобы, поиск поддержки, конфликты и союзы между NPC. Физический мир не моделируется:
// здесь нет перемещений, расстояний и исходов драк — только социальные последствия.
// Обиды и неприязнь со временем НЕ уменьшаются автоматически.
import {appraiseTarget, goalIntentions} from './appraise.js';
import {addDelta, attachment, isAlive, isNpc, relation} from './state.js';
import {fail, hashOf, round, seededRandom} from '../util.js';
import {recall} from './memory.js';
import {absMs, isV36} from '../lite/rules.js';
import {whereabouts} from '../lite/whereabouts.js';

const RUMOR_EFFECT = {respect: -6, sympathy: -5, dislike: 5, trust: -5};

function valueVerdict(npc, acts) {
  let vs = 0;
  for (const v of npc.personality.values) for (const a of acts) {
    if (v.violated_by.includes(a)) vs -= v.weight;
    if (v.upheld_by.includes(a)) vs += v.weight;
  }
  return vs;
}

export function advanceTime({state, hours, seed}) {
  if (!(hours > 0)) fail('INVALID_INPUT', 'hours должно быть положительным.');
  const tick = state.clock.tick_seq + 1;
  const rng = seededRandom(`${seed}:tick:${tick}`);
  const deltas = {}, knowledge = [], intentionsDone = [], newIntentions = [], socialEvents = [], decisions = [];
  const npcs = Object.values(state.characters).filter(c => isNpc(c) && isAlive(c)).sort((a, b) => a.id.localeCompare(b.id));
  const now = isV36(state) ? absMs(state) : 0, W = isV36(state) ? whereabouts(state, now - Math.round(hours * 3_600_000), now) : null;
  const knowsAbout = (npcId, subject) => (state.knowledge[npcId] ?? []).concat(knowledge.filter(k => k.npc === npcId)).filter(k => k.about === subject);
  // v3.3: пересказать можно только то, что рассказчик ещё помнит; стёршиеся мелочи дальше не идут.
  const remembered = new Map();
  const recalls = (npcId, subject) => {
    if (!remembered.has(npcId)) remembered.set(npcId, new Set(recall(state, npcId).filter(x => x.remembered).map(x => x.entry)));
    const kept = remembered.get(npcId);
    return (state.knowledge[npcId] ?? []).filter(k => kept.has(k)).concat(knowledge.filter(k => k.npc === npcId)).filter(k => k.about === subject);
  };

  // v3.6: дурной слух и жалоба опираются на проступок: рассказ о помощи не портит репутацию помогшего.
  const source = (npcId, subject) => recalls(npcId, subject).filter(k => !isV36(state) || (k.severity ?? 0) >= 2).at(-1);

  const tell = (teller, recipient, subject, scale, kind, it) => {
    if (knowsAbout(recipient.id, subject).some(k => k.kind === 'observation')) return false;
    const src = source(teller.id, subject);
    if (!src) return false;
    const trustInTeller = relation(state, recipient.id, teller.id).trust / 100;
    const k = round(trustInTeller * scale * Math.max(1, src.severity ?? 1) / 2, 3);
    for (const [dim, v] of Object.entries(RUMOR_EFFECT)) addDelta(deltas, recipient.id, subject, dim, v * k);
    knowledge.push({npc: recipient.id, kind: 'rumor', about: subject, acts: src.acts, targets: src.targets,
      content: `${teller.name} рассказал(а): ${src.content}`, source: teller.id, confidence: round(trustInTeller, 2),
      accurate: src.accurate, severity: src.severity});
    newIntentions.push(...goalIntentions({npc: recipient, triggers: new Set(['heard_rumor']), about: subject, rng}));
    socialEvents.push({tick, kind: kind, from: teller.id, to: recipient.id, about: subject, intention: it.id});
    return true;
  };

  for (const it of state.intentions.filter(i => i.status === 'active').sort((a, b) => a.id.localeCompare(b.id, 'en', {numeric: true}))) {
    const npc = state.characters[it.npc];
    if (!isAlive(npc)) { intentionsDone.push({id: it.id, status: 'abandoned', outcome: 'персонаж не может действовать'}); continue; }
    // v3.6: рассказать, пожаловаться, попросить поддержки можно только тому, с кем за это время можно было увидеться.
    const reachable = id => !W || W.together(npc.id, id).share > 0;
    // v3.5, правка В4: предупреждение о поступке (с пострадавшим) исполняется пересказом при встречах (lite/life.js), не здесь.
    if (it.kind === 'warn_others' && it.victim) continue;
    if (it.kind === 'warn_others' || it.kind === 'spread_rumor' || it.kind === 'seek_support') {
      const recipients = npc.personality.attachments
        .filter(a => a.strength >= (it.kind === 'spread_rumor' ? 0.1 : 0.3))
        .map(a => state.characters[a.to]).filter(c => isNpc(c) && isAlive(c) && c.id !== it.about && reachable(c.id));
      if (W && !recipients.length && npc.personality.attachments.length) continue; // увидеться не вышло: намерение остаётся до своего срока
      let told = 0;
      for (const r of recipients) if (tell(npc, r, it.about, it.kind === 'spread_rumor' ? 0.6 : 1, it.kind, it)) told++;
      if (it.kind === 'seek_support') for (const r of recipients) {
        addDelta(deltas, npc.id, r.id, 'trust', 3); addDelta(deltas, r.id, npc.id, 'sympathy', 3);
      }
      intentionsDone.push({id: it.id, status: 'done', outcome: `рассказано: ${told}`});
    } else if (it.kind === 'complain_to_authority') {
      const authorities = npcs.filter(c => c.authority && c.id !== npc.id && c.id !== it.about);
      if (W && authorities.length && !authorities.some(a => reachable(a.id))) continue;
      let filed = 0;
      for (const a of authorities) {
        if (!reachable(a.id)) continue;
        if (!tell(npc, a, it.about, 1, 'complaint', it)) continue;
        filed++;
        const src = source(npc.id, it.about);
        const verdict = valueVerdict(a, src.acts);
        const already = state.decisions.some(d => d.npc === a.id && d.subject === it.about && d.kind === 'no_cooperation' && d.status === 'active')
          || decisions.some(d => d.npc === a.id && d.subject === it.about);
        if (verdict <= -0.5 && !already) {
          decisions.push({kind: 'no_cooperation', npc: a.id, subject: it.about, scope: 'durable',
            reopen: {permanent: a.personality.grudge.holds >= 0.85, min_amends_scenes: 1 + Math.round(4 * a.personality.grudge.holds),
              max_resentment: 30, min_trust: 30}, basis: 'complaint'});
          socialEvents.push({tick, kind: 'sanction', from: a.id, to: it.about, about: it.about, basis: npc.id});
        }
      }
      intentionsDone.push({id: it.id, status: 'done', outcome: filed ? `жалоба подана: ${filed}` : 'некому пожаловаться'});
    }
    // avoid, retaliate, confront_later, reconcile, protect остаются активными до встречи:
    // их исполняет рассказчик в сцене, а движок показывает их в контексте хода.
  }

  // Конфликты и союзы NPC между собой.
  for (let i = 0; i < npcs.length; i++) for (let j = 0; j < npcs.length; j++) {
    if (i === j) continue;
    const a = npcs[i], b = npcs[j];
    const ra = relation(state, a.id, b.id);
    if (ra.resentment + ra.dislike >= 90 && a.personality.temperament.assertiveness >= 0.5) {
      if (W && !(W.together(a.id, b.id).share > 0)) continue;
      const recent = state.social_log.some(s => s.kind === 'npc_conflict' && s.from === a.id && s.to === b.id && s.tick === state.clock.tick_seq);
      if (recent) continue;
      // v3.6: открытое столкновение — из-за чего-то: после прошлого должна случиться новая ссора или проступок.
      if (W) {
        const n = state.social_log.findLastIndex(s => s.kind === 'npc_conflict' && s.from === a.id && s.to === b.id), last = state.social_log[n];
        const cause = state.social_log.slice(n + 1).some(s => s.kind === 'npc_quarrel' && s.over && s.over !== 'hostility' && [s.from, s.to].includes(a.id) && [s.from, s.to].includes(b.id))
          || (state.deeds ?? []).some(d => !d.good && d.actor === b.id && d.beneficiary === a.id && d.at_ms > (last?.at_ms ?? -Infinity));
        if (last && !cause) continue;
      }
      const res = appraiseTarget({state, npc: b, actorId: a.id, acts: [{kind: 'challenge', target: b.id, quote: ''}], rng, turnSeq: state.turn_seq, audience: 0});
      for (const d of res.deltas) for (const [dim, v] of Object.entries(d.delta)) addDelta(deltas, d.npc, d.subject, dim, v);
      socialEvents.push({tick, kind: 'npc_conflict', from: a.id, to: b.id, response: res.reaction, ...(W ? {at_ms: now} : {})});
    }
  }
  const active = state.intentions.filter(x => x.status === 'active' && ['warn_others', 'complain_to_authority', 'avoid'].includes(x.kind));
  for (const x of active) for (const y of active) {
    if (x.npc >= y.npc || x.about !== y.about) continue;
    // Союз — только если позиция одного стала известна другому: кто-то из двоих сам предупреждает окружающих.
    // Совпадение молчаливых намерений (оба избегают) друг другу неизвестно и союза не создаёт.
    if (x.kind !== 'warn_others' && y.kind !== 'warn_others') continue;
    const bond = Math.max(attachment(state.characters[x.npc], y.npc), attachment(state.characters[y.npc], x.npc));
    if (bond < 0.3) continue;
    addDelta(deltas, x.npc, y.npc, 'trust', 4); addDelta(deltas, y.npc, x.npc, 'trust', 4);
    addDelta(deltas, x.npc, y.npc, 'cooperation', 5); addDelta(deltas, y.npc, x.npc, 'cooperation', 5);
    socialEvents.push({tick, kind: 'alliance', from: x.npc, to: y.npc, about: x.about});
  }

  const c = {origin: `tick:${tick}`, tick, hours, relation_deltas: Object.values(deltas), knowledge, intentions: newIntentions,
    intentions_done: intentionsDone, social_events: socialEvents, decisions_created: decisions};
  c.hash = hashOf(c);
  return c;
}
