// v3.6: что фраза говорит о случившемся — структурные признаки русской речи, а не понимание текста.
//
// Уровни проверки разбора: 1) цитата дословно есть в тексте (engine.checkQuotes); 2) она относится к этому событию и этим
// людям (evidence, aboutSomeoneElse); 3) она не противоречит разбору (stance: отказ, неудача, условие, мысль, чужие слова);
// 4) независимый смысловой контроль — только строгий режим. Второй и третий уровень делает этот файл.
//
// Судится вся фраза, из которой взята цитата: «согласен», вырезанное из «я не говорил, что согласен», согласием не станет.
// Признаки намеренно узкие: чего они не узнали, то остаётся на совести рассказчика и видно как непроверенное. Там, где цена
// ошибки — чужое согласие, действует обратное правило: нет явного согласия — согласия нет.
import {fail, normalizeText} from '../util.js';

const B = '(?:^|[^а-яa-z])', E = '(?=$|[^а-яa-z])';
const re = body => new RegExp(`${B}(?:${body})${E}`);
const P = {
  thought: re('(?:подумал[аи]?|думал[аи]?|думаю|представил[аи]?|представляю|вообразил[аи]?|мечта(?:л[аи]?|ю)) ?,? (?:что|как|будто|о том)|мысленно|про себя|в мыслях|хотел[аи]? (?:сказать|согласиться|признаться)|промолчал[аи]?'),
  reported: /(?:^|[^а-яa-z])(?:он[аи]?|все|кто-то|[а-я]+(?:а|я|й|н|р|л|м|с|б|в|г|к|т|д))\s+(?:говорит|говорят|сказал[аи]?|думает|думают|считает|считают|решил[аи]?|уверен[аы]?|утверждает|передал[аи]?|рассказал[аи]?)\s*,?\s*(?:что|будто|якобы)(?=$|[^а-я])/,
  reported_self: /(?:^|[^а-яa-z])(?:сказал[аи]?|говорит|говорят|думает|думают|считает|считают|решил[аи]?|уверен[аы]?|утверждает|передал[аи]?|рассказал[аи]?)\s*,?\s*(?:что|будто|якобы)\s+(?:бы\s+)?(?:я|мы)(?=$|[^а-я])/,
  denied: re('не (?:говорил|сказал|обещал|соглашал|предлагал|просил)[а-я]*'),
  hypothetical: re('бы|если'),
  polite: re('хотел[аи]? бы|бы хотел[аи]?|почему бы(?: и)?(?: нет)?|было бы (?:здорово|хорошо|чудесно|приятно)|рад[аы]? был[аи]? бы'),
  retracted: re('передумал[аи]?|беру (?:свои )?слова (?:обратно|назад)|забудь(?:те)?'),
  joke: re('пошутил[аи]?|шучу|шутк[аиуе]|в шутку|понарошку'),
  almost: re('почти|чуть не|едва не|чуть было не|остал[а-я]+ (?:немного|чуть|только)'),
  failed: re('(?:так и )?не (?:смог|сумел|успел|получил|вышло|удал|донес|дотащил|довел|справил|закончил|доделал|выполнил|сделал|починил|помог|спас|нашел|передал|вернул|вышел|удержал)[а-я]*|без толку|безуспешно|тщетно|напрасно|впустую|(?:опять|снова|все еще|по-прежнему) (?:сломан[а-я]*|сломал[а-я]*|не работа[а-я]*|теч[а-я]*|капа[а-я]*|стоит)|сломан[а-я]* по-прежнему'),
  trying: re('пыта(?:юсь|лся|лась|ясь)|попыта(?:юсь|лся|лась)|пробую|попробую|попробовал[аи]?|старал(?:ся|ась)|стараюсь|постараюсь|хочу|собираюсь|намерен[аы]?|берусь'),
  future: re('завтра|помогу|сделаю|починю|донесу|принесу|передам|спасу|закончу|вернусь'),
  unsure: re('не уверен[аы]?|не знаю|не помню|кажется|наверное|наверно|может быть|возможно|вроде|пожалуй|подумаю|надо подумать'),
  refusal: re('отказыва[а-я]+|откажусь|отказ|не соглас[а-я]+|не (?:пойду|поеду|хочу|надо|нужно|могу|буду|готов[аы]?|стоит|сейчас|сегодня|получится|выйдет|хочется|люблю|трогай[а-я]*|интересно)|мне (?:это )?не|нет|нельзя|никогда|ни за что|я пас|уйди[а-я]*|уходи[а-я]*|отстань[а-я]*|оставь[а-я]*|прекрати[а-я]*|перестань[а-я]*|остановись|стоп|хватит|в другой раз|останемся друзьями|только друзья|обойдусь|увы|я против'),
  consent: re('да|ага|угу|соглас(?:ен|на|ны|имся)|соглашаюсь|давай(?:те)?|хорошо|ладно|окей|ок|конечно|разумеется|обязательно|с (?:удовольствием|радостью)|пойдем|идем|поехали|идет|договорились|хочу|не против|почему бы(?: и)? (?:нет|не [а-я]+)|рад[аы]?|я за|приду|буду ждать|можно|люблю тебя|я тоже|кива[а-я]+|кивнул[аи]?|обнимаю|целую|прижима[а-я]+|беру (?:ее|его|тебя) (?:за руку|руку)|отвечаю на (?:поцелуй|объятие)|принимаю|мне (?:это )?нравится')
};
/** «Не против», «почему бы и нет», «ни одна не упала» — не отказ и не неудача: снимаются до поиска отрицаний. */
const NOT_REFUSAL = /не против(?! )|не против(?= (?:пойти|встретиться|сходить|свидания|тебя|этого|и )| ?[,.!]|$)|почему бы(?: и)? нет|(?:не могу|не буду|не стану) (?:отказать|отказаться|отказываться|возражать|спорить)|нет(?=,? (?:конечно|я не против))|хватит спрашивать/g;

/** Фразы текста, из которых взята цитата (по одной на каждое вхождение). Не нашлась — сама цитата. */
export function sentencesAround(text, quote) {
  const t = normalizeText(text ?? ''), q = normalizeText(quote), out = [];
  if (!q) return [];
  for (let i = t.indexOf(q); i >= 0; i = t.indexOf(q, i + 1)) {
    const a = Math.max(-1, ...['.', '!', '?', ';', '…', '"'].map(c => t.lastIndexOf(c, i - 1)));
    const ends = ['.', '!', '?', ';', '…', '"'].map(c => t.indexOf(c, i + q.length - 1)).filter(x => x >= 0);
    out.push(t.slice(a + 1, Math.max(i + q.length, ends.length ? Math.min(...ends) : t.length)).trim());
  }
  return out.length ? out : [q];
}
/** Признаки фразы: имена из P. */
export function stance(phrase) {
  const q = normalizeText(phrase), out = new Set(Object.keys(P).filter(k => P[k].test(q)));
  if (out.has('polite')) out.delete('hypothetical');
  const bare = q.replace(NOT_REFUSAL, ' ');
  if (out.has('refusal') && !P.refusal.test(bare)) out.delete('refusal');
  return out;
}

const WHY = {reported_self: 'это чужие слова', thought: 'это мысль, а не поступок и не слова вслух', reported: 'это чужие слова', denied: 'говорящий это отрицает', hypothetical: 'это условие, а не случившееся', retracted: 'сказанное тут же взято назад', joke: 'это шутка',
  almost: 'дело ещё не доведено до конца', failed: 'в цитате неудача', trying: 'цитата говорит о попытке, а не о результате', future: 'это о будущем', unsure: 'говорящий сам не уверен', refusal: 'в цитате отказ'};
/** Все вхождения цитаты годятся, если годится хотя бы одно: одинаковые слова могли прозвучать и всерьёз. */
const judge = (text, quote, blockers, need) => {
  let why = null;
  for (const whole of sentencesAround(text, quote)) {
    // «Не надеялся, но доношу сумки»: сказанное до «но» отменено самим говорящим; сказанное после — никогда не отбрасывается.
    const at = whole.lastIndexOf(normalizeText(quote)), but = whole.lastIndexOf(', но ', Math.max(0, at)), s = at > 0 && but >= 0 ? whole.slice(but + 5) : whole;
    const f = stance(s), bad = blockers.find(k => f.has(k));
    if (!bad && (!need || f.has(need))) return null;
    why ??= bad ? WHY[bad] : 'явного согласия в словах игрока нет';
  }
  return why;
};
/** Почему фраза не подтверждает результат; null — противоречия не видно. */
export const outcomeContradiction = (text, quote, outcome = 'succeeded') => judge(text, quote, [...(outcome === 'partial' ? [] : ['failed', 'almost']), 'thought', 'reported_self', 'hypothetical', 'retracted', 'joke', 'trying', 'future', 'unsure']);
/** Почему фраза не согласие. Согласие — только явное: неузнанное, условное и противоречивое согласием не считается. */
export const consentContradiction = (text, quote) => judge(text, quote, ['refusal', 'denied', 'reported', 'thought', 'hypothetical', 'retracted', 'joke', 'unsure'], 'consent');
/** Почему фраза не произнесённое обещание или признание. */
export const spokenContradiction = (text, quote) => judge(text, quote, ['thought', 'reported_self', 'denied', 'joke']);

// ---------- О чём и о ком ----------
const STOP = new Set(('быть было были этот этого этому который которая которые тебя тебе меня мне него неё нее него ними свой свою свои своей очень просто только когда потом сейчас здесь туда сюда чтобы если или либо для над под при без про через после перед между вместе снова опять уже еще ещё '
  + 'нужно надо можно обещаю обещание клянусь слово сделать сделаю помочь помогу помощь помогаю забота спасение защита попытка частично неудачная').split(' '));
/** Беглые гласные и чередования, из-за которых одно слово даёт разные основы. */
const ROOTS = [[/^ог(?:о)?н/, 'огн'], [/^ребен|^ребят/, 'ребен'], [/^зам(?:о)?к/, 'замк'], [/^кот(?:е|ё)?н/, 'котен'], [/^щен/, 'щен'], [/^рын(?:о)?к/, 'рынк'], [/^пес$|^пса|^псу|^псом/, 'пес']];
/** Основы значимых слов: грубо, но одинаково для обеих сторон сравнения. */
export function stems(text) {
  return new Set(normalizeText(text ?? '').split(/[^а-яa-z0-9]+/).filter(w => w.length >= 4 && !STOP.has(w)).map(w => ROOTS.find(([r]) => r.test(w))?.[1] ?? w.replace(/^(?:по|от|за|вы|до|пере|при|раз|рас|с)?(?=(?:чин|ремонт|правл)[а-я])/, '').slice(0, w.length > 6 ? 5 : 4)));
}
/** Предметы, о которых речь: без глаголов в неопределённой форме и без имён. Общий глагол («починить») ещё не общее дело. */
export function matterOf(text, names = []) {
  const people = names.flatMap(nameStems);
  return new Set([...stems(normalizeText(text ?? '').split(/[^а-яa-z0-9]+/).filter(w => !/(?:ть|ти|чь|ться|тись|чься)$/.test(w) && !people.some(p => w.startsWith(p) && w.length - p.length <= 3)).join(' '))]);
}
export const overlap = (a, b) => { const B_ = b instanceof Set ? b : stems(b); return [...(a instanceof Set ? a : stems(a))].filter(x => B_.has(x)); };
const nameStems = name => normalizeText(name).split(/[^а-яa-z]+/).map(w => w.replace(/[аеиоуыэюяйь]$/, '')).filter(w => w.length >= 2);
const nameRe = name => { const s = nameStems(name); return s.length ? new RegExp(`(?:^|[^а-яa-z])(?:${s.join('|')})[а-яa-z]{0,3}(?![а-яa-z])`) : null; };
/** Упомянут ли этот человек по имени. */
export const mentions = (text, name) => { const r = nameRe(name); return !!r && r.test(normalizeText(text)); };
/** Цитата называет по имени других известных персонажей, а этого — нет: признак относится не к нему. */
export function aboutSomeoneElse(state, quote, id) {
  const c = state.characters[id];
  if (!c || mentions(quote, c.name)) return null;
  const other = Object.values(state.characters).find(x => x.id !== id && mentions(quote, x.name));
  return other ? other.name : null;
}
/** Признак (план, внешность, факт, цель) записывается тому, о ком фраза: названы другие люди, а он — нет, значит не о нём. */
export function requireAbout(state, text, quote, id, what) {
  if ([quote, ...sentencesAround(text, quote)].some(x => mentions(x, state.characters[id]?.name ?? ''))) return;
  const other = aboutSomeoneElse(state, quote, id);
  if (other) fail('ABOUT_SOMEONE_ELSE', `${what}: во фразе назван(а) ${other}, а не ${state.characters[id].name}. Возьмите фразу, где это сказано о нужном человеке.`);
}
/** Относится ли подтверждающая цитата к событию: общее значимое слово с его описанием либо имя того, кого оно касалось. */
export function evidenceFor(quote, about, people = []) {
  return overlap(quote, about).length > 0 || people.some(n => n && mentions(quote, n));
}

// ---------- Чей возраст ----------
const TENS = {двадцат: 20, тридцат: 30, сорок: 40, сорока: 40, пятьдесят: 50, пятидесят: 50, шестьдесят: 60, шестидесят: 60, семьдесят: 70, семидесят: 70, восемьдесят: 80, восьмидесят: 80, девяност: 90};
const TEENS = {десят: 10, одиннадцат: 11, двенадцат: 12, тринадцат: 13, четырнадцат: 14, пятнадцат: 15, шестнадцат: 16, семнадцат: 17, восемнадцат: 18, девятнадцат: 19};
const ONES = {один: 1, одного: 1, два: 2, двух: 2, две: 2, три: 3, трех: 3, четыре: 4, четырех: 4, пять: 5, пяти: 5, шесть: 6, шести: 6, семь: 7, семи: 7, восемь: 8, восьми: 8, девять: 9, девяти: 9};
const cut = w => w.replace(/[ьиа]$/, '');
const word = w => ONES[w] ?? TENS[cut(w)] ?? TENS[w] ?? TEENS[cut(w)] ?? null;
const YEARS = /^(?:лет|года?|годик[а-я]*)$/;
/** Все возрасты и сроки «N лет», названные в тексте, чьи бы они ни были. */
export function yearsNamed(text) {
  const w = normalizeText(text).split(/[^а-яa-z0-9-]+/).filter(Boolean), out = [];
  for (let i = 0; i < w.length; i++) {
    const adj = yearsAdj(w[i]), n = /^\d{1,3}$/.test(w[i]) ? Number(w[i]) : word(w[i]), o = n >= 20 ? ONES[w[i + 1]] : undefined;
    if (adj !== null) out.push(adj); else if (n !== null && YEARS.test(w[i + (o ? 2 : 1)] ?? '')) { out.push(n + (o ?? 0)); if (o) i++; }
  }
  return out;
}
/** «30-летняя», «тридцатилетний», «двадцатисемилетняя». */
function yearsAdj(w) {
  const d = w.match(/^(\d{1,3})-?летн[а-я]+$/); if (d) return Number(d[1]);
  const m = w.match(/^([а-я]+?)летн[а-я]+$/); if (!m) return null;
  const s = m[1].replace(/и$/, '');
  for (const [t, v] of Object.entries(TENS)) if (s.startsWith(t)) { const r = s.slice(t.length).replace(/^и/, ''); if (!r) return v; const o = word(r) ?? word(r + 'и') ?? word(r + 'ь'); if (o && o < 10) return v + o; }
  return TEENS[s] ?? null;
}
// Слова, которые могут стоять между человеком и его возрастом, не меняя смысла. Любое другое — связь не доказана.
const FILL = new Set('уже сейчас всего ровно недавно только что на днях вчера сегодня в этом году как раз исполнилось исполняется стукнуло было'.split(' '));
const PRON = {ей: 'f', ему: 'm'};
const dative = name => {
  const [first, ...rest] = normalizeText(name).split(/[^а-яa-z]+/).filter(Boolean), forms = new Set();
  if (!first) return {forms, rest: []};
  if (/ия$/.test(first)) forms.add(first.replace(/я$/, 'и')); else if (/[ая]$/.test(first)) forms.add(first.replace(/[ая]$/, 'е'));
  else if (/[йь]$/.test(first)) { forms.add(first.replace(/[йь]$/, 'ю')); forms.add(first.replace(/ь$/, 'и')); } else if (/[бвгджзклмнпрстфхцчшщ]$/.test(first)) forms.add(first + 'у'); else forms.add(first);
  if (/[а-я]ел$/.test(first)) forms.add(first.replace(/ел$/, 'лу')); // Павел — Павлу
  if (/лев$/.test(first)) forms.add('льву');
  return {forms, first, rest: rest.map(w => w.replace(/[аяйьеиоуы]{1,2}$/, ''))};
};
/**
 * Возраст, прямо названный в цитате именно этому человеку. Имя и число связываются грамматически: «Нине тридцать лет»,
 * «тридцать лет Нине», «тридцатилетняя Нина»; местоимение — только когда в цитате назван ровно один известный человек, и это он.
 * Чужие слова, догадки, сравнения и отрицания возраста не устанавливают. Не доказано — не названо.
 */
export function agesOf(quote, who, everyone = []) {
  const t = normalizeText(quote), D = dative(who.name), out = new Set(), others = everyone.filter(c => c.id !== who.id && mentions(t, c.name));
  for (const clause of t.split(/[.;!?…"\n]|, (?=а |но |однако |и (?:она|он) )/)) {
    if (P.thought.test(clause) || P.unsure.test(clause) || P.hypothetical.test(clause) || SOURCE.test(clause) || DURATION.test(clause)) continue;
    const w = clause.split(/[^а-яa-z0-9-]+/).filter(Boolean);
    const isName = i => D.forms.has(w[i]);
    const skip = (i, step) => { while (FILL.has(w[i]) || D.rest.some(r => r.length > 2 && w[i]?.startsWith(r))) i += step; return i; };
    for (let i = 0; i < w.length; i++) {
      const adj = yearsAdj(w[i]);
      if (adj !== null) { if ([w[i + 1], w[i - 1]].some(x => x === D.first)) out.add(adj); continue; }
      let n = null, len = 1;
      if (/^\d{1,3}$/.test(w[i])) n = Number(w[i]);
      else if (word(w[i]) !== null) { n = word(w[i]); const o = ONES[w[i + 1]]; if (n >= 20 && o) { n += o; len = 2; } }
      if (n === null) continue;
      const after = i + len, before = skip(i - 1, -1);
      if (YEARS.test(w[after] ?? '')) {
        const next = skip(after + 1, 1);
        // «В свои сорок лет Алла…», «Алла в свои сорок лет» — тоже прямое указание, хотя и без дательного падежа.
        const own = w[i - 1] === 'свои' && w[i - 2] === 'в' && [w[i - 3], w[after + 1]].includes(D.first);
        const start = isName(before) || PRON[w[before]] ? before : own ? i - 2 : i;
        if (w.slice(Math.max(0, start - 3), start).some(x => LOOSE.has(x)) || LOOSE.has(w[after + 1])) continue;
        if (isName(before) || isName(next) || own) out.add(n);
        else if (PRON[w[before]] && !others.length && mentions(t, who.name) && (!who.gender || PRON[w[before]] === (who.gender === 'female' ? 'f' : who.gender === 'male' ? 'm' : PRON[w[before]]))) out.add(n);
      }
      i += len - 1;
    }
  }
  return [...out];
}
const SOURCE = /(?:^|[^а-я])(?:сказал|говор|рассказ|утвержда|уверя|считает|решил|думает|полага|по словам|якобы|будто|мол|соврал|наврал|призна|на вид|выгляд|с виду|не дашь|не дать)[а-я]*/;
// Отрицание, сравнение, приближение, будущее рядом с возрастом: названо не точное нынешнее число.
const LOOSE = new Set('не нет ни больше более меньше менее старше младше почти около примерно под до скоро через когда пока спустя назад'.split(' '));
const DURATION = /(?:^|[^а-я])(?:назад|стаж|опыт|работа|служ|прож|жил|живет|женат|замуж|знаком|спустя|через|длил|вместе|брак|прош|провел|ждал|кофт|дом[ау]?(?![а-я]))/;
