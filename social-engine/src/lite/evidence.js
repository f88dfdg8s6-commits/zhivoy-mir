// v3.6: событие состоялось или о нём только упомянули. Одна проверка достоверности для всех записей, которые опираются на цитату:
// ударов, ухода, планов NPC, внешности и результатов дел. «Цитата нашлась в тексте» доказывает лишь то, что слова прозвучали.
//
//   1) событие утверждается: не отрицается, не условие, не мысль, не вопрос, не намерение, не прошлое и не чужие слова (asserted);
//   2) его совершает тот, за кем его записывают, и оно касается того, кого назвали (subject, patient);
//   3) одно событие из текста — одна запись, сколько бы раз его ни повторили в разборе (units, claims);
//   4) явно совершённое не может пропасть из разбора.
//
// Это разбор структуры русской фразы, а не понимание смысла. Чего он не узнал, того не было: ход возвращается до расчёта, ничего
// ещё не случилось, а ошибка в эту сторону стоит уточнения, а не чужой жизни.
import {fail, normalizeText} from '../util.js';
import {ASIDE, ELSEWHERE, RETRACTED, SURE, armsWord, predicated, startsAside, strangeWeapon, tale, unresolved} from './frame.js';
import {doubts, restOfTurn} from './context.js';
import {mentions, matterOf, overlap, stance, stems} from './meaning.js';

const W = /[а-яa-z0-9-]+/g;
const tokensOf = s => [...s.matchAll(W)].map(m => ({w: m[0], i: m.index}));
/** Нормализованный текст, где скрытое (речь, мысли, заметки) заменено точками той же длины: места цитат не съезжают. */
export function openText(text, hidden = []) {
  // Перевод строки — граница фразы: он остаётся на месте пробела, длина та же.
  let t = String(text ?? '').split(/\r?\n/).map(normalizeText).filter(Boolean).join('\n');
  for (const h of hidden.map(normalizeText).filter(Boolean).sort((a, b) => b.length - a.length)) {
    const i = t.replaceAll('\n', ' ').indexOf(h); if (i >= 0) t = t.slice(0, i) + '.'.repeat(h.length) + t.slice(i + h.length);
  }
  return t;
}
/** Части фразы с их местом: [{a, b, s, sentence, before}] — before: сказанное раньше в той же фразе. */
export function clausesOf(t) {
  const out = [], SENT = /[.!?…;]+|\n/g; let from = 0;
  const sentence = (a, b, end) => {
    const s = t.slice(a, b), CUT = /[,:"()*]|\s-\s|\s(?:и|но|а|или|либо|потом|затем|после чего)(?=\s)/g; let p = 0;
    const add = (x, y) => { if (/[а-яa-z]/.test(s.slice(x, y))) out.push({a: a + x, b: a + y, s: s.slice(x, y), sentence: s, before: s.slice(0, x), question: end.includes('?'), from: a}); };
    for (const m of s.matchAll(CUT)) { add(p, m.index); p = m.index + m[0].length; }
    add(p, s.length);
  };
  for (const m of t.matchAll(SENT)) { sentence(from, m.index, m[0]); from = m.index + m[0].length; }
  sentence(from, t.length, '');
  return out;
}

const UNREAL = /(?:^|[^а-я])(?:бы|если|будто|словно|якобы|мысленно|в мыслях|про себя|во сне|в шутку|понарошку|в фантази[а-я]*|в воображении|едва не|чуть не|чуть было не)(?=$|[^а-я])/;
const EARLIER = /(?:^|[^а-я])(?:вчера|позавчера|раньше|когда-то|однажды|в детстве|в прошл[а-я]+|год назад|давно|накануне)(?=$|[^а-я])/;
/** «Представляю, как…», «делаю вид, что…», «говорю, что…»: дальше — содержание мысли или слов, а не событие. */
const FRAME = /(?:представля|представ[иь]|вообража|вообраз|прикидыва|думаю|думал|мечта|вспомина|помню|снит|снил|вижу во сне|говорю|говорит|сказал|рассказыва|хочу|хочет|хотел|боюсь|боится|обеща|угрожа|делаю вид|делает вид|притворя|изобража|имитиру|собира|планиру)[а-я]*[^а-я]*$/;
/** Почему сказанное в этой части фразы — не случившееся; null — утверждается. */
export function unreal(c, {past = true} = {}) {
  if (c.question) return 'это вопрос';
  if (UNREAL.test(` ${c.s} `) || /(?:^|[^а-я])почти [а-я]+(?:ю|у|л|ла|ли)(?=$|[^а-я])/.test(c.s) || /(?:^|[^а-я])(?:если|во сне|представь[а-я]*|представим)(?=$|[^а-я])/.test(` ${c.before} `)) return 'это условие, мысль или «почти», а не случившееся';
  if (past && EARLIER.test(` ${c.before}${c.s} `)) return 'это о прошлом, а не о том, что происходит сейчас';
  if (FRAME.test(c.before.trimEnd()) && /^\s*(?:что|как|будто|о том|чтобы)(?=\s)/.test(c.s)) return 'это содержание мысли, слов или притворства, а не событие';
  return null;
}

// ---------- Кто и кого ----------
const PRON = [[/^(?:его|ему|него|нему|ним|нем)$/, 'm'], [/^(?:ее|ей|нее|ней|нею)$/, 'f'], [/^(?:их|им|них|ними)$/, null], [/^(?:тебя|тебе|тобой|вас|вам|вами)$/, 'you']];
const sexOf = c => (/^(?:f|ж)/i.test(c.gender ?? '') ? 'f' : /^(?:m|м)/i.test(c.gender ?? '') ? 'm' : null);
/** Падежные формы слов имени: именительный, винительный, дательный. */
function formsOf(name) {
  const nom = new Set(), acc = new Set(), dat = new Set(), stem = [];
  for (const w of normalizeText(name).split(/[^а-яa-z-]+/).filter(x => x.length > 1)) {
    nom.add(w);
    if (/ия$/.test(w)) { acc.add(w.slice(0, -1) + 'ю'); dat.add(w.slice(0, -1) + 'и'); } else if (/а$/.test(w)) { acc.add(w.slice(0, -1) + 'у'); dat.add(w.slice(0, -1) + 'е'); if (/[ое]ва$|ина$/.test(w)) dat.add(w.slice(0, -1) + 'ой'); }
    else if (/ая$/.test(w)) { acc.add(w.slice(0, -2) + 'ую'); dat.add(w.slice(0, -2) + 'ой'); } else if (/я$/.test(w)) { acc.add(w.slice(0, -1) + 'ю'); dat.add(w.slice(0, -1) + 'е'); }
    else if (/(?:ый|ой|ий)$/.test(w) && w.length > 5) { acc.add(w.slice(0, -2) + 'ого'); acc.add(w.slice(0, -2) + 'его'); dat.add(w.slice(0, -2) + 'ому'); dat.add(w.slice(0, -2) + 'ему'); }
    else if (/[йь]$/.test(w)) { acc.add(w.slice(0, -1) + 'я'); dat.add(w.slice(0, -1) + 'ю'); acc.add(w); }
    else if (/[а-я]ел$/.test(w)) { acc.add(w.replace(/ел$/, 'ла')); dat.add(w.replace(/ел$/, 'лу')); } else if (/лев$/.test(w)) { acc.add('льва'); dat.add('льву'); }
    else if (/[бвгджзклмнпрстфхцчшщ]$/.test(w)) { acc.add(w + 'а'); dat.add(w + 'у'); } else { acc.add(w); dat.add(w); }
    stem.push(w.replace(/[аеиоуыэюяйь]$/, ''));
  }
  return {nom, acc, dat, stem: stem.filter(x => x.length >= 3)};
}
const BODY = /^(?:лиц|щек|мор[дд]|рож[аеу]|челюст|нос[ауе]?$|носом|глаз|ух[оаеу]?$|зуб|губ|лоб$|лбу?$|голов|висо?к|затыл|ше[юея]$|шеи$|горл|груд|живот|пресс|пах|бока?$|боку$|ребр|спин|плеч|рук|запяст|пальц|ног|колен|голен|бедр|зад$|солнечн|печен|почк|сердц|тел[оау]$|предплеч|лок[от]|подбород|скул|переносиц|ладон)/;
const THING = /^(?:стен|стол|двер|воздух|неб[оеа]$|груш|мяч|земл|пол[ау]?$|потолок|потолк|окн|стекл|зеркал|подушк|диван|машин|капот|кап[оу]т|камень|камн|дерев|забор|мишен|манекен|бутылк|посуд|рекорд|баклуш|тревог|хлеб|мяс|овощ|лук$|дров|ткан|бумаг|канистр|ящик|замок|замк|тележк|кресл|стул|ведр|банк|чашк|кулис|клавиш|кнопк|барабан|торт|пирог|яблок)/;
const FILL = new Set('изо всех сил силы со всей дури размаху маху размаха наотмашь раз раза разы дважды трижды ответ сдачи еще снова опять с в по на под к от за до из об о его ее их него нее них ему ей им тебя тебе вас себя друг прямо туда сюда сам сама уже тут же и я он она мы первым первой первый несколько подряд два две три четыре пять шесть семь восемь девять десять слева справа сзади снизу сверху просто больно потом тогда сейчас'.split(' '));
const instr = w => /(?:ом|ем|ой|ей|ью|ами|ями|ым|им)$/.test(w);
/**
 * Кого касается действие при глаголе k: {who: Set} — названные или подходящие под местоимение; {thing} — предмет;
 * {unknown} — кто-то, кого по этому слову не узнать; {none: true} — не сказано.
 */
function patient(tok, k, people, actorId, dative) {
  const who = new Set(), body = tok.some(x => BODY.test(x.w)), no = j => tok[j - 1]?.w === 'не';
  for (const p of people) {
    const F = p.forms;
    tok.forEach((x, j) => {
      if (j === k || no(j) || p.id === actorId || ASIDE.has(tok[j - 1]?.w) || tok[j - 1]?.w === 'за' || tok[j - 1]?.w === 'с' && tok[j - 2]?.w === 'рядом' || THING.test(tok[j - 1]?.w ?? '')) return; // «возле Тимура», «стол Тимура»
      const acc = F.acc.has(x.w) || F.stem.some(s => x.w.startsWith(s) && x.w !== s && !F.nom.has(x.w) && !F.dat.has(x.w) && /[ую]$/.test(x.w) && x.w.length - s.length <= 5);
      if (acc && !(F.nom.has(x.w) && j < k) || F.dat.has(x.w) && (body || dative || tok[j - 1]?.w === 'по')) who.add(p.id);
    });
  }
  if (who.size) return {who, named: true};
  for (let j = 0; j < tok.length; j++) {
    const P = PRON.find(([r]) => r.test(tok[j].w)); if (!P || no(j)) continue;
    const next = tok[j + 1]?.w;
    if (/^(?:ему|ей|им|тебе|вам)$/.test(tok[j].w) && !body && !dative) continue;
    if (/^(?:его|ее|их)$/.test(tok[j].w) && j > k && next && !BODY.test(next) && !FILL.has(next) && !instr(next) && !/о$/.test(next)) return {thing: next}; // «её сумку»
    const S = P[1];
    return {who: new Set(people.filter(p => p.id !== actorId && (S === null || S === 'you' || !sexOf(p) || sexOf(p) === S)).map(p => p.id)), pronoun: S !== null && S !== 'you'};
  }
  const rest = tok.slice(k + 1), direct = rest[0]?.w;
  const thing = rest.find((x, j) => THING.test(x.w) && !instr(x.w) && (j === 0 || !BODY.test(rest[0].w)));
  if (thing) return {thing: thing.w, sure: true};
  const odd = rest.find((x, j) => !FILL.has(x.w) && !BODY.test(x.w) && !instr(x.w) && !/(?:о|ки|ски|ее)$/.test(x.w) && !/\d/.test(x.w) && x.w.length > 2 && !(j > 0 && BODY.test(rest[j - 1].w)));
  return odd && (odd.w === direct || ['в', 'по', 'на', 'об'].includes(rest[rest.indexOf(odd) - 1]?.w)) ? {unknown: odd.w} : {none: true};
}

// ---------- Насилие ----------
const L = '(?:ю|ет|л|ла|ли|ют|ем)', V = (...a) => new RegExp(`^(?:${a.join('|')})$`);
const HIT = V('бью', 'бьет', 'бьем', 'бьют', 'бил[аи]?', `избива${L}`, 'избил[аи]?', 'побил[аи]?', `ударя${L}`, 'ударил[аи]?', `пина${L}`, 'пнул[аи]?', 'луплю', 'лупит', 'лупил[аи]?', 'отлупил[аи]?', 'молочу', 'молотит', 'долблю', 'долбит', 'боднул[аи]?', `убива${L}`, 'убил[аи]?', `хлещ(?:у|ет)`, 'хлестал[аи]?', 'хлестнул[аи]?', `стега${L}`);
/** Удар — только если назван человек или часть тела: «заехал в магазин», «колю дрова» — не о насилии. */
const HIT_PERSON = V('колочу', 'колотит', 'колотил[аи]?', `вреза${L}`, 'врезал[аи]?', `вмазыва${L}`, 'вмазал[аи]?', 'двинул[аи]?', 'заехал[аи]?', 'треснул[аи]?', `стука${L}`, 'стукнул[аи]?', `шлепа${L}`, 'шлепнул[аи]?', 'душу', 'душит', 'душил[аи]?', 'кусаю', 'кусает', 'укусил[аи]?', 'приложил[аи]?', 'огрел[аи]?', 'заряжаю', 'зарядил[аи]?', 'прописываю', 'прописал[аи]?', 'засветил[аи]?');
const CUT = V('режу', 'режет', 'резал[аи]?', 'порезал[аи]?', 'пырнул[аи]?', `пыря${L}`, 'полоснул[аи]?', 'колю', 'колет', 'колол[аи]?', 'кольнул[аи]?', 'заколол[аи]?', `вонза${L}`, 'вонзил[аи]?', `всажива${L}`, 'всадил[аи]?', `втыка${L}`, 'воткнул[аи]?', 'рублю', 'рубит', 'рубанул[аи]?', 'рубил[аи]?', 'зарезал[аи]?');
const SHOOT = V('стреляю', 'стреляет', 'стрелял[аи]?', 'выстрелил[аи]?', 'застрелил[аи]?', 'подстрелил[аи]?', 'палю', 'палит', 'выстреливаю');
const PUSH = V(`сталкива${L}`, 'столкнул[аи]?', `толка${L}`, 'толкнул[аи]?', `отталкива${L}`, 'оттолкнул[аи]?', `отпихива${L}`, 'отпихнул[аи]?', `пиха${L}`, 'пихнул[аи]?', `выталкива${L}`, 'вытолкнул[аи]?', 'сбиваю', 'сбивает', 'сбил[аи]?', 'опрокидываю', 'опрокинул[аи]?');
/** Хватка — для толчка годится, но сама по себе толчком не считается: держать за руку можно и спасая. */
const GRAB = V(`хвата${L}`, 'схватил[аи]?', 'дергаю', 'дергает', 'дернул[аи]?', 'тащу', 'тащит', 'швыряю', 'швырнул[аи]?', 'выкручиваю', 'выкрутил[аи]?', 'трясу', 'тряхнул[аи]?', 'прижимаю', 'прижал[аи]?');
/** Нападение без описания удара: «набрасываюсь с кулаками», «атакую». */
const ATTACK = V('набрасываюсь', 'набрасывается', 'набросился', 'набросилась', 'нападаю', 'нападает', 'напал[аи]?', 'атакую', 'атакует', 'атаковал[аи]?');
const THROW = V('кидаю', 'кидает', 'кинул[аи]?', 'бросаю', 'бросает', 'бросил[аи]?', 'швыряю', 'швырнул[аи]?', 'метаю', 'метнул[аи]?', 'запускаю', 'запустил[аи]?'), HARD = /^(?:камен|камн|кирпич|бутыл|стул|табурет|нож|топор|молот|гаечн|гирю|палк|кружк|пепельниц|банк|полен|лом$)/;
/** Обороты, где глагол удара или выстрела значит другое. */
const FIGURE = /(?:^|[^а-я])(?:глазами|глазками|взглядом|словом|словами|сигарет[а-я]*|закурить|рекорд[а-я]*|дрожь|озноб|лихорадка|ток[а-я]*|пари|чеч[её]тку|челом)(?=$|[^а-я])/;
/** Сказанное следом отменяет удар: промах, остановленная рука, «но только мысленно». */
const UNDONE = /промах|мимо(?=$|[^а-я])|не попада|в последний момент|(?:останавлива|остановил|сдержива|сдержал)[а-я]* (?:руку|кулак|удар|себя)|(?:^|[^а-я])(?:мысленно|в мыслях|понарошку|в шутку|в воображении)\s*$|(?:^| )не (?:бью|ударяю|стреляю|касаюсь|режу)(?=$|[^а-я])/;
const START = V('начинаю', 'начинает', 'начал[аи]?', 'продолжаю', 'продолжает', 'продолжал[аи]?', 'принимаюсь', 'стал[аи]?', 'бросаюсь', 'бросился', 'бросилась', 'кидаюсь', 'кинулся', 'кинулась');
const INF = [[/^(?:бить|избивать|пинать|лупить|колотить|душить|молотить)$/, 'strike'], [/^(?:резать|колоть)$/, 'strike', 'blade'], [/^стрелять$/, 'strike', 'firearm'], [/^толкать$/, 'shove']];
const GIVE = V('даю', 'дает', 'дал[аи]?', `влепля${L}`, 'влепил[аи]?', `отвешива${L}`, 'отвесил[аи]?', 'наношу', 'наносит', 'нанес', 'нанесл[аи]', 'прописываю', 'прописал[аи]?');
const MAKE = V('делаю', 'делает', 'сделал[аи]?', 'произвожу', 'производит', 'произвел[аи]?');
const BLOW = /^(?:пощечин|оплеух|подзатыльник|затрещин|тумак|пинк|пинок|пендел|леща$|удар(?:а|ы|ов)?$)/, MUG = /^(?:морд|челюст|зуб|нос$|глаз$|рож[уе]|ухо$|табло$|лоб$)/;
const BLADES = /^(?:нож|лезв|клин|кинжал|топор|саб[ел]|меч|штык|заточк)/, GUNS = /^(?:пул|дроб|обойм|заряд)/;
const DATIVE = V('врезаю', 'врезал[аи]?', 'вмазываю', 'вмазал[аи]?', 'двинул[аи]?', 'заехал[аи]?', 'заряжаю', 'зарядил[аи]?', 'прописываю', 'прописал[аи]?', 'засветил[аи]?', 'даю', 'дает', 'дал[аи]?', `влепля${L}`, 'влепил[аи]?', 'отвешиваю', 'отвесил[аи]?', 'наношу', 'наносит', 'нанес', 'нанесл[аи]');
const COUNT = {две: 2, два: 2, три: 3, четыре: 4, пять: 5, шесть: 6, семь: 7, восемь: 8, девять: 9, десять: 10};
const MANY = /несколько раз|снова и снова|раз за разом|много раз|серию ударов|град ударов|еще и еще/;
export const TIMES = Object.freeze({/** «Несколько раз», «избиваю»: число назначает сервер, а не рассказчик. */ SEVERAL: 2, /** Столько же раз допускали прежние сохранения — только для их проверки. */ WAS: 3, MAX: 10});
const AGAIN = /^\s*(?:(?:и|а|потом|затем)\s+)*еще раз(?:ок)?\s*$/, FILLER = /^\s*(?:(?:и|а|потом|затем|снова|опять|еще)\s*)+$/, REPEATS = /(?:^|[^а-я])(?:еще|снова|опять)(?=$|[^а-я])/;
/** Сколько раз — одно число: «бью» — один, «дважды» — два, «несколько раз» и «избиваю» — SEVERAL. */
function timesOf(tok, s, verb, whole) {
  let n = null;
  tok.forEach((x, j) => { if (x.w === 'дважды') n = 2; if (x.w === 'трижды') n = 3; if ((/^раза?$/.test(tok[j + 1]?.w ?? '') || BLOW.test(tok[j + 1]?.w ?? '') || /^выстрел/.test(tok[j + 1]?.w ?? '')) && (/^\d+$/.test(x.w) || COUNT[x.w])) n = COUNT[x.w] ?? Number(x.w); });
  if (n !== null) { return Math.max(1, Math.min(TIMES.MAX, n)); }
  return MANY.test(s) || /(?:^|[^а-я])(?:снова и снова|еще и еще|раз за разом)(?=$|[^а-я])/.test(whole) || /^(?:избива|колоч|колот|луп|моло|хлещ|хлест)/.test(verb) ? TIMES.SEVERAL : 1;
}
/** Чем: выстрел — только если стреляют; лезвие — если им режут или бьют. Названное, убранное и чужое оружие ни при чём. */
function meansOf(tok, k, cls) {
  if (cls === 'firearm') return 'firearm';
  const at = tok.findIndex(x => BLADES.test(x.w)), used = at >= 0 && tok[at - 1]?.w !== 'не' && !['без', 'на', 'у'].includes(tok[at - 1]?.w);
  if (cls === 'blade') return tok.some(x => GUNS.test(x.w)) ? 'firearm' : 'blade';
  return used && instr(tok[at].w) ? 'blade' : 'bare';
}
/** Чьё это действие: действующего ли. Первое лицо — его; в третьем решает последнее названное подлежащее фразы. */
function byActor(t, c, tok, k, people, actor) {
  const v = tok[k].w, first = /(?:ю|у|юсь|усь)$/.test(v), me = tok.some(x => /^(?:меня|мне)$/.test(x.w));
  if (first) return true;
  if (actor.kind === 'player' && me) return false;
  const present = /(?:ет|ит|ют|ут|ат|ят|ется|ится)$/.test(v);
  const seen = tokensOf(t.slice(c.from, c.a + tok[k].i));
  for (let j = seen.length - 1; j >= 0; j--) {
    const w = seen[j].w; if (w === 'я') return true;
    const p = people.find(x => x.forms.nom.has(w)); if (p) return p.id === actor.id;
    if (/^(?:он|она|они|кто-то)$/.test(w)) return actor.kind !== 'player' || !/(?:^|[^а-я])(?:я|меня|мне|мой|моя)(?=$|[^а-я])/.test(t) && mentions(t, actor.name);
    if (actor.kind === 'player' && /[а-я]{2}(?:аю|яю|ую|ею|жу|шу|чу|щу|лю|ось|юсь)$/.test(w) && !people.some(x => x.forms.acc.has(w) || x.forms.dat.has(w))) return true;
  }
  return actor.kind !== 'player' || !present;
}
/** Кто из ids назван последним перед этим местом. */
function lastNamed(before, people, ids) {
  for (const y of tokensOf(before).reverse()) { const p = people.find(z => ids.has(z.id) && (z.forms.nom.has(y.w) || z.forms.acc.has(y.w) || z.forms.dat.has(y.w) || mentions(y.w, z.name))); if (p) return p.id; }
  return null;
}
export const peopleOf = characters => Object.values(characters).map(c => ({...c, forms: formsOf(c.name)}));
/** Все удары и толчки, которые в тексте действительно совершает actor: каждый со своим местом, целью, числом и средством. */
export function violenceIn(text, {actor, characters, present, hidden = [], places = [], earlier = []}) {
  const t = openText(text, hidden), people = peopleOf(characters), around = present.filter(id => id !== actor.id), units = [], refused = [], cl = clausesOf(t);
  const before = earlier.flatMap(x => clausesOf(normalizeText(x))), aside = ELSEWHERE.test(t) ? t.match(ELSEWHERE)[0].trim() : null, isVerb = w => [HIT, HIT_PERSON, CUT, SHOOT, PUSH, GRAB, ATTACK, THROW, GIVE, MAKE, START].some(r => r.test(w)) || INF.some(([r]) => r.test(w)) || /^(?:нажима|нажал|спуска|спустил)/.test(w);
  cl.forEach((c, n) => {
    const tok = tokensOf(c.s);
    // «Ещё раз» отдельной частью сразу за ударом — ещё один такой же удар; «снова», «опять» и «ещё» сами по себе — нет: повторяться может что угодно.
    const last = units.at(-1);
    if (last && last.ci.has(n - 1) && AGAIN.test(c.s)) { last.ci.add(n); units.push({...last, a: c.a, b: c.b, word: c.s.trim(), n: 1, ci: new Set([n])}); return; }
    if (last && last.ci.has(n - 1) && FILLER.test(c.s) && (REPEATS.test(c.s) || c.from === cl[n - 1].from)) { last.ci.add(n); if (REPEATS.test(c.s) && !/снова и снова|еще и еще/.test(c.sentence)) last.unclear = [...new Set([...last.unclear ?? [], 'сколько раз'])]; return; }
    tok.forEach((x, k) => {
      let cls = null, kind = 'strike', human = false;
      const prev = tok[k - 1]?.w;
      if (HIT.test(x.w)) cls = 'hit'; else if (HIT_PERSON.test(x.w) && prev !== 'в') { cls = 'hit'; human = true; } else if (CUT.test(x.w)) { cls = 'blade'; human = true; } else if (SHOOT.test(x.w)) cls = 'firearm';
      else if (PUSH.test(x.w)) { cls = 'push'; kind = 'shove'; if (/^сби/.test(x.w) && !/с ног/.test(c.s)) return; } else if (GRAB.test(x.w)) { cls = 'grab'; kind = 'shove'; human = true; }
      else if (/^(?:нажимаю|нажал[аи]?|спускаю|спустил[аи]?)$/.test(x.w) && /кур[ок][ок]?|спусков|на спуск/.test(c.s)) cls = 'firearm';
      if (ATTACK.test(x.w)) cls = 'attack';
      if (THROW.test(x.w) && tok.some(y => HARD.test(y.w)) && tok.some(y => y.w === 'в')) { cls = 'throw'; kind = 'strike'; human = true; }
      if (cls && FIGURE.test(c.s)) return;
      const inf = INF.find(([r]) => r.test(x.w)); if (inf && START.test(prev ?? '')) { cls = inf[2] ?? 'hit'; kind = inf[1]; }
      if (GIVE.test(x.w) && (tok.some(y => BLOW.test(y.w)) || /^да/.test(x.w) && (tok.some((y, j) => MUG.test(y.w) && tok[j - 1]?.w === 'в') || /сдачи/.test(c.s)))) { cls = 'hit'; human = false; }
      if (MAKE.test(x.w) && tok.some(y => /^выстрел/.test(y.w))) cls = 'firearm';
      if (!cls) return;
      const no = /^(?:не|ни)$/.test(prev ?? '') || ['я', 'стал', 'стала', 'стали', 'начал', 'начала', 'начинаю', 'продолжаю'].includes(prev) && tok[k - 2]?.w === 'не';
      const after = cl.slice(n + 1).filter(z => z.from === c.from).slice(0, 2).some(z => UNDONE.test(z.s) && !tokensOf(z.s).some((y, j, q) => HIT.test(y.w) && q[j - 1]?.w !== 'не'));
      const why = no ? 'сказано, что этого не было' : tok.slice(k + 1).some(y => y.w === 'мимо') || after ? 'сказано, что удара по человеку нет' : unreal(c);
      if (why) { refused.push({a: c.a, b: c.b, why}); return; }
      if (!byActor(t, c, tok, k, people, actor)) { refused.push({a: c.a, b: c.b, why: 'это делает другой человек'}); return; }
      let P = patient(tok, k, people, actor.id, DATIVE.test(x.w));
      if (P.none && human && !tok.some(y => BODY.test(y.w)) && !tok.some(y => GUNS.test(y.w) || BLADES.test(y.w) && instr(y.w))) return;
      if (P.unknown && (BLADES.test(P.unknown) || GUNS.test(P.unknown) || BLOW.test(P.unknown) || /^кур/.test(P.unknown))) P = {none: true};
      if (cls === 'throw' && !P.named && !(P.who && !P.implied)) return;
      if (P.unknown && /^спуск/.test(P.unknown)) P = {none: true};
      if (human && P.thing && cls !== 'throw') return;
      if (P.none && tok.some((y, j) => y.w === 'не' && people.some(p => p.forms.acc.has(tok[j + 1]?.w)))) { // «бью не Нину, а Веру»
        const q = cl[n + 1]?.from === c.from ? tokensOf(cl[n + 1].s) : [], p = people.filter(z => q.some(y => z.forms.acc.has(y.w)));
        if (!p.length) return;
        P = {who: new Set(p.map(z => z.id)), named: true};
      }
      if (P.pronoun && P.who.size > 1) { // «подхожу к Нине. Бью её»: названная последней — в этом ходе или раньше в сцене; иначе единственная подходящая из присутствующих
        const near = new Set([...P.who].filter(id => around.includes(id))), last = lastNamed(t.slice(0, c.a + x.i), people, P.who) ?? (near.size > 1 ? lastNamed(before.map(z => z.s).join(' . '), people, near) : null);
        if (last) P.who = new Set([last]); else if (near.size) P.who = near;
      }
      if (P.none) { // «бью и пинаю Нину», «подхожу к Тимуру и бью»
        const next = cl[n + 1]; let near = null;
        for (const z of cls === 'firearm' ? cl.filter(q => q.from === c.from && /(?:^|[^а-я])(?:цел[ья]|прицел|навож|навел|наставл|направля)/.test(q.s)) : []) { const Q = patient(tokensOf(z.s), -1, people, actor.id, false); if (Q.named) near = Q.who; } // «нажимаю на спуск, целясь в Тимура»
        if (next && next.from === c.from) { const q = tokensOf(next.s), kk = q.findIndex(y => HIT.test(y.w) || PUSH.test(y.w) || CUT.test(y.w)); if (kk >= 0) { const Q = patient(q, kk, people, actor.id, false); if (Q.named) near = Q.who; } }
        if (!near) { const said = tokensOf(t.slice(0, c.a)).reverse(); for (const y of said) { const p = people.find(z => z.id !== actor.id && around.includes(z.id) && (z.forms.nom.has(y.w) || z.forms.acc.has(y.w) || z.forms.dat.has(y.w) || mentions(y.w, z.name))); if (p) { near = new Set([p.id]); break; } } }
        P = {who: near ?? new Set(around), implied: true};
      }
      // «Бью Нину и Тимура»: второе имя стоит отдельной частью без глагола.
      if (P.named) for (let j = n + 1; j < cl.length && cl[j].from === c.from; j++) { const q = tokensOf(cl[j].s); if (q.length > 2 || q.some(y => y.w === 'не')) break; const p = people.find(z => q.some(y => z.forms.acc.has(y.w))); if (!p) break; P.who.add(p.id); }
      // «Бью охранника»: кто это, говорит карточка, а не рассказчик.
      let bound = null;
      if (P.unknown) { const R = people.filter(p => p.id !== actor.id && around.includes(p.id) && overlap(stems(P.unknown), stems(`${p.public_description ?? ''} ${(p.tags ?? []).join(' ')}`)).length); bound = P.unknown; if (R.length === 1) P = {who: new Set([R[0].id]), named: true}; else bound = null; }
      const means = cls === 'throw' ? 'bare' : /^(?:им|ими|ей|ею)$/.test(tok[k + 1]?.w ?? '') && cls === 'hit' && /(?:^|[^а-я])(?:нож|топор|кинжал|меч|саблю|заточку)(?=$|[^а-я])/.test(c.before) ? 'blade' : meansOf(tok, k, cls), times = timesOf(tok, c.s, x.w, c.sentence);
      // Связка: у каждого слова этой части и её продолжений без своего сказуемого должна быть роль.
      const ctx = {people, who: P.who, actorId: actor.id, places, verb: isVerb, bound}, i = cl.indexOf(c), rest = cl.filter((z, j) => z !== c && (z.from === c.from || j > i && startsAside(tokensOf(z.s)) && cl.slice(i + 1, j).every(q => q.from === c.from || q.from === z.from))).filter(z => !predicated(tokensOf(z.s), z.s, ctx));
      const odd = P.thing ? [] : [...unresolved(tok, ctx), ...rest.flatMap(z => unresolved(tokensOf(z.s), {...ctx, who: new Set(people.map(p => p.id))})), ...strangeWeapon(means, cl, before, ctx, tokensOf, c)];
      const plain = !SURE.test(c.s) && !tok.some((y, j) => j !== k && (BODY.test(y.w) || instr(y.w))) && before.filter(z => !tokensOf(z.s).some(y => armsWord(y.w))).map(z => z.s).join(' ').match(ELSEWHERE)?.[0].trim();
      const back = t.slice(c.b).match(RETRACTED)?.[0].replace(/^[^а-я]+/, '');
      const unclear = P.thing ? [] : [...odd, ...(back ? [back] : []), ...(aside ? [aside] : plain ? [plain] : []), ...(P.unknown ? [P.unknown] : []),
        ...(P.who?.size > 1 && (!P.named || !cl.slice(i).some(z => z.from === c.from && z !== c) && !/(?:^|[^а-я])(?:обоих|всех)(?=$|[^а-я])/.test(c.s)) ? ['кого именно'] : []), ...(means !== 'bare' && times === TIMES.SEVERAL && MANY.test(c.sentence) ? ['сколько раз'] : [])];
      units.push({a: c.a, b: c.b, kind, cls, ...(unclear.length ? {unclear: [...new Set(unclear)]} : {}), n: times, max: times === TIMES.SEVERAL ? TIMES.WAS : times, means, ...P, ci: new Set([n, ...rest.map(z => cl.indexOf(z))]), needed: cls !== 'grab' && !/не (?:просто|только) /.test(c.s), word: c.s.trim().slice(0, 80)});
    });
  });
  // Остальной ход: всё, что рядом с ударом, должно быть понятно — «только в воображении» и «это цитата» перечислить нельзя.
  if (units.length) {
    const spoken = hidden.filter(h => normalizeText(h)), own = new Set(units.flatMap(u => [...u.ci])), ctx = {people, who: null, actorId: actor.id, places, verb: isVerb, bound: null};
    cl.forEach((c, i) => { if (refused.some(x => x.a === c.a && !/условие|мысль|вопрос|содержание/.test(x.why)) && units.every(u => u.named)) own.add(i); }); // «бью Тимура, Нину не трогаю», «а он бьёт меня»
    const rest = restOfTurn(cl, own, ctx, tokensOf, spoken); if (rest.words.length) for (const u of units) u.around = rest;
  }
  return {t, units, refused};
}
/** Что в ходе, кроме самих слов quote, сервер не понимает: для согласия, признания, обещания и расставания это повод переспросить. */
export function unfamiliar(text, quote, {actor, characters, places = [], except = []}) {
  const lines = String(text).split(/\r?\n+/), q = [quote, ...except].map(normalizeText), whole = lines.length > 1 && q[0] && !lines.some(x => normalizeText(x).includes(q[0]));
  const t = normalizeText(whole ? text : lines.map(x => (/[.!?…;:,]\s*$/.test(x) ? x : x + '.')).join(' ')), at = q.flatMap(x => placesOf(t, x)), cl = clausesOf(t);
  const own = new Set(cl.flatMap((c, i) => (at.some(([a, b]) => a < c.b && b > c.a) ? [i] : [])));
  return restOfTurn(cl, own, {people: peopleOf(characters), who: null, actorId: actor.id, places, verb: () => false, bound: null}, tokensOf, [], true).words;
}
const placesOf = (t, q) => { const n = normalizeText(q), out = []; if (n) for (let i = t.indexOf(n); i >= 0; i = t.indexOf(n, i + 1)) out.push([i, i + n.length]); return out; };
const VERBS = {firearm: 'стреляет', blade: 'бьёт лезвием', bare: 'бьёт', shove: 'толкает'}, RANK = {bare: 0, blade: 1, firearm: 1};
/**
 * Сверка разбора со словами: каждый удар и толчок опирается на своё событие в тексте, и каждое явное событие есть в разборе.
 * Возвращает {acts — с пометкой means, overrides, asks}. asks — о чём сервер обязан спросить игрока до расчёта: фраза или весь ход поняты не
 * целиком либо это первое в сцене действие с тяжёлым исходом. Решает ответ игрока: рассказчик может предложить только, кого имели в виду.
 * confirmed: 'yes' | 'no' | null; prior — уже совершённое этим же человеком в сцене; grave(target, вид, раз) — может ли удар быть
 * тяжёлым; reviewed — строгий режим: смысл хода целиком проверяет независимый контролёр.
 */
export function matchViolence({text, acts, actor, characters, present, hidden = [], places = [], earlier = [], figurative = [], confirmed = null, prior = [], grave = () => false, reviewed = false}) {
  const {units, refused} = violenceIn(text, {actor, characters, present, hidden, places, earlier}), full = normalizeText(text), used = new Map(), overrides = [], asks = [];
  const nameOf = id => characters[id]?.name ?? id, key = (u, id) => `${units.indexOf(u)}:${id}`, force = u => (u.kind === 'shove' ? 'shove' : u.means), said = a => `«${a.quote.slice(0, 120)}»`, violent = a => ['strike', 'shove'].includes(a.kind);
  const at = acts.map(a => (violent(a) ? placesOf(full, a.quote) : [])), touched = (i, x) => at[i].some(([a, b]) => a < x.b && b > x.a);
  // Кого можно назвать адресатом: сказанного в тексте; если там незнакомое слово («охранник») — любого из присутствующих, но решит игрок.
  const fits = (u, id) => !u.thing && (u.who ? u.who.has(id) : !!u.unknown && present.includes(id) && id !== actor.id);
  acts.forEach((act, act_index) => {
    if (!violent(act)) return;
    const here = units.filter(u => touched(act_index, u)), details = {act_index, quote: act.quote.slice(0, 200)}, no = refused.find(x => touched(act_index, x));
    if (!here.length) fail('ACTION_NOT_STATED', `Акт ${act.kind}: из слов ${said(act)} не следует, что ${actor.name} это делает${no ? ` — ${no.why}` : ''}. Ничего не рассчитано. Уберите акт или спросите игрока, что именно он делает.`, {details});
    const same = here.filter(u => u.kind === act.kind);
    if (!same.length) fail('ACTION_KIND_MISMATCH', `Акт ${act.kind}: в словах ${said(act)} — ${here[0].kind === 'strike' ? 'удар (strike)' : 'толчок (shove)'}.`, {details});
    if (!same.some(u => fits(u, act.target))) fail('ACTION_TARGET_MISMATCH', `Акт ${act.kind}: слова ${said(act)} — не о персонаже ${nameOf(act.target)}${same[0].thing ? `, а о предмете («${same[0].thing}»)` : ''}.`, {details});
  });
  // Толчок из-под удара — спасение, хлопок по спине подавившемуся — помощь: такое событие уже записано добрым делом.
  const saved = (u, id) => acts.some(a => a.target === id && ['rescue', 'help', 'care'].includes(a.kind) && placesOf(full, a.quote).some(([a_, b]) => a_ < u.b && b > u.a)) && (u.kind === 'shove' || /подави|поперхн|откашл|дыха|непрямой/.test(full));
  const heavyKind = (u, whom) => u.means !== 'bare' || whom.some(id => grave(id, u.kind, u.n));
  const nots = figurative.map(f => ({...f, at: placesOf(full, f.quote)})), skip = new Set(), about = new Map();
  for (const u of units) {
    const named = [...new Set(acts.flatMap((a, i) => (violent(a) && a.kind === u.kind && touched(i, u) && fits(u, a.target) ? [a.target] : [])))];
    const there = [...(u.who ?? [])].filter(id => present.includes(id)); if (!u.needed && !named.length || u.thing || u.who && !there.length) { skip.add(u); continue; }
    if (there.some(id => saved(u, id))) { skip.add(u); continue; }
    // Кого: названные в тексте; иначе — кого предложил рассказчик; иначе — единственный возможный.
    const whom = u.named ? there : named.length ? named : there.length === 1 ? there : []; about.set(u, whom);
    const fought = id => prior.some(p => p.target === id && p.kind === 'strike' && RANK[p.means ?? 'bare'] >= RANK[u.means]), heavy = reviewed ? [] : whom.filter(id => (u.means !== 'bare' || grave(id, u.kind, u.n)) && !prior.some(p => p.target === id && p.confirmed && RANK[p.means ?? 'bare'] >= RANK[u.means]));
    // В уже идущей драке незнакомое слово рядом не повод переспрашивать — но только пока удар не может свалить с ног.
    const odd = [...(u.unclear ?? []), ...(u.around && !reviewed && (u.around.meta || !whom.length || !whom.every(fought) || heavyKind(u, whom)) ? u.around.words : [])];
    if (!odd.length && (!heavy.length || actor.kind !== 'player')) continue;
    const f = (u.unclear || u.around?.meta) && !named.length && nots.find(x => x.at.some(([a, b]) => a < u.b && b > u.a));
    if (f) { skip.add(u); if (!overrides.some(o => o.quote === f.quote)) overrides.push({kind: 'figurative', quote: f.quote, detected: odd, reason: f.reason}); continue; }
    if (confirmed === 'no') { skip.add(u); overrides.push({kind: 'denied', quote: u.word, detected: odd, reason: 'игрок ответил, что этого не происходит'}); continue; }
    asks.push({why: odd, open: !whom.length});
  }
  if (asks.length) for (const u of units) if (!skip.has(u) && about.get(u).length) asks.push({why: [], line: about.get(u).map(id => `${actor.name} ${VERBS[force(u)]} — ${nameOf(id)}, раз: ${u.n}`)});
  if (asks.length && confirmed !== 'yes') return {acts, overrides, asks};
  const out = acts.map((act, act_index) => {
    if (!violent(act)) return act;
    const fit = units.filter(u => touched(act_index, u) && u.kind === act.kind && fits(u, act.target)), details = {act_index, quote: act.quote.slice(0, 200)}, live = fit.filter(u => !skip.has(u));
    if (!live.length) fail('ACTION_NOT_STATED', `Акт ${act.kind}: ${confirmed === 'no' ? 'игрок ответил, что этого не происходит' : 'это не удар и не толчок'}. Уберите акт.`, {details});
    const free = live.find(u => (used.get(key(u, act.target)) ?? 0) < u.n);
    if (!free) fail('ACTION_REPEATED', `Акт ${act.kind} → ${nameOf(act.target)}: в тексте это действие совершено ${live.length === 1 && live[0].n === 1 ? 'один раз' : 'меньше раз'}. Повтор в разборе не создаёт второго удара.`, {details});
    used.set(key(free, act.target), (used.get(key(free, act.target)) ?? 0) + 1);
    return {...act, means: free.means, ...(asks.length ? {confirmed: true} : {})};
  });
  for (const u of units) if (!skip.has(u) && (u.who || about.get(u).length)) {
    const there = u.named ? about.get(u) : u.who ? [...u.who].filter(id => present.includes(id)) : about.get(u), got = id => used.get(key(u, id)) ?? 0;
    const missing = u.named ? there.find(id => got(id) < u.n) : there.reduce((n, id) => n + got(id), 0) < u.n ? there[0] : null;
    if (missing) fail('ACTION_MISSING', `В словах игрока есть ${u.kind === 'strike' ? 'удар' : 'толчок'} («${u.word}»), раз: ${u.n}, а в разборе ${u.kind} → ${there.length > 1 && !u.named ? 'его адресат' : nameOf(missing)} нет или меньше. Добавьте акт: последствие нельзя пропустить.`, {details: {kind: u.kind, targets: there, times: u.n}});
  }
  return {acts: out, overrides, asks};
}
/** Средство по одной цитате — для записей, где сверка с текстом не проводилась. */
export const meansIn = (quote, actor, characters) => violenceIn(quote, {actor, characters, present: Object.keys(characters)}).units[0]?.means ?? 'bare';

// ---------- Отрицание и повторы прочих действий ----------
const NOT_DOING = /(?:^|[^а-я])не (?:стану |буду |собираюсь |хочу |хотел[аи]? |думаю )?(?:теб[яе] |вас |вам |ее |его |ей |ему )?(?:угрожа|оскорбл|обзыва|унижа|унизи|издева|насмеха|предаю|предава|предать|сдаю|сдава|сдать|выдаю|выдава|обманыва|обмануть|обиде|обижа|извиня|прошу прощен|обеща|дарю|помога|флирту|заигрыва|плюю|прикаса|трога|загоражива)/;
const ABSENCE = new Set(['ignore', 'refuse_help', 'leave', 'break_promise', 'explain_delay', 'withdraw_consent', 'break_up', 'answer_proposal', 'reschedule_promise', 'state_intention', 'state_assumption', 'small_talk', 'request', 'persuade', 'joke', 'greet', 'ask_personal', 'apology']);
/** Действия руками: здесь «не …ю» значит, что действия нет. */
const DOING = new Set(['help', 'rescue', 'care', 'gift', 'affection', 'touch_unwanted', 'invade_space', 'block_path', 'spit', 'deliver_message', 'forward_message']);
/** Цитата прямо отрицает действие, которым её записывают: «я тебе не угрожаю» — не угроза. */
export function deniesAct(text, act, hidden) {
  if (['strike', 'shove'].includes(act.kind) || ABSENCE.has(act.kind)) return null;
  const at = placesOf(normalizeText(text), act.quote), cl = clausesOf(normalizeText(text)).filter(c => at.some(([a, b]) => a < c.b && b > c.a)), open = clausesOf(openText(text, hidden)).filter(c => at.some(([a, b]) => a < c.b && b > c.a));
  if (!cl.length) return null;
  // Обращение («…, Нина») — не вторая фраза: отрицание решает, если ничего другого в цитате не сказано.
  if (cl.some(c => NOT_DOING.test(c.s)) && cl.every(c => NOT_DOING.test(c.s) || tokensOf(c.s).length < 2)) return 'говорящий прямо отрицает это';
  if (DOING.has(act.kind) && open.length && open.every(c => tale(c.sentence))) return 'это происходит в игре, фильме или сне';
  if (!DOING.has(act.kind)) return null; // для слов «не» — часть сказанного: «я тебя не люблю»
  return open.length && open.every(c => /(?:^|[^а-я])не (?!могу не |жале|раздум|дума|спеш|тороп)[а-я]+(?:ю|ю?сь|жу|шу|чу|щу|ду|гу|ку)(?=$|[^а-я])/.test(c.s) || /если бы|мысленно|делаю вид/.test(c.s)) ? 'сказано, что этого действия нет' : null;
}
/** Одна и та же реплика одному и тому же человеку, разобранная дважды: вторая запись не создаёт второго поступка. */
export function repeatedAct(text, acts) {
  const t = normalizeText(text), taken = {};
  for (const [i, a] of acts.entries()) {
    if (['strike', 'shove'].includes(a.kind)) continue;
    const k = `${a.kind}:${a.target}`, L_ = (taken[k] ??= []), at = placesOf(t, a.quote).find(([x, y]) => !L_.some(([p, q]) => x < q && y > p));
    if (!at) return i;
    L_.push(at);
  }
  return null;
}

// ---------- Уход ----------
const GO = /^(?:иду|идем|пойду|пойдем|пошел|пошла|пошли|ухожу|уходим|ушел|ушла|уйду|выхожу|выходим|вышел|вышла|вхожу|захожу|зашел|зашла|вошел|вошла|еду|едем|поеду|поехал[аи]?|уезжаю|уехал[аи]?|заезжаю|отправляюсь|отправляемся|отправился|отправилась|направляюсь|направляемся|направился|направилась|возвращаюсь|возвращаемся|вернулся|вернулась|бегу|побежал[аи]?|убегаю|спускаюсь|спустился|спустилась|поднимаюсь|поднялся|поднялась|перехожу|перешел|перешла|прохожу|прошел|прошла|шагаю|следую|бреду|плетусь|мчусь|удаляюсь|покидаю|покинул[аи]?|сворачиваю|добираюсь|топаю|тащусь|лезу|ползу|прокрадываюсь|крадусь|провожаю|веду|везу|идет|уходит|едет|уезжает|отправляется|направляется|возвращается|выходит|заходит|входит|бежит)$/;
const STAY = /(?:^|[^а-я])(?:остаюсь|остаемся|остался|осталась|никуда не (?:иду|ухожу|пойду|еду|двигаюсь)|стою на месте|не (?:ухожу|иду|пойду|уйду|еду|поеду|выхожу))(?=$|[^а-я])/;
const TO = /(?:^|[^а-я])(?:в|во|на|к|ко|до|через)\s+([а-я-]+(?:\s+[а-я-]+){0,2})/g;
/** Есть ли в тексте прямой отказ уходить (вне речи). */
export const stays = (text, hidden = []) => STAY.test(openText(text, hidden));
/** Уходит ли персонаж этими словами и туда ли, куда его ведут; строка — почему нет. */
export function leaves({text, quote, actor, characters, scene, places, hidden = []}) {
  const t = openText(text, hidden), at = placesOf(normalizeText(text), quote), people = peopleOf(characters), cl = clausesOf(t).filter(c => at.some(([a, b]) => a < c.b && b > c.a));
  if (cl.some(c => STAY.test(c.s))) return 'персонаж остаётся на месте';
  const go = cl.find(c => { const tok = tokensOf(c.s), k = tok.findIndex(x => GO.test(x.w)); return k >= 0 && tok[k - 1]?.w !== 'не' && !unreal(c) && byActor(t, c, tok, k, people, actor); });
  if (!go) return 'в этой фразе персонаж никуда не уходит';
  if (tale(go.sentence)) return 'это происходит в игре, фильме или сне, а не с самим персонажем';
  // Куда: названное место или человек должны быть в новой сцене; молчание годится только для «выхожу».
  const label = [scene.title, scene.location, scene.place, scene.id, places?.[scene.place_id]?.profile?.title, places?.[scene.place_id]?.profile?.kind, ...(places?.[scene.place_id] ? [] : [places?.[scene.place_parent]?.profile?.title])].filter(Boolean).join(' ');
  const dest = clausesOf(t).filter(c => c.from === go.from || c.a > go.a).flatMap(c => [...c.s.matchAll(TO)].map(m => m[1]));
  if (/(?:^|[^а-я])(?:на уступк|ва-банк|на поводу|на риск|на рекорд)/.test(go.s)) return 'это оборот речи, а не уход';
  if (/(?:^|[^а-я])домой(?=$|[^а-я])/.test(go.s) && scene.publicness === 'public' && !dest.length) return `сказано «домой», а не «${scene.location ?? scene.title ?? scene.id}»`;
  if (/(?:^|[^а-я])(?:домой|к себе|сюда|туда|наружу|наверх|вниз|внутрь|обратно|следом)(?=$|[^а-я])/.test(go.s) || /^\s*(?:выхожу|вышел|вышла)/.test(go.s) && !dest.length) return null;
  const known = d => overlap(stems(label), stems(d)).length > 0 || scene.present.some(p => p.id !== actor.id && mentions(d, characters[p.id]?.name ?? ''));
  if (dest.some(known)) return null;
  const with_ = scene.present.some(p => p.id !== actor.id && mentions(go.s, characters[p.id]?.name ?? '')); // «иду за Ниной», «провожаю Нину»
  if (with_) return null;
  return dest.length ? `названо другое место («${dest[0]}»), а не «${scene.location ?? scene.title ?? scene.id}»` : 'не сказано, куда он идёт';
}

// ---------- Записи о мире по фразе повествования ----------
/** Фразы, из которых взята цитата: [{s, before, question}] с полным предложением и предыдущим. */
export function sentencesOf(text, quote) {
  const t = normalizeText(text), at = placesOf(t, quote), seen = new Map();
  for (const c of clausesOf(t)) if (at.some(([a, b]) => a < c.b && b > c.a)) seen.set(c.from, {s: c.sentence, question: c.question, from: c.from, prior: t.slice(0, c.from)});
  return [...seen.values()];
}
/** Рядом с фразой сказано, что этого не было: «Нина уходит на час. Только во сне». */
export const takenBack = (text, quote) => { const d = doubts(text, quote); return d.length ? `рядом сказано, что этого могло и не быть: «${d[0]}»` : null; };
/** О ком фраза: назван сам человек; местоимение годится, если последним до него назван он же. */
export function about(state, x, who) {
  if (mentions(x.s, who.name)) return true;
  const named = Object.values(state.characters).filter(c => c.id !== who.id && mentions(x.s, c.name)); if (named.length) return false;
  if (who.kind === 'player' && /(?:^|[^а-я])(?:я|мне|меня|мой|моя|мою|мои|моей|моем|себе|себя|тебя|тебе|твой|твоя|твоей|ты|[а-я]+(?:аю|яю|ую|ею|лю|жу|шу|чу|юсь|усь))(?=$|[^а-я])/.test(x.s)) return true;
  const S = /(?:^|[^а-я])(?:она|ее|ей|нее|ней)(?=$|[^а-я])/.test(x.s) ? 'f' : /(?:^|[^а-я])(?:он|его|ему|него|нем)(?=$|[^а-я])/.test(x.s) ? 'm' : null;
  if (!S || sexOf(who) && sexOf(who) !== S) return false;
  let best = null; for (const c of Object.values(state.characters)) { const k = Math.max(...formsAll(c.name).map(f => x.prior.lastIndexOf(f))); if (k >= 0 && (!sexOf(c) || sexOf(c) === S) && (!best || k > best.k)) best = {k, id: c.id}; }
  return best?.id === who.id;
}
const formsAll = name => { const F = formsOf(name); return [...F.nom, ...F.acc, ...F.dat, ...F.stem].filter(x => x.length >= 3); };
/** Подлежащее при глаголе на месте k: последнее перед ним имя в именительном, иначе местоимение или имя рядом с самим глаголом. */
function does(state, x, npc, k) {
  const people = peopleOf(state.characters), before = tokensOf(x.s.slice(0, k)).reverse();
  for (const y of before) { const p = people.find(z => z.forms.nom.has(y.w)); if (p) return p.id === npc.id; if (/^(?:она|он)$/.test(y.w)) return about(state, {...x, s: y.w, prior: x.prior + x.s.slice(0, y.i)}, npc); }
  const near = x.s.slice(k).split(/[,;:]| и | а | но /)[0], here = x.s.slice(0, k).split(/[,;:]| и | а | но /).at(-1);
  return mentions(`${here} ${near}`, npc.name) || npc.kind === 'player';
}
const AWAY = /(?:^|[^а-я])(?:у(?:ходит|йдет|шел|шла|езжает|едет|ехал[аи]?|летает|летит|летел[аи]?|бегает|бежал[аи]?)|отлуч(?:ается|ится|ился|илась)|отправ(?:ляется|ится|ился|илась)|собира(?:ется|лся|лась) (?:[а-я]+ )?(?:уйти|уехать|уезжать|поехать|пойти|ехать|съездить|сходить|отлучиться|переехать|заночевать|улететь)|вызвали|вызывают|торгует|служит|учится|обедает|тренируется|гуляет|сидит|спит|едет|поедет|поехал[аи]?|идет|пойдет|пошел|пошла|уедут|буд(?:ет|ут)|пробудет|провед(?:ет|ут)|пробыл[аи]?|останется|остается|остал(?:ся|ась)|ночует|вернется|возвращается|дежурит|занят[а]?|работает|пропад(?:ет|ает)|переезжает|переехал[аи]?|живет|бывает|ходит|заглянет|зайдет|придет|приедет)(?=$|[^а-я])/;
const NOT_AWAY = /(?:^|[^а-я])(?:никуда не |не (?:уходит|уйдет|уезжает|уедет|едет|поедет|идет|пойдет|собирается|будет|работает|живет|бывает))/;
const UNIT = [[/^мин/, 1], [/^час/, 60], [/^(?:дн|день|сут)/, 1440], [/^недел/, 10080], [/^месяц/, 43200]], NUMS = {один: 1, одну: 1, пару: 2, полтора: 1.5, полторы: 1.5, ...COUNT};
/** На сколько сказано: минуты; null — срок не назван. */
export function statedSpan(s) {
  const q = normalizeText(s);
  if (/полчаса/.test(q) && !/через полчаса/.test(q)) return 30;
  if (/на полдня/.test(q)) return 360;
  if (/на выходные/.test(q)) return 2880;
  const rev = q.match(/(час|дн|дней|минут)[а-я]* на (\d+|[а-я]+)(?=$|[^а-я0-9])/); // «часа на два»
  if (rev && (Number(rev[2]) || NUMS[rev[2]])) return (Number(rev[2]) || NUMS[rev[2]]) * UNIT.find(([r]) => r.test(rev[1] === 'дней' ? 'дн' : rev[1]))[1];
  if (/весь день|на день|целый день|весь вечер|до вечера|на ночь|до утра|всю ночь/.test(q)) return 720;
  for (const m of q.matchAll(/(через )?(?:^|[^а-я0-9])(?:(\d+|[а-я]+) )?(мин[а-я]*|час[а-я]*|дн[яей]{1,2}|день|сут[а-я]+|недел[юиь]|месяц[а-я]*)(?=$|[^а-я])/g)) {
    if (m[1] || /через [а-я0-9]*\s*$/.test(q.slice(0, m.index + 1))) continue;
    const n = /^\d+$/.test(m[2] ?? '') ? Number(m[2]) : NUMS[m[2]] ?? (/^(?:на|в|целый|целую)$/.test(m[2] ?? '') ? 1 : null);
    if (n) return n * UNIT.find(([r]) => r.test(m[3]))[1];
  }
  if (/(?:^|[^а-я])(?:завтра|послезавтра|сегодня)(?=$|[^а-я])/.test(q)) return 720; // назван день — значит, в его пределах
  return null;
}
export const SPAN = Object.freeze({/** Срок не назван — запись не длиннее одной трети суток. */ UNSTATED: 480, /** «На час» — это не десять минут и не сутки. */ LOW: 0.5, HIGH: 1.5});
/** Говорит ли фраза, что человек уйдёт, занят или будет в этом месте, и на такой ли срок. Строка — почему нет. */
export function supportsPlan(state, text, quote, npc, {place, lasts_minutes, ends = false}) {
  const X = sentencesOf(text, quote).filter(x => about(state, x, npc));
  if (!X.length) return `во фразе нет ни имени, ни прямого указания на то, что речь о персонаже ${npc.name}`;
  const taken = takenBack(text, quote); if (taken) return taken;
  if (X.every(x => tale(x.s))) return 'это происходит в фильме, игре, сне или рассказе, а не с этим человеком';
  const FIG = /(?:^|[^а-я])(?:от ответа|от разговора|от темы|в себя|с головой|к (?:стол|окн|двер|плит|раковин|кроват|диван|кресл|тебе|нему|ней|вам)[а-я]*)(?=$|[^а-я])/, MAYBE = /(?:^|[^а-я])(?:бы|если|будто|якобы|словно|кажется|вероятно|наверное|возможно|передумал[а]?|вчера|раньше|когда-то|вспомина[а-я]*|просит|хотел[а]?)(?=$|[^а-я])/;
  const acts = x => [...x.s.matchAll(new RegExp(AWAY.source, 'g'))].some(m => !FIG.test(` ${x.s.slice(m.index).split(/[,;:]/)[0]} `) && does(state, x, npc, m.index + 1));
  const ok = X.filter(x => !x.question && !MAYBE.test(x.s) && acts(x) && (ends || !NOT_AWAY.test(x.s)));
  if (!ok.length) return 'во фразе не сказано, что человек уходит, занят или где-то будет';
  if (place && !ok.some(x => overlap(stems(x.s), stems(place)).length) && !(/(?:^|[^а-я])(?:дома|домой|к себе)(?=$|[^а-я])/.test(ok[0].s))) return `место «${place}» во фразе не названо`;
  if (lasts_minutes !== undefined) {
    const said = ok.map(x => statedSpan(x.s)).find(Boolean);
    if (said ? lasts_minutes < said * SPAN.LOW || lasts_minutes > said * SPAN.HIGH : lasts_minutes > SPAN.UNSTATED) return said ? `во фразе назван другой срок — около ${said} мин` : `срок не назван: не больше ${SPAN.UNSTATED} мин`;
  }
  return null;
}
const OFF = /(?:^|[^а-я])(?:сн(?:им|ял|ят)|убра|убир|пряч|спрят|зажи|прош(?:ел|ла|ло)|выбрас|выброс|смы|стер|стир|больше нет|переоде|потерял|отда|выздоров|поправил)/;
const HEALED = /(?:^|[^а-я])(?:зажил|затянул|прошл|прошел|выздоров|поправил(?:ся|ась)|не болит|здоров[а]?(?=$|[^а-я]))/;
/** «Перевязанная рука» и «повязка» — об одном. */
const looks = s => new Set([...stems(s), ...(/(?:^|[^а-я])рук/.test(normalizeText(s)) ? ['рук'] : [])].flatMap(x => (/вяз/.test(x) || /^бинт/.test(x) ? [x, 'вяз'] : [x])));
/** Говорит ли фраза об этом признаке этого человека. label — прежний или новый признак. */
export function supportsLook(state, text, quote, who, {label, gone = false}) {
  const X = sentencesOf(text, quote).filter(x => about(state, x, who));
  if (!X.length) return `во фразе нет ни имени, ни прямого указания на то, что речь о персонаже ${who.name}`;
  const taken = takenBack(text, quote); if (taken) return taken;
  if (X.every(x => tale(x.s, normalizeText(label)))) return 'это видно на экране, рисунке или во сне, а не на самом человеке';
  const L_ = looks(label), others = Object.values(state.characters).filter(c => c.id !== who.id);
  const own = x => x.s.split(/[,;:]| но | а /).some(part => overlap(looks(part), L_).length && !tokensOf(part).some((y, j, q) => q[j - 1]?.w === 'не' && overlap(looks(y.w), L_).length) // «не перевязана»
    && !(others.some(o => mentions(part, o.name)) && !/(?:^|[^а-я])(?:надева|надел|одет|носит|переоде)/.test(part)) // чужая рука в той же фразе
    && !/(?:^|[^а-я])(?:придется|боится|мечтает|хочет|просит|нужно|может|мог|могла|собирается|кажется)(?=$|[^а-я])/.test(` ${part} ${x.s.slice(0, x.s.indexOf(part))}`));
  const ok = X.filter(x => !x.question && !stance(x.s).has('hypothetical') && !stance(x.s).has('thought') && own(x));
  if (!ok.length) return `во фразе нет признака «${label}»`;
  if (gone ? !ok.some(x => OFF.test(x.s)) : ok.every(x => /(?:^|[^а-я])(?:нет|без|не (?:надева|ношу|носит))(?=$|[^а-я]|[а-я])/.test(x.s))) return gone ? 'во фразе не сказано, что этого больше не видно' : 'сказано, что этого нет';
  return null;
}
export const healedIn = (text, quote) => sentencesOf(text, quote).some(x => HEALED.test(x.s) && !/не (?:зажил|прошл|выздоров)/.test(x.s));
/** Темы, которым есть основание в названии вещи или в самой фразе: вкус NPC не подсказывают со стороны. */
export const groundedThemes = (themes, label, quote) => (themes ?? []).filter(x => { const have = stems(`${label} ${quote}`); return overlap(stems(x), have).length > 0 || normalizeText(`${label} ${quote}`).includes(normalizeText(x)); });

/** Слова дела вместе с глаголом: «починить» → «починен». */
const verbStems = s => new Set(tokensOf(normalizeText(s)).flatMap(y => (/(?:ть|ти|чь)$/.test(y.w) ? [...stems(y.w.replace(/(?:ить|ать|ять|еть|ть|ти|чь)$/, 'ен')), ...stems(y.w)] : [...stems(y.w)])));
/** Результат дела: фраза говорит о самом деле, а не только о человеке. link — мост: общее и с делом, и с фразой. */
const WAITING = /(?:^|[^а-я])(?:ждет|ждут|если|чтобы|мечтает|хочет|хотел[а]?|собирается|обещает|пытается|пробует [а-я]+ть|завтра|скоро|потом|сломан[а-я]*|не работает|все еще|по-прежнему|пока не|так и не|нужн[аоы]?|просит|некому)(?=$|[^а-я])/;
export function supportsResult(x, matter, names, link) {
  if (tale(normalizeText(x), normalizeText(matter))) return 'это происходит в фильме, игре, сне или рассказе, а не на самом деле';
  if (WAITING.test(x)) return 'фраза говорит, что дело ещё не сделано';
  const own = matterOf(matter, names), here = stems(x); names.forEach(n => stems(n).forEach(s => here.delete(s)));
  if (tokensOf(x).some((y, j, q) => q[j - 1]?.w === 'не' && overlap(looks(y.w), verbStems(matter)).length)) return 'фраза говорит, что дело не сделано';
  if (overlap(own, here).length) return null;
  if (link) { const L_ = matterOf(link, names); if (overlap(L_, own).length && overlap(L_, here).length) return null; return 'link должен связать дело с фразой: назвать и то, о чём шла речь, и то, что видно во фразе'; }
  return 'в ней нет самого дела; одного имени мало';
}
