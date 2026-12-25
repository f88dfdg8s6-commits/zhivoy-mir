// v3.6: кто совершил действие и кому. Рассказчик называет исполнителя и адресата в разборе; сервер находит их в самой фразе.
//
//   исполнитель — подлежащее при сказуемом: «я», форма первого лица, имя; опущенное берётся из предыдущей части («Коля пришёл и подарил»);
//   адресат — имя, местоимение или название человека в падеже этого действия; «не Вере, а Нине» — Нина; не названный берётся из
//   ближайших слов хода и прежнего разговора в этой сцене.
//
// Имя, которого нет в мире («Коля»), узнаётся по заглавной букве и короткому списку имён. Не установлено — вопрос игроку.
import {normalizeText} from '../util.js';
import {overlap, stems} from './meaning.js';

const W = body => new RegExp(`^(?:${body})$`), tokens = s => s.match(/[а-яa-z0-9-]+/g) ?? [];
const PREP = W('в|во|на|по|под|к|ко|от|ото|до|из|изо|о|об|обо|с|со|через|за|у|возле|около|рядом|напротив|перед|передо|позади|сзади|сбоку|при|из-за|из-под|вместо|ради|назло|без|среди|про|для|над|между|мимо|против|кроме|насчет');
/** При них человек — не адресат: место, повод, источник, предмет разговора. */
const BESIDE = W('у|от|возле|около|рядом|напротив|позади|при|из-за|ради|назло|без|о|об|обо|про|насчет|кроме|мимо|среди|между|над|против|через|за|из|до'), INSTEAD = W('вместо|кроме');
const KIN = /^(?:участков|полицейск|дежурн|встречн|прохож(?!у)|брат|сестр|мам[аеуы]|мать$|матер|от(?:ец|ц)|пап[аеуы]|сын|доч(?:ь|ер|к)|друг(?!о)|друз|подру|сосед|начальни|директор|охранни|врач|медсестр|дети$|детям|детей|ребен|ребят|мальчи|девоч|бабуш|дед$|дед[ауе]?$|дедуш|муж$|муж[ауе]$|мужчин|жен[аеуы]$|женщин|коллег|прохож|жених|невест|рыба(?:к|чк)|гост(?:ь|я|и|ю)$|курьер|почтальон|пожарн|спасател|водител|таксист|солдат|офицер|хозя(?:ин|йк)|клиент|покупател|пациент|студент|ученик|ученица|дочк|внук|внучк|племян|однокласс|напарн|сотрудн|рабоч(?:ий|ие)$|дворник|сторож|повар|актер|актрис|певец|певиц|поклонник|муж(?:а|у|ем)?$|бывш(?:ий|ая)$|толпа$|незнаком|кассир|официант|продавц|продавец|полицейск|девушк|парень|парн[юя]|старик|старуш|тет[яеюи]$|дяд[яеюи]$|шеф|босс|учител|водител|курьер|кто-то|кому-то|кого-то|никто$|другой$|другая$|другому$|другую$|хозя|дворник|гост[ьюя]|собак|кошк|коту?$|щенк|товарищ|тренер|почтальон|механик|слесар|сантехник|электрик|повар|адвокат|ведущ|геро[йяю]|героин|персонаж)/;
const NAMES = 'коля петя вася саша маша оля ваня миша гриша паша женя таня катя даша наташа лена света юля аня ира люда галя валя соня настя ксюша алина марина олег игорь иван петр павел сергей андрей алексей дмитрий дима антон артем максим денис виктор юрий николай михаил роман егор илья никита кирилл федор степан ольга елена анна мария ирина татьяна светлана екатерина дарья юлия полина кристина зоя раиса лариса лев глеб борис константин костя толя боря слава витя сережа алеша леша рома юра вова володя владимир';
const nameForms = n => { const b = n.slice(0, -1); return /а$/.test(n) ? [n, b + 'у', b + 'е', b + 'ы', b + 'и', b + 'ой', b + 'ей'] : /я$/.test(n) ? [n, b + 'ю', b + 'е', b + 'и', b + 'ей'] : /[йь]$/.test(n) ? [n, b + 'я', b + 'ю', b + 'е', b + 'ем'] : n === 'лев' ? ['лев', 'льву', 'льва'] : n === 'павел' ? ['павел', 'павла', 'павлу', 'павлом'] : [n, n + 'а', n + 'у', n + 'ом', n + 'е']; };
const COMMON = new Map(NAMES.split(' ').flatMap(n => nameForms(n).map(f => [f, n]))); for (const w of ['роман', 'романа', 'романе', 'роману', 'славу', 'славой', 'света', 'свете', 'лене', 'ире', 'зое', 'слава', 'славы', 'маше', 'сане', 'миши', 'паши', 'полине', 'лев', 'льва', 'мариной', 'дарю', 'пете', 'олю', 'ане', 'женой', 'жене', 'диме']) if (['роман', 'романа', 'романе', 'роману', 'славу', 'славой', 'света', 'слава', 'славы', 'жене', 'женой', 'лев', 'льва', 'дарю'].includes(w)) COMMON.delete(w);
const sexOf = c => (/^(?:f|ж)/i.test(c.gender ?? '') ? 'f' : /^(?:m|м)/i.test(c.gender ?? '') ? 'm' : null);

/** Падеж, в котором слово называет человека p; null — не о нём. */
function caseOf(w, p) {
  const F = p.forms, nom = F.nom.has(w), acc = F.acc.has(w), dat = F.dat.has(w);
  if (nom && !acc) return 'nom'; if (dat && !acc) return 'dat'; if (acc) return nom ? 'any' : dat ? 'any' : 'acc';
  for (const n of F.nom) { const b = n.replace(/[аяйь]$/, ''); if (b.length < 2) continue;
    if (/а$/.test(n) ? [b + 'ы', b + 'и'].includes(w) : /я$/.test(n) && w === b + 'и') return 'gen';
    if (/а$/.test(n) ? [b + 'ой', b + 'ою', b + 'ей'].includes(w) : /я$/.test(n) ? w === b + 'ей' : /[йь]$/.test(n) ? w === b + 'ем' : [n + 'ом', n + 'ем', n + 'ым'].includes(w)) return 'ins';
    if (!/[ая]$/.test(n) && w === b + 'е') return 'prep';
  }
  return null;
}
/** Имена людей, которых в мире нет: по заглавной букве не в начале фразы и по списку обычных имён. */
export function strangers(text, people) {
  const out = new Set(), known = w => people.some(p => caseOf(w, p)), s = String(text ?? '');
  for (const m of s.matchAll(/[А-ЯЁ][а-яё]+/g)) { const w = normalizeText(m[0]), before = s.slice(0, m.index).trimEnd().at(-1);
    if (known(w)) continue; if (COMMON.has(w) || before && !/[.!?…:;«"„“\-—–*(\n]/.test(before) && !/\n\s*$/.test(s.slice(0, m.index))) out.add(w); }
  return out;
}
const strangerCase = w => (/[ую]$/.test(w) ? (COMMON.has(w) && /[ая]$/.test(COMMON.get(w)) ? 'acc' : 'dat') : /е$/.test(w) ? 'dat' : /[ыи]$/.test(w) ? 'gen' : /(?:ой|ей|ом|ем)$/.test(w) && COMMON.get(w) !== w ? 'ins' : /[ая]$/.test(w) && COMMON.has(w) && COMMON.get(w) !== w ? 'acc' : 'nom');
const STUFF = W('всерьез|взаправду|вновь|букет|подарок|подарки|час|год|день|вечер|месяц|миг|раз|сам|сама|сами|там|вот|так|раз|как|сейчас|потом|затем|опять|тотчас|вчера|вдруг|тут|здесь|сперва|сразу|наконец|просто|мигом|тайком|разом|бегом|молча|сегодня|завтра|снова|когда|пока|уже|весь|вся|все|один|одна|первый|первая|для|день|вечер|час|минут|назад|лишь|аж|всегда|дважды|трижды|накануне|однажды|тогда|теперь|быстрее|что|чтоб|чтобы|если|хотя|только|все-таки|также|нет|да|она|он|они|оно|это|тебя|меня|себя|я|мы|ты|вы|вас|нас|их|не|ни|и|а|но|или|либо|ну|ведь|же|бы|б|будто|едва|чуть|было|почти|никогда|именно|вслух|зря|честно|сгоряча|сначала|давно|дома|рядом|правда|действительно|спьяну|спросонья|сходу|второпях|наверняка|недавно|нынче|взял|взяла|подошел|подошла|пошел|пошла|встал|встала');

/** Подлежащее одной части фразы: 'me', {name, sure} или null. K — распознаватели форм из happened.js. */
function subject(c, x, K, verb) {
  const w = tokens(c.s), me = w.findIndex(y => y === 'я' || y === 'мы');
  if (me >= 0 && w[me - 1] !== 'не' || w.some(K.isOne)) return x.speaker ? {name: x.speaker, sure: true} : 'me'; // speaker — поступок записывают за другим, а говорит о себе игрок
  if (x.kind === 'gift' && /(?:^|[^а-я])(?:приня|взял|получи)[а-я]* (?:[а-я]+ )?мо(?:й|и|ю|е) (?:[а-я]+ )?(?:подар|букет|цвет)/.test(c.s)) return 'me'; // «приняла мой подарок»
  if (/(?:^|[^а-я])получ[а-я]+ (?:[а-я]+ ){0,2}от меня(?=$|[^а-я])/.test(c.s)) return 'me';
  const own = x.people.find(p => p.id === x.actor.id), fin = verb ?? w.findIndex(y => K.isPast(y) || K.isThree(y)), act = w[fin];
  if (own && w.some((y, j) => own.forms.nom.has(y) && w[j - 1] !== 'не' && !PREP.test(w[j - 1] ?? ''))) return 'me';
  if (fin < 0) return null;
  const agrees = p => !K.isPast(act) || (/(?:ла|лась)$/.test(act) ? p !== 'm' : /(?:ли|лись)$/.test(act) ? true : p !== 'f');
  for (const p of x.people) if (p.id !== x.actor.id && w.some((y, j) => caseOf(y, p) === 'nom' && w[j - 1] !== 'не') && agrees(sexOf(p))) return {name: p.name, id: p.id, sure: true};
  if (/^(?:он|она|они|кто-то|никто)$/.test(w.find((y, j) => /^(?:он|она|они|кто-то|никто)$/.test(y) && w[j - 1] !== 'не') ?? '')) { const pr = w.find(y => /^(?:он|она|они|кто-то|никто)$/.test(y)); if (x.actor.kind === 'player' || !agrees(sexOf(x.actor))) return {name: pr, sure: true}; }
  for (const [j, y] of w.entries()) {
    if (j === fin || w[j - 1] === 'не' || PREP.test(w[j - 1] ?? '')) continue;
    if (x.strange.has(y) && strangerCase(y) === 'nom') return {name: y, sure: true};
    if (/^из-/.test(y)) continue;
    if (KIN.test(y) && !(j > fin && /[^ь]и$/.test(y) && !/(?:ли|лись)$/.test(act)) && !/(?:у|ю|е|ом|ем|ой|ей|ому|ам|ям|ой|ы|ами|ого|ых|(?<!жен)их)$/.test(y) && agrees(/[ая]$/.test(y) && !/^(?:пап|дяд|мужчин)/.test(y) || /^(?:мать|дочь)$/.test(y) ? 'f' : 'm')) return {name: y, sure: true};
    if (j < fin && !STUFF.test(y) && !K.isGerund(y) && !K.isPast(y) && !K.isInf(y) && !/^\d/.test(y) && !PREP.test(y) && !(PREP.test(w[j - 2] ?? '') && !PREP.test(w[j - 1])) && !x.people.some(p => caseOf(y, p))
      && !/(?:ый|ий|ого|его|ому|ему|ая|яя|ое|ее|ые|ие)$/.test(y) && (K.isPast(act) ? (/(?:ла|лась)$/.test(act) ? /[ая]$/.test(y) : !/(?:ли|лись)$/.test(act) && /[бвгджзклмнпрстфхцчшщйь]$/.test(y) && !/(?:[жшчщ]ь|[оеыи]м|[ое]й|[ая]х)$/.test(y)) : /[бвгджзклмнпрстфхцчшщая]$/.test(y))) return {name: y, sure: false};
  }
  // «Вытащил Веру рыбак»: лицо уже названо винительным, новое существительное после сказуемого — тот, кто это сделал.
  if (K.isPast(act) && PERSONAL.has(x.kind) && w.some(y => ['acc', 'any'].includes(x.people.map(p => caseOf(y, p)).find(Boolean)))) { const j = w.findIndex((y, q) => q > fin && !PREP.test(w[q - 1] ?? '') && !(PREP.test(w[q - 2] ?? '') && /(?:ый|ий|ой|ом|ем|их|ых|ого|его|ую|юю)$/.test(w[q - 1])) && !/^(?:не|и|ли)$/.test(w[q - 1] ?? '') && y.length > 3 && !PREP.test(y) && !/^из-/.test(y) && /[бвгджзйклмнпрстфхцчш]$/.test(y) && !/(?:[ыио]й|ей|[ая]х|[иы]х|ов|ев|их|раз|рядом|вслед|вон|прочь|вперед|назад|вверх|вниз)$/.test(y) && !STUFF.test(y) && !K.isGerund(y) && !K.isPast(y) && !x.people.some(p => caseOf(y, p))); if (j > 0) return {name: w[j], sure: false}; }
  return null;
}
/** Дела, объект которых — сам человек. */
const PERSONAL = new Set(['rescue', 'defend', 'insult']);
/**
 * Кто совершает действие при сказуемом части i: 'me' | {name, sure}. target — адресат: его собственное действие по соседству
 * подлежащего не подсказывает («Тимур улыбается. Подарил ему»).
 */
export function doer(cl, i, x, K, verb, target) {
  const c = cl[i], act = tokens(c.s)[verb], own = subject(c, x, K, verb); if (own) return own;
  if (K.isOne(act ?? '')) return 'me';
  const past = K.isPast(act ?? ''), fits = s => s === 'me' || !past || !s.id || (sx => /(?:ла|лась)$/.test(act) ? sx !== 'm' : /(?:ли|лись)$/.test(act) || sx !== 'f')(sexOf(x.people.find(p => p.id === s.id)));
  for (let j = i - 1; j >= 0; j--) {
    const same = cl[j].from === c.from, w = tokens(cl[j].s), bare = !w.some(y => K.isPast(y) || K.isThree(y) || K.isOne(y));
    if (!same && cl[i].from !== cl[j].from && cl.slice(j + 1, i).some(z => z.from !== c.from && z.from !== cl[j].from)) break;
    if (bare) { if (!same) continue;
      const k = w.findIndex(y => x.strange.has(y) && strangerCase(y) === 'nom' || x.people.some(p => p.id !== x.actor.id && caseOf(y, p) === 'nom')); if (w.some((y, q) => y === 'я' && w[q - 1] !== 'не')) return 'me';
      if (w.some((y, q) => y === 'я' && w[q - 1] === 'не')) return {name: 'кто-то другой', sure: true}; if (k >= 0 && w[k - 1] !== 'не' && w.length <= 3 && past && !/(?:^|[^а-я])(?:тебе|тебя|вам|вас|ты)(?=$|[^а-я])/.test(c.sentence)) { const p = x.people.find(q => caseOf(w[k], q) === 'nom'); if (!p || fits({id: p.id})) return {name: w[k], sure: x.strange.has(w[k])}; }
      continue; }
    const s = subject(cl[j], x, K); if (!s) continue; if (s === 'me') return 'me';
    if (!fits(s) || s.id && s.id === target || !s.id && !s.sure && past && /л(?:ся)?$/.test(act) && /[ая]$/.test(s.name) && !/^(?:пап|дяд|мужчин|дедушк)/.test(s.name)) continue;
    return {...s, sure: s.sure && same && !/^\s*(?:(?:и|а|но) )?(?:пока|когда|если|хотя|как|что|раз|чтобы|едва)(?=\s)/.test(cl[j].s)};
  }
  return past || x.actor.kind !== 'player' ? 'me' : {name: 'кто', sure: false, none: true};
}

const DAT = new Set(['gift', 'promise', 'reschedule_promise', 'confess_feelings', 'deliver_message', 'threaten', 'help', 'make_amends', 'propose_closeness', 'compliment', 'refuse_help']);
const ACC = new Set(['rescue', 'care', 'defend', 'touch_unwanted', 'affection', 'insult', 'mock', 'tease', 'provoke', 'challenge', 'praise_public', 'spit', 'gift', 'propose_closeness', 'help', 'compliment']);
/** Тот, чью тайну раскрыли или кого предали, — не слушатель: назван может быть и тот и другой. */
const OWNER = new Set(['betray', 'reveal_secret', 'lie_exposed']);
const HANDS = new Set(['help', 'rescue', 'care', 'defend', 'make_amends', 'block_path', 'invade_space']);
/** Люди, названные в части фразы: [{id|name, neg, strong, other}] в порядке слов. */
function named(c, x, kind, {upto = Infinity} = {}) {
  const w = tokens(c.s), out = [];
  w.forEach((y, j) => {
    if (j >= upto) return;
    const p = x.people.find(q => q.id !== x.actor.id && caseOf(y, q)), st = !p && x.strange.has(y), kin = !p && !st && KIN.test(y) && !/^(?:никто|другой|другая|кто-то)$/.test(y); if (!p && !st && !kin) return;
    let k = j - 1; while (k >= 0 && (/^(?:сам|сама|сам[оа]му|самой|мо[а-я]+|тво[а-я]+|сво[а-я]+|наш[а-я]*|ваш[а-я]*|мил[а-я]+|дорог[а-я]+|бедн[а-я]+|соседк[а-я]+)$/.test(w[k]) || p && caseOf(w[k], p))) k--; const by = w[k], prep = PREP.test(by ?? '') ? by : null, neg = (prep ? w[k - 1] : by) === 'не' || INSTEAD.test(prep ?? '');
    const how = p ? caseOf(y, p) : st ? strangerCase(y) : /(?:у|ю|е|ой|ому|ам|ям)$/.test(y) ? 'dat' : /(?:а|ого)$/.test(y) && !/^(?:сестра|подруга|соседка|девочка|девушка|женщина|жена|мама|папа|бабушка)$/.test(y) ? 'acc' : 'other';
    const afterNoun = by && !prep && !x.K.isFinite(by) && !x.K.isInf(by) && !x.K.isGerund(by) && !/^(?:не|я|и|а|но|уже|сам|сама|вот|тут|там|еще|снова|опять|же|тогда|сейчас|потом|просто|вдруг|это|его|ее|их)$/.test(by) && !/о$/.test(by);
    const desc = kin ? x.people.filter(q => q.id !== x.actor.id && overlap(stems(y), stems(`${q.public_description ?? ''} ${(q.tags ?? []).join(' ')}`)).length) : [];
    const rule = kind === 'defend' ? (prep === 'за' ? true : /^(?:перед|передо|к|ко|с|со|на|в)$/.test(prep ?? '') ? false : null) : kind === 'apology' && prep === 'у' && w.some(z => /^(?:прощ|помилов|проси|прошу)/.test(z)) && !/^(?:глазах|виду)$/.test(w[k - 1] ?? '') ? true : null; // вступиться ЗА кого, просить прощения У кого
    const strong = !neg && how !== 'nom' && rule !== false && (rule || (prep ? !BESIDE.test(prep) && (prep === 'для' || prep === 'к' || prep === 'ко' || prep === 'перед' || prep === 'передо' || prep === 'на' || prep === 'с' || prep === 'со' || prep === 'в') : how === 'dat' && DAT.has(kind) || how === 'any' || how === 'acc' && ACC.has(kind) && !afterNoun || how === 'dat' && !ACC.has(kind)));
    out.push({id: p?.id ?? (desc.length === 1 ? desc[0].id : null), name: p?.name ?? y, neg, strong, beside: rule !== true && (rule === false || !!prep && BESIDE.test(prep)), how, prep, j, word: y, deep: PREP.test(w[k - 1] ?? '')});
  });
  return out;
}
const YOU = /(?:^|[^а-я])(?:ты|тебе|тебя|тобой|вам|вас|вами|твой|твоя|твою|твои|твоих|ваш[а-я]*)(?=$|[^а-я])/, HER = /^(?:ей|ее|ею|нее|ней|нею)$/, HIM = /^(?:ему|его|им|него|нем|ним|нему)$/, THEM = /^(?:всем|всех|обеим|обоим|обеих|обоих|каждому|каждой)$/;
/** «…, обещанную Вере» — определение к вещи, а не адресат. */
const PARTICIPLE = /^\s*(?:[а-я]+ )?[а-я]{3,}(?:нн|ш|щ|т)(?:ый|ую|ое|ая|ые|ого|ых|ой|ому|ым|ую|ие|ий|ую|его|их|ей|ую|ым|им|ими|ыми)(?=\s)/;
/** Обращение: часть фразы из одного имени — «Вера, …», «…, Нина!». */
const vocative = (c, x) => { const w = tokens(c.s).filter(y => y !== '-' && !/^(?:дорог[а-я]+|мил[а-я]+|ну|эй|слушай|послушай|прости|извини|привет|спасибо|да|нет|и|а|о)$/.test(y)); if (!w.length || w.length > 2) return null; const p = x.people.find(q => q.id !== x.actor.id && w.every(y => q.forms.nom.has(y))); return p ? {id: p.id, name: p.name} : w.length === 1 && x.strange.has(w[0]) && strangerCase(w[0]) === 'nom' ? {id: null, name: w[0]} : null; };

/**
 * Тот ли это адресат: {st: 'yes' | 'no' | 'ask', why}. zone — номера частей, где совершено действие; content — это сказанные слова,
 * а не рассказ о них: имена внутри них — тема («Вера, ключ у Нины»), адресат — обращение или тот, кому говорят.
 */
export function recipient(cl, zone, {kind, target, content, told}, x) {
  const T = x.people.find(p => p.id === target); if (!T || target === x.actor.id) return {st: 'yes'};
  const yes = {st: 'yes'}, no = who => ({st: 'no', why: `это сказано не о персонаже ${T.name}${who ? `, а о другом: «${who}»` : ''}`}), ask = why => ({st: 'ask', why: why ?? `кому именно: ${T.name}?`});
  const finite = c => tokens(c.s).some(y => x.K.isFinite(y) || x.K.isInf(y)), sibling = [];
  if (!content) for (const i of zone) for (const d of [-1, 1]) for (let j = i + d; cl[j]?.from === cl[i].from && !zone.includes(j) && !finite(cl[j]) && !tokens(cl[j].s).some(x.K.isGerund); j += d) if (!vocative(cl[j], x) && !/^\s*(?:чтобы|чтоб|дабы)\s/.test(cl[j].s) && !/(?:^|[^а-я])(?:не было|нет|ни при чем|не до|все равно|не по себе|плохо|хорошо|пора|стыдно|обидно|скучно|грустно|жаль|больно|холодно|страшно|весело)(?=$|[^а-я])/.test(cl[j].s) && !PARTICIPLE.test(cl[j].s)) sibling.push(j);
  const from = cl[zone[0]].from, before = cl.filter((c, i) => i < zone[0]), SAY = /(?:^|[^а-я])(?:говор|сказ|шеп|крич|кри[кч]н|обраща|отвеч|ответ|кида|броса)[а-я]*/;
  const calls = cl.map((c, i) => ({i, v: vocative(c, x)})).filter(z => z.v), call = calls.filter(z => cl[z.i].from === from), called = call.length ? call : calls.filter(z => z.i < zone[0]).slice(-1);
  // «Сказал Вере, что Нина дура»: оскорблена Нина.
  if (content && /^(?:insult|mock|compliment|praise_public)$/.test(kind)) { if (YOU.test(zone.map(i => cl[i].s).join(' ')) && (call.length ? call.some(z => z.v.id === target) : false)) return {...yes, you: true}; const about = zone.flatMap(i => named(cl[i], x, kind)).filter(z => z.how === 'nom' && !zone.some(i => vocative(cl[i], x))); if (about.length && !about.some(z => z.id === target) && !YOU.test(zone.map(i => cl[i].s).join(' '))) return {...no(about[0].name), hard: true}; }
  if (content && call.length) return call.some(z => z.v.id === target) ? yes : no(call[0].v.name);
  const parts = OWNER.has(kind) && (content || /^что /.test(cl[zone.at(-1) + 1]?.s.trim() ?? '')) ? content ? [...zone] : [...zone, zone.at(-1) + 1] : content ? cl.flatMap((c, i) => (!zone.includes(i) && Math.abs(i - zone[0]) <= 3 && SAY.test(c.s) && !vocative(c, x) ? [i] : [])) : [...new Set([...zone, ...sibling])].sort((a, b) => a - b);
  const all = parts.flatMap(i => { const w = tokens(cl[i].s), inf = kind === 'promise' && w.some((y, j) => j && x.K.isInf(y) && w.slice(0, j).some(z => /^(?:по)?обеща/.test(z))) ? w.findIndex(y => x.K.isInf(y) && !/обеща/.test(y)) : Infinity; return named(cl[i], x, kind, {upto: inf}); }), has = all.filter(z => !z.neg), words = parts.flatMap(i => tokens(cl[i].s));
  if (all.some(z => z.neg && z.id === target) && !has.some(z => z.id === target && z.strong)) return no(has.find(z => z.strong)?.name);
  if (kind !== 'promise' && words.some((y, j) => /^(?:никому|никого)$/.test(y) || /^(?:себе|себя)$/.test(y) && (kind === 'gift' || kind === 'care' || kind === 'help') && !PREP.test(words[j - 1] ?? ''))) return no(words.find(y => /^(?:никому|никого|себе|себя)$/.test(y)));
  if (target === x.player && x.actor.id !== target && YOU.test(words.join(' '))) return yes; // «Вера дарит тебе» — игроку
  if (words.some(y => THEM.test(y)) && x.present.includes(target)) return yes;
  if (OWNER.has(kind)) { if (has.some(z => z.id === target) || called.some(z => z.v.id === target)) return yes; if ((has.length || called.length) && !words.some(y => HER.test(y) || HIM.test(y)) && !YOU.test(words.join(' '))) return ask(); }
  else {
    // «Вытащил собаку Веры» — собаку, а не Веру.
    if (PERSONAL.has(kind) && !content && has.some(z => z.id === target && !z.prep && !z.deep && z.word && !['acc', 'nom', 'dat'].some(f => T.forms[f]?.has(z.word))) && !has.some(z => z.id === target && T.forms.acc.has(z.word))) return ask();
    const strong = has.filter(z => z.strong), weak = has.filter(z => !z.strong && !z.beside && z.how !== 'nom');
    if (strong.length > 1 && !content && DAT.has(kind) && strong.filter(z => z.id === target).every(z => z.prep === 'для') && strong.some(z => z.id === target) && strong.some(z => z.id !== target && !z.prep && z.how === 'dat')) return ask(); // «цветы для Веры отдал Глебу»
    if (strong.length) return strong.some(z => z.id === target) ? yes : HANDS.has(kind) && weak.some(z => z.id === target) ? ask() : no(strong[0].name);
    if (HANDS.has(kind) || !content && kind !== 'gift') { const it = has.filter(z => z.id === target), own = zone.map(i => cl[i].s).join(' '); if (it.length) return HANDS.has(kind) && it.every(z => z.how === 'nom' && !tokens(own).includes(z.word)) ? ask() : yes; if (weak.length) return no(weak[0].name); }
    if (called.length && (content || told || YOU.test(cl[zone[0]].sentence))) return called.some(z => z.v.id === target) ? yes : call.length ? no(called[0].v.name) : ask();
  }
  if (!content && HANDS.has(kind) && !has.some(z => z.id === target)) { const pet = words.find((y, j) => !PREP.test(words[j - 1] ?? '') && /^(?:кота|кошку|котенка|собаку|пса|щенка|лошадь|птицу|птиц|голубей|попугая)$/.test(y)); if (pet) return no(pet); } // «накормил кота»
  // Местоимение или ничего: последний подходящий из названных в ходе, иначе единственный подходящий в сцене, иначе прежний собеседник.
  const minus = j => words[j - 1] === 'не' || PREP.test(words[j - 1] ?? '') && words[j - 2] === 'не', pr = content ? null : words.find((y, j) => (HER.test(y) || HIM.test(y)) && !minus(j) && !(DAT.has(kind) && /^(?:его|ее|их)$/.test(y) && !(sexOf(T) === 'f' ? HER : HIM).test(y))); if (!content && !pr && words.some((y, j) => (sexOf(T) === 'f' ? HER : HIM).test(y) && minus(j))) return no();
  const S = !pr ? null : HER.test(pr) ? 'f' : pr === 'им' ? null : 'm';
  if (S && sexOf(T) && sexOf(T) !== S) return no(pr);
  const ok = id => { const p = x.people.find(q => q.id === id); return id !== x.actor.id && (!S || !p || !sexOf(p) || sexOf(p) === S); };
  const heard = (list, k = kind) => list.flatMap(c => named(c, x, k)).filter(z => !z.neg && (z.id ? ok(z.id) : !S || z.how === 'other' || (/[ая]$/.test(COMMON.get(z.name) ?? z.name) ? S === 'f' : S === 'm')));
  const here = heard(before), last = here.at(-1), later = heard(cl.filter((c, i) => i > zone.at(-1)));
  if (last) return last.id === target ? (pr && new Set(here.filter(z => cl[zone[0]].from === from).map(z => z.id ?? z.name)).size > 1 && here.filter(z => z.id !== target && z.how !== 'other').length && here.at(-1).beside ? ask() : yes) : here.some(z => z.id === target) || !cl.some(c => c.from === from && named(c, x, kind).includes(last)) ? (pr || here.some(z => z.id === target) ? ask() : ask()) : no(last.name);
  const near = x.present.filter(id => id !== x.actor.id && ok(id)); if (near.length <= 1) return near[0] === target || !near.length ? yes : no();
  if (later.length && later.every(z => z.id === target)) return HANDS.has(kind) && !pr && later.every(z => z.how === 'nom') ? ask() : yes; // «подметаю пол, Нина моет окна сама»
  const talk = x.talk && ok(x.talk) ? x.talk : null; return talk === target ? yes : ask();
}
