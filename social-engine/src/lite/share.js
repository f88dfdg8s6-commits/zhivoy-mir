// v3.4: передача обычных сведений между персонажами (не только слухов о романах).
//
// Рассказчик выбирает, ЧТО рассказать, только из собственной памяти (Cognition Engine): чужая память не читается,
// поэтому он не знает, известно ли это слушателю. Решает его характер (болтливость, скрытность), доверие к
// слушателю и значимость сведения. Слушатель запоминает сказанное как слова рассказчика (statement + relay):
// первоисточники сохраняются, пересказ пересказа не считается независимым подтверждением; достоверность —
// по доверию слушателя к рассказчику и по надёжности сведения у самого рассказчика.
import {propKey} from '../cognition/props.js';
import {clamp, round} from '../util.js';

const ROMANCE = new Set(['romance', 'flirted']); // слухи о романах — отдельная механика life.js
const OWN_DEEDS = new Set(['did', 'romance', 'flirted']);
export const SHARE = Object.freeze({MIN_RELIABILITY: 0.3, SHOWN: 3});

export const toldKey = (from, to, claim) => `${from}>${to}:${propKey(claim)}`;
/** Уже рассказанное (по журналу): одно и то же одному и тому же второй раз не пересказывают. */
export function toldSet(log) {
  const out = new Set();
  for (const e of log) {
    if (e.kind === 'npc_told' || e.kind === 'told_player' || e.kind === 'player_overheard') out.add(`${e.from}>${e.to}:${e.key}`);
    if (e.kind === 'player_overheard' && e.also) out.add(`${e.also}>${e.to}:${e.key}`);
  }
  return out;
}

/** Значимость сведения для рассказчика при разговоре с этим слушателем (без знания памяти слушателя). */
function salience(m, listenerId, knowsSubject) {
  const c = m.claim;
  const concerns = c.value === listenerId || (c.concerns ?? []).includes(listenerId);
  const relevance = concerns ? 1.5 : knowsSubject(c.subject) ? 1 : 0.5;
  return (1 + (c.severity ?? 1)) * m.reliability * relevance;
}

/**
 * Что x готов рассказать слушателю: собственные (не отозванные) сведения, кроме романов, своих поступков и
 * сведений о самом слушателе; уже рассказанное ему не повторяется. Самое значимое первым.
 */
export function shareCandidates({mind, x, listenerId, told, knowsSubject = () => false}) {
  const withdrawn = mind.retracted(x.id);
  const mine = mind.memoriesOf(x.id);
  // Что слушатель видел сам вместе с рассказчиком (они были в одном месте в одно время), ему не рассказывают;
  // и не пересказывают тому, от кого это и услышали.
  const together = new Set(mine.filter(m => m.claim.subject === listenerId && m.claim.predicate === 'location' && !m.claim.negated).map(m => `${m.claim.value}|${m.claim.slot ?? ''}`));
  return mine.filter(m => !withdrawn.has(m.id) && m.reliability >= SHARE.MIN_RELIABILITY && !ROMANCE.has(m.claim.predicate)
    && m.claim.subject !== listenerId && !(m.claim.subject === x.id && OWN_DEEDS.has(m.claim.predicate))
    && m.source !== listenerId && !(m.claim.predicate === 'location' && together.has(`${m.claim.value}|${m.claim.slot ?? ''}`))
    && !told.has(toldKey(x.id, listenerId, m.claim)))
    .map(m => ({m, s: salience(m, listenerId, knowsSubject)}))
    .sort((a, b) => b.s - a.s || a.m.id.localeCompare(b.m.id, 'en', {numeric: true})).map(e => e.m);
}

/** Склонность x рассказать сведение m при встрече: болтливость, скрытность (обвинения третьих — деликатнее), доверие к слушателю. */
export function shareChance(x, m, trustInListener) {
  const cog = x.personality.cognition;
  const sensitive = m.claim.predicate === 'did' && !m.claim.good ? 1 : 0.3; // v3.6: хорошее о третьем — не щекотливое сведение
  return round(clamp((0.15 + 0.5 * cog.gossip) * (1 - 0.6 * cog.discretion * sensitive) * (trustInListener / 100 + 0.3) / 1.3, 0, 0.9), 4);
}

/** Слушатель запоминает услышанное: слова рассказчика, с цепочкой передачи. */
export function hear(mind, {teller, listener, m, trust, circumstances, factor = 1}) {
  return mind.remember(listener, {kind: 'statement', claim: m.claim, source: teller, relay: m,
    reliability: round(trust / 100 * m.reliability * factor, 3), circumstances});
}

/*
 * v3.5, правка В2: впервые услышанное о насилии (did тяжести ≥ 3) меняет отношение слушателя к тому, о ком сведение, —
 * в меру достоверности записи (она уже включает доверие к рассказчику). Однократно на сведение: если слушатель уже
 * знал то же (по ключу), повторный пересказ ничего не меняет. Слух всегда слабее увиденного (правка В3: 6–12,5 по доверию).
 */
export const HEARSAY = Object.freeze({MIN_SEVERITY: 3, trust: -6, respect: -4, dislike: 4});
export function hearsayEffect(m, severityScale = 5) {
  const c = m.claim;
  if (c.predicate !== 'did' || c.negated || c.good || (c.severity ?? 0) < HEARSAY.MIN_SEVERITY) return null;
  const k = (c.severity / severityScale) * m.reliability;
  return {trust: round(HEARSAY.trust * k, 2), respect: round(HEARSAY.respect * k, 2), dislike: round(HEARSAY.dislike * k, 2)};
}

/*
 * v3.5, правка В4: намерение «предупредить своих» (warn_others с пострадавшим) исполняется пересказом при встречах:
 * само сведение о поступке, тем, кому рассказчик доверяет (≥ 40), с шансом не ниже половины — даже при низкой болтливости.
 * Хранитель порядка (norm_keeper) предупреждает и тех, с кем делит круг, без личного доверия: это его роль во дворе.
 */
export const WARN = Object.freeze({MIN_TRUST: 40, MIN_CHANCE: 0.5});
export function warnCandidate({mind, intention, listenerId, told, x}) {
  if (listenerId === intention.about || listenerId === intention.victim) return null;
  const withdrawn = mind.retracted(x.id);
  return mind.memoriesOf(x.id).filter(m => !withdrawn.has(m.id) && m.claim.predicate === 'did' && !m.claim.negated && !m.claim.good && m.claim.subject === intention.about
    && (m.claim.concerns ?? []).includes(intention.victim) && m.reliability >= SHARE.MIN_RELIABILITY && m.source !== listenerId
    && !told.has(toldKey(x.id, listenerId, m.claim)))
    .sort((a, b) => (b.claim.severity ?? 0) - (a.claim.severity ?? 0) || a.id.localeCompare(b.id, 'en', {numeric: true}))[0] ?? null;
}
