// v3.6: проверка смысловой целостности истории — только чтение. Ничего не исправляет и не удаляет.
//
// contradiction — запись противоречит другой записи: память очевидца, которого среди очевидцев нет; пара без установленного
// возраста; цель, закрытая помощью, которой никто не оказывал. uncertain — сведений о происхождении нет: так выглядят
// сохранения, созданные до появления этих полей. Выдуманного источника им не присваивают: они остаются с пометкой
// «происхождение неизвестно». Номера инвариантов — docs/AUDIT_V36.md.
import {adulthood} from '../model/character.js';
import {evidenceFor, sentencesAround} from './meaning.js';
import {isV36} from './rules.js';

const STEPS_ADULT = new Set(['date', 'embrace', 'kiss', 'intimacy', 'relationship']);

export function examine(state) {
  if (!isV36(state)) return [];
  const out = [], C = state.characters, deeds = new Map((state.deeds ?? []).map(d => [d.id, d])), mems = state.cognition?.memories ?? [];
  const add = (level, invariant, code, where, detail) => out.push({level, invariant, code, where, detail});
  for (const m of mems) {
    if (m.kind === 'statement' && (!m.source || m.source === m.npc)) add('contradiction', 6, 'statement_without_teller', m.id, `${m.npc}: пересказ без рассказчика`);
    if (m.kind !== 'observation') continue;
    const d = m.claim.deed_id && deeds.get(m.claim.deed_id);
    if (d && m.npc !== d.actor && !d.observers.includes(m.npc)) add('contradiction', 5, 'eyewitness_not_present', m.id, `${m.npc} помнит как очевидец поступок ${d.id}, которого не видел(а)`);
    // Записи о чужом флирте вне сцены до исправления C1 места не хранили.
    if (m.claim.predicate === 'flirted' && ![m.claim.subject, m.claim.value].includes(m.npc) && /вместе$/.test(m.circumstances ?? '')) add('uncertain', 3, 'origin_unknown', m.id, `${m.npc}: где это было, не записано — происхождение неизвестно`);
  }
  for (const d of deeds.values()) {
    for (const [npc, a] of Object.entries(d.appraisals ?? {})) if (a.via !== 'heard' && !d.observers.includes(npc)) add('contradiction', 9, 'judged_without_knowing', d.id, `${npc} оценивает поступок ${d.id}, о котором не мог(ла) знать`);
    if (d.confirmed?.quote && !d.confirmed.link) {
      const t = state.turns[d.confirmed.turn_id], text = t?.final?.narration ?? d.confirmed.quote, about = [d.quote, C[d.beneficiary]?.name].filter(Boolean).join(' ');
      if (about && !sentencesAround(text, d.confirmed.quote).some(x => evidenceFor(x, about, [C[d.beneficiary]?.name]))) add('contradiction', 10, 'evidence_unrelated', d.id, `исход ${d.id} подтверждён фразой о другом: «${d.confirmed.quote}»`);
    }
  }
  for (const o of state.obligations ?? []) {
    const n = (o.history ?? []).filter((h, i, all) => h.status?.startsWith('fulfilled') && !all[i - 1]?.status?.startsWith('fulfilled')).length;
    if (n > 1) add('contradiction', 1, 'fulfilled_twice', o.id, `обязательство ${o.id} исполнено ${n} раза`);
    if (o.kind === 'deliver' && o.status.startsWith('fulfilled') && C[o.recipient]?.kind === 'npc' && !mems.some(m => m.npc === o.recipient && [o.from, o.to].includes(m.source))) add('uncertain', 10, 'delivery_without_receipt', o.id, `${o.recipient} не помнит переданного по ${o.id}: забыто либо не передано`);
  }
  for (const c of state.closeness ?? []) if (c.status === 'happened' && STEPS_ADULT.has(c.step) && [c.from, c.to].some(x => adulthood(C[x]) !== 'adult')) add('contradiction', 2, 'closeness_age', c.id, `шаг ${c.step} без установленного совершеннолетия`);
  for (const [npc, list] of Object.entries(state.goals ?? {})) for (const g of list) for (const st of g.aim?.stages ?? []) st.requires.forEach((q, j) => {
    const done = g.progress?.done?.[`${st.id}:${j}`];
    if (q.kind !== 'help' || !done || done.by === npc) return;
    const real = [...deeds.values()].some(d => d.beneficiary === npc && d.good && d.outcome === 'succeeded') || (state.obligations ?? []).some(o => o.to === npc && o.status.startsWith('fulfilled'));
    if (!real) add('contradiction', 2, 'goal_without_deed', `${npc}:${g.id}`, `этап «${st.label ?? st.id}» закрыт помощью, которой никто не оказал`);
  });
  const seen = new Map();
  for (const e of state.social_log ?? []) if (e.deed_id && ['npc_helped', 'npc_goal_help'].includes(e.kind)) { if (seen.has(e.deed_id)) add('contradiction', 1, 'deed_logged_twice', e.deed_id, `поступок ${e.deed_id} записан событием дважды`); seen.set(e.deed_id, e); }
  return out;
}
/** Только доказанные противоречия. */
export const inspect = state => examine(state).filter(x => x.level === 'contradiction');
