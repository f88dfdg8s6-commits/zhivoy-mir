// v3.6: рассказчик видит наблюдаемое поведение, а не числа отношений.
//
// Числа (relations, relation_deltas, пороги решений, оценки поступков, готовность рассказать, доверие в виде
// достоверности) доступны только read.hidden (владелец, контролёр). Две линии защиты:
//   1) npcFull, turnView, sealedView в lite-3.6 строят отдельное представление для рассказчика;
//   2) narratorSafe — последний рубеж в dispatch: любой ответ любого инструмента проходит через вычистку.
// Влечение в наблюдаемое поведение не выводится: о нём рассказчик узнаёт только из поступков и слов NPC.
import {HEART_DIMS, RELATION_DIMS} from '../model/acts.js';
import {relation} from '../social/state.js';

/** Как NPC держится с человеком: то, что виден со стороны. Скрытный и ровный характер прячет обиду и неприязнь. */
export function stanceOf(npc, r) {
  const p = npc.personality, T = p.temperament;
  const masked = (p.cognition?.discretion ?? 0.5) >= 0.65 && T.volatility <= 0.4;
  const out = [];
  if (r.fear >= 40) out.push('побаивается, держит расстояние');
  if (r.irritation >= 50) out.push(masked ? 'отвечает суше обычного' : 'раздражён(а) и не скрывает этого');
  else if (r.irritation >= 25 && !masked) out.push('напряжён(а)');
  if (r.resentment >= 40 || r.dislike >= 45) out.push(masked ? 'держится ровно, но без тепла' : r.dislike >= 45 ? 'держится неприязненно' : 'обида чувствуется');
  else if (r.sympathy >= 60) out.push('держится тепло');
  else if (r.sympathy < 30) out.push('держится холодно');
  if (r.trust >= 60) out.push('говорит открыто'); else if (r.trust < 30) out.push('осторожничает, лишнего не скажет');
  return out.length ? out.slice(0, 3) : ['держится ровно'];
}
export const stanceView = (state, cid, subjects) => Object.fromEntries(subjects.map(x => [x, stanceOf(state.characters[cid], relation(state, cid, x))]));

/** Видимый отклик получателя на поступок — словами, без оценки и чисел. */
const RESPONSE = {grateful: 'явно благодарен(на)', warmed: 'помощь принял(а) хорошо', doubtful: 'помощь принял(а), но смотрит с сомнением', conflicted: 'не знает, как отнестись: и помощь, и грубость',
  indifferent: 'принял(а) как должное', resented: 'недоволен(на): об этом не просил(а)', harmed: 'пострадал(а) и это видно', disappointed: 'огорчён(а) отказом', understands: 'понимает, что иначе было нельзя'};
export const responseOf = label => RESPONSE[label] ?? null;

const DIMS = new Set([...RELATION_DIMS, ...HEART_DIMS]);
const DROP = new Set(['relation_deltas', 'diagnostics', 'relations', 'initial_relations', 'stranger_baseline', 'reopen', 'appraisals', 'deed_appraisals', 'gratitude', 'revised', 'ratio', 'tolerance', 'score', 'belief',
  // Группа C: основания решений о близости и чувства — только владельцу.
  'wish', 'need', 'why', 'mark', 'mark_from', 'hearts', 'observed_hearts', 'basis',
  // Верно ли то, что думает NPC, знает только владелец.
  'accurate']);
const SURE = v => v >= 0.7 ? 'уверен(а)' : v >= 0.4 ? 'считает вероятным' : 'сомневается';
const WILL = v => v >= 0.35 ? 'расскажет охотно' : v >= 0.15 ? 'может рассказать' : 'расскажет неохотно';
/** Домысел выглядит для рассказчика одинаково, верен он или нет. */
const KINDS = {false_belief: 'assumption'};
const VIVID = v => v >= 0.7 ? 'помнит ярко' : v >= 0.35 ? 'помнит' : 'помнит смутно';
const WORDS = {weight: VIVID, reliability: SURE, confidence: SURE, base_reliability: SURE, willingness: WILL};
/** Причины реакций и решений пишутся для диагностики и местами называют числа отношений и пороги. */
const TEXT = [[/готовность помочь -?[\d.]+ ниже [\d.]+( \([^)]*\))?/g, 'помогать не хочется'], [/обида [\d.]+ выше порога [\d.]+/g, 'обида ещё сильна'],
  [/доверие [\d.]+ ниже порога [\d.]+/g, 'доверия пока нет'], [/нужны реальные возмещения в \d+ разных сценах \(есть \d+\)/g, 'нужны дела, а не слова']];
const cleanText = s => TEXT.reduce((x, [re, to]) => x.replace(re, to), s);
/** Ключи, под которыми лежат тексты игры: их содержание не трогается. */
const VERBATIM = new Set(['player_text', 'narration', 'speech', 'quote', 'text', 'fragment', 'verbatim_speech']);

/** Убрать из ответа всё, что выдаёт численное отношение. Порядок и остальное содержание сохраняются. */
export function narratorSafe(value, key = null) {
  if (Array.isArray(value)) return value.map(x => narratorSafe(x, key));
  if (typeof value === 'string') return VERBATIM.has(key) ? value : cleanText(value);
  if (!value || typeof value !== 'object') return value;
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (DROP.has(k) || (DIMS.has(k) && typeof v === 'number')) continue;
    if (WORDS[k] && typeof v === 'number') { out[k] = WORDS[k](v); continue; }
    out[k] = k === 'kind' && KINDS[v] ? KINDS[v] : narratorSafe(v, k);
  }
  return out;
}

/** Карточка NPC для рассказчика: что можно изобразить. Числа личности и привязанностей — в диагностике. */
export function portraitFull(c) {
  const p = c.personality;
  return {likes: p.preferences.likes, dislikes: p.preferences.dislikes, habits: p.habits, fears: p.fears.map(f => f.text ?? f.id), attachments: p.attachments.map(a => ({to: a.to, kind: a.kind})),
    values: p.values.map(v => v.text ?? v.id), beliefs: p.beliefs.map(b => b.text), boundaries: p.boundaries.map(b => ({id: b.id, ...(b.text ? {text: b.text} : {}), acts: b.acts}))};
}
