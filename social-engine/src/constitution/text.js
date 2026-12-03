// Разбор авторского текста конституции на статьи без изменения текста.
// Разбиение без потерь: преамбула + статьи + главный принцип, склеенные обратно, дают исходный текст байт в байт.
import {hashOf, sha256} from '../util.js';

const TITLE_RE = /^(\d{1,3})\. ([^a-zа-яё]+)$/u;   // «7. СТРОГАЯ ИНФОРМАЦИОННАЯ ИЗОЛЯЦИЯ»: номер и заголовок прописными
const RULE_RE = /^-{10,}\s*$/;                      // черта перед главным принципом

export function parseConstitution(text) {
  if (typeof text !== 'string' || !text.trim()) throw new Error('Пустой текст конституции.');
  const lines = text.split('\n');
  const starts = [];
  let expected = 1, ruleLine = -1;
  lines.forEach((line, i) => {
    const m = line.match(TITLE_RE);
    if (m && Number(m[1]) === expected && /\p{Lu}{3}/u.test(m[2])) { starts.push({i, number: expected, title: m[2].trim()}); expected++; }
    if (RULE_RE.test(line) && starts.length) ruleLine = i;
  });
  const end = ruleLine > (starts.at(-1)?.i ?? -1) ? ruleLine : lines.length;
  const slice = (a, b) => lines.slice(a, b).join('\n');
  const preamble = slice(0, starts[0]?.i ?? end);
  const articles = starts.map((s, k) => {
    const raw = slice(s.i, k + 1 < starts.length ? starts[k + 1].i : end);
    return {id: 'K' + s.number, number: s.number, title: s.title, text: raw};
  });
  const tail = end < lines.length ? slice(end, lines.length) : '';
  const parts = [preamble, ...articles.map(a => a.text), ...(end < lines.length ? [tail] : [])];
  if (parts.join('\n') !== text) throw new Error('Разбор конституции не восстанавливает исходный текст.');
  const principleText = tail.split('\n').filter(l => !RULE_RE.test(l)).join('\n').trim();
  const principleTitle = principleText.split('\n')[0]?.trim() ?? '';
  const title = preamble.split('\n').find(l => l.trim())?.trim() ?? '';
  return {
    title, preamble, articles,
    principle: tail ? {title: principleTitle, text: tail} : null,
    text_hash: sha256(text),
    structure_hash: hashOf(articles.map(a => [a.id, a.title]))
  };
}

/** Слова, прямо разрешённые статьёй (в «кавычках»), — берутся из самого текста, а не из словаря в коде. */
export function quotedTerms(articleText) {
  return [...articleText.matchAll(/«([^»]{1,40})»/g)].map(m => m[1].trim()).filter(Boolean);
}
