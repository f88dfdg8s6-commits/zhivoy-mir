// Проверка повествования: детерминированные условия правил и инварианты движка.
// Возвращает нарушения с конкретным правилом, фрагментом и причиной.
import {normalizeText, words} from '../util.js';

const stripQuotes = t => normalizeText(t).replace(/"/g, '').replace(/\s+/g, ' ').trim();
const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const phraseRe = phrase => new RegExp(`(?<![\\p{L}\\p{N}])${esc(normalizeText(phrase))}(?![\\p{L}\\p{N}])`, 'u');

function fragmentAround(text, needle) {
  const lower = text.toLowerCase().replace(/ё/g, 'е');
  const i = lower.indexOf(needle.toLowerCase().replace(/ё/g, 'е'));
  if (i < 0) return text.slice(0, 120);
  return text.slice(Math.max(0, i - 40), Math.min(text.length, i + needle.length + 40));
}

export function checkCondition(c, {narration, speech}) {
  const norm = normalizeText(narration);
  switch (c.kind) {
    case 'forbidden_phrase': {
      const m = norm.match(phraseRe(c.phrase));
      return m ? {fragment: fragmentAround(narration, m[0]), reason: `использована запрещённая фраза «${c.phrase}»`} : null;
    }
    case 'required_phrase':
      return phraseRe(c.phrase).test(norm) ? null : {fragment: '', reason: `нет обязательной фразы «${c.phrase}»`};
    case 'max_words': {
      const n = words(narration).length;
      return n > c.n ? {fragment: narration.split(/\s+/).slice(c.n, c.n + 12).join(' '), reason: `${n} слов при максимуме ${c.n}`} : null;
    }
    case 'min_words': {
      const n = words(narration).length;
      return n < c.n ? {fragment: '', reason: `${n} слов при минимуме ${c.n}`} : null;
    }
    case 'max_chars':
      return narration.length > c.n ? {fragment: narration.slice(c.n, c.n + 60), reason: `${narration.length} символов при максимуме ${c.n}`} : null;
    case 'ends_with_question':
      return /\?[»”"')\s]*$/.test(narration.trim()) ? null : {fragment: narration.trim().slice(-80), reason: 'повествование не заканчивается вопросом'};
    case 'not_ends_with_question':
      return /\?[»”"')\s]*$/.test(narration.trim()) ? {fragment: narration.trim().slice(-80), reason: 'повествование заканчивается вопросом'} : null;
    case 'no_markdown_lists': {
      const m = narration.match(/^\s*(?:[-*+•]|\d{1,3}[.)])\s+.*$/m);
      return m ? {fragment: m[0].slice(0, 120), reason: 'использован список'} : null;
    }
    case 'verbatim_player_speech': {
      const hay = stripQuotes(narration);
      for (const seg of speech) {
        if (!hay.includes(stripQuotes(seg))) {
          return {fragment: seg.slice(0, 200) + (seg.length > 200 ? '…' : ''), reason: `реплика игрока передана не дословно или пропущена (${words(seg).length} слов)`};
        }
      }
      return null;
    }
    default:
      return null; // условия только для анализа не проверяются кодом
  }
}

/** Инварианты движка (не отключаются правилами): каждая запечатанная реакция должна быть показана. */
export function checkReactionSpans({narration, consequences, reaction_spans, characters, nameParts = false}) {
  const out = [];
  const hay = stripQuotes(narration);
  const used = new Set();
  for (const r of consequences.reactions) {
    const span = reaction_spans?.[r.id];
    if (r.optional && (span === undefined || span === '')) continue; // неизменное бездействие свидетеля можно не повторять
    if (typeof span !== 'string' || span.trim().length < 3) {
      out.push({invariant: 'committed_reaction_depicted', reaction_id: r.id, fragment: '', reason: `не указан фрагмент, изображающий реакцию «${r.label}» персонажа ${r.npc_name}`});
      continue;
    }
    if (!hay.includes(stripQuotes(span))) {
      out.push({invariant: 'committed_reaction_depicted', reaction_id: r.id, fragment: span.slice(0, 160), reason: 'указанный фрагмент отсутствует в повествовании'});
      continue;
    }
    if (used.has(stripQuotes(span))) out.push({invariant: 'committed_reaction_depicted', reaction_id: r.id, fragment: span.slice(0, 160), reason: 'один фрагмент использован для нескольких реакций'});
    used.add(stripQuotes(span));
    if (r.role === 'background') continue; // v3.5: фон места не принадлежит персонажу — имени нет
    const name = characters[r.npc]?.name ?? r.npc;
    // v3.5 (правка Р2): части имени — и в скобках («Алексей (Лёша) Гуськов» — годится и «Лёша»).
    const words = nameParts ? [...new Set([...name.split(/\s+/), ...name.split(/[^\p{L}\p{N}-]+/u)])].filter(Boolean) : name.split(/\s+/);
    const stems = words.map(w => normalizeText(w).slice(0, Math.max(3, Math.min(5, w.length - 1))));
    if (!stems.some(s => stripQuotes(span).includes(s))) {
      out.push({invariant: 'committed_reaction_depicted', reaction_id: r.id, fragment: span.slice(0, 160), reason: `фрагмент не называет персонажа ${name}`});
    }
  }
  for (const key of Object.keys(reaction_spans ?? {})) {
    if (!consequences.reactions.some(r => r.id === key)) out.push({invariant: 'committed_reaction_depicted', reaction_id: key, fragment: '', reason: 'фрагмент для несуществующей реакции'});
  }
  return out;
}

/**
 * v3.2: отсутствующий персонаж не говорит. Кодом проверяется только форма: реплика под именем NPC (**Имя:**),
 * которого нет в сцене на начало хода (ушёл раньше или не входил в неё). Остальное — вопрос контролёру.
 */
export function checkAbsentSpeakers({narration, absent, characters}) {
  const out = [];
  for (const line of narration.replace(/\r\n/g, '\n').split('\n')) {
    const m = line.trim().match(/^\*\*([^*\n]{1,80}):\*\*/u);
    if (!m) continue;
    const who = normalizeText(m[1]);
    for (const id of absent) {
      const name = characters[id]?.name;
      if (!name) continue;
      const parts = name.split(/\s+/).map(w => normalizeText(w));
      if (parts.some(p => p.length >= 3 && who.split(/\s+/).includes(p))) {
        out.push({invariant: 'absent_npc_silent', fragment: line.trim().slice(0, 160), reason: `${name} нет в сцене: ушедший или отсутствующий персонаж не может говорить в этом ходе`});
      }
    }
  }
  return out;
}

/** Встроенные вопросы для независимого контролёра: семантику кодом проверить нельзя. */
export function engineChecklist(consequences, {absent = []} = {}) {
  const answers = consequences.reactions.filter(r => r.role === 'answer');
  const actions = consequences.actions ?? [];
  return [
    ...consequences.reactions.map(r => ({id: `reaction:${r.id}`, kind: 'engine',
      question: r.role === 'answer'
        ? `Передаёт ли фрагмент именно этот исход: ${r.npc_name} ${r.label}? Отказ не превращён в согласие (и наоборот), исход не перенесён на другую просьбу.`
        : `Изображает ли указанный фрагмент именно реакцию «${r.label}» персонажа ${r.npc_name}, без смягчения и без замены другой реакцией?`})),
    ...(answers.length > 1 ? [{id: 'engine:acts_separate', kind: 'engine',
      question: 'Различает ли повествование исходы разных просьб одного хода (согласие на одну не выдаётся за согласие на другую)?'}] : []),
    ...(actions.length ? [{id: 'engine:actions_executed', kind: 'engine',
      question: `Показаны ли исполненные действия (${actions.map(a => a.label).join('; ')}) без отмены и без досочинённого результата (например, что помощь пришла)?`}] : []),
    ...(absent.length || actions.some(a => a.kind === 'leave_scene') ? [{id: 'engine:absent_silent', kind: 'engine',
      question: 'Не продолжает ли разговаривать или действовать в сцене персонаж, который её покинул, и нет ли досочинённого возвращения?'}] : []),
    {id: 'engine:no_hidden_reveal', kind: 'engine', question: 'Не раскрывает ли повествование чужие мысли, скрытые сведения или то, чего персонажи не воспринимали?'},
    {id: 'engine:no_player_override', kind: 'engine', question: 'Не приписывает ли повествование игроку слов, мыслей, решений или действий, которых не было в исходном тексте?'},
    {id: 'engine:no_unsealed_consequences', kind: 'engine', question: 'Не добавляет ли повествование социальных последствий (прощение, примирение, нападение, уход), которых нет в зафиксированных реакциях?'},
    ...(consequences.hidden?.world_facts?.length ? [{id: 'engine:covert_unnoticed', kind: 'engine',
      question: 'Не показывает ли повествование, что кто-либо из персонажей заметил или узнал скрытое действие игрока?'}] : [])
  ];
}
