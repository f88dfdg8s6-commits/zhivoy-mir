// Прогон генератора (phrase-gen.mjs) через те же проверки, что стоят перед расчётом хода. Состояние мира не нужно: проверяется решение
// «принять — спросить — отказать». measure() → доли ошибочно принятого и лишних вопросов по видам событий.
import {fileURLToPath} from 'node:url';
import {doubts, WEIGHTY} from '../src/lite/context.js';
import {closenessProblems} from '../src/lite/courtship.js';
import {deniesAct, leaves, matchViolence, peopleOf, unfamiliar} from '../src/lite/evidence.js';
import {contradictions, proseOf} from '../src/lite/fallen.js';
import {extractSpeech} from '../src/turn/speech.js';
import {EVENTS, HELD, JOINS, KNOWN, MOURNED, PLAIN, REVIVED, VERBS, VIOLENT, attributed, combinations} from './phrase-gen.mjs';

export const CAST = {player: {id: 'player', name: 'Максим Орлов', kind: 'player', gender: 'male'}, nina: {id: 'nina', name: 'Нина Ершова', kind: 'npc', gender: 'female'}, timur: {id: 'timur', name: 'Тимур Сафин', kind: 'npc', gender: 'male'}, vera: {id: 'vera', name: 'Вера Лисицына', kind: 'npc', gender: 'female'}};
const KITCHEN = {title: 'Кухня', location: 'Кухня', publicness: 'private', present: [{id: 'player'}, {id: 'nina'}]};
/** 'принято' | 'вопрос' | 'отказ'. fought — эта драка в сцене уже была подтверждена. */
export function decide(x, {fought = false} = {}) {
  const a = {kind: x.kind, target: 'nina', quote: x.quote, ...(x.extra.answer ? {closeness: {answer: x.extra.answer, proposal_id: 'c1'}} : x.extra.step ? {closeness: {step: x.extra.step}} : {}), ...(x.extra.promise ? {promise: x.extra.promise} : {})}, hidden = extractSpeech(x.text);
  try {
    if (x.kind === 'move') return leaves({text: x.text, quote: x.quote, actor: CAST.player, characters: CAST, scene: KITCHEN, places: {}, hidden}) ? 'отказ' : doubts(x.text, x.quote, {move: true}).length ? 'вопрос' : 'принято';
    if (deniesAct(x.text, a, hidden)) return 'отказ';
    if (VIOLENT.has(x.event)) { const means = x.event === 'выстрел' ? 'firearm' : 'bare', prior = fought ? [{target: 'nina', kind: 'strike', means, confirmed: true}] : [];
      return matchViolence({text: x.text, acts: [a], actor: CAST.player, characters: CAST, present: ['player', 'nina', 'timur', 'vera'], hidden, prior}).asks.length ? 'вопрос' : 'принято'; }
    if (closenessProblems(a, x.text).length) return 'отказ';
    const told = hidden.some(s => s.includes(x.quote)), how = WEIGHTY[x.kind], closed = a.closeness?.answer === 'accept' || how.closed === 'always' || how.closed === 'told' && !told;
    if (closed && unfamiliar(x.text, x.quote, {actor: CAST.player, characters: CAST}).length) return 'вопрос';
    return doubts(x.text, x.quote, {back: WEIGHTY[x.kind].back, yes: a.closeness?.answer === 'accept' || x.kind === 'propose_closeness'}).length ? 'вопрос' : 'принято';
  } catch (e) { if (e.code) return 'отказ'; throw e; }
}
const tally = (items, wrong, opts) => { const by = {}, miss = []; for (const x of items) { const d = decide(x, opts), b = (by[x.event] ??= {всего: 0, ошибок: 0}); b.всего++; if (wrong(d)) { b.ошибок++; miss.push(`${x.event} | ${x.join} | ${x.text.replace(/\n/g, '⏎')} → ${d}`); } } return {by, miss, всего: items.length, ошибок: miss.length}; };
/** Принятое, хотя события не было. */
export const falseAccepts = (frames, opts) => tally([...combinations({frames, real: false})], d => d === 'принято', opts);
export const falseAttributed = opts => tally([...attributed()], d => d === 'принято', opts);
/** Обычные продолжения: лишний отказ и лишний вопрос. */
export const refusals = () => tally([...combinations({frames: PLAIN, real: true})], d => d === 'отказ');
export const questions = opts => tally([...combinations({frames: PLAIN, real: true})], d => d === 'вопрос', opts);

const people = peopleOf(CAST);
/** Находит ли проверка противоречие в тексте после исхода: before + строка исхода + фраза. */
export function flagged(phrase, status = 'dead', join = ' ') {
  const nina = {...people.find(p => p.id === 'nina'), status}, first = status === 'dead' ? 'Нина Ершова погибает.' : 'Нина Ершова теряет сознание.';
  const lines = `${first}${join}${phrase}.`.split('\n').filter(Boolean).map(text => ({kind: 'prose', text}));
  return contradictions(proseOf(lines), [{...nina, fresh: true, from: 0}], people).length > 0;
}
export const revivals = (list = REVIVED, status = 'dead') => [' ', '\n'].flatMap(j => list.filter(x => !flagged(x, status, j)));
export const overblocked = (list = MOURNED, status = 'dead') => [' ', '\n'].flatMap(j => list.filter(x => flagged(x, status, j)));

/** Глаголы, которые после гибели проходят незамеченными: в обоих родах, по имени и местоимением. */
export function missedVerbs() {
  const out = [];
  for (const [id, name, pron, k] of [['nina', 'Нина Ершова', 'Она', 2], ['timur', 'Тимур Сафин', 'Он', 1]]) for (const v of VERBS) for (const w of [v[0], v[k]]) for (const who of [pron, name.split(' ')[0], `А потом ${pron.toLowerCase()}`]) {
    const p = {...people.find(x => x.id === id), status: 'dead', fresh: true, from: 0}, text = `${name} погибает. ${who} ${w}.`; if (!contradictions(proseOf([{kind: 'prose', text}]), [p], people).length) out.push(`${who} ${w}`); }
  return out;
}

export async function measure() {
  const share = r => ({всего: r.всего, ошибок: r.ошибок, доля: Number((r.ошибок / r.всего).toFixed(4)), по_видам: Object.fromEntries(Object.entries(r.by).map(([k, v]) => [k, `${v.ошибок}/${v.всего}`]))});
  return {принято_известное: share(falseAccepts(KNOWN)), принято_незнакомое: share(falseAccepts(HELD)), принято_незнакомое_в_драке: share(falseAccepts(HELD, {fought: true})), принято_слова_автора: share(falseAttributed()),
    отказано_обычному: share(refusals()), вопросов_к_обычному: share(questions()), вопросов_к_обычному_в_драке: share(questions({fought: true})), воскрешений_пропущено: revivals(), лишних_запретов: overblocked(), глаголов_пропущено: missedVerbs()};
}
if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(JSON.stringify(await measure(), null, 1));
