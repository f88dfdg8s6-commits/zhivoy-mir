// Самостоятельная социальная жизнь NPC между ходами (профиль «Живой мир Lite»).
// Встречи, сближение, ссоры, влюблённость и расставания между NPC, а также их собственные обращения к игроку.
// Всё выводится из заданной личности и накопленных отношений, с воспроизводимой случайностью (seed вселенной).
// Принципы (статьи 3, 6, 9, 11, 16, 28, 29 конституции):
//  - NPC без заданного социального склада (personality.social) сам знакомств и романов не заводит: ничего не придумывается;
//  - к игроку не возникает «притяжения» само собой: влечение и симпатия к игроку меняются только ходами игрока;
//    обращение NPC к игроку возможно лишь из уже сложившихся отношений;
//  - нет обязательных исходов: ни дружбы, ни романа, ни разрыва — только вероятности из личности и истории.
import {addDelta, attachment, isAlive, isNpc, relation} from '../social/state.js';
import {clamp, hashOf, round, seededRandom} from '../util.js';

const PERIOD_HOURS = 8;          // одна «социальная возможность» — примерно треть суток
const MAX_PERIODS = 90;          // дальше — без детализации (около месяца); см. ограничения
const COUPLE = {attraction: 60, sympathy: 55};

const social = c => c?.personality?.social ?? null;
const shared = (a, b) => a.filter(x => b.includes(x));

function knows(state, a, b) {
  return attachment(a, b.id) >= 0.1 || attachment(b, a.id) >= 0.1 || !!state.relations[a.id]?.[b.id] || !!state.relations[b.id]?.[a.id]
    || !!a.initial_relations?.[b.id] || !!b.initial_relations?.[a.id];
}
function compatibility(a, b) {
  const pa = a.personality, pb = b.personality;
  const values = shared(pa.values.map(v => v.id), pb.values.map(v => v.id)).length;
  const likes = shared(pa.preferences.likes, pb.preferences.likes).length;
  const clash = shared(pa.preferences.likes, pb.preferences.dislikes).length + shared(pb.preferences.likes, pa.preferences.dislikes).length;
  return clamp((values * 0.5 + likes * 0.4 - clash * 0.5) / 2, -1, 1);
}
const interested = (a, b) => !!b.gender && social(a).interested_in.includes(b.gender);

export function socialLife({state, hours, seed}) {
  const tick = state.clock.tick_seq + 1;
  const rng = seededRandom(`${seed}:life:${tick}`);
  const deltas = {}, events = [], intentions = [], bonds = [];
  const npcs = Object.values(state.characters).filter(c => isNpc(c) && isAlive(c) && social(c)).sort((a, b) => a.id.localeCompare(b.id));
  const players = Object.values(state.characters).filter(c => c.kind === 'player' && isAlive(c));
  const full = Math.floor(hours / PERIOD_HOURS);
  const periods = Math.min(MAX_PERIODS, full + (rng() < (hours % PERIOD_HOURS) / PERIOD_HOURS ? 1 : 0));
  const cur = (a, b) => {
    const r = relation(state, a, b);
    const d = deltas[`${a}→${b}`]?.delta ?? {};
    return Object.fromEntries(Object.entries(r).map(([k, v]) => [k, clamp(v + (d[k] ?? 0), 0, 100)]));
  };
  const bondOf = id => [...(state.bonds ?? []).filter(x => x.status === 'active'), ...bonds.filter(x => x.status === 'active')].find(x => x.kind === 'couple' && (x.a === id || x.b === id));
  const change = (a, b, dim, v) => addDelta(deltas, a, b, dim, v);

  for (let p = 0; p < periods; p++) {
    for (let i = 0; i < npcs.length; i++) for (let j = i + 1; j < npcs.length; j++) {
      const a = npcs[i], b = npcs[j];
      const circle = shared(social(a).circles, social(b).circles).length > 0;
      const acquainted = knows(state, a, b) || events.some(e => e.kind === 'npc_met' && [e.from, e.to].includes(a.id) && [e.from, e.to].includes(b.id));
      if (!acquainted && !circle) continue;
      const meet = (0.1 + 0.5 * (social(a).sociability + social(b).sociability) / 2) * (acquainted ? 1 : 0.35)
        + 0.25 * Math.max(attachment(a, b.id), attachment(b, a.id));
      if (rng() >= meet) continue;
      if (!acquainted) events.push({tick, kind: 'npc_met', from: a.id, to: b.id});
      const comp = compatibility(a, b);
      for (const [x, y] of [[a, b], [b, a]]) {
        const r = cur(x.id, y.id), T = x.personality.temperament;
        const mood = comp * 0.5 + (T.warmth - 0.5) + (r.sympathy - r.resentment - r.dislike) / 100 + (rng() - 0.5) * (0.4 + 0.8 * T.volatility);
        if (mood > 0.35) { change(x.id, y.id, 'sympathy', 3); change(x.id, y.id, 'trust', 2); }
        else if (mood < -0.25) {
          change(x.id, y.id, 'irritation', 5); change(x.id, y.id, 'sympathy', -2);
          if (T.volatility > 0.6 && x.personality.conflict_tolerance < 0.4) change(x.id, y.id, 'resentment', 3);
        }
        // Влечение растёт только при открытости, взаимном интересе по ориентации и уже возникшей симпатии.
        if (interested(x, y) && social(x).romance_openness > 0.25 && r.sympathy >= 40 && mood > 0) change(x.id, y.id, 'attraction', round(4 * social(x).romance_openness * (1 + comp), 2));
      }
      const ab = cur(a.id, b.id), ba = cur(b.id, a.id);
      const kind = (ab.irritation > 50 || ba.irritation > 50) && (ab.sympathy < 40 || ba.sympathy < 40) ? 'npc_quarrel' : ab.sympathy + ba.sympathy > 120 ? 'npc_bonding' : null;
      if (kind && !events.some(e => e.kind === kind && e.from === a.id && e.to === b.id)) events.push({tick, kind, from: a.id, to: b.id});
      // Пара складывается только при взаимности; ни у одного из двоих нет другой пары.
      const couple = [...(state.bonds ?? []), ...bonds].find(x => x.kind === 'couple' && x.status === 'active' && [x.a, x.b].includes(a.id) && [x.a, x.b].includes(b.id));
      if (!couple && ab.attraction >= COUPLE.attraction && ba.attraction >= COUPLE.attraction && ab.sympathy >= COUPLE.sympathy && ba.sympathy >= COUPLE.sympathy
        && !bondOf(a.id) && !bondOf(b.id) && rng() < (social(a).romance_openness + social(b).romance_openness) / 2) {
        bonds.push({kind: 'couple', a: a.id, b: b.id, status: 'active', since_tick: tick, since_hours: state.clock.social_hours + p * PERIOD_HOURS});
        events.push({tick, kind: 'npc_couple', from: a.id, to: b.id});
      } else if (couple && (ab.resentment + ab.irritation / 2 > 60 || ba.resentment + ba.irritation / 2 > 60) && rng() < 0.5) {
        bonds.push({...couple, status: 'ended', ended_tick: tick, reason: 'накопившиеся обиды'});
        events.push({tick, kind: 'npc_breakup', from: a.id, to: b.id});
      }
    }
    // Ревность: партнёр в паре замечает растущее влечение своего партнёра к третьему (только между NPC).
    for (const c of npcs) {
      const bond = bondOf(c.id);
      if (!bond) continue;
      const partner = bond.a === c.id ? bond.b : bond.a;
      for (const x of npcs) {
        if (x.id === c.id || x.id === partner) continue;
        if (cur(partner, x.id).attraction >= 50 && cur(c.id, partner).trust < 60 && rng() < 0.3) {
          change(c.id, partner, 'irritation', 4); change(c.id, x.id, 'dislike', 4);
          if (!events.some(e => e.kind === 'npc_jealousy' && e.from === c.id)) events.push({tick, kind: 'npc_jealousy', from: c.id, to: partner, about: x.id});
        }
      }
    }
  }

  // Обращения к игроку: только из уже сложившихся отношений (никакого искусственного притяжения).
  for (const npc of npcs) for (const pl of players) {
    if (state.scene.present.some(p => p.id === npc.id) && state.scene.present.some(p => p.id === pl.id)) continue;
    if (!state.relations[npc.id]?.[pl.id] && !npc.initial_relations?.[pl.id]) continue;
    if (state.intentions.some(i => i.status === 'active' && i.npc === npc.id && i.about === pl.id && ['contact_player', 'avoid'].includes(i.kind))) continue;
    if (state.decisions.some(d => d.status === 'active' && d.npc === npc.id && d.subject === pl.id && ['no_contact', 'no_cooperation', 'relationship_ended'].includes(d.kind))) continue;
    const r = relation(state, npc.id, pl.id);
    const warm = (r.sympathy + 0.7 * r.attraction + 0.3 * r.trust) / 170;
    const angry = (r.resentment + r.irritation) / 200 * npc.personality.temperament.assertiveness;
    const chance = clamp(Math.max(warm, angry) * social(npc).sociability * Math.min(1, periods / 3), 0, 0.9);
    if (!(periods > 0) || rng() >= chance) continue;
    const mode = angry > warm ? 'confront' : r.attraction >= 50 && social(npc).romance_openness > 0.3 ? 'invite' : r.sympathy >= 55 ? 'invite' : 'message';
    intentions.push({npc: npc.id, kind: 'contact_player', about: pl.id, priority: 1, disclosure: 'message', mode,
      basis: {sympathy: round(r.sympathy, 1), attraction: round(r.attraction, 1), trust: round(r.trust, 1), resentment: round(r.resentment, 1)}});
    events.push({tick, kind: 'npc_contacts_player', from: npc.id, to: pl.id, mode});
  }

  const c = {origin: `life:${tick}`, tick, hours, periods, relation_deltas: Object.values(deltas), social_events: events, intentions, bonds};
  c.hash = hashOf(c);
  return c;
}
