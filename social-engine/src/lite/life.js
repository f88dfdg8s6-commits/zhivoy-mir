// Самостоятельная социальная жизнь NPC между ходами (профиль «Живой мир Lite»).
// Встречи, сближение, ссоры, флирт, признания, пары и расставания, слухи, ревность, переосмысление
// отношений и собственные обращения NPC к игроку. Всё выводится из личности, накопленных отношений
// и СОБСТВЕННЫХ сведений каждого NPC, с воспроизводимой случайностью (seed вселенной).
//
// Принципы (статьи 3, 6, 8, 9, 11, 16, 28, 29 конституции):
//  - нет телепатии: решение NPC опирается только на его собственные чувства, личность, историю и то, что он
//    сам видел или от кого-то услышал (память Cognition Engine). Скрытые чувства других не читаются;
//  - три слоя: объективное событие (npc_flirt — служебный журнал), сведение о нём (воспоминание конкретного
//    NPC с источником и достоверностью) и толкование (убеждение NPC, вычисляемое из его сведений и личности).
//    Подозрение не становится фактом: в мир и в канон ничего не записывается;
//  - симметрия NPC–NPC и NPC–игрок: одни и те же правила угасания интереса, переосмысления обид, сомнений,
//    влияния чужих отзывов и ревности. Решения, чувства и поступки игрока не моделируются и ему не приписываются;
//  - положительные чувства (симпатия, влечение, доверие) не растут сами по себе — только от взаимодействия
//    или полученных сведений. Нет гарантированного примирения и обязательных исходов;
//  - NPC без заданного социального склада (personality.social) сам знакомств и романов не заводит.
import {decisionReopen} from '../social/appraise.js';
import {activeDecisions, addDelta, attachment, isAlive, isNpc, pairHistory, relation} from '../social/state.js';
import {Mind} from '../cognition/mind.js';
import {clamp, hashOf, round, seededRandom} from '../util.js';

const PERIOD_HOURS = 8;          // одна «социальная возможность» — примерно треть суток
const MAX_PERIODS = 90;          // дальше — без детализации (около месяца); см. ограничения
const COUPLE = {attraction: 60, sympathy: 55};
const JEALOUS_AT = 0.5, EASED_AT = 0.35; // порог толкования «измена вероятна» и порог снятия ревности (гистерезис)
const BLOCKING = ['no_contact', 'no_cooperation', 'relationship_ended'];

const social = c => c?.personality?.social ?? null;
const shared = (a, b) => a.filter(x => b.includes(x));
const logistic = L => 1 / (1 + Math.exp(-L));

function knows(state, a, b) {
  return attachment(a, b.id) >= 0.1 || attachment(b, a.id) >= 0.1 || !!state.relations[a.id]?.[b.id] || !!state.relations[b.id]?.[a.id]
    || !!a.initial_relations?.[b.id] || !!b.initial_relations?.[a.id];
}
/** Объективная «химия» встречи: совпадение ценностей и вкусов. Это свойство взаимодействия, а не чтение чужих чувств. */
function compatibility(a, b) {
  const pa = a.personality, pb = b.personality;
  const values = shared(pa.values.map(v => v.id), pb.values.map(v => v.id)).length;
  const likes = shared(pa.preferences.likes, pb.preferences.likes).length;
  const clash = shared(pa.preferences.likes, pb.preferences.dislikes).length + shared(pb.preferences.likes, pa.preferences.dislikes).length;
  return clamp((values * 0.5 + likes * 0.4 - clash * 0.5) / 2, -1, 1);
}
// Пол — наблюдаемое свойство; интерес — собственная ориентация смотрящего.
const interested = (a, b) => !!b.gender && social(a).interested_in.includes(b.gender);
const romance = (subject, value, negated = false) => ({subject, predicate: 'romance', value, ...(negated ? {negated: true} : {})});

export function socialLife({state, hours, seed}) {
  const tick = state.clock.tick_seq + 1;
  const rng = seededRandom(`${seed}:life:${tick}`);
  const deltas = {}, events = [], intentions = [], bonds = [], decisions = [];
  const mind = new Mind(state, {tick, rng});
  mind.deltas = deltas; // последствия выводов Cognition Engine и жизни — в одном наборе изменений
  const npcs = Object.values(state.characters).filter(c => isNpc(c) && isAlive(c) && social(c)).sort((a, b) => a.id.localeCompare(b.id));
  const players = Object.values(state.characters).filter(c => c.kind === 'player' && isAlive(c));
  const full = Math.floor(hours / PERIOD_HOURS);
  const periods = Math.min(MAX_PERIODS, full + (rng() < (hours % PERIOD_HOURS) / PERIOD_HOURS ? 1 : 0));
  const here = new Set(state.scene.present.map(p => p.id));
  const log = [...state.social_log];
  const allEvents = () => log.concat(events);
  const cur = (a, b) => {
    const r = relation(state, a, b);
    const d = deltas[`${a}→${b}`]?.delta ?? {};
    return Object.fromEntries(Object.entries(r).map(([k, v]) => [k, clamp(v + (d[k] ?? 0), 0, 100)]));
  };
  const activeBonds = () => [...(state.bonds ?? []), ...bonds].filter((x, i, all) => x.status === 'active'
    && !all.slice(i + 1).some(y => y.kind === x.kind && y.a === x.a && y.b === x.b && y.status === 'ended'));
  const bondOf = id => activeBonds().find(x => x.kind === 'couple' && (x.a === id || x.b === id));
  const partnerOf = id => { const b = bondOf(id); return b ? (b.a === id ? b.b : b.a) : null; };
  const change = (a, b, dim, v) => addDelta(deltas, a, b, dim, v);
  const nameOf = id => state.characters[id]?.name ?? id;
  const hasRelation = (npc, id) => !!state.relations[npc.id]?.[id] || !!npc.initial_relations?.[id] || !!deltas[`${npc.id}→${id}`];
  const blocked = (npcId, id) => activeDecisions(state, npcId, id).some(d => BLOCKING.includes(d.kind))
    || decisions.some(d => d.npc === npcId && d.subject === id && BLOCKING.includes(d.kind));
  // Переосмысление за этот промежуток: накопленные изменения и их основания (журнал — скрытый).
  const reflections = new Map();
  const reflect = (x, y, dim, v, why) => {
    if (!v) return;
    change(x, y, dim, v);
    const k = `${x}→${y}`;
    const r = reflections.get(k) ?? {from: x, to: y, changes: {}, reasons: []};
    r.changes[dim] = round((r.changes[dim] ?? 0) + v, 2);
    if (!r.reasons.includes(why)) r.reasons.push(why);
    reflections.set(k, r);
  };

  // ---------- Сведения: наблюдение, пересказ, толкование ----------
  const observe = (o, claim, reliability, circumstances) =>
    mind.remember(o, {kind: 'observation', claim, source: 'self', reliability, circumstances});
  /** Пересказ собственного сведения: получатель знает только рассказчика и его слова; достоверность — по своему доверию к нему. */
  const tell = (teller, hearer, m) => mind.remember(hearer, {kind: 'statement', claim: m.claim, source: teller, relay: m,
    reliability: cur(hearer, teller).trust / 100 * m.reliability, circumstances: `рассказал(а) ${nameOf(teller)}`});

  /** Прежний опыт самого NPC: его расставания и подтверждённые им самим измены партнёров. */
  const experience = id => allEvents().filter(e => (e.kind === 'npc_breakup' && [e.from, e.to].includes(id))
    || (e.kind === 'npc_jealous_scene' && e.from === id && e.answer === 'admitted')).length;
  /**
   * Толкование: насколько NPC c сам верит, что t увлечён(а) x. Только память c (Cognition Engine: независимость
   * первоисточников, отказ информатора от слов, доверие к источнику), его недоверчивость, доверие к t и прежний опыт.
   */
  const belief = (c, t, x) => {
    const withdrawn = mind.retracted(c.id);
    const mems = mind.memoriesOf(c.id).filter(m => m.claim.predicate === 'romance' && m.claim.subject === t && m.claim.value === x && !withdrawn.has(m.id));
    const sup = mems.filter(m => !m.claim.negated), con = mems.filter(m => m.claim.negated);
    if (!sup.length) return null;
    const S = mind.strength(sup.map(m => [m, 1])), C = mind.strength(con.map(m => [m, 1]));
    const cog = c.personality.cognition;
    const prior = -1 + (cog.suspicion - 0.5) * 1.5 + (50 - cur(c.id, t).trust) / 50 + 0.3 * Math.min(3, experience(c.id));
    return {p: round(logistic(prior + S.total - C.total), 3), basis: sup.map(m => m.id), against: con.map(m => m.id)};
  };
  /** К кому у NPC собственные романтические чувства: партнёр по паре или тот, к кому сильное влечение (в т. ч. игрок). */
  const lovedBy = c => {
    const out = new Set();
    const p = partnerOf(c.id);
    if (p) out.add(p);
    for (const id of Object.keys(state.characters)) if (id !== c.id && cur(c.id, id).attraction >= 60) out.add(id);
    return [...out].sort();
  };
  const lastJealousy = (c, t, x) => allEvents().filter(e => ['npc_jealousy', 'npc_jealousy_eased'].includes(e.kind) && e.from === c && e.to === t && e.about === x).at(-1);

  function jealousy(c) {
    if (!c.personality.cognition) return;
    for (const t of lovedBy(c)) {
      const rivals = [...new Set(mind.memoriesOf(c.id).filter(m => m.claim.predicate === 'romance' && m.claim.subject === t && m.claim.value !== c.id).map(m => m.claim.value))].sort();
      for (const x of rivals) {
        const b = belief(c, t, x);
        if (!b) continue;
        const last = lastJealousy(c.id, t, x);
        const active = last?.kind === 'npc_jealousy';
        const key = b.basis.join(',');
        if (b.p >= JEALOUS_AT && !(active && last.key === key)) {
          // Новое основание для ревности (или первое). Сила — от личности и привязанности, а не от «правды».
          const couple = partnerOf(c.id) === t;
          const I = b.p * (0.5 + c.personality.temperament.volatility) * (couple ? 1 : 0.6);
          change(c.id, t, 'irritation', round(8 * I, 2)); change(c.id, t, 'trust', -round(6 * I, 2));
          if (state.characters[x]) { change(c.id, x, 'dislike', round(8 * I, 2)); change(c.id, x, 'resentment', round(3 * I, 2)); }
          events.push({tick, kind: 'npc_jealousy', from: c.id, to: t, about: x, belief: b.p, key, basis: b.basis, couple});
        } else if (active && b.p <= EASED_AT) {
          // Опровержение или отказ информатора от слов: ревность стихает; сделанное и сказанное не отменяется.
          change(c.id, t, 'trust', 3); change(c.id, t, 'irritation', -4);
          if (state.characters[x]) change(c.id, x, 'dislike', -3);
          events.push({tick, kind: 'npc_jealousy_eased', from: c.id, to: t, about: x, belief: b.p, against: b.against});
        }
      }
    }
  }
  const jealousNow = (c, t) => [...new Set(allEvents().filter(e => e.kind === 'npc_jealousy' && e.from === c && e.to === t).map(e => e.about))]
    .filter(x => lastJealousy(c, t, x)?.kind === 'npc_jealousy');

  // ---------- Встречи NPC между собой ----------
  for (let p = 0; p < periods; p++) {
    const metToday = new Set();
    for (let i = 0; i < npcs.length; i++) for (let j = i + 1; j < npcs.length; j++) {
      const a = npcs[i], b = npcs[j];
      const circle = shared(social(a).circles, social(b).circles).length > 0;
      const acquainted = knows(state, a, b) || events.some(e => e.kind === 'npc_met' && [e.from, e.to].includes(a.id) && [e.from, e.to].includes(b.id));
      if (!acquainted && !circle) continue;
      const meet = (0.1 + 0.5 * (social(a).sociability + social(b).sociability) / 2) * (acquainted ? 1 : 0.35)
        + 0.25 * Math.max(attachment(a, b.id), attachment(b, a.id));
      if (rng() >= meet) continue;
      metToday.add(`${a.id}|${b.id}`); metToday.add(`${b.id}|${a.id}`);
      if (!acquainted) events.push({tick, kind: 'npc_met', from: a.id, to: b.id});
      const comp = compatibility(a, b);
      const moods = {};
      for (const [x, y] of [[a, b], [b, a]]) {
        const r = cur(x.id, y.id), T = x.personality.temperament;
        const mood = comp * 0.5 + (T.warmth - 0.5) + (r.sympathy - r.resentment - r.dislike) / 100 + (rng() - 0.5) * (0.4 + 0.8 * T.volatility);
        moods[x.id] = mood;
        if (mood > 0.35) { change(x.id, y.id, 'sympathy', 3); change(x.id, y.id, 'trust', 2); }
        else if (mood < -0.25) {
          change(x.id, y.id, 'irritation', 5); change(x.id, y.id, 'sympathy', -2);
          if (T.volatility > 0.6 && x.personality.conflict_tolerance < 0.4) change(x.id, y.id, 'resentment', 3);
        }
        // Влечение растёт только при открытости, собственном интересе по ориентации и уже возникшей симпатии.
        if (interested(x, y) && social(x).romance_openness > 0.25 && r.sympathy >= 40 && mood > 0) change(x.id, y.id, 'attraction', round(4 * social(x).romance_openness * (1 + comp), 2));
      }
      const ab = cur(a.id, b.id), ba = cur(b.id, a.id);
      const kind = (ab.irritation > 50 || ba.irritation > 50) && (ab.sympathy < 40 || ba.sympathy < 40) ? 'npc_quarrel' : ab.sympathy + ba.sympathy > 120 ? 'npc_bonding' : null;
      if (kind && !events.some(e => e.kind === kind && e.from === a.id && e.to === b.id)) events.push({tick, kind, from: a.id, to: b.id});

      for (const [x, y] of [[a, b], [b, a]]) {
        const xy = cur(x.id, y.id), partner = partnerOf(x.id);
        // Флирт — поступок x по его собственному влечению; в паре его сдерживает собственная привязанность к партнёру.
        if (partner !== y.id && interested(x, y) && xy.attraction >= 45) {
          const restraint = partner ? 1 - 0.8 * cur(x.id, partner).attraction / 100 : 1;
          if (rng() < 0.4 * social(x).romance_openness * (xy.attraction - 40) / 60 * restraint) {
            events.push({tick, kind: 'npc_flirt', from: x.id, to: y.id, ...(partner ? {while_in_couple: true} : {})});
            observe(y.id, romance(x.id, y.id), 0.9, `${nameOf(x.id)} заигрывал(а) со мной`);
            // Свидетели — те, кто вращается в тех же кругах; осторожность x снижает шанс, что заметят.
            for (const o of npcs) {
              if (o === x || o === y || !shared(social(o).circles, [...social(x).circles, ...social(y).circles]).length) continue;
              if (rng() < 0.15 * social(o).sociability * (1 - (x.personality.cognition?.discretion ?? 0.5)))
                observe(o.id, romance(x.id, y.id), 0.55, `видел(а), как ${nameOf(x.id)} заигрывал(а) с ${nameOf(y.id)}`);
            }
          }
        }
        // Ошибочное толкование: тёплый, но не романтический разговор подозрительный свидетель может принять за роман.
        if (moods[x.id] > 0.35 && moods[y.id] > 0.35 && partnerOf(x.id) !== y.id && (interested(x, y) || interested(y, x))) {
          for (const o of npcs) {
            if (o === x || o === y || !(o.personality.cognition?.suspicion >= 0.6) || !shared(social(o).circles, social(x).circles).length) continue;
            if (rng() < 0.04 * social(o).sociability * o.personality.cognition.suspicion)
              observe(o.id, romance(x.id, y.id), 0.3, `видел(а) ${nameOf(x.id)} и ${nameOf(y.id)} вдвоём; показалось, что между ними что-то есть`);
          }
        }
        // Слухи: x пересказывает y своё сведение о чужом романе. Решает личность x (болтливость, осторожность,
        // привязанность к тому, о ком слух); получатель судит по своему доверию к x.
        const cogX = x.personality.cognition;
        if (cogX) {
          const yPartner = partnerOf(y.id);
          const pool = mind.memoriesOf(x.id).filter(m => m.claim.predicate === 'romance' && !m.claim.negated && m.reliability >= 0.25
            && ![x.id, y.id].includes(m.claim.subject) && ![x.id, y.id].includes(m.claim.value)); // о себе и самому участнику не сплетничают
          const m = pool.find(q => q.claim.subject === yPartner) ?? pool[0];
          if (m) {
            const relevance = m.claim.subject === yPartner ? 1 : 0.3;
            if (rng() < 0.5 * cogX.gossip * (1 - 0.5 * cogX.discretion) * (1 - attachment(x, m.claim.subject)) * relevance) {
              tell(x.id, y.id, m);
              events.push({tick, kind: 'npc_rumor', from: x.id, to: y.id, about: m.claim.subject, with: m.claim.value});
            }
          }
          // Отзыв о третьем (в том числе об игроке): x говорит то, что сам думает; y меняет мнение только о том,
          // кого знает сам, и в меру своего доверия к x. Влечение отзывом не создаётся.
          if (rng() < 0.25 * cogX.gossip) {
            const third = Object.keys(state.characters).filter(z => z !== x.id && z !== y.id && hasRelation(x, z) && hasRelation(y, z)).sort();
            const z = third.length ? third[Math.floor(rng() * third.length)] : null;
            if (z) {
              const xz = cur(x.id, z);
              const v = clamp((xz.sympathy + xz.trust / 2 - xz.dislike - xz.resentment) / 100, -1, 1);
              if (Math.abs(v) >= 0.2) {
                const w = cur(y.id, x.id).trust / 100 * (0.5 + (y.personality.cognition?.credulity ?? 0.5));
                if (v > 0) change(y.id, z, 'sympathy', round(3 * v * w, 2)); else change(y.id, z, 'dislike', round(-3 * v * w, 2));
                change(y.id, z, 'trust', round(2 * v * w, 2));
                events.push({tick, kind: 'npc_opinion', from: x.id, to: y.id, about: z, tone: v > 0 ? 'good' : 'bad'});
              }
            }
          }
        }
        // Ревнующий выясняет отношения при встрече. Ответ — решение t по его собственной памяти о своих поступках.
        if (x.personality.temperament.assertiveness >= 0.4 && x.personality.cognition) {
          for (const rival of jealousNow(x.id, y.id)) {
            if (allEvents().some(e => e.kind === 'npc_jealous_scene' && e.from === x.id && e.to === y.id && e.about === rival && e.key === lastJealousy(x.id, y.id, rival).key)) continue;
            if (rng() >= 0.6) continue;
            const did = allEvents().some(e => e.kind === 'npc_flirt' && e.from === y.id && e.to === rival);
            const admit = did && rng() < (1 - (y.personality.cognition?.discretion ?? 0.5)) * 0.6;
            mind.remember(x.id, {kind: 'statement', claim: romance(y.id, rival, !admit), source: y.id, reliability: cur(x.id, y.id).trust / 100,
              circumstances: `${nameOf(y.id)} ${admit ? 'признал(а)' : 'отрицает'}, когда я спросил(а) напрямую`});
            change(y.id, x.id, 'irritation', 3);
            events.push({tick, kind: 'npc_jealous_scene', from: x.id, to: y.id, about: rival, answer: admit ? 'admitted' : 'denied', key: lastJealousy(x.id, y.id, rival).key});
          }
        }
      }

      // Пара: один признаётся по своим чувствам, другой решает по своим. Безответное признание — отказ.
      const couple = activeBonds().find(x => x.kind === 'couple' && [x.a, x.b].includes(a.id) && [x.a, x.b].includes(b.id));
      if (!couple) {
        for (const [x, y] of [[a, b], [b, a]]) {
          const xy = cur(x.id, y.id);
          if (xy.attraction < COUPLE.attraction || xy.sympathy < COUPLE.sympathy || bondOf(x.id) || !interested(x, y)) continue;
          if (allEvents().some(e => e.kind === 'npc_rejected' && e.from === y.id && e.to === x.id)) continue;
          if (rng() >= 0.5 * social(x).romance_openness) continue;
          events.push({tick, kind: 'npc_confession', from: x.id, to: y.id});
          const yx = cur(y.id, x.id);
          const accepts = yx.attraction >= COUPLE.attraction && yx.sympathy >= COUPLE.sympathy && !bondOf(y.id) && rng() < 0.5 + social(y).romance_openness / 2;
          if (accepts) {
            bonds.push({kind: 'couple', a: a.id, b: b.id, status: 'active', since_tick: tick, since_hours: state.clock.social_hours + p * PERIOD_HOURS});
            events.push({tick, kind: 'npc_couple', from: x.id, to: y.id});
          } else {
            events.push({tick, kind: 'npc_rejected', from: y.id, to: x.id});
            change(x.id, y.id, 'attraction', -8); change(x.id, y.id, 'irritation', 3);
          }
          break;
        }
      } else {
        // Расставание решает каждый сам — по своим обидам и раздражению.
        for (const [x, y] of [[a, b], [b, a]]) {
          const xy = cur(x.id, y.id);
          if (xy.resentment + xy.irritation / 2 > 60 && rng() < 0.5) {
            bonds.push({...couple, status: 'ended', ended_tick: tick, reason: 'накопившиеся обиды', ended_by: x.id});
            events.push({tick, kind: 'npc_breakup', from: x.id, to: y.id});
            break;
          }
        }
      }
    }
    for (const c of npcs) jealousy(c);

    // ---------- Переосмысление: раз в сутки, только о тех, с кем не виделись ----------
    if (p % 3 !== 2) continue;
    for (const x of npcs) {
      const T = x.personality.temperament, g = x.personality.grudge;
      const targets = [...new Set([...Object.keys(state.relations[x.id] ?? {}), ...Object.keys(x.initial_relations ?? {})])]
        .filter(y => y !== x.id && state.characters[y] && isAlive(state.characters[y])).sort();
      for (const y of targets) {
        if (metToday.has(`${x.id}|${y}`) || (here.has(x.id) && here.has(y))) continue;
        const r = cur(x.id, y), couple = partnerOf(x.id) === y;
        // Интерес угасает без встреч; привязанность и теплота замедляют. Симпатия и доверие сами не растут.
        if (r.attraction > 0) reflect(x.id, y, 'attraction', -round(0.6 * (1 - attachment(x, y)) * (1 - 0.5 * T.warmth) * (couple ? 0.3 : 1), 2), 'интерес угасает без встреч');
        if (r.resentment >= 10) {
          const permanentAct = pairHistory(state, x.id, y).interactions.some(i => i.acts.some(k => g.permanent_on.includes(k)))
            || activeDecisions(state, x.id, y).some(d => d.reopen?.permanent);
          if (!permanentAct && g.forgiveness >= 0.5 && g.holds < 0.5 && rng() < 0.25 * g.forgiveness) {
            reflect(x.id, y, 'resentment', -round(2 + 3 * g.forgiveness, 2), 'переосмыслил(а) ссору и смягчился(ась)');
            reflect(x.id, y, 'irritation', -3, 'переосмыслил(а) ссору и смягчился(ась)');
          } else if (g.holds >= 0.5 && r.resentment < 80 && rng() < 0.2 * g.holds * (0.5 + T.volatility)) {
            reflect(x.id, y, 'resentment', round(2 * g.holds, 2), 'прокручивает обиду');
          }
          const now = cur(x.id, y);
          if (now.resentment >= 60 && g.holds >= 0.6 && !blocked(x.id, y)) {
            const close = couple || attachment(x, y) >= 0.3 || now.attraction >= 40;
            decisions.push({kind: close ? 'relationship_ended' : 'no_contact', npc: x.id, subject: y, scope: 'durable', basis: 'life:reflection',
              reopen: decisionReopen(x.personality, g.holds >= 0.85)});
            events.push({tick, kind: 'npc_resolve', from: x.id, to: y, decision: close ? 'relationship_ended' : 'no_contact'});
            if (couple) {
              const bond = bondOf(x.id);
              bonds.push({...bond, status: 'ended', ended_tick: tick, reason: 'решение после долгих обид', ended_by: x.id});
              events.push({tick, kind: 'npc_breakup', from: x.id, to: y});
            }
          }
        }
        const now = cur(x.id, y);
        if (now.attraction >= 40 && (now.trust < 40 || now.irritation + now.resentment >= 40) && !reflections.get(`${x.id}→${y}`)?.reasons.includes('сомневается в отношениях') && rng() < 0.3)
          reflect(x.id, y, 'attraction', -3, 'сомневается в отношениях');
      }
    }
  }
  for (const r of reflections.values()) events.push({tick, kind: 'npc_reflection', ...r});

  // ---------- Обращения к игроку: по собственным чувствам и сведениям NPC ----------
  const days = hours / 24;
  for (const npc of npcs) for (const pl of players) {
    const together = here.has(npc.id) && here.has(pl.id);
    const known = hasRelation(npc, pl.id);
    if (!known && !together) continue;
    if (state.intentions.some(i => i.status === 'active' && i.npc === npc.id && i.about === pl.id && ['contact_player', 'avoid'].includes(i.kind))) continue;
    if (!(periods > 0)) continue;
    const S = social(npc), T = npc.personality.temperament;
    const r = cur(npc.id, pl.id);
    const basis = {sympathy: round(r.sympathy, 1), attraction: round(r.attraction, 1), trust: round(r.trust, 1), resentment: round(r.resentment, 1)};
    const push = (mode, disclosure = 'message') => {
      intentions.push({npc: npc.id, kind: 'contact_player', about: pl.id, priority: 1, disclosure, mode, basis});
      events.push({tick, kind: 'npc_contacts_player', from: npc.id, to: pl.id, mode});
    };
    // Только что принятое решение порвать — NPC может сам сообщить об этом.
    const ended = decisions.find(d => d.npc === npc.id && d.subject === pl.id && d.kind === 'relationship_ended');
    if (ended) { if (!together && T.assertiveness >= 0.4) push('end_relationship'); continue; }
    if (blocked(npc.id, pl.id)) continue;
    if (!known) {
      // Незнакомый игрок: только непринуждённый разговор и только при подтверждённом совместном присутствии в сцене.
      if (rng() < 0.5 * S.sociability * T.warmth * Math.min(1, periods / 2)) push('small_talk', 'on_encounter');
      continue;
    }
    if (together) continue; // знакомые в одной сцене общаются в ходе игры
    const regret = [...state.intentions.filter(i => i.status === 'active'), ...mind.intentions].some(i => i.npc === npc.id && i.about === pl.id && i.kind === 'reconcile');
    if (regret) { if (rng() < 0.3 + 0.5 * T.warmth) push('apologize'); continue; }
    const missing = Math.min(1, days / 7) * (0.5 + 0.5 * T.warmth);
    const warm = (r.sympathy + 0.7 * r.attraction + 0.3 * r.trust) / 170 * (0.7 + 0.6 * missing);
    const angry = (r.resentment + r.irritation) / 200 * T.assertiveness;
    const chance = clamp(Math.max(warm, angry) * S.sociability * Math.min(1, periods / 3), 0, 0.9);
    if (rng() >= chance) continue;
    const softened = reflections.get(`${npc.id}→${pl.id}`)?.reasons.some(w => w.startsWith('переосмыслил'));
    let mode;
    // Был конфликт, и NPC сам его переосмыслил: обращение — попытка помириться (исход решает игрок).
    const conflict = relation(state, npc.id, pl.id).resentment >= 20;
    if (softened && conflict && r.sympathy >= 30 && T.warmth >= 0.5) mode = 'reconcile';
    else if (angry > warm) mode = 'confront';
    else if (r.attraction >= 65 && S.romance_openness >= 0.5 && T.assertiveness >= 0.5) mode = 'confess';
    else if (attachment(npc, pl.id) >= 0.5 || r.sympathy >= 70) mode = 'call';
    else if (r.sympathy >= 55 || (r.attraction >= 50 && S.romance_openness > 0.3)) mode = 'invite';
    else mode = 'message';
    push(mode);
  }

  const cognition = mind.patch();
  const c = {origin: `life:${tick}`, tick, hours, periods, relation_deltas: Object.values(deltas), social_events: events,
    intentions: [...mind.intentions, ...intentions], bonds, decisions_created: [...mind.decisions, ...decisions], cognition};
  c.hash = hashOf(c);
  return c;
}
