// v3.6, группа F: наблюдаемые признаки и впечатление.
//
// Признак — то, что видно: одежда, её состояние, приметы, сложение, травмы, заметные предметы, манера. Содержимое карманов,
// цена и происхождение вещи, биография и намерения признаками не являются: они лежат в hidden и до NPC не доходят никак.
// NPC замечает признак сам — по расстоянию, свету, вниманию, занятости и своим интересам; на одну версию признака и одни
// условия у него одна попытка за сцену, на замеченное — одно впечатление навсегда. Поэтому ни осмотр, ни оценка не
// повторяются каждый ход. Впечатление субъективно и чаще всего никак; симпатию немного двигает только то, что человеку
// и так нравится или не нравится. Влечения и романтического интереса внешность здесь не создаёт.
import {addDelta, isAlive, isNpc, relation} from '../social/state.js';
import {clamp, normalizeText, round, seededRandom} from '../util.js';
import {stems} from './meaning.js';

export const visibleOf = c => c?.appearance?.visible ?? [];

const LIGHT = {bright: 1, normal: 1, dim: 0.6, dark: 0.2};
export const NOTICE = Object.freeze({FAR: 0.35, BUSY: 0.5, SIGNIFICANT: 0.5});
const key = (a, b) => `${a}>${b}`;
/** Последняя замеченная версия признака. */
export const noticedVersion = (state, a, b, fid) => state.noticed?.[key(a, b)]?.[fid]?.version ?? 0;
/** Что observer сейчас знает о внешности subject: только замеченное им самим и не изменившееся с тех пор. */
export const knownFeatures = (state, a, b) => visibleOf(state.characters[b]).filter(f => noticedVersion(state, a, b, f.id) === (f.version ?? 1));

/** Одно и то же ли это на вид. */
export const sameLook = (a, b) => !!a && !!b && ['kind', 'label'].every(k => normalizeText(a[k] ?? '') === normalizeText(b[k] ?? '')) && a.salience === b.salience && JSON.stringify([...(a.themes ?? [])].sort()) === JSON.stringify([...(b.themes ?? [])].sort());
/** Вещь для впечатления: сама она, а не номер записи и не версия. */
const itemOf = f => [...stems(f.label)].sort().join('+') || normalizeText(f.label);
/**
 * Доля новизны: за одну вещь впечатление одно, сколько её ни снимай и ни записывай заново; каждая следующая вещь того же толка — слабее (1/n²).
 * Записи до появления этого учёта считаются уже оценёнными.
 */
export function freshness(state, a, b, f) {
  const had = Object.values(state.impressed?.[`${a}>${b}`] ?? {}), item = itemOf(f);
  if (had.includes(item) || !state.impressed?.[`${a}>${b}`]?.[f.id] && state.noticed?.[`${a}>${b}`]?.[f.id]) return 0;
  return 1 / (new Set(had).size + 1) ** 2;
}

/** Личное отношение к признаку: −1..1 по собственным вкусам наблюдателя. Нет совпадения — нет и оценки. */
function taste(npc, f) {
  const {likes, dislikes} = npc.personality.preferences, words = [...(f.themes ?? []), f.id].map(x => normalizeText(x).toLowerCase());
  const hit = list => list.some(x => words.includes(normalizeText(x).toLowerCase()));
  return (hit(likes) ? 1 : 0) - (hit(dislikes) ? 1 : 0);
}

/**
 * Кто что заметил. pairs — [{a, b, far, light, busy}] видящих друг друга прямо сейчас; where — ключ условий (сцена, период).
 * Возвращает {noticed: записи, deltas, knowledge: травмы, о которых наблюдатель теперь знает, shown: видимые проявления}.
 */
export function notice({state, seed, pairs, where, at_ms}) {
  const noticed = [], tried = [], deltas = {}, knowledge = [], shown = [];
  for (const {a, b, far = false, light = 'normal', busy = false} of pairs) {
    const npc = state.characters[a], who = state.characters[b];
    if (!isNpc(npc) || !isAlive(npc) || !npc.personality || !who) continue;
    for (const f of visibleOf(who)) {
      const version = f.version ?? 1, attempt = `${key(a, b)}:${f.id}:${version}:${where}:${far ? 'far' : 'near'}:${light}`;
      if (noticedVersion(state, a, b, f.id) >= version || (state.notice_tries ?? []).includes(attempt)) continue;
      tried.push(attempt);
      const like = taste(npc, f), curiosity = npc.personality.cognition?.curiosity ?? 0.5;
      const p = clamp(f.salience * (0.5 + 0.7 * curiosity) * (like ? 1.5 : 1), 0, 1) * (far ? NOTICE.FAR : 1) * LIGHT[light] * (busy ? NOTICE.BUSY : 1);
      if (seededRandom(`${seed}:notice:${attempt}`)() >= p) continue;
      // Рана человека, который небезразличен или которому сочувствуют, — повод спросить; незнакомая куртка — чаще всего ничего.
      const care = f.kind === 'injury' ? npc.personality.temperament.warmth : 0, weight = f.salience * Math.max(Math.abs(like), care);
      const impression = weight >= NOTICE.SIGNIFICANT ? 'significant' : weight >= 0.15 ? 'mundane' : 'none';
      const fresh = like ? freshness(state, a, b, f) : 0;
      noticed.push({npc: a, about: b, feature: f.id, version, at_ms, impression, ...(like ? {item: itemOf(f)} : {})});
      if (fresh) addDelta(deltas, a, b, 'sympathy', round(3 * like * f.salience * fresh * (1 - relation(state, a, b).resentment / 100)));
      if (f.kind === 'injury') knowledge.push({npc: a, subject: b, label: f.label});
      const masked = (npc.personality.cognition?.discretion ?? 0.5) >= 0.65;
      if (impression === 'significant' && !masked) shown.push({npc: a, npc_name: npc.name, about: b, about_name: who.name, feature: f.label,
        label: care ? `замечает: ${f.label}` : like > 0 ? `задерживает взгляд: ${f.label}` : `косится: ${f.label}`});
    }
  }
  return {noticed, tried, deltas: Object.values(deltas), knowledge, shown};
}
export const injuryClaim = k => ({subject: k.subject, predicate: 'unwell', value: k.label.slice(0, 120), concerns: [k.subject]});

/** Применение: замеченное — навсегда на эту версию; попытки помнятся только для текущих условий. */
export function applyNotice(state, {noticed = [], tried = [], where = null}) {
  for (const n of noticed) ((state.noticed ??= {})[key(n.npc, n.about)] ??= {})[n.feature] = {version: n.version, at_ms: n.at_ms, impression: n.impression};
  // Ключ — запись о вещи; старое впечатление под своим именем остаётся, когда та же запись описывает уже другую вещь.
  for (const n of noticed) if (n.item) { const I = ((state.impressed ??= {})[key(n.npc, n.about)] ??= {}); if (I[n.feature] && I[n.feature] !== n.item) I[`${n.feature}#${Object.keys(I).length}`] = I[n.feature]; I[n.feature] = n.item; }
  const keep = [where, `s${state.clock.scene_seq}`];
  if (tried.length) state.notice_tries = [...(state.notice_tries ?? []).filter(x => keep.some(w => x.includes(`:${w}:`))), ...tried];
}
/** Изменение признака — только подтверждённым событием (record_appearance, правка владельца). Версия растёт — на него посмотрят заново. */
export function changeAppearance(c, ch) {
  const a = (c.appearance ??= {visible: [], hidden: []});
  a.hidden ??= [];
  const i = a.visible.findIndex(f => f.id === (ch.feature?.id ?? ch.feature_id)), old = a.visible[i];
  if (ch.kind === 'add') a.visible.push({...ch.feature, version: (a.retired?.[ch.feature.id] ?? 0) + 1});
  if (ch.kind === 'update') a.visible[i] = {...ch.feature, version: (old.version ?? 1) + 1};
  if (ch.kind === 'remove' || ch.kind === 'hide') {
    a.visible.splice(i, 1); (a.retired ??= {})[old.id] = old.version ?? 1;
    if (ch.kind === 'hide') a.hidden.push({id: old.id, label: old.label});
  }
  if (ch.kind === 'reveal') { a.hidden = a.hidden.filter(h => h.id !== ch.feature.id); a.visible.push({...ch.feature, version: (a.retired?.[ch.feature.id] ?? 0) + 1}); }
}
export function changeProblem(c, ch) {
  const vis = visibleOf(c), hid = c.appearance?.hidden ?? [], fid = ch.feature?.id ?? ch.feature_id;
  if (!fid) return 'нужен feature или feature_id';
  if (['add', 'update', 'reveal'].includes(ch.kind) && !ch.feature) return `для ${ch.kind} нужно полное описание feature`;
  const v = vis.some(f => f.id === fid), h = hid.some(f => f.id === fid);
  if (ch.kind === 'add' && (v || h)) return 'такой признак уже есть';
  if (['update', 'remove', 'hide'].includes(ch.kind) && !v) return 'такого видимого признака нет';
  if (ch.kind === 'reveal' && !h) return 'среди скрытого такого нет';
  return null;
}
