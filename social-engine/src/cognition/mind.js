// Познавательная деятельность NPC: память с источниками, сопоставление, противоречия,
// конкурирующие гипотезы, подтверждение, опровержение и их пересмотр.
//
// Два слоя:
//  * субъективный — то, что знает сам персонаж: memories (сведение, непосредственный информатор,
//    что информатор сказал о своём основании), hypotheses, investigations;
//  * служебный — provenance: первоисточники (наблюдение, улика, голословное утверждение) и цепочки
//    передачи. Его использует только код для определения независимости; персонажу он не раскрывается
//    и рассказчику не выдаётся.
//
// Изоляция: Mind не читает объективные факты мира (state.world.facts); улики доступны только
// через поиск в investigate.js и только при наличии доступа к месту.
import {contradicts, propKey, sameFact, slotsMatch} from './props.js';
import {attachment, emptyCognition, isAlive, isNpc, relation, addDelta} from '../social/state.js';
import {canonicalJson, clamp, round, seededRandom} from '../util.js';
import {isV35, isV36} from '../lite/rules.js';
import {appraiseHeard, applyDeeds, deedIntentions} from '../lite/deeds.js';
import {hearsayEffect} from '../lite/share.js';

export {emptyCognition};
/** Виды первоисточников, которые являются прямым наблюдением или физической уликой. */
export const FIRSTHAND_ROOTS = new Set(['observation', 'evidence']);
const OWN_KINDS = new Set(['observation', 'evidence']);
const REFUTE_AT = 0.12, REOPEN_AT = 0.4;
const INCONSISTENT = 0.5; // множитель недоверия к колеблющемуся информатору; равен множителю пересмотра в discredit

export function normalizeCognition(c) {
  const out = c ? structuredClone(c) : emptyCognition();
  out.provenance ??= {memories: {}, roots: {}, hypotheses: {}};
  out.applied ??= [];
  for (const m of out.memories) m.also_heard_from ??= [];
  for (const h of out.hypotheses) h.status_history ??= [];
  for (const i of out.investigations) { i.rounds ??= []; i.history ??= []; }
  return out;
}

export class Mind {
  constructor(state, {tick = state.clock.tick_seq, rng = null} = {}) {
    this.state = state;
    this.original = normalizeCognition(state.cognition);
    this.work = structuredClone(this.original);
    this.tick = tick;
    this.rng = rng;
    this.deltas = {};
    this.intentions = [];
    this.decisions = [];
    this.deedAppraisals = []; // v3.6: оценки поступков, о которых услышали
  }
  next(prefix) { return `${prefix}${++this.work.counters[prefix]}`; }
  cog(npcId) { return this.state.characters[npcId]?.personality?.cognition; }
  isInformant(source) { return source !== 'self' && !String(source).startsWith('evidence:'); }
  memoriesOf(npc) { return this.work.memories.filter(m => m.npc === npc); }
  memory(id) { return this.work.memories.find(m => m.id === id); }
  hypothesesOf(npc, status) { return this.work.hypotheses.filter(h => h.npc === npc && (!status || h.status === status)); }
  log(entry) { this.work.log.push({id: this.next('log'), tick: this.tick, turn_seq: this.state.turn_seq, ...entry}); }
  prov(mid) { return this.work.provenance.memories[mid] ?? {roots: ['legacy:' + mid], chain: []}; }
  rootInfo(rid) { return this.work.provenance.roots[rid] ?? {kind: 'claim', agent: rid}; }
  applied(key) { return this.work.applied.includes(key); }
  apply(key) { this.work.applied.push(key); }

  /** Лучшее собственное сведение персонажа о данном утверждении — то, что он может пересказать. */
  knowledgeOf(npcId, claim) {
    return this.memoriesOf(npcId).filter(m => propKey(m.claim) === propKey(claim)).sort((a, b) => b.reliability - a.reliability)[0] ?? null;
  }

  /**
   * Запомнить сведение. Происхождение вычисляет код:
   *  - observation — новый первоисточник (наблюдатель — сам персонаж);
   *  - evidence — первоисточник «улика» (одна и та же улика у разных персонажей — один источник);
   *  - пересказ (relay — сведение информатора) — те же первоисточники, цепочка + информатор;
   *  - выводы и подозрения (roots) — первоисточники, на которых они основаны;
   *  - иначе — голословное утверждение информатора (первоисточник — сам информатор).
   */
  remember(npcId, {kind, claim, source, circumstances = '', reliability, relay = null, roots: givenRoots = null, basis = null, at: where = null}) {
    const npc = this.state.characters[npcId];
    if (!isNpc(npc) || !isAlive(npc) || !this.cog(npcId)) return null;
    let roots, chain, informantBasis;
    if (kind === 'observation') { roots = null; chain = []; informantBasis = 'self'; }
    else if (kind === 'evidence') { roots = [source]; chain = []; informantBasis = 'self';
      this.work.provenance.roots[source] ??= {kind: 'evidence', agent: source}; }
    else if (relay) {
      const p = this.prov(relay.id);
      roots = p.roots; chain = [...p.chain, source];
      informantBasis = relay.kind === 'observation' ? 'saw' : relay.kind === 'evidence' ? 'found' : 'heard';
    } else if (givenRoots?.length) { roots = [...new Set(givenRoots)].sort(); chain = [source]; informantBasis = basis ?? 'concluded'; }
    else {
      const rid = `claim:${source}:${propKey(claim)}`;
      this.work.provenance.roots[rid] ??= {kind: 'claim', agent: source, claim};
      roots = [rid]; chain = [source]; informantBasis = basis ?? 'claims';
    }
    const credulity = this.cog(npcId).credulity;
    const r = round(clamp(reliability + (credulity - 0.5) * 0.2, 0.02, 0.98), 3);
    const key = propKey(claim);
    const same = this.memoriesOf(npcId).filter(m => propKey(m.claim) === key);
    // Позиция информатора по этому вопросу: его прежние высказывания, совпадающие с утверждением или противоречащие ему.
    const stance = this.isInformant(source)
      ? this.memoriesOf(npcId).filter(m => m.source === source && (propKey(m.claim) === key || contradicts(m.claim, claim))) : [];
    const last = stance.at(-1);
    const changed = !!last && propKey(last.claim) !== key && same.some(m => m.source === source);
    if (!changed) {
      // Повторение неизменившегося сведения: новой записи и новой силы нет.
      const dup = same.findLast(m => m.source === source);
      if (dup) return dup;
    }
    // Круговая передача: сведение уже проходило через этого персонажа — это эхо, а не новый источник.
    if (chain.includes(npcId)) {
      const own = same[0];
      if (own && source !== own.source && !own.also_heard_from.includes(source)) own.also_heard_from.push(source);
      this.log({type: 'echo_ignored', npc: npcId, source, memory: own?.id ?? null});
      return own ?? null;
    }
    // Повтор: те же первоисточники уже известны персонажу — новой доказательной силы нет.
    // Возврат информатора к прежнему утверждению — не повтор, а новое изменение позиции: оно записывается отдельно.
    if (roots && !changed) {
      const covering = same.find(m => roots.every(x => this.prov(m.id).roots.includes(x)));
      if (covering) {
        if (source !== covering.source && !covering.also_heard_from.includes(source)) covering.also_heard_from.push(source);
        this.work.provenance.memories[covering.id].alt_chains ??= [];
        this.work.provenance.memories[covering.id].alt_chains.push(chain);
        this.log({type: 'repeat_merged', npc: npcId, source, memory: covering.id});
        return covering;
      }
    }
    const s = this.state.scene;
    const id = this.next('m');
    if (!roots) {
      roots = ['obs:' + id];
      this.work.provenance.roots['obs:' + id] = {kind: 'observation', agent: npcId, claim, tick: this.tick, scene_id: where ? where.scene_id : s.id};
    }
    this.work.provenance.memories[id] = {roots, chain, alt_chains: []};
    const m = {id, npc: npcId, kind, claim, source, informant_basis: informantBasis,
      // where — где и когда персонаж узнал, если не в сцене игрока (v3.5, события мест вне присутствия: правка А4).
      at: {turn_seq: this.state.turn_seq, tick: this.tick, social_hours: this.state.clock.social_hours,
        ...(where ? {scene_id: where.scene_id ?? null, place: where.place ?? null, slot: where.slot ?? null} : {scene_id: s.id, place: s.place ?? null, slot: s.time_slot ?? null})},
      circumstances, reliability: r, base_reliability: r, notes: [], also_heard_from: []};
    if (changed) {
      // Число смен позиции этого информатора по вопросу, включая нынешнюю. Одна смена — честная поправка;
      // возврат к прежнему и дальнейшие колебания снижают доверие к его словам (тот же множитель, что при пересмотре).
      const switches = [...stance, m].reduce((n, x, i, a) => n + (i && propKey(x.claim) !== propKey(a[i - 1].claim) ? 1 : 0), 0);
      const factor = round(INCONSISTENT ** (switches - 1), 6);
      m.reliability = m.base_reliability = round(m.reliability * factor, 3);
      m.notes.push({tick: this.tick, note: `${source} снова утверждает то, от чего отказывался(лась): смена позиции №${switches}`, factor});
      this.log({type: 'position_changed', npc: npcId, source, memory: id, previous: stance.map(x => x.id), switches});
    }
    this.work.memories.push(m);
    // v3.5, правка В2: впервые услышанное о насилии меняет отношение к тому, о ком сведение (однократно на сведение;
    // кто уже знал то же — сам видел или слышал раньше — от повторного пересказа отношения не меняет).
    if (kind === 'statement' && informantBasis !== 'suspects' && !same.length && isV35(this.state)) {
      const eff = hearsayEffect(m);
      if (eff && claim.subject !== npcId && this.state.characters[claim.subject]) {
        for (const [dim, v] of Object.entries(eff)) addDelta(this.deltas, npcId, claim.subject, dim, v);
        this.log({type: 'hearsay_appraised', npc: npcId, memory: id, about: claim.subject});
      }
    }
    // v3.6: впервые услышанное о добром поступке — собственная оценка слушателя, одна на поступок.
    if (kind === 'statement' && informantBasis !== 'suspects' && !same.length && claim.good && isV36(this.state)) {
      const pending = new Map(this.deedAppraisals.filter(a => a.npc === npcId).map(a => [a.deed_id, a]));
      const h = appraiseHeard({state: this.state, npc, m, pending, rel: relation(this.state, npcId, claim.subject)});
      if (h && this.state.characters[claim.subject]) {
        for (const [dim, v] of Object.entries(h.delta)) addDelta(this.deltas, npcId, claim.subject, dim, v);
        if (h.appraisal) {
          this.deedAppraisals.push(h.appraisal);
          const deed = (this.state.deeds ?? []).find(d => d.id === claim.deed_id);
          if (deed) this.intentions.push(...deedIntentions({state: this.state, npc, deed, gratitude: h.appraisal.gratitude, label: h.appraisal.label,
            rng: seededRandom(`${this.state.id}:heard:${npcId}:${claim.deed_id}`)}));
        }
      }
    }
    this.ingest(npcId, m);
    return m;
  }

  /** Сопоставить новое сведение со всем, что этот NPC уже знает. */
  ingest(npcId, m) {
    const mine = this.memoriesOf(npcId).filter(o => o.id !== m.id);
    for (const o of mine) {
      if (!contradicts(o.claim, m.claim)) continue;
      if (o.source === m.source && o.source !== 'self' && !String(o.source).startsWith('evidence:'))
        this.log({type: 'retraction_noticed', npc: npcId, source: m.source, memories: [o.id, m.id]});
      if (o.reliability < 0.15 || m.reliability < 0.15) continue;
      // Одно и то же расхождение (те же два утверждения) — одна группа гипотез, сколько бы источников ни повторяли его.
      const key = [propKey(o.claim), propKey(m.claim)].sort().join(' ≠ ');
      if (this.hypothesesOf(npcId).some(h => h.origin.key === key)) continue;
      // Эти два утверждения уже соперничают в одной группе (например, обвинение и его отрицание): новое сведение
      // взвешивается там. Дубликат группы позволил бы старому выводу «подтвердиться заново» и обесценить новое сведение.
      if (this.competing(npcId, o.claim, m.claim)) continue;
      const group = this.next('g');
      const origin = {type: 'contradiction', key, memories: [o.id, m.id], scenes: [o.at.scene_id, m.at.scene_id], same_source: o.source === m.source};
      this.addHypothesis(npcId, group, {proposition: o.claim, blames: m.source, origin});
      this.addHypothesis(npcId, group, {proposition: m.claim, blames: o.source, origin});
      this.log({type: 'contradiction_noticed', npc: npcId, memories: [o.id, m.id]});
    }
    const c = m.claim;
    if (c.subject === '?' && c.predicate === 'did' && !c.good) {
      const key = 'anomaly:' + propKey(c);
      if (!this.hypothesesOf(npcId).some(h => h.origin.key === key)) {
        this.log({type: 'anomaly_noticed', npc: npcId, memory: m.id});
        this.work.hypotheses.push(this.newHypothesis(npcId, this.next('g'), {kind: 'unknown_culprit', proposition: c, origin: {type: 'anomaly', key, memories: [m.id]}}));
      }
    }
    if (c.predicate === 'did' && !c.good && c.subject !== '?' && (c.severity ?? 0) >= 2 && !OWN_KINDS.has(m.kind)) {
      const base = {...c, negated: false};
      const key = 'allegation:' + propKey(base);
      // v3.5 (правка В2): кто видел поступок сам, чужой пересказ о нём не обвинение для проверки — он уже знает.
      const seenSelf = isV35(this.state) && this.memoriesOf(npcId).some(q => OWN_KINDS.has(q.kind) && !q.claim.negated && propKey(q.claim) === propKey(base));
      if (!seenSelf && !this.hypothesesOf(npcId).some(h => h.origin.key === key || (h.proposition && propKey(h.proposition) === propKey(base)))) {
        const group = this.next('g');
        this.addHypothesis(npcId, group, {proposition: base, origin: {type: 'allegation', key, memories: [m.id]}});
        this.addHypothesis(npcId, group, {proposition: {...base, negated: true}, blames: m.source, origin: {type: 'allegation', key, memories: [m.id]}});
      }
    }
    this.updateCandidates(npcId);
    this.evaluate(npcId);
  }

  competing(npcId, a, b) {
    const ka = propKey(a), kb = propKey(b);
    const hs = this.hypothesesOf(npcId).filter(h => h.kind === 'claim' && h.proposition);
    return hs.some(x => propKey(x.proposition) === ka && hs.some(y => y.group === x.group && propKey(y.proposition) === kb));
  }

  newHypothesis(npcId, group, {kind = 'claim', proposition, blames = null, origin}) {
    return {id: this.next('h'), npc: npcId, group, kind, proposition, blames, origin, status: 'open',
      credence: 0, supporting: [], contradicting: [], created_tick: this.tick, history: [], status_history: []};
  }
  addHypothesis(npcId, group, spec) {
    const h = this.newHypothesis(npcId, group, spec);
    this.work.hypotheses.push(h);
    return h;
  }

  /** Кандидаты в виновные — только те, кого собственные сведения NPC помещают на место события или на кого прямо указывают. */
  updateCandidates(npcId) {
    for (const a of this.hypothesesOf(npcId).filter(h => h.kind === 'unknown_culprit')) {
      const p = a.proposition;
      const present = this.memoriesOf(npcId).filter(m => m.claim.predicate === 'location' && !m.claim.negated && m.claim.value === p.place && slotsMatch(m.claim, p));
      const pointed = this.memoriesOf(npcId).filter(m => m.claim.predicate === 'did' && !m.claim.negated && m.claim.subject !== '?' && m.claim.value === p.value && slotsMatch(m.claim, p) && m.reliability >= 0.15);
      const candidates = new Set([...present, ...pointed].map(m => m.claim.subject));
      for (const s of [...candidates].sort()) {
        if (s === npcId || this.work.hypotheses.some(h => h.group === a.group && h.proposition?.subject === s && h.kind === 'culprit')) continue;
        if (!this.state.characters[s]) continue;
        this.work.hypotheses.push(this.newHypothesis(npcId, a.group, {kind: 'culprit', proposition: {...p, subject: s},
          origin: {type: 'opportunity', key: a.origin.key + ':' + s, anomaly: a.id}}));
        this.log({type: 'suspect_considered', npc: npcId, subject: s, anomaly: a.id});
      }
    }
  }

  /** Какие сведения NPC подтверждают и опровергают гипотезу (раздельные списки) и с каким весом. */
  /**
   * Сведения, от которых информатор сам отказался: позднее тот же человек сказал этому NPC противоположное.
   * Решение опирается только на то, что NPC знает сам (кто, что и когда ему сказал), без скрытых звеньев цепочки.
   */
  retracted(npcId) {
    const mine = this.memoriesOf(npcId);
    const out = new Set();
    mine.forEach((o, i) => {
      if (o.source === 'self' || String(o.source).startsWith('evidence:')) return;
      if (mine.slice(i + 1).some(m => m.source === o.source && contradicts(o.claim, m.claim))) out.add(o.id);
    });
    return out;
  }

  weigh(npcId, h) {
    const sup = [], con = [];
    const p = h.proposition;
    for (const m of this.memoriesOf(npcId)) {
      const c = m.claim;
      if (sameFact(p, c)) sup.push([m, 1]);
      else if (contradicts(p, c)) con.push([m, 1]);
      else if (p.predicate === 'did' && c.predicate === 'location' && c.subject === p.subject && slotsMatch(c, p) && p.place && !c.negated) {
        // Возможность (был на месте) и алиби (был в другом месте в то же время); для «не делал» — наоборот.
        const opportunity = c.value === p.place, alibi = c.value !== p.place && p.slot && c.slot === p.slot;
        if (opportunity) (p.negated ? con : sup).push([m, 0.5]);
        else if (alibi) (p.negated ? sup : con).push([m, 0.7]);
      }
    }
    return {sup, con};
  }

  /**
   * Сила сведений с учётом происхождения: каждый первоисточник учитывается один раз (по лучшей цепочке).
   * Пересказы одного наблюдения, повторы слуха и круговая передача новой силы не добавляют.
   */
  strength(list) {
    const scored = list.map(([m, w]) => ({m, w, c: w * Math.log(1 + 6 * m.reliability)})).sort((a, b) => b.c - a.c || a.m.id.localeCompare(b.m.id));
    const covered = new Set();
    let total = 0;
    const counted = [];
    for (const {m, c} of scored) {
      const roots = this.prov(m.id).roots;
      const fresh = roots.filter(r => !covered.has(r));
      if (!fresh.length) continue;
      const part = c * fresh.length / roots.length;
      total += part;
      fresh.forEach(r => covered.add(r));
      counted.push({memory: m.id, roots: fresh, weight: round(part, 3)});
    }
    const agents = [...new Set([...covered].map(r => this.rootInfo(r).agent))].sort();
    const firsthand = [...covered].some(r => FIRSTHAND_ROOTS.has(this.rootInfo(r).kind));
    return {total, counted, agents, firsthand};
  }

  prior(npcId, h) {
    const cog = this.cog(npcId);
    let L = h.kind === 'culprit' ? -1.2 : 0;
    const accused = h.kind === 'culprit' ? h.proposition.subject
      : h.blames ?? (h.proposition.predicate === 'did' && !h.proposition.negated && !h.proposition.good ? h.proposition.subject : null);
    if (accused && this.state.characters[accused]) {
      const r = relation(this.state, npcId, accused);
      L += (r.dislike + r.resentment - r.sympathy - r.trust) / 100 * (0.5 + cog.suspicion);
    }
    return L;
  }

  thresholds(npcId) {
    const confirm = Math.max(0.6, 0.85 - 0.25 * this.cog(npcId).credulity);
    return {confirm, doubt: Math.max(0.5, confirm - 0.2)};
  }

  /** Пересчёт всех гипотез персонажа, включая завершённые: убеждения пересматриваются при новых сведениях. */
  evaluate(npcId) {
    const moved = new Set();   // не более одного перехода на гипотезу за один пересчёт (без «дребезга»)
    const {confirm: T, doubt: D} = this.thresholds(npcId);
    for (let pass = 0; pass < 4; pass++) {
      const hs = this.hypothesesOf(npcId).filter(h => h.kind !== 'unknown_culprit');
      const groups = new Map();
      for (const h of hs) { if (!groups.has(h.group)) groups.set(h.group, []); groups.get(h.group).push(h); }
      const basis = new Map();
      const withdrawn = this.retracted(npcId);
      for (const [, list] of groups) {
        const w = new Map(list.map(h => [h, this.weigh(npcId, h)]));
        for (const h of list) {
          const {sup, con} = w.get(h);
          // Сведение, уже учтённое в пользу альтернативы этой же группы, не вычитается повторно.
          const elsewhere = new Set(list.filter(o => o !== h).flatMap(o => w.get(o).sup.map(([m]) => m.id)));
          // Сведения, от которых информатор отказался, остаются в списках (история), но силы не имеют.
          const live = ([m]) => !withdrawn.has(m.id);
          const S = this.strength(sup.filter(live)), C = this.strength(con.filter(x => live(x) && !elsewhere.has(x[0].id)));
          h.supporting = sup.map(([m]) => m.id);
          h.contradicting = con.map(([m]) => m.id);
          basis.set(h, {L: this.prior(npcId, h) + S.total - C.total, S, C});
          this.work.provenance.hypotheses[h.id] = {independent_agents: S.agents, firsthand: S.firsthand,
            counted_support: S.counted, counted_against: C.counted};
        }
        const culprit = list.some(h => h.kind === 'culprit');
        const denom = (culprit ? 1 : 0) + list.reduce((s, h) => s + Math.exp(basis.get(h).L), 0);
        for (const h of list) {
          const credence = round(Math.exp(basis.get(h).L) / denom, 3);
          if (credence !== h.credence) { h.history.push({tick: this.tick, turn_seq: this.state.turn_seq, credence}); h.credence = credence; }
        }
      }
      let changed = false;
      for (const h of [...hs].sort((a, b) => a.id.localeCompare(b.id))) {
        if (moved.has(h.id)) continue;
        const {S} = basis.get(h);
        const proven = S.agents.length >= 2 && S.firsthand;
        const refutable = h.credence <= REFUTE_AT && h.contradicting.length > 0;
        const group = groups.get(h.group);
        if (h.status === 'open') {
          if (h.credence >= T && proven) { this.confirm(npcId, h, group, moved); changed = true; }
          else if (refutable) { this.setStatus(npcId, h, 'refuted', 'опровергающие сведения'); moved.add(h.id); changed = true; }
        } else if (h.status === 'confirmed') {
          if (refutable) { this.setStatus(npcId, h, 'refuted', 'новые опровергающие сведения'); moved.add(h.id); changed = true; }
          else if (h.credence < D || !proven) { this.setStatus(npcId, h, 'open', 'сомнение: доказательства ослабли'); moved.add(h.id); changed = true; }
        } else if (h.status === 'refuted') {
          const by = h.refuted_by ? this.work.hypotheses.find(x => x.id === h.refuted_by) : null;
          if (by && by.status !== 'confirmed' && !refutable) { this.setStatus(npcId, h, 'open', 'опровергавший вывод пересмотрен'); moved.add(h.id); changed = true; }
          else if ((!by || by.status !== 'confirmed') && h.credence >= REOPEN_AT) { this.setStatus(npcId, h, 'open', 'новые подтверждающие сведения'); moved.add(h.id); changed = true; }
        }
      }
      if (!changed) break;
    }
  }

  confirm(npcId, h, group, moved) {
    this.setStatus(npcId, h, 'confirmed', 'доверие выше порога, независимые источники, прямое наблюдение или улика');
    moved.add(h.id);
    for (const o of group) {
      if (o === h || o.status === 'refuted') continue;
      o.refuted_by = h.id;
      this.setStatus(npcId, o, 'refuted', 'подтверждена конкурирующая гипотеза');
      moved.add(o.id);
    }
  }

  setStatus(npcId, h, to, reason) {
    const from = h.status;
    h.status = to;
    if (to !== 'refuted') h.refuted_by = null;
    h.status_changed_tick = this.tick;
    h.status_history.push({tick: this.tick, turn_seq: this.state.turn_seq, from, to, reason, credence: h.credence});
    this.log({type: to === 'confirmed' ? 'hypothesis_confirmed' : to === 'refuted' ? 'hypothesis_refuted' : 'hypothesis_reopened',
      npc: npcId, hypothesis: h.id, from, reason, credence: h.credence});
    const anomaly = h.kind === 'culprit' ? this.work.hypotheses.find(x => x.group === h.group && x.kind === 'unknown_culprit') : null;
    if (from === 'confirmed') {
      this.revertAdjustments(npcId, h);
      if (anomaly && anomaly.resolved_by === h.id) { anomaly.status = 'open'; anomaly.resolved_by = null; }
    }
    if (to === 'confirmed') {
      if (anomaly) { anomaly.status = 'confirmed'; anomaly.resolved_by = h.id; }
      this.discredit(npcId, h);
      this.onConfirmed(npcId, h);
    }
    if (to === 'refuted') this.onRefuted(npcId, h, from);
    if (to === 'open' && from !== 'open') {
      for (const i of this.work.investigations.filter(x => x.npc === npcId && x.group === h.group && x.status !== 'active')) {
        i.reopen_requested = {tick: this.tick, reason: `гипотеза ${h.id}: ${reason}`};
      }
    }
  }

  accused(h) {
    const p = h.proposition;
    const id = h.kind === 'culprit' ? p.subject : (p.predicate === 'did' && !p.negated && !p.good ? p.subject : h.blames);
    return id && this.state.characters[id] ? id : null;
  }

  /**
   * Пересмотр достоверности: копии опровергнутого сведения и сведения уличённых информаторов теряют вес.
   * Решение принимается только по тому, что известно самому персонажу (информатор, само сведение);
   * скрытые звенья цепочки сюда не используются. Корректировки обратимы, если вывод будет пересмотрен.
   */
  discredit(npcId, h) {
    const against = h.contradicting.map(id => this.memory(id)).filter(Boolean);
    const refutedClaims = new Set(against.map(m => propKey(m.claim)));
    const informants = new Set(against.map(m => m.source).filter(s => s !== 'self' && !String(s).startsWith('evidence:')));
    let touched = 0;
    for (const m of this.memoriesOf(npcId)) {
      if (h.supporting.includes(m.id)) continue;
      const why = refutedClaims.has(propKey(m.claim)) ? 'сведение опровергнуто выводом' : informants.has(m.source) ? `информатор ${m.source} ввёл в заблуждение` : null;
      if (!why) continue;
      m.reliability = round(m.reliability * 0.5, 3);
      m.notes.push({tick: this.tick, note: `пересмотрено: ${why} (${h.id})`, by: h.id, factor: 0.5});
      touched++;
    }
    if (touched) this.log({type: 'memories_reevaluated', npc: npcId, hypothesis: h.id, count: touched});
  }

  /** Обратная сторона: если вывод пересмотрен, снятое из-за него доверие к сведениям возвращается. */
  revertAdjustments(npcId, h) {
    let touched = 0;
    for (const m of this.memoriesOf(npcId)) {
      for (const n of m.notes.filter(x => x.by === h.id && x.factor && !x.reverted)) {
        n.reverted = true;
        m.reliability = round(Math.min(m.base_reliability, m.reliability / n.factor), 3);
        m.notes.push({tick: this.tick, note: `восстановлено: вывод ${h.id} пересмотрен`, by: h.id, revert: true});
        touched++;
      }
    }
    if (touched) this.log({type: 'memories_restored', npc: npcId, hypothesis: h.id, count: touched});
  }

  /** Социальные последствия вывода начисляются один раз на гипотезу, сколько бы её ни пересчитывали. */
  onConfirmed(npcId, h) {
    const key = 'confirm:' + h.id;
    if (this.applied(key)) { this.log({type: 'consequences_already_applied', npc: npcId, hypothesis: h.id}); return; }
    this.apply(key);
    const accused = this.accused(h);
    if (!accused || accused === npcId) return;
    const npc = this.state.characters[npcId], p = npc.personality;
    const prop = h.proposition;
    const guilt = prop.predicate === 'did' && !prop.negated && !prop.good;
    const sev = guilt ? prop.severity ?? 2 : 1;
    const concerns = (prop.concerns ?? []).includes(npcId) ? 1 : Math.max(0, ...(prop.concerns ?? []).map(x => attachment(npc, x)));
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
      this.intentions.push({npc: npcId, kind: 'confront_later', about: accused, priority: 2 + sev, origin: 'hypothesis:' + h.id, disclosure: 'on_encounter', topic: prop});
    }
    h.share_pending = cog.gossip >= 0.4 || (concerns >= 0.5 && sev >= 3);
  }

  /**
   * Опровержение. Если персонаж уже действовал по этому убеждению, история не откатывается:
   * решения, отношения и совершённые действия остаются; характер решает, сожалеть ли и мириться ли.
   */
  onRefuted(npcId, h, from) {
    const accused = this.accused(h);
    if (this.applied('confirm:' + h.id)) {
      if (this.applied('revise:' + h.id)) return;
      this.apply('revise:' + h.id);
      h.share_pending = false;
      this.log({type: 'belief_revised', npc: npcId, hypothesis: h.id, from});
      if (!accused || accused === npcId) return;
      const p = this.state.characters[npcId].personality;
      if (p.temperament.warmth >= 0.5 && p.grudge.holds < 0.7) {
        this.intentions.push({npc: npcId, kind: 'reconcile', about: accused, priority: 3, origin: 'revision:' + h.id, disclosure: 'on_encounter',
          topic: {...h.proposition, negated: !h.proposition.negated}});
        this.log({type: 'regret', npc: npcId, about: accused, hypothesis: h.id, plans: 'reconcile'});
      } else if (p.temperament.warmth >= 0.3) this.log({type: 'regret', npc: npcId, about: accused, hypothesis: h.id, plans: 'none'});
      return;
    }
    // Подозрение, на которое персонаж ещё не действовал, снято: небольшое возвращение доверия, один раз.
    if (from === 'open' && accused && accused !== npcId && !this.applied('refute:' + h.id)) {
      this.apply('refute:' + h.id);
      addDelta(this.deltas, npcId, accused, 'trust', 3); addDelta(this.deltas, npcId, accused, 'cooperation', 2);
    }
  }

  /** Изменения относительно исходного состояния — то, что будет записано событием. */
  patch() {
    const diff = (key) => {
      const before = new Map(this.original[key].map(x => [x.id, canonicalJson(x)]));
      return this.work[key].filter(x => before.get(x.id) !== canonicalJson(x));
    };
    const mapDiff = (key) => Object.fromEntries(Object.entries(this.work.provenance[key])
      .filter(([k, v]) => canonicalJson(this.original.provenance[key][k] ?? null) !== canonicalJson(v)));
    return {memories: diff('memories'), hypotheses: diff('hypotheses'), investigations: diff('investigations'),
      log: this.work.log.slice(this.original.log.length), counters: this.work.counters,
      provenance: {memories: mapDiff('memories'), roots: mapDiff('roots'), hypotheses: mapDiff('hypotheses')},
      applied: this.work.applied.slice(this.original.applied.length), ...(this.deedAppraisals.length ? {deed_appraisals: this.deedAppraisals} : {})};
  }
  consequences(extra = {}) {
    return {cognition: this.patch(), relation_deltas: Object.values(this.deltas), intentions: this.intentions, decisions_created: this.decisions, ...extra};
  }
}

export function applyCognition(state, patch) {
  const cg = state.cognition = normalizeCognition(state.cognition);
  for (const key of ['memories', 'hypotheses', 'investigations']) {
    for (const x of patch[key] ?? []) {
      const i = cg[key].findIndex(y => y.id === x.id);
      if (i >= 0) cg[key][i] = x; else cg[key].push(x);
    }
  }
  cg.log.push(...(patch.log ?? []));
  cg.counters = patch.counters ?? cg.counters;
  for (const key of ['memories', 'roots', 'hypotheses']) Object.assign(cg.provenance[key], patch.provenance?.[key] ?? {});
  cg.applied.push(...(patch.applied ?? []));
  if (patch.deed_appraisals) applyDeeds(state, {appraisals: patch.deed_appraisals});
}
