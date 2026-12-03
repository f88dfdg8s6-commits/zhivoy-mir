// Разбор текстовых правил владельца в проверяемые условия.
// Текст правила — только данные: он не исполняется, не подставляется в шаблоны и не даёт прав.
// Преобразование идёт через фиксированную библиотеку условий; всё, что в неё не укладывается,
// честно классифицируется как «проверка языковой моделью» или «художественная инструкция».
import {normalizeText, sha256, hashOf} from '../util.js';

export const CATEGORIES = Object.freeze({
  code: 'Строго контролируется программным кодом',
  llm: 'Проверяется независимой языковой моделью (не математическая гарантия)',
  artistic: 'Художественная инструкция: надёжного механизма проверки нет, исполнение не гарантируется'
});
// Условия, которые код проверяет полностью и детерминированно.
export const CODE_CONDITIONS = Object.freeze(['forbidden_phrase', 'required_phrase', 'max_words', 'min_words', 'max_chars',
  'ends_with_question', 'not_ends_with_question', 'no_markdown_lists', 'verbatim_player_speech']);
// Условия, которые распознаются для анализа противоречий, но кодом не проверяются.
export const ANALYSIS_ONLY = Object.freeze(['paraphrase_player_speech']);

const QUOTED = /[«“"„]([^«»“”"„]{1,200})[»”"]/g;
const NEG_USE = /(запрещ\p{L}*|нельзя|не\s+(?:долж\p{L}*\s+)?(?:использ\p{L}*|употребл\p{L}*|пис\p{L}*|упомина\p{L}*|произнос\p{L}*|содерж\p{L}*|включ\p{L}*|встреча\p{L}*)|никогда\s+не|never\s+(?:use|write|mention|say)|do\s+not\s+(?:use|write|mention|say)|must\s+not)/iu;
const POS_USE = /(долж\p{L}*\s+(?:содерж\p{L}*|включ\p{L}*|упомина\p{L}*|быть|присутств\p{L}*|звуч\p{L}*)|обязательно\s+(?:упомина\p{L}*|включ\p{L}*|использ\p{L}*|пис\p{L}*|добавл\p{L}*)|всегда\s+(?:упомина\p{L}*|включ\p{L}*|использ\p{L}*|пиши|добавл\p{L}*)|must\s+(?:include|contain|mention)|always\s+(?:include|mention|use))/iu;
const DEONTIC = /(^|\s)(не|запрещ\p{L}*|нельзя|долж\p{L}*|обязан\p{L}*|всегда|никогда|только|must|never|always|shall|do\s+not|only)(\s|$|[,.;:])/iu;
const ARTISTIC = /(атмосфер|стил[ьяеи]|\bтон\p{L}*|красив|живо|ярк|настроени|мрачн|поэтич|колорит|образн|выразительн|увлекательн|интересн|атмосферн|atmosphere|\btone\b|vivid|style|mood|beautiful|engaging)/iu;
const AMBIGUOUS = /(иногда|по\s+возможности|желательно|уместн\p{L}*|часто|редко|обычно|как\s+правило|по\s+ситуации|если\s+нужно|при\s+необходимости|достаточно|разумн\p{L}*|sometimes|when\s+appropriate|usually|often|if\s+needed|reasonabl\p{L}*)/iu;
const NUM = '(\\d{1,6})';

/** Разбивает TXT/MD-документ на отдельные правила-кандидаты с номерами строк. */
export function splitDocument(text, format = 'txt') {
  const lines = String(text).replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let para = [], paraLine = 0, inFence = false, section = '';
  const flush = () => { if (para.length) out.push({text: para.join(' ').trim(), line: paraLine, section}); para = []; };
  lines.forEach((raw, i) => {
    const line = raw.trim();
    if (/^```/.test(line)) { flush(); inFence = !inFence; return; }
    if (inFence) return;
    if (!line) { flush(); return; }
    if (format === 'md' && /^#{1,6}\s/.test(line)) { flush(); section = line.replace(/^#+\s*/, ''); return; }
    if (/^(?:[-*+•]|\d{1,3}[.)])\s+/.test(line)) { flush(); para = [line.replace(/^(?:[-*+•]|\d{1,3}[.)])\s+/, '')]; paraLine = i + 1; flush(); return; }
    if (!para.length) paraLine = i + 1;
    para.push(line);
  });
  flush();
  return out.filter(r => r.text.length > 0);
}

export function compileRule(text) {
  const t = String(text);
  const conditions = [];
  const quoted = [...t.matchAll(QUOTED)].map(m => m[1].trim()).filter(Boolean);
  const push = c => { if (!conditions.some(x => hashOf(x) === hashOf(c))) conditions.push(c); };

  if (quoted.length && NEG_USE.test(t)) quoted.forEach(phrase => push({kind: 'forbidden_phrase', phrase}));
  else if (quoted.length && POS_USE.test(t)) quoted.forEach(phrase => push({kind: 'required_phrase', phrase}));

  let m;
  if ((m = t.match(new RegExp(`(?:не\\s+более|не\\s+больше|максимум|не\\s+длиннее|at\\s+most|no\\s+more\\s+than|maximum(?:\\s+of)?)\\s+${NUM}\\s+(?:слов|words?)`, 'iu')))) push({kind: 'max_words', n: Number(m[1])});
  if ((m = t.match(new RegExp(`(?:не\\s+менее|не\\s+меньше|минимум|не\\s+короче|at\\s+least|no\\s+fewer\\s+than|minimum(?:\\s+of)?)\\s+${NUM}\\s+(?:слов|words?)`, 'iu')))) push({kind: 'min_words', n: Number(m[1])});
  if ((m = t.match(new RegExp(`(?:не\\s+более|не\\s+больше|максимум|не\\s+длиннее|at\\s+most|no\\s+more\\s+than)\\s+${NUM}\\s+(?:символ\\p{L}*|знак\\p{L}*|characters?)`, 'iu')))) push({kind: 'max_chars', n: Number(m[1])});
  if (/(заканчива\p{L}*|завершат\p{L}*|оканчива\p{L}*|end\s+with|end\s+on)\s.*(вопрос\p{L}*|question)/iu.test(t)) {
    push(/(не\s+(?:долж\p{L}*\s+)?(?:заканчива|завершат|оканчива)\p{L}*|never\s+end|do\s+not\s+end|must\s+not\s+end)/iu.test(t) ? {kind: 'not_ends_with_question'} : {kind: 'ends_with_question'});
  }
  if (/(без|не\s+использ\p{L}*|запрещ\p{L}*|no|never\s+use|do\s+not\s+use)\s.*(маркированн\p{L}*|нумерованн\p{L}*|списк\p{L}*|bullet|lists?\b)/iu.test(t)) push({kind: 'no_markdown_lists'});
  const aboutPlayerSpeech = /(реч\p{L}*|слов\p{L}*|реплик\p{L}*|цитат\p{L}*|монолог\p{L}*|speech|words|lines)\s+(?:персонажа\s+)?(игрок\p{L}*|player)/iu.test(t) || /цитир\p{L}*.*игрок/iu.test(t) || /quote.*player/iu.test(t);
  if (aboutPlayerSpeech && /(пересказ\p{L}*|своими\s+словами|сокращ\p{L}*(?!\s*без)|перефраз\p{L}*|paraphras\p{L}*|summari[sz]\p{L}*)/iu.test(t) && !/без\s+сокращ/iu.test(t)) {
    push({kind: 'paraphrase_player_speech'});
  } else if (aboutPlayerSpeech && /(дословно|полностью|целиком|без\s+сокращ\p{L}*|без\s+изменени\p{L}*|без\s+пропуск\p{L}*|точно|verbatim|exactly|in\s+full)/iu.test(t)) {
    push({kind: 'verbatim_player_speech'});
  }

  const enforceable = conditions.filter(c => CODE_CONDITIONS.includes(c.kind));
  const ambiguities = [];
  const amb = t.match(AMBIGUOUS);
  if (amb) ambiguities.push(`неопределённая формулировка «${amb[0]}»: код не может проверить, когда правило применяется`);
  if (normalizeText(t).length < 12) ambiguities.push('слишком короткий текст: смысл правила неясен');
  if (quoted.length && !enforceable.some(c => c.kind.endsWith('_phrase')) && !conditions.some(c => c.kind.includes('speech'))) {
    ambiguities.push('в тексте есть цитата, но неясно, запрещена она или обязательна');
  }
  const sentences = t.split(/[.;!?](?:\s|$)/).map(s => s.trim()).filter(s => s.length > 3);
  const artistic = ARTISTIC.test(t);
  const deontic = DEONTIC.test(t);
  const partial = enforceable.length > 0 && (artistic || sentences.length > 1 || conditions.some(c => ANALYSIS_ONLY.includes(c.kind)));

  let category, coverage, note;
  if (enforceable.length && !partial) {
    category = 'code'; coverage = 'full';
    note = 'Код проверяет все распознанные требования правила.';
  } else if (enforceable.length) {
    category = 'llm'; coverage = 'partial';
    note = 'Часть правила проверяется кодом, остальное — только независимой языковой моделью.';
  } else if (deontic && !artistic) {
    category = 'llm'; coverage = 'none';
    note = 'Код не может проверить это правило; требуется вердикт независимой языковой модели. Это не гарантия.';
  } else {
    category = 'artistic'; coverage = 'none';
    note = 'Художественная инструкция. Надёжного механизма проверки нет: исполнение не гарантируется и не проверяется.';
  }
  const interpretation = {
    category, coverage, category_label: CATEGORIES[category], note, conditions,
    llm_question: category === 'llm' ? `Соблюдено ли в повествовании правило: «${t.slice(0, 1500)}»? Если нет, процитируй нарушающий фрагмент.` : null,
    ambiguities
  };
  return {...interpretation, interpretation_hash: hashOf(interpretation)};
}

export const conditionKey = c => c.kind + ':' + (c.phrase ? normalizeText(c.phrase) : c.n ?? '');
const wordSet = t => new Set(normalizeText(t).replace(/[^\p{L}\p{N}\s]/gu, ' ').split(' ').filter(w => w.length > 2));

/** Поиск противоречий и дублей между новым правилом и уже существующими. */
export function analyze(candidate, existing) {
  const conflicts = [], duplicates = [];
  const cc = candidate.interpretation.conditions;
  for (const r of existing) {
    const rc = r.interpretation.conditions;
    for (const a of cc) for (const b of rc) {
      const why = conflictBetween(a, b);
      if (why) conflicts.push({rule_id: r.id, version: r.version, scope: r.scope, reason: why});
    }
    if (cc.length && cc.every(a => rc.some(b => conditionKey(a) === conditionKey(b)))) {
      duplicates.push({rule_id: r.id, version: r.version, reason: 'то же проверяемое условие уже задано'});
      continue;
    }
    const A = wordSet(candidate.text), B = wordSet(r.text);
    const inter = [...A].filter(w => B.has(w)).length, union = new Set([...A, ...B]).size;
    if (union && inter / union >= 0.8) duplicates.push({rule_id: r.id, version: r.version, reason: `текст почти совпадает (${Math.round(100 * inter / union)}%)`});
  }
  return {conflicts, duplicates};
}

function conflictBetween(a, b) {
  const pair = (x, y) => (a.kind === x && b.kind === y) || (a.kind === y && b.kind === x);
  if (pair('forbidden_phrase', 'required_phrase')) {
    const f = normalizeText((a.kind === 'forbidden_phrase' ? a : b).phrase), r = normalizeText((a.kind === 'required_phrase' ? a : b).phrase);
    if (r.includes(f)) return `одно правило запрещает «${f}», другое требует «${r}»`;
  }
  if (pair('max_words', 'min_words')) {
    const max = a.kind === 'max_words' ? a.n : b.n, min = a.kind === 'min_words' ? a.n : b.n;
    if (max < min) return `максимум ${max} слов меньше минимума ${min}`;
  }
  if (pair('ends_with_question', 'not_ends_with_question')) return 'одно правило требует заканчивать вопросом, другое запрещает';
  if (pair('verbatim_player_speech', 'paraphrase_player_speech')) return 'одно правило требует дословной речи игрока, другое — пересказа';
  return null;
}

export const textHash = t => sha256(String(t));
