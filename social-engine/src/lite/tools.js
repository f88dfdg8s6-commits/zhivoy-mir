// Инструменты конституции и режима «Живой мир Lite». Подключаются к фасаду SocialEngine (src/engine.js).
// Физический мир не моделируется: поездки и обстановку описывает рассказчик, время — advance_time,
// доступность мест, присутствие свидетелей и улики задаёт доверенный слой мира (сцена и инструменты владельца).
import {arr, bool, id, int, num, obj, oneOf, str} from '../schema.js';
import {fail, hashOf, normalizeText} from '../util.js';
import {ADULT, adulthood, aimProblems, aimSchema, characterSchema, v36Fields, validateCharacter} from '../model/character.js';
import {propositionSchema} from '../cognition/props.js';
import {LEVELS, enforcementRegistry} from '../constitution/store.js';
import {stampFor} from './presentation.js';
import {gameTime, parseStart} from './calendar.js';
import {RULES, RULES_V34, isV34, isV35, isV36} from './rules.js';
import {ambienceView} from './ambience.js';
import {placeProblems, placeSchema} from './places.js';
import {Mind} from '../cognition/mind.js';
import {extractSpeech} from '../turn/speech.js';
import {TRYING, confirmDeed, deedClaim, foundClaim} from './deeds.js';
import {supportsResult} from './evidence.js';
import {aboutSomeoneElse, requireAbout, agesOf, mentions, outcomeContradiction, sentencesAround, yearsNamed} from './meaning.js';
import {CLOSENESS_ACTS, caredFor, closenessView, confirmCloseness} from './courtship.js';
import {PENDING, keptDelta, obligationsView, upstream} from './obligations.js';
import {deliverTo} from './mutual.js';
import {elapsedMs, epochMs, nowMs} from './time.js';
/** Кто мог воспринять ход: был рядом, не скрыт и в сознании именно тогда, а не сейчас. */
const aware = t => (t.present ?? []).filter(x => !(t.senseless ?? []).includes(x) && !(t.asleep ?? []).includes(x));

const op = {operation_id: id};
const uni = {universe_id: id};
const rev = {expected_revision: int(0, 1e9)};
// v3.4: proposition — формальная запись установленного факта (подтверждает этапы целей NPC); только для kind=fact.
const canonEntry = obj({id, text: str(2000, 1), kind: oneOf(['fact', 'assumption', 'unknown']), holder: id, about: arr(id, 20), proposition: propositionSchema}, ['id', 'text', 'kind']);
// v3.4: цель NPC, установленная в игре (он сам сказал, чего хочет), — с формальным проектом.
// Начальные знания NPC при импорте: что конкретный NPC знает к началу истории. Становится его собственной памятью
// (тем же путём, что наблюдение мира); другим NPC и рассказчику в игре не раскрывается.
const knowledgeSpec = obj({npc: id, proposition: propositionSchema, circumstances: str(1000), reliability: num(0.05, 0.98)}, ['npc', 'proposition']);
const goalSpec = obj({npc: id, id, text: str(300, 1), priority: int(1, 5), aim: aimSchema}, ['npc', 'id', 'text', 'priority', 'aim']);

export function liteToolDefs({sceneSchema}) {
  const universeSpec = obj({universe_id: id, title: str(200, 1), mode: oneOf(['standard', 'strict']), profile: oneOf(['lite']),
    calendar: obj({start: str(16, 16)}, ['start']), sandbox: bool, genre: str(200), rules: oneOf(RULES)}, ['universe_id', 'title', 'calendar']);
  return [
    ['get_constitution', 'rules.read', obj({article_id: str(8, 2), include_text: bool, universe_id: id}), false,
      'Конституция «Живого мира»: полный авторский текст статей, версия, хеш и честный уровень исполнения каждой статьи. Вызывайте в начале каждого нового чата. Конституция одна на все игры: universe_id можно не передавать (принимается и не влияет).'],
    ['get_constitution_coverage', 'rules.read', obj({article_id: str(8, 2)}), false,
      'По каждой статье: исполняющий компонент, что обеспечивает код, что проверяет контролёр, что остаётся рассказчику, тесты, мутанты, ограничения, статус.'],
    ['get_constitution_history', 'rules.read', obj({}), false, 'Версии конституции и подписанный журнал поправок.'],
    ['propose_constitution', 'constitution.amend', obj({...op, text: str(400000, 1), note: str(2000)}, ['operation_id', 'text']), true,
      'Только автор: предложить новую редакцию конституции (полный текст). Не действует до утверждения.'],
    ['approve_constitution', 'constitution.amend', obj({...op, version: int(1, 1e6), hash: str(64, 64)}, ['operation_id', 'version', 'hash']), true,
      'Только автор: утвердить предложенную редакцию по хешу. Правила владельцев, противоречащие ей, приостанавливаются с указанием статьи.'],
    ['import_universe', 'universe.create', obj({...op, universe: universeSpec, characters: arr(characterSchema, 200, 1), canon: arr(canonEntry, 2000), scene: sceneSchema,
      knowledge: arr(knowledgeSpec, 2000), places: arr(placeSchema, 200)}, ['operation_id', 'universe', 'characters']), true,
      'Создать новую отдельную игру «Живой мир Lite» целиком: universe (universe_id — новый, title — название, calendar.start — игровые дата и время ГГГГ-ММ-ДДTЧЧ:ММ, genre; rules по умолчанию lite-3.4), characters (персонаж игрока и NPC: биография, полная личность, цели, отношения), canon (стартовые обстоятельства), knowledge (что конкретный NPC знает к началу), scene (начальная сцена с местом). Ничего не достраивается: при неполных данных импорт отклоняется целиком со списком недостающего. Существующая вселенная не перезаписывается; рассказчику — без совпадения названия с уже доступной игрой. Повтор с тем же operation_id не создаёт второй мир.'],
    ['record_canon', 'turn.narrate', obj({...op, ...uni, ...rev, entry: canonEntry, turn_id: id, quote: str(2000, 1), goal: goalSpec, adulthood: obj({character: id, age: int(0, 150)}, ['character', 'age'])}, ['operation_id', 'universe_id', 'expected_revision', 'entry', 'turn_id', 'quote']), true,
      'Рассказчик: занести в канон то, что установлено сохранённым ходом (цитата из его текста обязательна). Существующие записи рассказчик не меняет. v3.4: entry.proposition — формальная запись факта; goal — цель NPC, которую он сам высказал в этом ходе, с проектом aim (этапы и требования: help, relation, knowledge, effort, confirmed). v3.6: adulthood — установленный в этом ходе возраст персонажа: число лет должно быть названо в цитате (для NPC — в повествовании, а не в словах игрока). Возраст не додумывается и по косвенным признакам не выводится; установленный раньше не меняется.'],
    ['amend_canon', 'canon.amend', obj({...op, ...uni, ...rev, entry_id: id, text: str(2000, 1), kind: oneOf(['fact', 'assumption', 'unknown']), reason: str(2000, 1)},
      ['operation_id', 'universe_id', 'expected_revision', 'entry_id', 'reason']), true,
      'Только по авторскому распоряжению (владелец): изменить запись канона. Прежняя редакция сохраняется в истории.'],
    ['get_canon', 'read.public', obj({...uni, about: id, query: str(200, 1), limit: int(1, 500)}, ['universe_id']), false,
      'Установленный канон: факты, предположения персонажей (с указанием чьи) и явно неизвестное.'],
    ['get_game_brief', 'read.public', obj({...uni}, ['universe_id']), false,
      'Возобновление игры в новом чате: название, конституция (уровни исполнения), дата, время, место, сцена, последние ходы, канон, входящие обращения NPC.'],
    ['rewrite_narration', 'turn.narrate', obj({...op, ...uni, ...rev, turn_id: id, narration: str(200000, 1),
      reaction_spans: {type: 'object', properties: {}, required: [], additionalProperties: str(5000), maxProperties: 200}},
      ['operation_id', 'universe_id', 'expected_revision', 'turn_id', 'narration', 'reaction_spans']), true,
      'Игрок написал «перепиши» (или указал, что срезаны его действия или слова): новая редакция последнего сохранённого хода. Последствия, канон и игровое время не меняются; проверки те же, что для обычного ответа.'],
    ['upgrade_rules', 'universe.manage', obj({...op, ...uni, ...rev, rules: oneOf([RULES_V34])}, ['operation_id', 'universe_id', 'expected_revision', 'rules']), true,
      'Только владелец: добровольно перевести вселенную Lite на правила v3.4 (присутствие и занятость NPC, жизненный цикл намерений, цели-проекты, обмен сведениями, инициатива в сцене). Прошлое не пересчитывается; обратного перевода нет — для отката восстановите резервную копию.'],
    ['mark_contact', 'turn.narrate', obj({...op, ...uni, ...rev, intention_id: id, outcome: oneOf(['delivered', 'expired', 'attempted', 'answered'])}, ['operation_id', 'universe_id', 'expected_revision', 'intention_id', 'outcome']), true,
      'Рассказчик: обращение NPC к игроку (сообщение, приглашение, претензия) показано в игре или потеряло смысл. Lite v3.5: отмечайте после сохранения хода, в котором оно показано (при незавершённом ходе — TURN_PENDING). '
      + 'Lite v3.6: attempted — попытка не дошла (не взял трубку, не застал), обращение остаётся; delivered — дошло; answered — игрок ответил на доставленное.'],
    ['record_outcome', 'turn.narrate', obj({...op, ...uni, ...rev, deed_id: id, obligation_id: id, closeness_id: id, outcome: oneOf(['succeeded', 'failed', 'discovered', 'fulfilled', 'partial', 'impossible', 'cancelled', 'happened']), turn_id: id, quote: str(2000, 1), link: str(500, 10)},
      ['operation_id', 'universe_id', 'expected_revision', 'outcome', 'turn_id', 'quote']), true,
      'Lite v3.6: подтвердить исход попытки (deed_id: succeeded|failed; discovered — тот, кому помогли тайно, обнаружил результат, но не знает, кто это сделал) или обязательства (obligation_id: fulfilled|partial|impossible|cancelled) тем, что произошло в сохранённом ходе (quote — дословно из повествования этого хода, не из слов персонажа о себе). Слова «я спас» или «сделал» исходом не являются. Цитата должна быть об этом же деле: общее слово с ним или имя того, кого оно касалось; если связь видна лишь из смысла, объясните её в link — объяснение сохраняется. Кто помог, узнают только видевшие сам поступок. Обещание передать сообщение исполняет только передача получателю в его присутствии. closeness_id: happened|cancelled — принятое свидание или близость состоялись (достаточно краткой фразы с переходом за кадр; цитата не сохраняется, подробности не нужны) либо не состоялись.']
  ];
}

/** Прямо ли названо, что этому человеку столько лет. who — персонаж; everyone — все известные: чужое имя рядом не даёт спутать, кому. */
export const ageStated = (quote, age, who, everyone = []) => agesOf(quote, who, everyone).includes(age);

/** Сводка конституции для игрового контекста: статья, заголовок, честный уровень исполнения, обязанность рассказчика. */
// Что NPC делает открыто; причины (чувства, сведения, сомнения) рассказчику не раскрываются.
const CONTACT_HINTS = {
  invite: 'зовёт куда-нибудь или предлагает встретиться', message: 'пишет или передаёт весточку', call: 'звонит',
  confront: 'хочет высказать претензию', apologize: 'хочет извиниться', reconcile: 'делает первый шаг к примирению',
  confess: 'хочет сказать о своих чувствах', date: 'зовёт провести время вдвоём (отвечает игрок)', end_relationship: 'сообщает, что больше не хочет продолжать отношения',
  small_talk: 'заговаривает о чём-то обыденном (только в этой сцене)',
  thank: 'благодарит за сделанное', offer_help: 'предлагает помощь в ответ на добро', care: 'справляется о самочувствии, предлагает проведать',
  worry: 'беспокоится: ждал(а), а вас нет', remind: 'напоминает об обещанном', ask_explanation: 'спрашивает, почему обещанное не сделано'
};

export function constitutionSummary(constitution) {
  if (!constitution) return null;
  const reg = enforcementRegistry();
  return {version: constitution.version, hash: constitution.hash, title: constitution.title, principle: constitution.principle?.text.trim() ?? null,
    levels: LEVELS,
    articles: constitution.articles.map(a => {
      const e = reg.articles[a.id];
      const fresh = e && e.text_hash === hashOf(a.text);
      return {id: a.id, title: a.title, level: fresh ? e.level : 'instruction', narrator: fresh ? e.narrator : 'Исполнение этой редакции статьи ещё не размечено: соблюдайте её как инструкцию.',
        ...(fresh ? {} : {enforcement_review_required: true})};
    })};
}

/** Краткая ссылка на конституцию для каждого хода: версия, хеш и уровень каждой статьи. */
export function constitutionBrief(constitution) {
  const s = constitutionSummary(constitution);
  return s && {version: s.version, hash: s.hash, levels: s.levels, articles: s.articles.map(a => ({id: a.id, level: a.level, ...(a.enforcement_review_required ? {enforcement_review_required: true} : {})})),
    full: 'get_constitution — полный текст и пояснения для рассказчика'};
}

/** Статьи, которые в обычном режиме никто не проверил: уровень «контролёр» без вердикта и «только инструкция». */
export function constitutionUnverifiedList(constitution) {
  if (!constitution) return [];
  const reg = enforcementRegistry();
  return constitution.articles.map(a => {
    const e = reg.articles[a.id];
    const level = e && e.text_hash === hashOf(a.text) ? e.level : 'instruction';
    return {article: a.id, title: a.title, level};
  }).filter(x => x.level !== 'code');
}

export function controllerChecklist(constitution) {
  if (!constitution) return [];
  const reg = enforcementRegistry();
  return constitution.articles.filter(a => reg.articles[a.id]?.text_hash === hashOf(a.text) && reg.articles[a.id].controller)
    .map(a => ({id: `constitution:${a.id}`, kind: 'constitution', article: a.id, question: `Статья ${a.number} «${a.title}»: ${reg.articles[a.id].controller}`}));
}

export const liteHandlers = {
  isLite(state) { return state.profile === 'lite'; },

  t_get_constitution(principal, input) {
    const c = this.constitution.current();
    if (!c) return {adopted: false, note: 'Конституция ещё не принята автором.'};
    const summary = constitutionSummary(c);
    const include = input.include_text !== false;
    const articles = c.articles.filter(a => !input.article_id || a.id === input.article_id).map(a => ({
      ...summary.articles.find(x => x.id === a.id), number: a.number, ...(include ? {text: a.text} : {})}));
    if (input.article_id && !articles.length) fail('NOT_FOUND', `Статьи ${input.article_id} нет.`);
    return {adopted: true, version: c.version, hash: c.hash, title: c.title, ...(include ? {preamble: c.preamble, principle: c.principle?.text ?? null} : {}),
      levels: LEVELS, articles,
      note: 'Уровень исполнения указан честно: «только инструкция» означает, что код этого не проверяет. Конституция не служит обходу ограничений подключённой языковой модели.'};
  },
  t_get_constitution_coverage(principal, input) {
    const c = this.constitution.current() ?? fail('NOT_FOUND', 'Конституция не принята.');
    const reg = enforcementRegistry();
    const rows = c.articles.filter(a => !input.article_id || a.id === input.article_id).map(a => {
      const e = reg.articles[a.id];
      if (!e || e.text_hash !== hashOf(a.text)) return {id: a.id, title: a.title, level: 'instruction', status: 'исполнение этой редакции не размечено', enforcement_review_required: true};
      return {id: a.id, title: a.title, level: e.level, level_label: LEVELS[e.level], components: e.components, code: e.code, controller: e.controller,
        narrator: e.narrator, tests: e.tests, mutants: e.mutants, limits: e.limits, status: e.status};
    });
    const counts = Object.fromEntries(Object.keys(LEVELS).map(k => [k, rows.filter(r => r.level === k).length]));
    return {version: c.version, hash: c.hash, counts, articles: rows};
  },
  t_get_constitution_history() { return this.constitution.history(); },
  t_propose_constitution(principal, input) { return this.constitution.propose({principal, text: input.text, note: input.note ?? ''}); },
  t_approve_constitution(principal, input) {
    const res = this.constitution.approve({principal, version: input.version, hash: input.hash});
    return {...res, ...this.rules.reconcileWithConstitution(principal, this.constitution.current())};
  },

  t_import_universe(principal, input) {
    const spec = input.universe;
    if (!this.constitution.current()) fail('CONSTITUTION_NOT_ADOPTED', 'Режим «Живой мир Lite» требует принятой автором конституции.');
    parseStart(spec.calendar.start);
    // Сначала проверяется всё, затем создаётся: при любой неполноте вселенная не создаётся вовсе.
    const problems = [];
    const ids = new Set(input.characters.map(c => c.id));
    if (ids.size !== input.characters.length) problems.push('повторяющиеся id персонажей');
    for (const c of input.characters) {
      try { validateCharacter(c); } catch (e) { problems.push(`${c.id}: ${e.message}`); }
      if (v36Fields(c).length && !isV36(spec)) problems.push(`${c.id}: поля и виды поступков ${v36Fields(c).join(', ')} — правила lite-3.6`);
      if (c.kind === 'npc' && !c.personality) problems.push(`${c.id}: не задана личность (значения не придумываются)`);
      for (const other of Object.keys(c.relations ?? {})) if (!ids.has(other)) problems.push(`${c.id}: отношения к неизвестному персонажу ${other}`);
      for (const a of c.personality?.attachments ?? []) if (!ids.has(a.to)) problems.push(`${c.id}: привязанность к неизвестному персонажу ${a.to}`);
      for (const g of c.personality?.goals ?? []) if (g.aim) problems.push(...aimProblems(g.aim, ids).map(x => `${c.id}, цель ${g.id}: ${x}`));
    }
    for (const e of input.canon ?? []) {
      for (const x of [...(e.about ?? []), ...(e.holder ? [e.holder] : [])]) if (!ids.has(x)) problems.push(`канон ${e.id}: неизвестный персонаж ${x}`);
      if (e.kind === 'assumption' && !e.holder) problems.push(`канон ${e.id}: у предположения должен быть указан носитель (holder)`);
    }
    if (input.scene) for (const p of input.scene.present) if (!ids.has(p.id)) problems.push(`сцена: неизвестный персонаж ${p.id}`);
    if (input.scene && !input.scene.location) problems.push('сцена: нужно место (location)');
    for (const [j, k] of (input.knowledge ?? []).entries()) {
      const c = input.characters.find(x => x.id === k.npc);
      if (!c) problems.push(`знание ${j + 1}: неизвестный персонаж ${k.npc}`);
      else if (k.proposition.good !== undefined && !isV36(spec)) problems.push(`знание ${j + 1}: proposition.good — правила lite-3.6`);
      else if (c.kind !== 'npc') problems.push(`знание ${j + 1}: ${k.npc} — не NPC (знания игрока не моделируются)`);
    }
    // v3.5: стартовые места — только в правилах lite-3.5; связанные NPC — из импортируемых персонажей.
    if (input.places?.length) {
      if (!isV35(spec)) problems.push('места (places) — правила lite-3.5');
      const chars = Object.fromEntries(input.characters.map(c => [c.id, c]));
      const seen = new Set();
      for (const P of input.places) {
        if (seen.has(P.id)) problems.push(`место ${P.id} указано дважды`); seen.add(P.id);
        problems.push(...placeProblems(P, chars, Object.fromEntries(input.places.map(x => [x.id, x])), isV36(spec)).map(x => `место ${P.id}: ${x}`));
      }
    }
    if (problems.length) fail('IMPORT_INCOMPLETE', 'Импорт отклонён целиком: исправьте исходные данные. Отсутствующие сведения не придумываются.', {details: {problems}});
    const created = this.t_create_universe(principal, {universe_id: spec.universe_id, title: spec.title, mode: spec.mode ?? 'standard', profile: 'lite',
      calendar: spec.calendar, ...(spec.sandbox !== undefined ? {sandbox: spec.sandbox} : {}), genre: spec.genre ?? '', ...(spec.rules ? {rules: spec.rules} : {})});
    const u = spec.universe_id;
    const r = () => this.store.universe(u).revision;
    for (const c of input.characters) this.t_upsert_character(principal, {universe_id: u, expected_revision: r(), character: c});
    if (input.canon?.length) this.mutate(principal, {universe_id: u, expected_revision: r()}, (state, emit) => {
      for (const e of input.canon) emit('canon_recorded', {entry: {...e, about: e.about ?? []}, source: {type: 'import', by: principal.id}});
      return {};
    });
    for (const k of input.knowledge ?? []) this.t_world_observation(principal, {universe_id: u, expected_revision: r(), npc_ids: [k.npc], proposition: k.proposition,
      circumstances: k.circumstances ?? 'знал(а) до начала истории', ...(k.reliability !== undefined ? {reliability: k.reliability} : {})});
    if (input.places?.length) this.mutate(principal, {universe_id: u, expected_revision: r()}, (state, emit) => {
      for (const P of input.places) emit('place_registered', {place: P, at_ms: nowMs(state), cause: {kind: 'imported', by: principal.id}});
      return {};
    });
    if (input.scene) this.t_set_scene(principal, {universe_id: u, expected_revision: r(), scene: input.scene});
    const st = this.store.universe(u).state;
    return {universe_id: u, title: st.title, rules: st.rules ?? 'lite-3.3', revision: r(), characters: input.characters.length, canon: input.canon?.length ?? 0,
      knowledge: input.knowledge?.length ?? 0, sandbox: !!st.sandbox, created_revision: created.revision};
  },

  t_record_canon(principal, input) {
    return this.mutate(principal, input, (state, emit) => {
      if (!this.isLite(state)) fail('INVALID_STATE', 'Канон ведётся в профиле «Живой мир Lite».');
      const t = state.turns[input.turn_id] ?? fail('TURN_NOT_FOUND', 'Ход не найден.');
      if (t.status !== 'committed') fail('INVALID_STATE', 'Канон фиксирует только то, что установлено сохранённым ходом.');
      const hay = normalizeText(`${t.player_text}\n${t.final.narration}`);
      if (!hay.includes(normalizeText(input.quote))) fail('QUOTE_NOT_IN_SOURCE', 'Цитата не найдена в тексте этого хода: канон опирается на установленное в игре.');
      if ((state.canon ?? []).some(e => e.id === input.entry.id)) fail('CANON_EXISTS', 'Такая запись уже есть; изменить её можно только авторским распоряжением (amend_canon).');
      const e = input.entry;
      for (const x of [...(e.about ?? []), ...(e.holder ? [e.holder] : [])]) if (!state.characters[x]) fail('UNKNOWN_CHARACTER', `Персонаж ${x} не найден.`);
      if (e.kind === 'assumption' && !e.holder) fail('INVALID_INPUT', 'Для предположения укажите, чьё оно (holder).');
      if (e.proposition && e.kind !== 'fact') fail('INVALID_INPUT', 'Формальная запись (proposition) — только у установленного факта (kind=fact).');
      if ((e.proposition || input.goal) && !isV34(state)) fail('INVALID_STATE', 'Формальные факты канона и цели-проекты — правила v3.4 (upgrade_rules).');
      if (input.goal) {
        const npc = state.characters[input.goal.npc];
        if (!npc || npc.kind !== 'npc' || !npc.personality) fail('UNKNOWN_CHARACTER', 'Цель задаётся только NPC с личностью.');
        const problems = aimProblems(input.goal.aim, new Set(Object.keys(state.characters)));
        if (problems.length) fail('INVALID_INPUT', `Цель-проект задана не полностью: ${problems.join('; ')}.`);
      }
      if (isV36(state)) {
        const both = `${t.player_text}\n${t.final.narration}`;
        if (input.goal) requireAbout(state, both, input.quote, input.goal.npc, 'Цель');
        if (e.kind === 'fact' && state.characters[e.proposition?.subject]) {
          requireAbout(state, both, input.quote, e.proposition.subject, 'Факт');
          // Слова персонажа доказывают, что он так сказал, а не что так и есть: врач Вера или нет, из «— Вера врач» не следует.
          if ([...extractSpeech(t.player_text), ...extractSpeech(t.final.narration)].some(s => normalizeText(s).includes(normalizeText(input.quote)))) fail('CLAIM_NOT_FACT', 'Это слова персонажа, а не установленный факт: запишите их как assumption с holder либо возьмите фразу повествования.');
        }
      }
      if (input.adulthood) {
        this.needsV36(state, 'record_canon.adulthood');
        const c = state.characters[input.adulthood.character] ?? fail('UNKNOWN_CHARACTER', 'Персонаж не найден.'), q = normalizeText(input.quote);
        if (e.kind !== 'fact') fail('INVALID_INPUT', 'Возраст устанавливает только запись-факт (kind=fact).');
        // Судится вся фраза повествования, а не вырезанный кусок: «Алла сказала, что Нине тридцать» возраста Аллы не называет.
        if (!yearsNamed(q).includes(input.adulthood.age) || !sentencesAround(t.final.narration, q).some(x => ageStated(x, input.adulthood.age, c, Object.values(state.characters))))
          fail('AGE_NOT_STATED', `Во фразе прямо не сказано, что ${c.name} именно этого возраста («Имя в дательном падеже + N лет», «N-летняя Имя»; местоимение — только если назван один этот человек). Чужие слова, догадки, сравнения, срок работы и возраст другого не подходят: возраст не додумывается.`);
        if (c.kind === 'npc' && normalizeText(t.player_text).includes(q)) fail('AGE_NOT_STATED', 'Возраст NPC не устанавливают слова игрока.');
        if (adulthood(c) !== 'unknown') fail('INVALID_STATE', 'Возраст уже установлен; изменить его может только владелец.');
      }
      emit('canon_recorded', {entry: {...e, about: e.about ?? []}, source: {type: 'turn', turn_id: t.turn_id, quote: input.quote, by: principal.id}});
      if (input.goal) {
        const {npc, ...goal} = input.goal;
        emit('goal_set', {npc, goal, source: {type: 'turn', turn_id: t.turn_id, quote: input.quote, canon: e.id}});
      }
      if (input.adulthood) emit('age_established', {character_id: input.adulthood.character, age: input.adulthood.age, source: {turn_id: t.turn_id, canon: e.id}});
      return {entry_id: e.id, ...(input.adulthood ? {adulthood: input.adulthood.age >= ADULT ? 'adult' : 'minor'} : {}), ...(input.goal ? {goal_id: input.goal.id} : {})};
    });
  },
  t_amend_canon(principal, input) {
    return this.mutate(principal, input, (state, emit) => {
      const e = (state.canon ?? []).find(x => x.id === input.entry_id) ?? fail('NOT_FOUND', 'Записи канона нет.');
      if (input.text === undefined && input.kind === undefined) fail('INVALID_INPUT', 'Укажите новый текст или вид записи.');
      emit('canon_amended', {entry_id: e.id, text: input.text ?? e.text, kind: input.kind ?? e.kind, reason: input.reason, by: principal.id, turn_seq: state.turn_seq});
      return {entry_id: e.id, revision_count: e.history.length + 1};
    });
  },
  t_get_canon(principal, input) {
    const s = this.store.universe(input.universe_id).state;
    let list = s.canon ?? [];
    if (input.about) list = list.filter(e => e.about.includes(input.about) || e.holder === input.about);
    if (input.query) list = list.filter(e => normalizeText(e.text).includes(normalizeText(input.query)));
    const limit = input.limit ?? 100;
    return {total: list.length, entries: list.slice(-limit).map(e => ({id: e.id, text: e.text, kind: e.kind, holder: e.holder ?? null, about: e.about,
      source: e.source.type === 'turn' ? {type: 'turn', turn_id: e.source.turn_id} : {type: e.source.type}, amended: e.history.length > 0}))};
  },

  t_rewrite_narration(principal, input) {
    return this.mutate(principal, input, (state, emit) => {
      if (!this.isLite(state)) fail('INVALID_STATE', 'Переписывание сцены доступно в профиле «Живой мир Lite».');
      this.noPendingTurn(state);
      const t = state.turns[input.turn_id] ?? fail('TURN_NOT_FOUND', 'Ход не найден.');
      const last = state.turn_order.map(x => state.turns[x]).filter(x => x.status === 'committed').at(-1);
      if (t !== last) fail('INVALID_STATE', 'Переписать можно только последний сохранённый ход: более ранние события уже стали каноном.');
      // С v3.2 ход сам занимает время (duration_seconds): сравнивается момент конца хода, а не момент сохранения.
      const endsAt = t.ends_ms ?? null;
      if (endsAt !== null ? (state.clock.social_ms ?? Math.round(state.clock.social_hours * 3_600_000)) !== endsAt : t.committed_hours !== state.clock.social_hours) {
        fail('INVALID_STATE', 'После этого хода уже прошло игровое время: переписывание не должно его откатывать.');
      }
      // Новая редакция описывает тот же ход: строка оформления сверяется с временем начала хода, время не прибавляется.
      const view = t.started_ms !== undefined ? {...state, clock: {...state.clock, social_ms: t.started_ms, social_hours: t.started_ms / 3_600_000}} : state;
      const result = this.evaluateNarration(view, t, input.narration, input.reaction_spans);
      if (!result.passed) return {turn_id: t.turn_id, rewritten: false, violations: result.violations, next: 'Исправьте указанные фрагменты и повторите.'};
      emit('narration_rewritten', {turn_id: t.turn_id, narration: input.narration, reaction_spans: input.reaction_spans, by: principal.id,
        unverified_constitution: result.constitution_unverified?.map(x => x.article) ?? []});
      return {turn_id: t.turn_id, rewritten: true, revision_note: 'Последствия, канон и время не изменены.', constitution_unverified: result.constitution_unverified};
    });
  },

  t_upgrade_rules(principal, input) {
    return this.mutate(principal, input, (state, emit) => {
      if (!this.isLite(state)) fail('INVALID_STATE', 'Версия правил относится к профилю «Живой мир Lite».');
      if (!this.owns(principal, input.universe_id)) this.deny(principal, 'upgrade_rules', 'перевод правил выполняет только владелец вселенной', input.universe_id);
      this.noPendingTurn(state);
      if (isV34(state)) fail('INVALID_STATE', 'Вселенная уже живёт по правилам v3.4.');
      emit('rules_upgraded', {rules: input.rules, at_ms: nowMs(state), from: 'lite-3.3'});
      return {universe_id: input.universe_id, rules: input.rules, note: 'Новые правила действуют с этого момента; прошлые события не пересчитываются.'};
    });
  },

  t_mark_contact(principal, input) {
    return this.mutate(principal, input, (state, emit) => {
      // v3.5 (правка Р11): обращение отмечается после сохранения хода, в котором оно показано.
      if (isV35(state)) this.noPendingTurn(state);
      if (!isV36(state) && ['attempted', 'answered'].includes(input.outcome)) this.needsV36(state, `Отметка ${input.outcome}`);
      const i = state.intentions.find(x => x.id === input.intention_id && x.kind === 'contact_player'
        && (input.outcome === 'answered' ? x.contact_status === 'delivered' : x.status === 'active'))
        ?? fail('NOT_FOUND', input.outcome === 'answered' ? 'Доставленного обращения нет: ответить можно только на то, что дошло.' : 'Активного обращения нет.');
      emit('contact_marked', {intention_id: i.id, outcome: input.outcome, turn_seq: state.turn_seq});
      return {intention_id: i.id, outcome: input.outcome};
    });
  },

  t_record_outcome(principal, input) {
    return this.mutate(principal, input, (state, emit) => {
      this.needsV36(state, 'record_outcome');
      this.noPendingTurn(state);
      if ([input.deed_id, input.obligation_id, input.closeness_id].filter(Boolean).length !== 1) fail('INVALID_INPUT', 'Укажите одно: deed_id, obligation_id или closeness_id.');
      const t = state.turns[input.turn_id] ?? fail('TURN_NOT_FOUND', 'Ход не найден.');
      if (t.status !== 'committed') fail('INVALID_STATE', 'Исход подтверждает только сохранённый ход.');
      const q = normalizeText(input.quote);
      if ([...extractSpeech(t.player_text), ...extractSpeech(t.final.narration)].some(s => normalizeText(s).includes(q)) || TRYING.test(q))
        fail('DEED_NOT_CONFIRMED', 'Цитата — слова персонажа или намерение, а не случившееся: исход они не подтверждают.');
      if (!normalizeText(t.final.narration).includes(q)) fail('QUOTE_NOT_IN_SOURCE', 'Цитаты нет в повествовании этого хода.');
      // Вторая проверка: цитата говорит именно об этом деле и не противоречит заявленному исходу.
      const relevant = (about, whom, actor) => {
        const no = sentencesAround(t.final.narration, q).map(x => supportsResult(x, about, [whom, actor].map(z => state.characters[z]?.name).filter(Boolean), input.deed_id ? input.link : null));
        if (no.every(Boolean)) fail('EVIDENCE_UNRELATED', `Цитата не относится к этому делу: ${no[0]}. Возьмите фразу, где виден сам результат, — или свяжите её с делом в link (для поступка).`);
        const other = aboutSomeoneElse(state, q, whom);
        if (other && !mentions(q, state.characters[actor]?.name ?? '')) fail('EVIDENCE_UNRELATED', `Цитата говорит о другом человеке (${other}).`);
        const why = ['succeeded', 'fulfilled', 'discovered', 'partial'].includes(input.outcome) ? outcomeContradiction(t.final.narration, q, input.outcome) : null;
        if (why) fail('DEED_NOT_CONFIRMED', `Цитата не подтверждает результат: ${why}.`);
      };
      const source = {turn_id: t.turn_id, quote: input.quote, by: principal.id, ...(input.link ? {link: input.link} : {})};
      const witnesses = aware(t).filter(x => state.characters[x]?.kind === 'npc');
      if (input.closeness_id) {
        if (!['happened', 'cancelled'].includes(input.outcome)) fail('INVALID_INPUT', 'Для близости: happened или cancelled.');
        const c = (state.closeness ?? []).find(x => x.id === input.closeness_id && [x.from, x.to].some(z => state.characters[z]?.kind === 'player')) ?? fail('NOT_FOUND', 'Записи о таком шаге нет.');
        if (c.status !== 'accepted') fail('CONSENT_REQUIRED', `Действующего согласия нет (${c.status}): шаг не мог состояться.`);
        if (t.seq < (state.turns[c.turn_id]?.seq ?? 0)) fail('INVALID_INPUT', 'Подтверждающий ход раньше самого согласия.');
        if (![c.from, c.to].every(x => x === t.actor || (t.present ?? []).includes(x))) fail('INVALID_INPUT', 'В этом ходе участники не были вместе.');
        if (c.step === 'intimacy' && t.consequences.scene_seq !== c.scene_seq) fail('CONSENT_REQUIRED', 'Согласие относилось к другой сцене: нужно новое.');
        emit('closeness_confirmed', {closeness_id: c.id, outcome: input.outcome, source: {turn_id: t.turn_id, by: principal.id}, consequences: confirmCloseness({state, seed: this.store.seed(state.id), c, outcome: input.outcome})});
        return {closeness_id: c.id, outcome: input.outcome};
      }
      if (input.deed_id) {
        if (!['succeeded', 'failed', 'discovered'].includes(input.outcome)) fail('INVALID_INPUT', 'Для поступка: succeeded, failed или discovered (получатель обнаружил результат, не зная, кто это сделал).');
        const d = (state.deeds ?? []).find(x => x.id === input.deed_id) ?? fail('NOT_FOUND', 'Поступок не найден.');
        const discovered = input.outcome === 'discovered';
        if (discovered) {
          if (!d.good || !['succeeded', 'partial'].includes(d.outcome)) fail('INVALID_STATE', 'Обнаружить можно только состоявшийся результат: сначала подтвердите исход.');
          if (d.observers.includes(d.beneficiary) || d.found?.[d.beneficiary]) fail('INVALID_STATE', 'Получатель уже знает о результате.');
          if (!witnesses.includes(d.beneficiary) || state.characters[d.beneficiary]?.status !== 'alive') fail('INVALID_INPUT', 'Получателя в этом ходе не было: обнаружить результат он не мог.');
        } else if (!d.good || !['attempted', 'partial'].includes(d.outcome)) fail('INVALID_STATE', `Исход уже известен: ${d.outcome}.`);
        if (d.turn_id && t.seq < state.turns[d.turn_id].seq) fail('INVALID_INPUT', 'Подтверждающий ход раньше самого поступка.');
        relevant([d.quote, d.value, d.circumstances?.quote].filter(Boolean).join(' '), d.beneficiary, d.actor);
        const c = confirmDeed({state, deed: d, outcome: discovered ? d.outcome : input.outcome, witnesses: discovered ? [d.beneficiary] : witnesses});
        const mind = new Mind(state);
        for (const w of c.aware) mind.remember(w, {kind: 'observation', claim: deedClaim(c.deed), source: 'self', reliability: 0.9, circumstances: 'стало ясно, чем кончилось'});
        for (const w of c.found) mind.remember(w, {kind: 'observation', claim: foundClaim(c.deed), source: 'self', reliability: 0.9, circumstances: 'обнаружил(а) результат; кто это сделал — неизвестно'});
        const h = mind.consequences(), felt = caredFor({state, seed: this.store.seed(state.id), id: `${d.id}:cared`, pairs: c.cared.map(x => [x, d.actor])});
        emit('outcome_confirmed', {deed: {id: d.id, outcome: c.deed.outcome, value: c.deed.value}, source, appraisals: c.appraisals,
          ...(discovered ? {discovered: true} : {}), ...(c.found.length ? {found: c.found.map(npc => ({deed_id: d.id, npc, at_ms: epochMs(state) + (t.ends_ms ?? t.started_ms), turn_id: t.turn_id}))} : {}),
          ...(d.turn_id && ['succeeded', 'partial'].includes(c.deed.outcome) ? {settled: {npc: d.beneficiary, subject: d.actor, turn_seq: state.turns[d.turn_id].seq, kind: d.kind}} : {}),
          consequences: {...h, relation_deltas: [...h.relation_deltas, ...c.deltas, ...felt.relation_deltas], intentions: [...h.intentions, ...c.intentions], ...(felt.closeness ? {closeness: felt.closeness} : {})}});
        return {deed_id: d.id, outcome: input.outcome};
      }
      if (!['fulfilled', 'partial', 'impossible', 'cancelled'].includes(input.outcome)) fail('INVALID_INPUT', 'Для обязательства: fulfilled, partial, impossible или cancelled.');
      const o = (state.obligations ?? []).find(x => x.id === input.obligation_id) ?? fail('NOT_FOUND', 'Обязательство не найдено.');
      if (!PENDING.has(o.status)) fail('INVALID_STATE', `Обязательство уже завершено (${o.status}).`);
      if (o.turn_id && t.seq <= state.turns[o.turn_id].seq) fail('INVALID_INPUT', 'Подтверждающий ход должен быть позже обещания.');
      const at = epochMs(state) + (t.ends_ms ?? t.started_ms), knows = aware(t).includes(o.to) && state.characters[o.to]?.status === 'alive';
      const positive = ['fulfilled', 'partial'].includes(input.outcome);
      if (o.kind === 'deliver' && positive) {
        // Передача — это встреча с получателем, который услышал: слов о передаче и чужой уверенности мало.
        const got = aware(t).includes(o.recipient) && state.characters[o.recipient]?.status === 'alive' && (t.actor === o.from || (t.present ?? []).includes(o.from));
        if (!got || input.outcome === 'partial') fail('DELIVERY_REQUIRED', `Обязательство ${o.id} исполняет только передача сообщения получателю (${state.characters[o.recipient]?.name ?? o.recipient}), который рядом и слышит. Обычно это акт deliver_message.`);
      }
      if (positive) relevant([o.what, o.quote].filter(Boolean).join(' '), o.kind === 'deliver' ? o.recipient : o.to, o.from);
      const inTime = o.due_ms === null || at <= o.due_ms + o.window_ms;
      const status = input.outcome === 'fulfilled' && !inTime ? 'fulfilled_late' : input.outcome;
      const part = input.outcome === 'partial' ? (o.status === 'partial' ? 0 : 0.5) : input.outcome === 'fulfilled' ? (o.status === 'partial' ? 0.5 : 1) : 0;
      const d = knows ? keptDelta(state, o, part * (inTime ? 1 : 0.3)) : null;
      const mind = new Mind(state), sent = o.kind === 'deliver' && input.outcome === 'fulfilled';
      if (sent) deliverTo({mind, state, o, messenger: o.from, circumstances: 'передано лично'});
      const heard = sent ? mind.consequences() : null;
      emit('outcome_confirmed', {source, consequences: {...(heard ?? {}), relation_deltas: [...(heard?.relation_deltas ?? []), ...(d ? [d] : [])], obligations: {updates: [...(sent ? upstream(state, o, at, t.turn_id) : []), {id: o.id, status, at_ms: at, turn_id: t.turn_id, note: 'confirmed', result: input.quote, creditor_knows: knows}]}}});
      return {obligation_id: o.id, outcome: status};
    });
  },

  liteContext(state, full, compact = false) {
    const c = this.constitution.current();
    const v35 = isV35(state);
    const at = ms => { const g = gameTime({...state, clock: {...state.clock, social_hours: ms / 3_600_000}}); return `${g.date}, ${g.time}`; };
    const v36 = isV36(state), abs = ms => at(ms - epochMs(state));
    const nameOf = x => state.characters[x]?.name ?? x;
    /** v3.6: о чём обращение — то, что NPC сам знает: за что благодарит, какое обещание помнит. */
    const regarding = i => (state.deeds ?? []).find(d => d.id === i.deed_id)?.value ?? (state.obligations ?? []).find(o => o.id === i.obligation)?.what ?? i.need;
    const contacts = full ? state.intentions.filter(i => i.status === 'active' && i.kind === 'contact_player').map(i => ({
      intention_id: i.id, from: i.npc, from_name: state.characters[i.npc]?.name, to: i.about, mode: i.mode,
      hint: CONTACT_HINTS[i.mode], ...(v36 ? {status: i.contact_status ?? 'planned', ...(regarding(i) ? {regarding: regarding(i)} : {})} : {}),
      // v3.5 (правка Р7): когда обращение появилось и правило содержания. Чувства NPC (основание) по-прежнему скрыты:
      // повод виден только из самого вида обращения (hint).
      ...(v35 ? {...(i.created_ms !== undefined ? {since: at(i.created_ms - epochMs(state))} : {}),
        content: 'текст — только то, что выражает hint, и только сведения, которые этот NPC мог знать к since (не позже); чужого знания и чувств сверх hint не приписывайте'} : {})})) : [];
    // v3.5 (правка Р3): начало диапазона для строки оформления после перемотки — окончание прошлого хода.
    const prev = v35 ? state.turn_order.map(x => state.turns[x]).filter(x => x.status === 'committed' && x.ends_ms !== undefined).at(-1) : null;
    const rangeFrom = prev && elapsedMs(state) - prev.ends_ms >= 5 * 60_000 ? {range_from: at(prev.ends_ms),
      range_hint: 'после перемотки можно «<range_from> – <date>, <time>»; иначе — только текущее время'} : {};
    const here = new Set(state.scene.present.map(p => p.id));
    return {
      profile: 'lite', genre: state.genre ?? '', sandbox: !!state.sandbox,
      game_time: gameTime(state), presentation: {...stampFor(state), ...rangeFrom},
      // Компактно: уровни исполнения статей без пояснений — полный текст и пояснения в get_constitution (читается в начале чата).
      constitution: compact ? constitutionBrief(c) : constitutionSummary(c),
      incoming_contacts: contacts,
      // v3.6: чем кончились недавние обращения; обязательства с участием игрока; поступки игрока без подтверждённого исхода.
      ...(v36 && full ? {
        contact_history: state.intentions.filter(i => i.contact_log && i.status !== 'active' && nowMs(state) - i.contact_log.at(-1).at_ms <= 7 * 24 * 3_600_000).slice(-10)
          .map(i => ({intention_id: i.id, from: i.npc, from_name: nameOf(i.npc), mode: i.mode, status: i.contact_status, at: abs(i.contact_log.at(-1).at_ms)})),
        obligations: obligationsView(state, abs),
        unconfirmed_deeds: (state.deeds ?? []).filter(d => d.good && ['attempted', 'partial'].includes(d.outcome) && state.characters[d.actor]?.kind === 'player').slice(-5)
          .map(d => ({deed_id: d.id, what: d.value, turn_id: d.turn_id}))} : {}),
      // v3.2: длительность хода и смысл строки оформления.
      ...(compact ? {} : {turn_time: {stamp_means: 'начало хода', duration: 'submit_action.duration_seconds (обязательно; 0 — мгновенно; OOC, «перепиши», отозванные и несохранённые ходы времени не занимают)',
        manual: 'advance_time — только время вне хода (перемотка, сон, дорога); время хода туда не добавляйте'}}), // компактно: это есть в инструкции сервера
      // v3.5: фон места — только воспринимаемое персонажем игрока и явное состояние места.
      ...(isV35(state) ? {ambience: ambienceView(state, {full: !compact})} : {}),
      ...(v36 && full ? closenessView(state, abs) : {}),
      // v3.6: пара, которая скрывает отношения, видна не из инструментов, а только из того, что заметят или расскажут.
      present_bonds: (state.bonds ?? []).filter(b => b.status === 'active' && here.has(b.a) && here.has(b.b) && !(v36 && b.secret)).map(b => ({kind: b.kind, a: b.a, b: b.b})),
      canon_recent: (state.canon ?? []).slice(-20).map(e => ({id: e.id, text: e.text, kind: e.kind, holder: e.holder ?? null}))
    };
  },

  t_get_game_brief(principal, input) {
    const s = this.store.universe(input.universe_id).state;
    if (!this.isLite(s)) fail('INVALID_STATE', 'Сводка для возобновления доступна в профиле «Живой мир Lite».');
    const full = this.capsOf(principal).includes('read.full');
    const turns = s.turn_order.map(t => s.turns[t]).filter(t => t.status === 'committed').slice(-3)
      .map(t => ({turn_id: t.turn_id, player_text: t.player_text, narration: t.final.narration}));
    return {
      universe_id: s.id, title: s.title, mode: s.mode, revision: this.store.universe(input.universe_id).revision, turn_seq: s.turn_seq,
      ...this.liteContext(s, full),
      scene: s.scene, present: s.scene.present.map(p => ({...p, ...this.publicView(s, p.id)})),
      pending_turn: s.pending_turn, last_turns: turns, canon_total: (s.canon ?? []).length,
      // v3.5 (правка Р12): кто есть в игре — id для set_scene и get_character (без скрытых сведений и без местонахождения).
      ...(isV35(s) ? {cast: Object.values(s.characters).map(c => ({id: c.id, name: c.name, kind: c.kind, ...(c.status !== 'alive' ? {status: c.status} : {})}))} : {}),
      resume: [
        'Новый чат продолжает ту же игру: состояние хранится на сервере, ничего не придумывайте заново.',
        'Перед первым ответом прочитайте get_constitution (полный текст статей) и этот бриф.',
        'Если есть pending_turn — сначала завершите его (submit_narration или commit_turn с fallback=true).',
        'Каждый игровой ответ начинайте строками из presentation.heading и presentation.stamp.'
      ]
    };
  }
};

