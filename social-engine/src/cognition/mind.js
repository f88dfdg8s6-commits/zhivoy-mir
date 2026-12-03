// Познавательная деятельность NPC: память с источниками, сопоставление, противоречия,
// конкурирующие гипотезы, пересмотр старых сведений, подтверждение и опровержение.
//
// Изоляция: Mind получает только субъективные записи каждого NPC (state.cognition) и отношения.
// Объективные факты мира (state.world.facts) сюда не передаются вовсе; улики доступны только
// через поиск в investigate.js и только при наличии доступа к месту.
import {contradicts, propKey, sameFact, slotsMatch} from './props.js';
import {attachment, emptyCognition, isAlive, isNpc, relation, addDelta} from '../social/state.js';
import {canonicalJson, clamp, round} from '../util.js';

export {emptyCognition};
export const OBSERVED_KINDS = new Set(['observation', 'evidence']);

export class Mind {
  constructor(state, {tick = state.clock.tick_seq, rng = null} = {}) {
    this.state = state;
    this.original = state.cognition ?? emptyCognition();
    this.work = structuredClone(this.original);
    this.tick = tick;
    this.rng = rng;
    this.deltas = {};
    this.intentions = [];
    this.decisions = [];
  }
  next(prefix) { return `${prefix}${++this.work.counters[prefix]}`; }
  cog(npcId) { return this.state.characters[npcId]?.personality?.cognition; }
  memoriesOf(npc) { return this.work.memories.filter(m => m.npc === npc); }
  hypothesesOf(npc, status) { return this.work.hypotheses.filter(h => h.npc === npc && (!status || h.status === status)); }
  log(entry) { this.work.log.push({id: this.next('log'), tick: this.tick, turn_seq: this.state.turn_seq, ...entry}); }
  trust(a, b) { return b === 'self' ? 90 : String(b).startsWith('evidence:') ? 70 : relation(this.state, a, b).trust; }

  /** Запомнить сведение: источник, время, обстоятельства, достоверность. */
  remember(npcId, {kind, claim, source, circumstances = '', reliability, origin_kind}) {
    const npc = this.state.characters[npcId];
    if (!isNpc(npc) || !isAlive(npc) || !this.cog(npcId)) return null;
    const credulity = this.cog(npcId).credulity;
    const r = round(clamp(reliability + (credulity - 0.5) * 0.2, 0.02, 0.98), 3);
    const dup = this.memoriesOf(npcId).find(m => m.source === source && propKey(m.claim) === propKey(claim));
    if (dup) return dup;
    const s = this.state.scene;
    const m = {id: this.next('m'), npc: npcId, kind, origin_kind: origin_kind ?? kind, claim, source,
      at: {turn_seq: this.state.turn_seq, tick: this.tick, social_hours: this.state.clock.social_hours, scene_id: s.id, place: s.place ?? null, slot: s.time_slot ?? null},
      circumstances, reliability: r, base_reliability: r, notes: []};
    this.work.memories.push(m);
    this.ingest(npcId, m);
    return m;
  }

  /** Сопоставить новое сведение со всем, что этот NPC уже знает. */
  ingest(npcId, m) {
    const mine = this.memoriesOf(npcId).filter(o => o.id !== m.id);
    for (const o of mine) {
      if (o.reliability < 0.15 || m.reliability < 0.15 || !contradicts(o.claim, m.claim)) continue;
      // Одно и то же расхождение (те же два утверждения) — одна группа гипотез, сколько бы источников ни повторяли его.
      const key = [propKey(o.claim), propKey(m.claim)].sort().join(' ≠ ');
      if (this.hypothesesOf(npcId).some(h => h.origin.key === key)) continue;
      const group = this.next('g');
      const origin = {type: 'contradiction', key, memories: [o.id, m.id], scenes: [o.at.scene_id, m.at.scene_id], same_source: o.source === m.source};
      this.addHypothesis(npcId, group, {proposition: o.claim, blames: m.source, origin});
      this.addHypothesis(npcId, group, {proposition: m.claim, blames: o.source, origin});
      this.log({type: 'contradiction_noticed', npc: npcId, memories: [o.id, m.id]});
    }
    const c = m.claim;
    if (c.subject === '?' && c.predicate === 'did') {
      const key = 'anomaly:' + propKey(c);
      if (!this.hypothesesOf(npcId).some(h => h.origin.key === key)) {
        this.log({type: 'anomaly_noticed', npc: npcId, memory: m.id});
        this.work.hypotheses.push({id: this.next('h'), npc: npcId, group: this.next('g'), kind: 'unknown_culprit', proposition: c, origin: {type: 'anomaly', key, memories: [m.id]},
          status: 'open', credence: 0, supporting: [], contradicting: [], created_tick: this.tick, history: []});
      }
    }
    if (c.predicate === 'did' && c.subject !== '?' && (c.severity ?? 0) >= 2 && !OBSERVED_KINDS.has(m.origin_kind) && !c.negated) {
      const key = 'allegation:' + propKey(c);
      if (!this.hypothesesOf(npcId).some(h => h.origin.key === key || (h.proposition && propKey(h.proposition) === propKey(c)))) {
        const group = this.next('g');
        this.addHypothesis(npcId, group, {proposition: c, origin: {type: 'allegation', key, memories: [m.id]}});
        this.addHypothesis(npcId, group, {proposition: {...c, negated: true}, blames: m.source, origin: {type: 'allegation', key, memories: [m.id]}});
      }
    }
    this.updateCandidates(npcId);
    this.evaluate(npcId);
  }

  addHypothesis(npcId, group, {proposition, blames = null, origin}) {
    const h = {id: this.next('h'), npc: npcId, group, kind: 'claim', proposition, blames, origin, status: 'open',
      credence: 0, supporting: [], contradicting: [], created_tick: this.tick, history: []};
    this.work.hypotheses.push(h);
    return h;
  }

  /** Кандидаты в виновные — только те, кого собственные сведения NPC помещают на место события (или кого он предвзято не любит). */
  updateCandidates(npcId) {
    for (const a of this.hypothesesOf(npcId, 'open').filter(h => h.kind === 'unknown_culprit')) {
      const p = a.proposition;
      const present = this.memoriesOf(npcId).filter(m => m.claim.predicate === 'location' && !m.claim.negated && m.claim.value === p.place && slotsMatch(m.claim, p));
      // Прямые указания (улика, показание): «это сделал X» — тоже делают X кандидатом.
      const pointed = this.memoriesOf(npcId).filter(m => m.claim.predicate === 'did' && !m.claim.negated && m.claim.subject !== '?' && m.claim.value === p.value && slotsMatch(m.claim, p) && m.reliability >= 0.15);
      const candidates = new Set([...present, ...pointed].map(m => m.claim.subject));
      for (const s of candidates) {
        if (s === npcId || this.work.hypotheses.some(h => h.group === a.group && h.proposition?.subject === s && h.kind === 'culprit')) continue;
        const target = this.state.characters[s];
        if (!target) continue;
        this.work.hypotheses.push({id: this.next('h'), npc: npcId, group: a.group, kind: 'culprit', proposition: {...p, subject: s}, blames: null,
          origin: {type: 'opportunity', key: a.origin.key + ':' + s, anomaly: a.id}, status: 'open', credence: 0, supporting: [], contradicting: [], created_tick: this.tick, history: []});
        this.log({type: 'suspect_considered', npc: npcId, subject: s, anomaly: a.id});
      }
    }
  }

  /** Подтверждающие и опровергающие сведения хранятся отдельно от гипотезы (списки id). */
  weigh(npcId, h) {
    const sup = [], con = [];
    const p = h.proposition;
    for (const m of this.memoriesOf(npcId)) {
      const c = m.claim;
      if (sameFact(p, c)) sup.push([m, 1]);
      else if (contradicts(p, c)) con.push([m, 1]);
      else if (p.predicate === 'did' && c.predicate === 'location' && c.subject === p.subject && slotsMatch(c, p) && p.place) {
        if (!c.negated && c.value === p.place) sup.push([m, 0.5]);       // возможность
        else if (!c.negated && c.value !== p.place && p.slot && c.slot === p.slot) con.push([m, 0.7]); // алиби
      }
    }
    return {sup, con};
  }

  prior(npcId, h) {
    const cog = this.cog(npcId);
    let L = h.kind === 'culprit' ? -1.2 : 0;
    const accused = h.kind === 'culprit' ? h.proposition.subject
      : h.blames ?? (h.proposition.predicate === 'did' && !h.proposition.negated ? h.proposition.subject : null);
    if (accused && this.state.characters[accused]) {
      const r = relation(this.state, npcId, accused);
      L += (r.dislike + r.resentment - r.sympathy - r.trust) / 100 * (0.5 + cog.suspicion);
    }
    return L;
  }

  evaluate(npcId) {
    for (let pass = 0; pass < 3; pass++) {
      let changed = false;
      const open = this.hypothesesOf(npcId).filter(h => h.kind !== 'unknown_culprit' && h.status === 'open');
      const groups = new Map();
      for (const h of open) {
        const {sup, con} = this.weigh(npcId, h);
        const L = this.prior(npcId, h) + sup.reduce((s, [m, w]) => s + w * Math.log(1 + 6 * m.reliability), 0)
          - con.reduce((s, [m, w]) => s + w * Math.log(1 + 6 * m.reliability), 0);
        h.supporting = sup.map(([m]) => m.id);
        h.contradicting = con.map(([m]) => m.id);
        h._L = L; h._sup = sup;
        if (!groups.has(h.group)) groups.set(h.group, []);
        groups.get(h.group).push(h);
      }
      for (const [, hs] of groups) {
        const culprit = hs.some(h => h.kind === 'culprit');
        const denom = (culprit ? 1 : 0) + hs.reduce((s, h) => s + Math.exp(h._L), 0);
        for (const h of hs) {
          const credence = round(Math.exp(h._L) / denom, 3);
          if (credence !== h.credence) { h.history.push({tick: this.tick, turn_seq: this.state.turn_seq, credence}); h.credence = credence; }
        }
      }
      for (const [, hs] of groups) {
        for (const h of hs) {
          if (h.status !== 'open') continue;
          const cog = this.cog(npcId);
          const threshold = Math.max(0.6, 0.85 - 0.25 * cog.credulity);
          const sources = new Set(h._sup.map(([m]) => m.source));
          const firsthand = h._sup.some(([m]) => OBSERVED_KINDS.has(m.origin_kind));
          if (h.credence >= threshold && sources.size >= 2 && firsthand) { this.conclude(npcId, h, 'confirmed', hs); changed = true; }
          else if (h.credence <= 0.12 && h.contradicting.length) { this.conclude(npcId, h, 'refuted', hs); changed = true; }
        }
      }
      for (const h of this.work.hypotheses) { delete h._L; delete h._sup; }
      if (!changed) break;
    }
  }

  conclude(npcId, h, status, group) {
    h.status = status;
    h.concluded_tick = this.tick;
    h.concluded_turn_seq = this.state.turn_seq;
    this.log({type: 'hypothesis_' + status, npc: npcId, hypothesis: h.id, credence: h.credence});
    if (status === 'refuted') {
      const accused = h.kind === 'culprit' ? h.proposition.subject : h.blames;
      if (accused && this.state.characters[accused]) { addDelta(this.deltas, npcId, accused, 'trust', 3); addDelta(this.deltas, npcId, accused, 'cooperation', 2); }
      return;
    }
    for (const o of group) if (o !== h && o.status === 'open') { o.status = 'refuted'; o.concluded_tick = this.tick; o.refuted_by = h.id; this.log({type: 'hypothesis_refuted', npc: npcId, hypothesis: o.id, reason: 'подтверждена конкурирующая гипотеза'}); }
    const anomaly = this.work.hypotheses.find(x => x.group === h.group && x.kind === 'unknown_culprit');
    if (anomaly && h.kind === 'culprit') { anomaly.status = 'confirmed'; anomaly.resolved_by = h.id; }
    // Пересмотр старых воспоминаний: источник, уличённый во лжи или ошибке, теряет достоверность.
    if (h.blames && h.blames !== 'self') {
      for (const m of this.memoriesOf(npcId).filter(x => x.source === h.blames)) {
        if (h.supporting.includes(m.id)) continue;
        m.reliability = round(m.reliability * 0.5, 3);
        m.notes.push({tick: this.tick, note: `пересмотрено: источник ${h.blames} уличён в недостоверности (${h.id})`});
      }
      this.log({type: 'memories_reevaluated', npc: npcId, source: h.blames});
    }
    const accused = h.kind === 'culprit' ? h.proposition.subject : h.blames;
    if (!accused || !this.state.characters[accused] || accused === npcId) return;
    const npc = this.state.characters[npcId], p = npc.personality;
    const sev = h.kind === 'culprit' ? h.proposition.severity ?? 2 : 1;
    const concerns = (h.proposition.concerns ?? []).some(x => x === npcId) ? 1 : Math.max(0, ...(h.proposition.concerns ?? []).map(x => attachment(npc, x)));
    addDelta(this.deltas, npcId, accused, 'trust', -(10 + 8 * sev));
    addDelta(this.deltas, npcId, accused, 'cooperation', -(5 + 5 * sev));
    addDelta(this.deltas, npcId, accused, 'respect', -(3 + 3 * sev));
    addDelta(this.deltas, npcId, accused, 'resentment', (2 + 6 * concerns) * sev * (0.5 + p.grudge.holds));
    if (concerns >= 0.5 && sev >= 3 && !this.state.decisions.some(d => d.npc === npcId && d.subject === accused && d.kind === 'no_cooperation' && d.status === 'active')) {
      this.decisions.push({kind: 'no_cooperation', npc: npcId, subject: accused, scope: 'durable', basis: 'investigation:' + h.id,
        reopen: {permanent: p.grudge.holds >= 0.85, min_amends_scenes: 1 + Math.round(4 * p.grudge.holds), max_resentment: round(15 + 35 * p.grudge.forgiveness), min_trust: round(10 + 30 * (1 - p.grudge.forgiveness))}});
    }
    const cog = p.cognition;
    if (p.temperament.assertiveness >= 0.5 && cog.discretion < 0.6) {
      this.intentions.push({npc: npcId, kind: 'confront_later', about: accused, priority: 2 + sev, origin: 'hypothesis:' + h.id, disclosure: 'on_encounter', topic: h.proposition});
    }
    h.share_pending = cog.gossip >= 0.4 || (concerns >= 0.5 && sev >= 3);
  }

  /** Изменения относительно исходного состояния — то, что будет записано событием. */
  patch() {
    const diff = (key) => {
      const before = new Map(this.original[key].map(x => [x.id, canonicalJson(x)]));
      return this.work[key].filter(x => before.get(x.id) !== canonicalJson(x));
    };
    return {memories: diff('memories'), hypotheses: diff('hypotheses'), investigations: diff('investigations'),
      log: this.work.log.slice(this.original.log.length), counters: this.work.counters};
  }
  consequences(extra = {}) {
    return {cognition: this.patch(), relation_deltas: Object.values(this.deltas), intentions: this.intentions, decisions_created: this.decisions, ...extra};
  }
}

export function applyCognition(state, patch) {
  state.cognition ??= emptyCognition();
  const cg = state.cognition;
  for (const key of ['memories', 'hypotheses', 'investigations']) {
    for (const x of patch[key] ?? []) {
      const i = cg[key].findIndex(y => y.id === x.id);
      if (i >= 0) cg[key][i] = x; else cg[key].push(x);
    }
  }
  cg.log.push(...(patch.log ?? []));
  cg.counters = patch.counters ?? cg.counters;
}
