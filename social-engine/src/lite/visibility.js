// v3.6: что из случившегося игрок видел, что может узнать и что от него скрыто.
//
//   observed  — произошло при игроке и воспринято им, или обращено к нему;
//   learnable — произошло без него, но есть живой человек, который это знает и мог бы рассказать;
//   hidden    — внутренняя жизнь (мысли, намерения, ревность, решения), тайна участников или то, чего никто не знает.
// Узнать — не значит уже знать: событие становится известным, только когда о нём действительно рассказали в игре.
import {isAlive, isNpc, relation} from '../social/state.js';
import {partnerOf} from './hearts.js';

/** Обычные события: участник может сам упомянуть о них. */
const PLAIN = new Set(['npc_met', 'npc_chat', 'npc_bonding', 'npc_quarrel', 'npc_confronted', 'npc_apologized', 'npc_protected', 'npc_thanked', 'npc_offered_help', 'npc_repaid', 'npc_helped', 'npc_outing', 'npc_goal_help', 'npc_offered_aid',
  'npc_delivered', 'npc_visited', 'npc_stood_up', 'npc_conflict', 'goal_stage_done', 'goal_achieved', 'goal_failed']);
/** Личное: рассказывают не всякому — нужны доверие и открытый характер; тайну пары участники не выдают. */
const INTIMATE = new Set(['npc_date', 'npc_couple', 'npc_breakup', 'npc_confession', 'npc_rejected', 'npc_flirt']);
export const TRUSTED = Object.freeze({PLAIN: 20, INTIMATE: 55, DISCREET: 0.65});

const secret = (state, e) => e.while_in_couple || (state.bonds ?? []).some(b => b.secret && [b.a, b.b].includes(e.from) && [b.a, b.b].includes(e.to));
/** Мог бы npc сам рассказать игроку об этом событии своей жизни. */
export function wouldTell(state, npcId, player, e) {
  const npc = state.characters[npcId];
  if (!isNpc(npc) || !isAlive(npc) || ![e.from, e.to].includes(npcId) || e.concealed) return false; // тайную помощь не выдаёт ни помощник, ни тот, кто не знает, чья она
  const trust = relation(state, npcId, player).trust;
  if (PLAIN.has(e.kind)) return trust >= TRUSTED.PLAIN;
  if (!INTIMATE.has(e.kind) || secret(state, e)) return false;
  const partner = partnerOf(state, npcId)?.id;
  if (partner && ![e.from, e.to].includes(partner)) return false; // о чужом интересе при живом партнёре не рассказывают
  return trust >= TRUSTED.INTIMATE && (npc.personality.cognition?.discretion ?? 0.5) < TRUSTED.DISCREET;
}
export function accessOf(state, e) {
  const player = Object.values(state.characters).find(c => c.kind === 'player')?.id;
  if (e.seen_by_player || ['told_player', 'player_overheard', 'npc_approached'].includes(e.kind) || (e.to === player && ['npc_flirt', 'npc_closeness', 'npc_offered_aid'].includes(e.kind))) return {access: 'observed'};
  if (e.kind === 'npc_told') return {access: 'learnable', from: [e.from, e.to].filter(x => isAlive(state.characters[x]))};
  const own = [e.from, e.to].filter(x => x && wouldTell(state, x, player, e));
  const seen = e.kind === 'npc_flirt' || e.kind === 'npc_date' ? (state.cognition?.memories ?? []).filter(m => m.claim.predicate === 'flirted' && !m.claim.negated && m.claim.subject === e.from && m.claim.value === e.to && ![e.from, e.to].includes(m.npc)).map(m => m.npc) : [];
  const from = [...new Set([...own, ...seen])].filter(x => isAlive(state.characters[x])).sort();
  return from.length ? {access: 'learnable', from} : {access: 'hidden'};
}
