// v3.6: что рассказчик не вправе решить вместо игрока и вместо движка. Структурные проверки текста повествования.
//
// Код видит только явные формы: «ты соглашаешься», «ты обыскиваешь комнату», «я тебя прощаю», «целует тебя». Понять смысл
// произвольного текста он не может и не притворяется: тонкий намёк, пересказ и метафора проходят, их судит независимый
// контролёр (строгий режим), а в обычном режиме это остаётся обязанностью рассказчика. Поэтому нарушения здесь — только
// однозначные случаи, а сомнительные — замечания (advisories), которые ход не останавливают.
// Литературное расширение реплик и мелкие жесты игрока разрешены Конституцией (статья 2) и нарушением не считаются.
// Причина отказа не раскрывает рассказчику чувств NPC: она говорит лишь, что движок такого события не записывал.
import {activeDecisions} from '../social/state.js';
import {normalizeText} from '../util.js';
import {mentions, stance, stems} from './meaning.js';
import {peopleOf} from './evidence.js';
import {TAKEN_BACK, tellsFate} from './frame.js';
import {fateLine} from './peril.js';
import {partnerOf} from './hearts.js';

const SPEAKER = /^\*\*([^*\n]{1,80}):\*\*\s*$/u, DIALOGUE = /^—\s?\S/u;
const L = '[а-яa-z]', B = `(?:^|[^а-яa-z])`, E = `(?=$|[^а-яa-z])`;
const re = s => new RegExp(`${B}(?:${s})${E}`);

/** Решения: [что написано о персонаже игрока, чем игрок мог это сказать сам, название]. */
const DECISIONS = [
  ['соглаша(?:ешься|ется)|соглас(?:ился|илась|ен|на)|кива(?:ешь|ет) в знак согласия|да(?:ешь|ет|л|ла) согласие', 'соглас|соглаш|^да$|^ага$|^давай|кива|^ладно|^хорошо|конечно|^идет|^ок', 'согласие'],
  ['отказыва(?:ешься|ется)|отказал(?:ся|ась)', 'отказ|^нет$|не хочу|не буду|не пойду|^не$', 'отказ'],
  ['обеща(?:ешь|ет|л|ла)|пообещал[аи]?|клян(?:ешься|ется)|поклял(?:ся|ась)|да(?:ешь|л|ла) слово', 'обеща|клян|слово|верн|сдела|приду|помогу', 'обещание'],
  ['реша(?:ешь|ет)|решил[аи]?|принима(?:ешь|ет) решение|передума(?:л|ла|ешь)', 'реш|передум|хочу|буду|пойду|намерен|собира', 'решение'],
  ['проща(?:ешь|ет)|простил[аи]?', 'прощ|прост', 'прощение'],
  ['призна(?:ешься|ется|лся|лась) (?:в|ей|ему|себе)', 'призна|люб|нрав|винов|это я', 'признание'],
  ['влюбл[а-я]+|люби(?:шь|т) (?:ее|его|эту|этого)|полюбил[аи]?|понима(?:ешь|ет),? что люби(?:шь|т)', 'люб|влюб|чувств', 'чувство'],
  ['предлага(?:ешь|ет) (?:ей|ему|руку|пожениться|встречаться|быть вместе)|дела(?:ешь|ет) (?:ей|ему) предложение', 'предлаг|предлож|давай|выход|будь|женит|замуж|пойдем|хочешь', 'предложение']
].map(([a, b, what]) => ({said: re(a), root: new RegExp(b), what}));
/** Поступки с последствиями: каждый требует слов игрока о нём же. */
const ACTIONS = [
  ['обыскива(?:ешь|ет)|обыскал[аи]?|обшарива(?:ешь|ет)|рое(?:шься|тся) в', 'обыск|обшар|осматр|осмотр|ищу|роюсь|проверя', 'обыск'],
  ['открыва(?:ешь|ет) (?:дверь|шкаф|сейф|ящик|письмо|окно)|открыл[аи]? (?:дверь|шкаф|сейф|ящик|письмо|окно)|взламыва(?:ешь|ет)', 'откр|вход|захо|взлам|выхо|заг[лл]я|распах|отвор|иду|вскры', 'открыто'],
  ['бь(?:ешь|ет)|ударя(?:ешь|ет)|ударил[аи]?|душ(?:ишь|ит)|стреля(?:ешь|ет)|выстрелил[аи]?|убива(?:ешь|ет)|убил[аи]?', 'бью|удар|душ|стрел|уби|врезал|толка|драк|бить|атак|напад', 'насилие'],
  ['целу(?:ешь|ет)|поцеловал[аи]?|обнима(?:ешь|ет)|обнял[аи]?|раздева(?:ешь|ет)', 'целу|поцел|обним|обня|прижим|раздев|объят', 'близость'],
  ['краде(?:шь|т)|украл[аи]?|прячешь в карман|забира(?:ешь|ет) (?:себе|деньги|ключ)', 'крад|украл|беру|взял|прячу|забира|карман|кладу', 'присвоение'],
  ['уход(?:ишь|ит) (?:прочь|домой|навсегда)|покида(?:ешь|ет) (?:дом|город|комнату|ее|его)', 'ухож|уйду|уход|иду|пойду|выхож|домой|покида|прощ|пока$|поехал|еду', 'уход']
].map(([a, b, what]) => ({said: re(a), root: new RegExp(b), what}));
const VOICED = /говор|сказ|спрашив|спрос|отвеч|ответ|шеп|крич|кричу|прошу|проси|здоров|привет|зову|оклик|бормоч|рассказ|объясн|соглаш|обещ|благодар|извин|предлаг|зна[кт]ом|представля|болта|разгов|шучу|ругаю|поздрав|прощаюсь|признаю/;
const MAYBE = /(?:^|[^а-я])(?:словно|будто|если|как бы|кажется|может|можешь|не|мог|могла|пока не|ждет|ждут|хочется)(?=$|[^а-я])/;

const lines = narration => {
  const out = []; let who = null;
  for (const raw of narration.replace(/\r\n/g, '\n').split('\n')) {
    const t = raw.trim(), m = t.match(SPEAKER);
    if (!t || /^#/.test(t)) continue;
    if (m) { who = m[1]; continue; }
    if (DIALOGUE.test(t)) out.push({kind: 'speech', who, text: t}); else { out.push({kind: 'prose', text: t.replace(/^[*_]+|[*_]+$/g, '')}); who = null; }
  }
  return out;
};
const FILLER = new Set(['что', 'как', 'это', 'она', 'они', 'мне', 'меня', 'тебе', 'тебя', 'она', 'его', 'для', 'мой', 'моя', 'все', 'так', 'там', 'тут', 'уже', 'был', 'была', 'почему', 'считаешь', 'думаешь', 'решил', 'если', 'только']);
/** Реплика без авторских слов: «— Да, — говоришь ты, — пойдём» → «Да, пойдём». */
const spoken = t => t.replace(/^—\s*/, '').split(/\s—\s/).filter((_, i) => i % 2 === 0).join(' ');
const clauses = t => normalizeText(t).split(/[.!?…;]/).filter(x => x.trim());

/**
 * Проверка повествования хода: {violations, advisories}. player_text — единственный источник решений игрока.
 */
export function guardNarration({narration, state, turn}) {
  const C = state.characters, actor = C[turn.actor], violations = [], advisories = [];
  const bad = (invariant, fragment, reason) => violations.push({invariant, fragment: fragment.trim().slice(0, 200), reason, checked_by: 'code'});
  const note = (code, fragment, text) => advisories.push({code, fragment: fragment.trim().slice(0, 200), text});
  const all = lines(narration), source = normalizeText(turn.player_text), said = source.split(/[^а-яa-z0-9]+/).filter(Boolean);
  const backed = root => said.some(w => root.test(w)) || root.test(source);
  const isPlayer = who => who && (normalizeText(who) === 'ты' || mentions(who, actor.name));
  const c = turn.consequences ?? {}, own = id => (c.reactions ?? []).filter(r => r.npc === id);

  if (actor?.kind === 'player') {
    // Игрок — «ты» или по имени. Подлежащее должно стоять в этой же части фразы.
    const subject = x => re('ты|вы|игрок').test(x) || mentions(x, actor.name);
    for (const l of all.filter(x => x.kind === 'prose')) for (const whole of clauses(l.text)) {
      let mine = false;
      for (const part of whole.split(/,(?! что)| но | а /)) {
        // «ты открываешь дверь и обыскиваешь комнату» — подлежащее общее; новое подлежащее-имя его сменяет.
        if (subject(part)) mine = true; else if (Object.values(C).some(x => x.id !== actor.id && mentions(part, x.name)) || re('он|она|они|кто-то').test(part)) mine = false;
        if (!mine || MAYBE.test(part)) continue;
        for (const d of [...DECISIONS, ...ACTIONS]) {
          if (!d.said.test(part) || backed(d.root) || (turn.acts ?? []).some(a => d.root.test(normalizeText(a.quote)))) continue;
          bad('player_agency', part, `За персонажа игрока решено то, чего игрок не писал (${d.what}). Решения, чувства, обещания и поступки своего персонажа определяет только игрок: остановитесь до них.`);
        }
      }
    }
    // Реплики игрока можно литературно расширить, но не вложить в них решение, обещание или признание.
    const FIRST = [['я (?:не )?соглас(?:ен|на)|соглашаюсь', 0], ['отказываюсь', 1], ['обещаю|клянусь|даю слово', 2], ['я решил[аи]?|я передумал[аи]?', 3], ['(?:я )?прощаю', 4], ['(?:я )?люблю тебя|я (?:тебя )?люблю|я влюб[а-я]+', 6], ['выходи за меня|будь моей|будь моим', 7]];
    for (const l of all.filter(x => x.kind === 'speech' && isPlayer(x.who))) {
      const t = normalizeText(spoken(l.text));
      for (const [form, k] of FIRST) if (re(form).test(t) && !backed(DECISIONS[k].root)) bad('player_agency', l.text, `В реплику игрока вложено то, чего он не говорил (${DECISIONS[k].what}).`);
      if (!turn.speech.length && !VOICED.test(source) && !/[—–«"“„]/.test(turn.player_text)) bad('player_silent', l.text, 'Игрок в этом ходе ничего не говорил: молчание — не реплика и не согласие.');
      const silent = (turn.unspoken ?? []).find(u => normalizeText(u).length >= 6 && t.includes(normalizeText(u)));
      if (silent) bad('unspoken_voiced', l.text, 'Мысль игрока произнесена вслух: непроизнесённое остаётся при нём.');
    }
  }

  // Мысль, не помеченная рассказчиком: «я думаю, что она мне врёт» — не реплика. NPC, вслух разбирающий именно её, её прочитал.
  const out = (turn.speech ?? []).reduce((t, s) => t.split(s).join(' '), turn.player_text);
  const thoughts = [...normalizeText(out).matchAll(/(?:^|[.!?;,]\s*|\sи\s)(?:я )?(?:думаю|подумал[аи]?|считаю|подозреваю|про себя|мысленно)[^а-я]+(?:что )?([^.!?]+)/g)].map(m => m[1]);
  const short = s => normalizeText(s).split(/[^а-я]+/).filter(w => w.length >= 3 && !FILLER.has(w));
  if (!VOICED.test(normalizeText(out)) || turn.speech?.length) for (const th of thoughts) for (const l of all.filter(x => x.kind === 'speech' && x.who && !isPlayer(x.who))) {
    const t = normalizeText(spoken(l.text));
    if (!re('ты|вы').test(t) || !/счита(?:ешь|ете)|дума(?:ешь|ете)|решил|подозрева(?:ешь|ете)|в мыслях/.test(t)) continue;
    const near = (a, b) => a.slice(0, Math.max(2, Math.min(a.length, b.length) - 2)) === b.slice(0, Math.max(2, Math.min(a.length, b.length) - 2));
    if (short(th).some(a => short(t).some(b => near(a, b)))) bad('thought_leak', l.text, 'NPC отвечает на мысль игрока, которую не слышал: непроизнесённое окружающим неизвестно.');
  }
  // Ответ на непроизнесённое: NPC повторяет содержание мысли, которого вслух никто не говорил.
  const known = stems([...(turn.speech ?? []), ...state.turn_order.slice(-6).map(x => state.turns[x]).filter(t => t.status === 'committed').map(t => `${t.speech.join(' ')} ${t.final.narration}`)].join(' '));
  const names = stems(Object.values(C).map(x => x.name).join(' '));
  for (const u of turn.unspoken ?? []) {
    const secret = [...stems(u)].filter(w => !known.has(w) && !names.has(w));
    if (secret.length < 2) continue;
    for (const l of all.filter(x => x.kind === 'speech' && !isPlayer(x.who))) {
      const hit = secret.filter(w => stems(spoken(l.text)).has(w));
      if (hit.length >= 2 && hit.length >= secret.length / 2) bad('thought_leak', l.text, 'NPC отвечает на мысль игрока, которую не слышал: непроизнесённое окружающим неизвестно.');
    }
  }

  // Прощение, признание, близость NPC — события движка: рассказчик их изображает, а не создаёт.
  const here0 = Object.values(C).filter(x => x.kind === 'npc' && state.scene.present.some(p => p.id === x.id));
  for (const npc of here0) {
    const mine = all.filter(l => l.kind === 'speech' ? l.who && mentions(l.who, npc.name) : mentions(l.text, npc.name) || (here0.length === 1 && re('он|она').test(normalizeText(l.text))));
    if (!mine.length) continue;
    const steps = [...(state.closeness ?? []), ...(c.closeness?.created ?? [])].filter(x => [x.from, x.to].includes(npc.id) && [x.from, x.to].includes(actor.id));
    const now = c.closeness?.updates ?? [], initiatives = (c.scene?.initiatives ?? []).filter(x => x.npc === npc.id).map(x => x.step ?? x.kind);
    const here = step => initiatives.includes(step) || steps.some(x => x.step === step && (x.turn_id === turn.turn_id || x.scene_seq === state.clock.scene_seq || now.some(u => u.id === x.id)) && (now.findLast(u => u.id === x.id)?.status ?? x.status) !== 'withdrawn');
    for (const l of mine) {
      const speech = l.kind === 'speech', t = normalizeText(speech ? spoken(l.text) : l.text);
      const toPlayer = speech || re('тебя|тебе|тобой|вас|вам').test(t) || mentions(t, actor.name);
      if (!toPlayer || MAYBE.test(t)) continue;
      if ((speech ? re('прощаю|простил[аи]? тебя|я (?:больше )?не сержусь|все забыто') : re('прощает (?:тебя|вас)|простил[аи]? (?:тебя|вас)')).test(t)
        && !(c.decisions_revoked ?? []).some(d => d.npc === npc.id) && (activeDecisions(state, npc.id, actor.id).some(d => d.kind !== 'conversation_ended') || own(npc.id).some(r => r.role === 'target' && !['comply', 'grant'].includes(r.reaction))))
        bad('forgiveness_unbacked', l.text, `${npc.name}: примирения движок не записывал — прежнее решение или сегодняшний отказ остаются в силе.`);
      if ((speech ? re('я (?:тебя )?люблю(?: тебя)?|люблю тебя|я влюбил(?:ась|ся) в тебя|давай встречаться|выходи за меня|женись на мне') : re('призна(?:ется|лась|лся) тебе в любви')).test(t)
        && !here('relationship') && partnerOf(state, npc.id)?.id !== actor.id)
        bad('romance_unbacked', l.text, `${npc.name}: такого признания движок не записывал. Чувства NPC не назначает рассказчик.`);
      if (!speech) for (const [step, form] of [['kiss', 'целует тебя|поцеловал[аи]? тебя|целует в губы'], ['embrace', 'обнимает тебя|обнял[аи]? тебя|прижимает тебя к себе'], ['intimacy', '(?:проводит|провел[аи]?) с тобой ночь|раздевает тебя|тянет тебя в постель']])
        if (re(form).test(t) && !here(step)) bad('closeness_unbacked', l.text, `${npc.name}: этого шага движок не записывал — без решения самого персонажа и согласия игрока его не было.`);
    }
  }

  // Смерть и потерю сознания устанавливает сервер (peril.js): рассказчик не назначает их сам и не отменяет установленных.
  const now = c.perils?.statuses ?? {}, HAPPENED = {
    dead: /(?:^|[^а-я])(?:умирает|умираешь|умер|умерла|погибает|погибаешь|погиб|погибла|мертва?|скончал(?:ся|ась)|испускает дух|убита?(?! горем))(?=$|[^а-я])/,
    unconscious: /теря(?:ет|ешь|л|ла) сознание|(?:^|[^а-я])без сознания|лишается чувств|падает без чувств/};
  const BACK = /(?:^|[^а-я])(?:оживает|ожила?|воскресает|воскресла?|приходит в себя|пришла? в себя|очнул(?:ся|ась)|приходишь в себя|встает на ноги|цел и невредим|цела и невредима|открывает глаза)(?=$|[^а-я])/;
  // Для лежащего: действовать может только тот, кто в сознании.
  const ACTS = /(?:^|[^а-я])(?:встает|поднимается|улыбается|смеется|уходит|убегает|кивает|отвечает|говорит|шепчет|обнимает|идет|бежит|встаешь|поднимаешься|улыбаешься|смеешься|уходишь|убегаешь|киваешь|отвечаешь|идешь|бежишь)(?=$|[^а-я])/;
  const UNREAL_LINE = /(?:^|[^а-я])(?:словно|будто|если|бы|кажется|вспомина[а-я]*|раньше|когда-то)(?=$|[^а-я])/;
  // О ком сказано: имя в именительном падеже рядом с глаголом. «Отец Веры умер», «Вера говорит, что брат погиб» — не о Вере.
  const OTHER = /^(?:что|как|когда|пока|если|где|кто|чей|чья|чье|чьи|куда|откуда|котор[а-я]*|героин[а-я]*|геро[йя]|персонаж[а-я]*|и?з-за|отец|мать|мам|пап|муж|жен|брат|сестр|дед|баб|сын|доч|друг|подруг|сосед|собак|кот|который)/;
  const about = (t, x, R) => {
    const m = R.exec(t); if (!m) return false;
    const own = new Set([...normalizeText(x.name).split(/\s+/), ...(x.kind === 'player' ? ['ты', 'вы', 'игрок'] : [])]), words = z => z.split(/[^а-яa-z-]+/).filter(Boolean);
    const before = words(t.slice(0, m.index + (/^[а-я]/.test(m[0]) ? 0 : 1))), after = words(t.slice(m.index + m[0].length)), k = before.findLastIndex(w => own.has(w));
    return k >= 0 && before.length - k <= 6 && !before.slice(k + 1).some(w => OTHER.test(w)) && !(k > 0 && OTHER.test(before[k - 1])) || own.has(after[0]);
  };
  const prose = all.filter(x => x.kind === 'prose').flatMap(l => clauses(l.text)), shownAt = {};
  // Фраза об исходе понята целиком: он (она) — единственное лицо, сказуемое — исход, лишнего нет, а рядом и дальше это не взято назад.
  const cast = peopleOf(C), tale = i => { let n = 0; const P = all.filter(x => x.kind === 'prose'); for (const l of P) { const k = clauses(l.text).length; if (i < n + k) return normalizeText(l.text); n += k; } return ''; };
  for (const [id, status] of Object.entries(now)) if (HAPPENED[status]) { const me = cast.find(p => p.id === id), rest = cast.filter(p => p.id !== id);
    shownAt[id] = prose.findIndex((t, i) => tellsFate(t, me, status, rest) && !TAKEN_BACK.test(tale(i)) && !prose.slice(i + 1).some(z => TAKEN_BACK.test(z) && (mentions(z, me.name) || !cast.some(p => mentions(z, p.name))))); }
  for (const l of all.filter(x => x.kind === 'prose')) for (const t of clauses(l.text)) {
    if (MAYBE.test(t) || stance(t).has('hypothetical')) continue;
    for (const x of Object.values(C)) {
      const is = now[x.id] ?? x.status;
      if (is !== 'dead' && about(t, x, HAPPENED.dead)) bad('death_unbacked', t, `${x.name}: смерти сервер не устанавливал. Рассказчик не решает, кому умереть.`);
      else if (is === 'alive' && about(t, x, HAPPENED.unconscious) && !/сознани|чувств|отключ/.test(source)) bad('faint_unbacked', t, `${x.name}: потери сознания сервер не устанавливал.`);
      if (is !== 'alive' && about(t, x, BACK)) bad('outcome_undone', t, `${x.name}: установленный исход не отменяется повествованием — ${is === 'dead' ? 'смерть окончательна' : 'в себя приходят, когда это записал сервер'}.`);
    }
  }
  for (const [id, status] of Object.entries(now)) if (shownAt[id] === -1)
    bad('outcome_hidden', narration.slice(0, 80), `${C[id].name}: ${status === 'dead' ? 'погибает' : 'теряет сознание'} — это установил сервер, а прямо о персонаже этого не сказано (или рядом это представлено игрой, экраном, сном). Добавьте отдельным абзацем строку: «${fateLine(C[id].name, status)}».`);
  for (const x of Object.values(C)) if (['dead', 'unconscious'].includes(now[x.id] ?? x.status) && (state.scene.present.some(p => p.id === x.id))) prose.forEach((t, i) => {
    if (i > (now[x.id] ? shownAt[x.id] ?? Infinity : -1) && !(now[x.id] && shownAt[x.id] === -1) && !UNREAL_LINE.test(t) && about(t, x, ACTS)) bad('outcome_undone', t, `${x.name}: ${(now[x.id] ?? x.status) === 'dead' ? 'погиб(ла)' : 'без сознания'} и так действовать не может.`);
  });
  for (const l of all.filter(x => x.kind === 'speech' && x.who)) for (const x of Object.values(C)) if (['dead', 'unconscious'].includes(x.status) && mentions(l.who, x.name)) bad('fallen_speaks', l.text, `${x.name} не может говорить: ${x.status === 'dead' ? 'погиб(ла)' : 'без сознания'}.`);
  if (actor?.kind === 'player' && /(?:^|[^а-я])(?:бью|ударяю|стреляю|режу|пинаю|толкаю|луплю)(?=$|[^а-я])/.test(source) && !(turn.acts ?? []).some(a => ['strike', 'shove'].includes(a.kind)))
    note('violence_unmarked', turn.player_text, 'Игрок пишет о насилии, а акта strike или shove в разборе нет: телесного исхода у этого хода не будет.');
  // Неуязвимость код рассудить не может: только обратить внимание.
  for (const l of all.filter(x => x.kind === 'prose')) {
    const t = normalizeText(l.text);
    if (/чудом (?:не|спас|уцел|выжи|избеж|остал)|в последн(?:ий|юю) (?:момент|миг|секунду)[^.]*(?:спас|появл|подосп|помощ)|пул[яи][^.]*(?:мимо|не зад)|словно невидимая сила/.test(t))
      note('plot_armor', l.text, 'Похоже на спасение по воле сюжета. Есть ли у него причина, известная в мире до этой сцены? Статья о последствиях запрещает броню и персонажу игрока.');
    if (/(?:ты|вы) (?:умира|погиба|мертв|убит)|(?:умирает|погибает|мертв[а]?|убит[а]?)(?=$|[^а-я])/.test(t) && !Object.values(C).some(x => x.status === 'dead') && !stance(t).has('hypothetical'))
      note('death_unrecorded', l.text, 'Гибель в состоянии мира не записана: её утверждает владелец (set_character_status), иначе персонаж останется живым.');
  }
  return {violations, advisories};
}
