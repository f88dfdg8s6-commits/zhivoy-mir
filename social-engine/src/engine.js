// Фасад Social Engine. Единственная точка входа для MCP, шлюза, CLI и тестов.
// Каждый вызов: проверка схемы → проверка прав по токену (не по заявлению) → транзакция с
// проверкой ревизии и идемпотентностью → события в подписанный журнал → отдельная копия результата.
import {Store} from './store.js';
import {reduce} from './reducer.js';
import {RuleRegistry} from './rules/registry.js';
import {checkAbsentSpeakers, checkReactionSpans, engineChecklist} from './rules/check.js';
import {extractSpeech} from './turn/speech.js';
import {fallbackNarration} from './turn/fallback.js';
import {resolveTurn, validateActs} from './social/resolve.js';
import {advanceTime} from './social/tick.js';
import {activeDecisions, isNpc, relation} from './social/state.js';
import {aimProblems, v36Fields, validateCharacter} from './model/character.js';
import {ACTS_V36, ACT_KINDS} from './model/acts.js';
import {arr, bool, check, id, int, num, obj, oneOf, str} from './schema.js';
import {EngineError, deepFreeze, detached, fail, hashOf, normalizeText, nowIso, seededRandom} from './util.js';
/**
 * Намерение в виде для рассказчика: без основания (basis — чувства и сведения NPC) и без topic — формального
 * предмета подозрения из скрытой гипотезы (найдено при проверке v3.4: topic раскрывал содержание подозрения).
 * Открытое поведение при встрече рассказчик получает в encounter_briefs.
 */
const intentionView = ({basis, topic, ...i}) => i;
/** v3.4: фрагмент целиком лежит внутри непроизнесённого или скрытого текста. */
const isPrivate = (privateText, x) => { const n = normalizeText(x); return n.length > 0 && privateText.some(p => normalizeText(p).includes(n)); };
import {DEED_NOUNS, GOOD_DEEDS, deedClaim, linkClaim, outcomeProblem} from './lite/deeds.js';
import {guardNarration} from './lite/guard.js';
import {examine, replayDifference} from './lite/integrity.js';
import {OBLIGATION_KINDS, commitmentProblems, obligationStep, validateObligationActs} from './lite/obligations.js';
import {deliverTo} from './lite/mutual.js';
import {PRESSURE, closenessProblems, closenessView, validateCloseness} from './lite/courtship.js';
import {STEPS} from './model/acts.js';
import {adulthood} from './model/character.js';
import {narratorSafe, portraitFull, responseOf, stanceView} from './lite/stance.js';
import {characterSchema, personalitySchema} from './model/character.js';
import {CODE_CONDITIONS} from './rules/compile.js';
import {Mind, normalizeCognition} from './cognition/mind.js';

/** Отпечаток текущей интерпретации хода: акты и факты вместе. Утверждение контролёра привязывается к нему. */
const interpretationHash = t => hashOf({acts: t.acts ?? [], facts: t.facts ?? []});
import {cognitionTick} from './cognition/investigate.js';
import {contradicts, propositionSchema, render, sameFact} from './cognition/props.js';
import {audible, perceive} from './social/appraise.js';
import {ConstitutionStore} from './constitution/store.js';
import {constitutionUnverifiedList, controllerChecklist, liteHandlers, liteToolDefs} from './lite/tools.js';
import {RETRO_BACKING_MS, checkPresentation, liteFallback} from './lite/presentation.js';
import {HOUR_MS, advanceLite, elapsedMs, epochMs} from './lite/time.js';
import {goalsView, mayTell, npcNews, sceneLife, sceneReactions, sceneStep, turnCap} from './lite/scene.js';
import {gameTime, parseStart} from './lite/calendar.js';
import {stripOoc} from './lite/ooc.js';
import {mannerOf, manifestationsFor} from './lite/voice.js';
import {memoryView} from './social/memory.js';
import {RULES, RULES_V33, absMs, defaultLiteRules, isV34, isV35, isV36, knownRules} from './lite/rules.js';
import {ambienceReactions, ambienceStep, offscreenEntry, warmExtras} from './lite/ambience.js';
import {worldHandlers, worldToolDefs} from './lite/world-tools.js';
import {injuryClaim, notice, visibleOf} from './lite/appearance.js';
import {WEIGHTY, doubts, replyOf, settle} from './lite/context.js';
import {happened} from './lite/happened.js';
import {leaves, matchViolence, openText, repeatedAct, stays, unfamiliar} from './lite/evidence.js';
import {stems} from './lite/meaning.js';
import {seal} from './lite/fallen.js';
import {FATE, couldFell, fateLine, outcomeView, seenByPresent, turnPerils, witnessFate} from './lite/peril.js';
import {pointOf} from './lite/whereabouts.js';
import {placeHandlers, placeProblems, placeSchema, placeToolDefs} from './lite/places.js';

/** Компактный контекст Lite: сколько символов последних повествований повторять (полный текст уже есть в чате и в get_turn). */
const RECENT_CHARS = 800;
/** Инструменты, после которых сохранённый ход Lite сразу возвращает контекст следующего хода. */
const NEXT_CONTEXT_AFTER = new Set(['submit_narration', 'commit_turn']);
/** Портрет NPC для изображения (манера — отдельным полем manner): вкусы, опасения (fears), привязанности — без числовых параметров расчёта. */
const portraitOf = c => {
  const p = c.personality ?? {};
  return {likes: p.preferences?.likes ?? [], dislikes: p.preferences?.dislikes ?? [],
    fears: (p.fears ?? []).map(f => f.id), attachments: (p.attachments ?? []).map(a => ({to: a.to, kind: a.kind}))};
};

export const ROLES = ['owner', 'narrator', 'controller', 'player', 'server', 'author'];
export const CAPS = deepFreeze({
  owner: ['world.manage', 'read.hidden', 'universe.create', 'universe.manage', 'character.manage', 'character.introduce', 'rules.manage', 'rules.read', 'turn.submit', 'turn.interpret',
    'turn.narrate', 'turn.commit', 'turn.commit_strict', 'turn.review', 'turn.withdraw', 'scene.set', 'time.advance', 'read.full', 'read.public', 'integrity.verify', 'canon.amend', 'place.describe', 'place.amend'],
  // Рассказчик создаёт новые вселенные Lite (universe.create) и вводит в игру новых NPC (character.introduce).
  // Скрытого слоя (read.hidden), правки существующих персонажей (character.manage) и управления вселенной у него нет.
  narrator: ['rules.read', 'turn.submit', 'turn.interpret', 'turn.narrate', 'turn.commit', 'scene.set', 'time.advance', 'read.full', 'read.public',
    'universe.create', 'character.introduce', 'place.describe'],
  controller: ['read.hidden', 'rules.read', 'turn.review', 'read.full', 'read.public', 'integrity.verify'],
  player: ['rules.read', 'turn.submit', 'turn.withdraw', 'read.public'],
  server: ['world.manage', 'rules.read', 'turn.submit', 'turn.interpret', 'turn.narrate', 'turn.commit', 'turn.commit_strict', 'turn.withdraw', 'scene.set', 'time.advance', 'read.full', 'read.public', 'integrity.verify'],
  // Автор конституции: отдельная защищённая роль. Владелец вселенной этого права не получает.
  author: ['constitution.amend', 'rules.read', 'read.public']
});

const op = {operation_id: id};
const uni = {universe_id: id};
const rev = {expected_revision: int(0, 1e9)};
// v3.4: volume — громкость реплики (whisper|quiet|normal|loud); без неё действует прежнее правило слышимости.
const VOLUMES = ['whisper', 'quiet', 'normal', 'loud'];
// v3.6: outcome — исход поступка (нет поля — только попытка); circumstances — подтверждённые обстоятельства с дословной
// цитатой; promise — содержание обещания (для request — о чём просят обязаться); obligation_id — к какому обязательству
// относится акт; interpretation_override — обоснование, почему разбор верен вопреки структурной проверке (в журнал).
const promiseSchema = obj({kind: oneOf(OBLIGATION_KINDS), what: str(300, 1), due_in_minutes: int(1, 525600), window_minutes: int(1, 525600), condition: str(300, 1),
  recipient: id, message: propositionSchema}, ['kind']);
const circumstancesSchema = obj({quote: str(2000, 1), risk: oneOf(['some', 'high']), unwanted: bool, for_gain: bool, unable: bool, harmed: arr(id, 10, 1)}, ['quote']);
// v3.6: шаг близости. unable — участник не в состоянии свободно решать (сон, опьянение, беспамятство): ветка закрыта.
const closenessSchema = obj({step: oneOf(STEPS), proposal_id: id, answer: oneOf(['accept', 'decline', 'unsure']), final: bool, unable: bool});
const actSchema = obj({kind: oneOf(ACT_KINDS), target: id, quote: str(5000, 1), check_success: bool, volume: oneOf(VOLUMES),
  outcome: oneOf(['attempted', 'partial', 'succeeded', 'failed']), circumstances: circumstancesSchema, promise: promiseSchema, closeness: closenessSchema, obligation_id: id,
  interpretation_override: obj({reason: str(1000, 10)}, ['reason'])}, ['kind', 'target', 'quote']);
const sceneSchema = obj({id, title: str(300), publicness: oneOf(['public', 'private']), noise: num(0, 1),
  present: arr(obj({id, distance: oneOf(['near', 'far']), concealed: bool, role: oneOf(['staff', 'guest'])}, ['id', 'distance']), 100), tags: arr(str(60), 20),
  place: str(120, 1), time_slot: str(60, 1), location: str(200, 1),
  // v3.2: явные возможности сцены. Без них движок не придумывает выходов и помощи.
  exits: arr(str(120, 1), 10), help: arr(obj({id, label: str(200, 1)}, ['label']), 10),
  // v3.5: описанное место (реестр мест); в lite-3.5 обязательно. v3.6: помещение внутри описанного места — place_parent; свет — кто что разглядит.
  place_id: id, place_parent: id, light: oneOf(['bright', 'normal', 'dim', 'dark'])}, ['id', 'publicness', 'noise', 'present']);
// traces (только «Живой мир Lite»): следы, которые оставило само действие; улика указывает только на этот факт.
// v3.4: для said — адресат (to) и громкость (volume): тихое слышит адресат и лишь случайно стоящий рядом.
const factSchema = obj({mode: oneOf(['said', 'visible', 'covert']), quote: str(5000, 1), proposition: propositionSchema,
  traces: obj({strength: num(0.05, 0.9), difficulty: num(0, 1), description: str(1000)}, ['strength', 'difficulty']),
  to: id, volume: oneOf(VOLUMES)}, ['mode', 'quote', 'proposition']);
// v3.6: переход внутри хода. quote — дословные слова об уходе: всё до их конца происходит здесь, остальное — уже там.
const moveSchema = obj({quote: str(2000, 1), scene: sceneSchema, travel_minutes: int(0, 1440), acts: arr(actSchema, 30), facts: arr(factSchema, 30), unspoken: arr(str(20000, 1), 50), duration_seconds: int(0, 86400)}, ['quote', 'scene', 'travel_minutes']);
const conditionSchema = obj({kind: oneOf(CODE_CONDITIONS), phrase: str(200, 1), n: int(1, 1e6)}, ['kind']);
const scopeSchema = {type: 'string', maxLength: 120, pattern: '^(global|universe:[A-Za-z0-9_.:-]+)$'};

/** Описание инструментов: имя, право, схема, запись или чтение. MCP строится из этого же списка. */
// v3.5 (правка Р5): introduce_character — пустые списки можно не передавать; недостающие поля перечисляются все сразу.
const INTRO_DEFAULTS = ['beliefs', 'habits', 'fears', 'attachments', 'goals', 'goal_triggers'];
const INTRO_REQUIRED = personalitySchema.required.filter(k => !INTRO_DEFAULTS.includes(k));
const INTRO_CHARACTER = {...characterSchema, properties: {...characterSchema.properties, personality: {...personalitySchema, required: []}}};
export const TOOLS = [
  ['list_universes', 'read.public', obj({}), false, 'Список доступных вселенных.'],
  ['create_universe', 'universe.create', obj({...op, ...uni, title: str(200, 1), mode: oneOf(['standard', 'strict']), profile: oneOf(['engine', 'lite']),
    calendar: obj({start: str(16, 16)}, ['start']), sandbox: bool, genre: str(200), rules: oneOf(RULES), places: arr(placeSchema, 200)}, ['operation_id', 'universe_id', 'title', 'mode']), true,
    'Создать вселенную. strict — повествование публикуется только после проверки независимым контролёром через шлюз. profile=lite — «Живой мир Lite» (конституция, календарь, оформление ответа); sandbox — изолированная тестовая вселенная.'],
  ['upsert_character', 'character.manage', obj({...op, ...uni, ...rev, character: characterSchema}, ['operation_id', 'universe_id', 'expected_revision', 'character']), true,
    'Создать или изменить персонажа. Для NPC обязательна полная индивидуальная личность.'],
  ['introduce_character', 'character.introduce', obj({...op, ...uni, ...rev, character: INTRO_CHARACTER, from_extra: str(160, 1)}, ['operation_id', 'universe_id', 'expected_revision', 'character']), true,
    'Lite: ввести в игру нового NPC, появившегося по ходу истории. Только новый id и только NPC с полной личностью (характер, ценности, цели, отношения к уже известным). Существующих персонажей так изменить нельзя. Новый NPC ничего не знает о прошлом мира: узнаёт только в игре. Чтобы он оказался в сцене — затем set_scene (from_extra — статист уже в сцене). '
    + 'Обязательно в personality: ' + INTRO_REQUIRED.join(', ') + '; списки ' + INTRO_DEFAULTS.join(', ') + ' можно не передавать (будут пустыми). Недостающие поля сервер перечислит все сразу. '
    + 'Минимальный пример: {"id":"lesha","name":"Алексей Гуськов","kind":"npc","personality":{"temperament":{"volatility":0.4,"patience":0.5,"assertiveness":0.3,"warmth":0.5,"impulsivity":0.4},'
    + '"values":[{"id":"own","weight":0.7,"violated_by":["strike"],"upheld_by":["help"]}],"boundaries":[{"id":"body","acts":["strike","shove"],"severity":4,"warnings_before_action":0}],"conflict_tolerance":0.4,'
    + '"preferences":{"likes":[],"dislikes":[]},"reaction_tendencies":{…все виды реакций, 0..1…},"grudge":{"holds":0.5,"forgiveness":0.5,"permanent_on":[]},"plan_flexibility":0.5,'
    + '"restraint":{"physical":0.5},"reputation_sensitivity":0.5,"stranger_baseline":{…все измерения отношения, 0..100…},"cognition":{…}}}.'],
  ['set_character_status', 'character.manage', obj({...op, ...uni, ...rev, character_id: id, status: oneOf(['alive', 'unconscious', 'dead']), reason: str(1000, 1)},
    ['operation_id', 'universe_id', 'expected_revision', 'character_id', 'status', 'reason']), true, 'Изменить статус персонажа (только владелец или доверенный сервер мира).'],
  ['set_scene', 'scene.set', obj({...op, ...uni, ...rev, scene: sceneSchema, returns: arr(obj({id, reason: str(500, 1)}, ['id', 'reason']), 50), travel_minutes: int(1, 1440)}, ['operation_id', 'universe_id', 'expected_revision', 'scene']), true,
    'Задать социальный контекст сцены: кто присутствует, публичность, шум, роли (staff), выходы (exits) и доступная помощь (help). Новая id сцены — смена сцены; устойчивые последствия сохраняются. Персонаж, ушедший из этой же сцены, возвращается только явным returns с причиной (это новое событие). Персонаж игрока тоже должен быть в present (обычно distance=near) — иначе submit_action ответит ACTOR_NOT_PRESENT. travel_minutes (lite-3.5) — дорога в новую сцену: время идёт, спутники — те, кто есть и в текущей, и в новой сцене. Где находятся NPC вне сцены, сервер не ведёт: кого поставить в сцену, решайте по месту, часу, ритму места (associated_npcs) и характеру, а не по желанию игрока.'],
  ['get_turn_context', 'read.public', obj({...uni, detail: oneOf(['compact', 'full'])}, ['universe_id']), false,
    'Первый вызов на ход: сцена, ревизия, действующие правила (обязательны), состояние присутствующих NPC. Lite: по умолчанию компактно (detail=compact) — память NPC только помнящаяся и значимая, портрет вместо числовой личности, конституция — уровни статей (полный текст — get_constitution, полная карточка — get_character); detail=full — всё целиком.'],
  ['submit_action', 'turn.submit', obj({...op, ...uni, ...rev, turn_id: id, actor_id: id, player_text: str(100000, 1), acts: arr(actSchema, 30), facts: arr(factSchema, 30), extra_speech: arr(str(20000, 1), 50),
    duration_seconds: int(0, 86400), unspoken: arr(str(20000, 1), 50), move: moveSchema, figurative: arr(obj({quote: str(2000, 1), reason: str(1000, 10)}, ['quote', 'reason']), 10), confirm: obj({id: str(40, 5), reply: str(500, 1)}, ['id', 'reply'])},
    ['operation_id', 'universe_id', 'expected_revision', 'turn_id', 'actor_id', 'player_text', 'acts']), true,
    'Записать исходный текст действия дословно и его интерпретацию. Каждый акт ссылается на дословный фрагмент текста. Мысли, личные заметки, непроизнесённое — в unspoken (дословные фрагменты): они не становятся речью и никому не слышны; цитаты скрытых фактов (covert) тоже не считаются речью. Тихая речь — volume (whisper|quiet) у акта или факта said с адресатом. В обычном режиме сервер сразу рассчитывает и запечатывает реакции NPC. Lite: duration_seconds (обязательно, 0 — мгновенно) — сколько игрового времени занимает ход; время прибавляется атомарно при сохранении хода и только один раз.'],
  ['review_interpretation', 'turn.review', obj({...op, ...uni, ...rev, turn_id: id, approved: bool, notes: str(2000), interpretation_hash: str(64, 64)}, ['operation_id', 'universe_id', 'expected_revision', 'turn_id', 'approved']), true,
    'Строгий режим: контролёр утверждает или отклоняет интерпретацию до расчёта реакций.'],
  ['revise_interpretation', 'turn.interpret', obj({...op, ...uni, ...rev, turn_id: id, acts: arr(actSchema, 30), facts: arr(factSchema, 30)}, ['operation_id', 'universe_id', 'expected_revision', 'turn_id', 'acts']), true,
    'Исправить отклонённую контролёром интерпретацию (до расчёта реакций). Обязательны и acts, и facts: они целиком заменяют прежние (facts: [] удаляет все факты). Повторно проверяются цитаты, субъект скрытого действия и права.'],
  ['submit_narration', 'turn.narrate', obj({...op, ...uni, ...rev, turn_id: id, narration: str(200000, 1), reaction_spans: {type: 'object', properties: {}, required: [], additionalProperties: str(5000), maxProperties: 200}, commit: bool, detail: oneOf(['compact', 'full']), told: arr(str(120, 1), 10)},
    ['operation_id', 'universe_id', 'expected_revision', 'turn_id', 'narration', 'reaction_spans']), true,
    'Передать повествование на проверку. reaction_spans: для каждой запечатанной реакции — точный фрагмент повествования. commit=true сохраняет ход, если проверка пройдена (обычный режим). Lite v3.4: told — ref из may_tell тех NPC, кто в этом ходе действительно рассказал это игроку (иначе may_tell остаётся лишь возможностью). Lite: после committed=true ответ содержит next_context — контекст следующего хода (get_turn_context вызывать не нужно); пункты llm_checklist и непроверенные статьи — кратко (detail=full — с текстами вопросов).'],
  ['submit_verdict', 'turn.review', obj({...op, ...uni, ...rev, turn_id: id, attempt: int(1, 1000), verdicts: arr(obj({id: str(200, 1), pass: bool, fragment: str(2000), reason: str(2000)}, ['id', 'pass']), 300, 1)},
    ['operation_id', 'universe_id', 'expected_revision', 'turn_id', 'attempt', 'verdicts']), true,
    'Независимый контролёр: вердикты по пунктам проверки, которые код проверить не может.'],
  ['commit_turn', 'turn.commit', obj({...op, ...uni, ...rev, turn_id: id, attempt: int(1, 1000), fallback: bool}, ['operation_id', 'universe_id', 'expected_revision', 'turn_id']), true,
    'Сохранить ход: принятая попытка повествования или серверное резервное повествование (fallback=true). Последствия берутся только из запечатанного расчёта.'],
  ['withdraw_action', 'turn.withdraw', obj({...op, ...uni, ...rev, turn_id: id}, ['operation_id', 'universe_id', 'expected_revision', 'turn_id']), true,
    'Отозвать ещё не рассчитанное действие. После расчёта реакций отзыв невозможен.'],
  ['advance_time', 'time.advance', obj({...op, ...uni, ...rev, hours: num(1 / 3600, 24 * 365)}, ['operation_id', 'universe_id', 'expected_revision', 'hours']), true,
    'Прошло время вне хода (перемотка, сон, дорога): NPC исполняют собственные намерения. Минимум — 1 секунда (1/3600 ч). Время самого хода передавайте в submit_action.duration_seconds, а не здесь: иначе оно будет учтено дважды.'],
  ['get_character', 'read.public', obj({...uni, character_id: id}, ['universe_id', 'character_id']), false, 'Карточка персонажа в объёме, разрешённом роли.'],
  ['get_turn', 'read.public', obj({...uni, turn_id: id}, ['universe_id', 'turn_id']), false, 'Запись хода: стадии, проверки, итог.'],
  ['get_history', 'read.hidden', obj({...uni, after: int(0, 1e9), limit: int(1, 500)}, ['universe_id']), false, 'Журнал событий вселенной.'],
  ['get_violations', 'read.full', obj({...uni}, ['universe_id']), false, 'Журнал нарушений правил повествованием.'],
  ['verify_integrity', 'integrity.verify', obj({...uni}, ['universe_id']), false, 'Проверить подписи журнала и пересчитать состояние из событий.'],
  ['add_world_fact', 'world.manage', obj({...op, ...uni, ...rev, fact_id: id, proposition: propositionSchema, note: str(2000)}, ['operation_id', 'universe_id', 'expected_revision', 'fact_id', 'proposition']), true,
    'Объективный скрытый факт мира (только владелец или доверенный сервер мира). NPC о нём не узнают без игрового источника.'],
  ['add_evidence', 'world.manage', obj({...op, ...uni, ...rev, evidence_id: id, indicates: propositionSchema, strength: num(0.05, 0.98), place: str(120, 1), difficulty: num(0, 1), description: str(1000)},
    ['operation_id', 'universe_id', 'expected_revision', 'evidence_id', 'indicates', 'strength', 'place', 'difficulty']), true,
    'Улика в месте мира: что она указывает, насколько убедительна, как трудно найти. Неизменяема; может вводить в заблуждение.'],
  ['world_observation', 'world.manage', obj({...op, ...uni, ...rev, npc_ids: arr(id, 50, 1), proposition: propositionSchema, circumstances: str(1000), reliability: num(0.05, 0.98)},
    ['operation_id', 'universe_id', 'expected_revision', 'npc_ids', 'proposition']), true,
    'Доверенный слой мира сообщает, что конкретные NPC что-то наблюдали (точка интеграции с World Engine).'],
  ['get_cognition', 'read.hidden', obj({...uni, character_id: id}, ['universe_id']), false,
    'Скрытые воспоминания, гипотезы и расследования NPC (только владелец и контролёр).'],
  ['get_active_rules', 'rules.read', obj({...uni}, ['universe_id']), false, 'Актуальный набор действующих правил вселенной с категориями проверки.'],
  ['list_rules', 'rules.read', obj({scope: scopeSchema, include_inactive: bool}), false, 'Реестр правил.'],
  ['get_rule', 'rules.read', obj({rule_id: id}, ['rule_id']), false, 'Оригинальный текст, версии и история правила.'],
  ['propose_rule', 'rules.manage', obj({...op, scope: scopeSchema, text: str(50000, 1), priority: int(1, 100)}, ['operation_id', 'scope', 'text']), true,
    'Предложить правило текстом. Оно не действует, пока владелец не утвердит интерпретацию.'],
  ['load_rules_document', 'rules.manage', obj({...op, scope: scopeSchema, content: str(200000, 1), format: oneOf(['txt', 'md']), source_name: str(200), priority: int(1, 100)}, ['operation_id', 'scope', 'content', 'format']), true,
    'Загрузить TXT/MD-документ с правилами: каждый пункт становится отдельным правилом на утверждение.'],
  ['approve_rule', 'rules.manage', obj({...op, rule_id: id, version: int(1, 1e6), interpretation_hash: str(64, 64), acknowledge_conflicts: bool, category_override: oneOf(['code', 'llm', 'artistic']), conditions: arr(conditionSchema, 20, 1)},
    ['operation_id', 'rule_id', 'version', 'interpretation_hash']), true, 'Владелец утверждает интерпретацию версии правила; правило начинает действовать со следующего хода.'],
  ['reject_rule', 'rules.manage', obj({...op, rule_id: id, version: int(1, 1e6), reason: str(2000)}, ['operation_id', 'rule_id', 'version']), true, 'Отклонить интерпретацию версии правила.'],
  ['edit_rule', 'rules.manage', obj({...op, rule_id: id, text: str(50000, 1), priority: int(1, 100)}, ['operation_id', 'rule_id', 'text']), true, 'Новая версия правила (требует утверждения; прежняя действует до него).'],
  ['set_rule_status', 'rules.manage', obj({...op, rule_id: id, action: oneOf(['disable', 'enable', 'archive', 'restore']), reason: str(2000)}, ['operation_id', 'rule_id', 'action']), true,
    'Отключить, включить, архивировать или восстановить правило. Только владелец.'],
  ...liteToolDefs({sceneSchema}),
  ...placeToolDefs(),
  ...worldToolDefs()
].map(([name, cap, schema, write, description]) => deepFreeze({name, cap, schema, write, description}));
Object.freeze(TOOLS);
const TOOL_MAP = new Map(TOOLS.map(t => [t.name, t]));

/** Названия игр сравниваются без учёта регистра, ё/е, кавычек и лишних пробелов. */
const sameTitle = (a, b) => { const n = x => String(x).toLowerCase().replace(/ё/g, 'е').replace(/[«»"'„“”]/g, '').replace(/\s+/g, ' ').trim(); return n(a) === n(b); };

/** Намерения, которые рассказчик раскрывает сценой, а не отпиской: предупредить своих, отомстить, потребовать объяснений. */
const DEPTH_INTENTIONS = new Set(['warn_others', 'retaliate', 'confront_later', 'complain_to_authority']);
/**
 * v3.5 (правки Р1, Р2 и требование глубины): что сервер сам записал как сведение о поступке и как изображать
 * нападение и сработавшие намерения. Только для lite-3.5.
 */
function narrationDepth(c, state) {
  const out = {span_rule: 'фрагмент reaction_spans — дословный кусок вашего текста, где персонаж назван (имя или его часть) и показана его реакция'};
  if (c.deeds?.length) {
    const seen = [...new Map(c.deeds.map(d => [d.target, deedValue(d, state.characters[d.target]?.name ?? d.target)])).values()];
    out.deeds_recorded = {values: seen, note: 'сервер сам записал этот поступок пострадавшему и тем, кто его видел; в facts его не дублируйте — дальше он расходится слухами по характерам'};
  }
  // v3.6: поступки, записанные сервером, их исход и видимый отклик того, кому помогли (словами, без оценок).
  const deeds = (c.deeds36?.records ?? []).filter(d => d.good || d.kind === 'refuse_help');
  if (deeds.length) out.good_deeds = {list: deeds.map(d => {
    const response = responseOf(c.deeds36.appraisals.find(a => a.deed_id === d.id && a.npc === d.beneficiary)?.label);
    return {deed_id: d.id, what: d.value, outcome: d.outcome, ...(response ? {response: `${state.characters[d.beneficiary]?.name}: ${response}`} : {})};
  }), note: 'сервер сам записал поступок тем, кто его видел; в facts не дублируйте. attempted — результата ещё нет: не пишите, что помощь удалась; исход подтверждает record_outcome по сохранённому ходу'};
  const grave = (c.deeds ?? []).some(d => d.level >= 2) || (c.intentions ?? []).some(i => DEPTH_INTENTIONS.has(i.kind));
  if (grave) out.depth = 'Нападение (A2/A3) или сработавшее намерение (предупредить своих, отомстить, потребовать объяснений): не отделывайтесь парой сухих строк. '
    + 'Покажите физику (удар, боль, дыхание, следы, расстояние между людьми), эмоциональное напряжение каждого, кто реагирует, и живые последствия в окружении — '
    + 'кто замер, кто отводит глаза, кто уходит, что меняется в месте. Исход за игрока не досочиняйте; будущие действия NPC — только по намерениям из ответа.';
  return out;
}
/** v3.5, правка В1: каноническое название поступка для сведения — по самому тяжёлому акту. */
const deedValue = (d, targetName) => `${DEED_NOUNS[d.kind] ?? d.kind} — ${targetName}`.slice(0, 120);

export class SocialEngine {
  constructor({store}) {
    this.store = store;
    this.rules = new RuleRegistry(store);
    this.constitution = new ConstitutionStore(store);
    this.rules.constitution = this.constitution;
  }
  capsOf(principal) { return CAPS[principal.role] ?? []; }
  /** Доступ к вселенной: список, «*» или «sandbox» (только изолированные тестовые вселенные). */
  canSee(principal, universeId) {
    if (principal.universes === '*') return true;
    if (principal.universes === 'sandbox') return !!this.store.universe(universeId)?.state.sandbox;
    return Array.isArray(principal.universes) && principal.universes.includes(universeId);
  }
  static open(path, opts) { return new SocialEngine({store: new Store(path, opts)}); }
  close() { this.store.close(); }

  authenticate(token) {
    const p = this.store.principalByToken(token);
    if (!p) fail('UNAUTHENTICATED', 'Неизвестный или отозванный токен.');
    return Object.freeze(p);
  }
  createPrincipal(spec) {
    if (!ROLES.includes(spec.role)) fail('INVALID_INPUT', 'Неизвестная роль.');
    return this.store.addPrincipal(spec);
  }

  /** Главный вход: principal определяется только токеном, а не параметрами запроса. */
  call(principal, name, input = {}) {
    try { return this.dispatch(principal, name, input); }
    catch (e) {
      if (e?.security) this.store.security(e.security.principal, e.security.action, e.security.target, e.security.reason);
      throw e;
    }
  }
  dispatch(principal, name, input) {
    const tool = TOOL_MAP.get(name);
    if (!tool) fail('UNKNOWN_TOOL', `Неизвестный инструмент ${name}.`);
    if (!principal || !ROLES.includes(principal.role)) fail('UNAUTHENTICATED', 'Нет подтверждённой роли.');
    check(input, tool.schema, name);
    if (!CAPS[principal.role].includes(tool.cap)) this.deny(principal, name, `роль ${principal.role} не имеет права ${tool.cap}`);
    if (input.universe_id && name !== 'create_universe') this.requireAccess(principal, input.universe_id, name);
    const handler = this['t_' + name].bind(this);
    // v3.6: последний рубеж — ни один ответ без права read.hidden не несёт чисел отношений (в том числе повтор операции).
    const safe = r => this.hidesNumbers(principal, input.universe_id) ? narratorSafe(r) : r;
    if (!tool.write) return detached(safe(handler(principal, input)));
    const result = this.idempotent(principal, name, input, () => handler(principal, input));
    // Lite: после сохранения хода сразу отдаём контекст следующего — на ход нужно на один вызов меньше.
    // Это чтение текущего состояния после записи; в журнал операции оно не входит.
    if (result?.committed && NEXT_CONTEXT_AFTER.has(name) && this.isLite(this.store.universe(input.universe_id).state)) {
      return detached(safe({...result, next_context: this.t_get_turn_context(principal, {universe_id: input.universe_id})}));
    }
    return detached(safe(result));
  }
  /** v3.6: числа отношений — только диагностика (read.hidden); остальным — наблюдаемое поведение. */
  hidesNumbers(principal, universeId) {
    if (!universeId || CAPS[principal.role].includes('read.hidden')) return false;
    return isV36(this.store.universe(universeId)?.state);
  }

  deny(principal, action, reason, target) {
    // Запись в журнал безопасности делается вне транзакции (в call), чтобы откат её не стёр.
    const err = new EngineError('FORBIDDEN', `Недостаточно прав: ${reason}.`);
    err.security = {principal, action, target: target ?? null, reason};
    throw err;
  }
  requireAccess(principal, universeId, action) {
    const u = this.store.universe(universeId);
    if (!u) fail('UNIVERSE_NOT_FOUND', `Вселенная ${universeId} не найдена.`);
    if (!this.canSee(principal, universeId)) this.deny(principal, action, 'нет доступа к вселенной', universeId);
    // Правила новее этой сборки: не толкуем их по-старому и ничего не пишем — нужна сборка, которая их знает.
    if (!knownRules(u.state)) fail('RULES_UNSUPPORTED', `Вселенная ${universeId} живёт по правилам ${u.state.rules}: эта сборка их не знает. Откройте её сборкой, которая их поддерживает; данные не изменены.`, {details: {rules: u.state.rules, supported: RULES}});
    return u;
  }
  idempotent(principal, name, input, fn) {
    const requestHash = hashOf({name, input});
    const prior = this.store.idem(principal.id, input.operation_id);
    if (prior) {
      if (prior.request_hash !== requestHash) fail('IDEMPOTENCY_CONFLICT', 'Этот operation_id уже использован с другими данными.');
      return {...JSON.parse(prior.response_json), replayed: true};
    }
    return this.store.tx(() => {
      const again = this.store.idem(principal.id, input.operation_id);
      if (again) return {...JSON.parse(again.response_json), replayed: true};
      const result = fn();
      this.store.putIdem(principal.id, input.operation_id, requestHash, result);
      return result;
    });
  }
  /** Изменение вселенной: проверка ревизии, события через редьюсер, подписанная запись. */
  mutate(principal, input, fn) {
    const u = this.store.universe(input.universe_id);
    if (input.expected_revision !== u.revision) {
      fail('REVISION_CONFLICT', `Ожидалась ревизия ${input.expected_revision}, текущая ${u.revision}.`, {technical: true, retryable: true, details: {current_revision: u.revision}});
    }
    const work = u.state;
    const events = [];
    const emit = (type, payload) => { events.push({type, payload}); reduce(work, {type, payload}); };
    const result = fn(work, emit, u);
    if (!events.length) return {...result, revision: u.revision};
    const revision = this.store.append(input.universe_id, {expectedRevision: u.revision, events, state: work, stateHash: hashOf(work), principal});
    return {...result, revision};
  }
  owns(principal, universeId) {
    return principal.role === 'owner' && this.canSee(principal, universeId);
  }
  noPendingTurn(state) {
    if (state.pending_turn) fail('TURN_PENDING', `Сначала завершите ход ${state.pending_turn}.`, {technical: true, details: {pending_turn: state.pending_turn}});
  }

  // ---------- Вселенные и персонажи ----------
  t_list_universes(principal) {
    return {universes: this.store.universeIds().filter(u => this.canSee(principal, u))
      .map(id => { const u = this.store.universe(id), s = u.state;
        if (!knownRules(s)) return {id, title: s.title, rules: s.rules, unsupported: true};
        return {id, title: s.title, mode: s.mode, revision: u.revision,
        ...(s.profile ? {profile: s.profile, sandbox: !!s.sandbox} : {}),
        // Lite: чтобы выбрать игру в новом чате — жанр, правила, игровая дата, место и число сыгранных ходов.
        ...(this.isLite(s) ? {genre: s.genre, rules: s.rules ?? 'lite-3.3', game_time: (({date, time}) => `${date}, ${time}`)(gameTime(s)),
          location: s.scene?.location ?? null, turns: s.turn_order.filter(t => s.turns[t].status === 'committed').length} : {})}; })};
  }
  t_create_universe(principal, input) {
    if (this.store.universe(input.universe_id)) fail('UNIVERSE_EXISTS', 'Вселенная с таким id уже существует: она не перезаписывается. Выберите другой universe_id.');
    // Создание из чата (рассказчик): только «Живой мир Lite» и без совпадения названия с уже доступной игрой.
    const chat = !CAPS[principal.role].includes('universe.manage');
    if (chat && input.profile && input.profile !== 'lite') this.deny(principal, 'create_universe', 'рассказчик создаёт только вселенные «Живой мир Lite»');
    if (chat) {
      const same = this.store.universeIds().filter(u => this.canSee(principal, u)).map(u => ({id: u, title: this.store.universe(u).state.title}))
        .filter(x => sameTitle(x.title, input.title));
      if (same.length) fail('TITLE_EXISTS', `Игра с названием «${input.title}» уже есть. Продолжите её или выберите другое название.`, {details: {existing: same}});
    }
    const lite = input.profile === 'lite' || (chat && !input.profile);
    const sandbox = principal.universes === 'sandbox' || !!input.sandbox;
    if (principal.universes === 'sandbox' && input.sandbox === false) this.deny(principal, 'create_universe', 'тестовый токен создаёт только изолированные вселенные');
    if (!lite && (input.calendar || input.genre)) fail('INVALID_INPUT', 'calendar и genre относятся к профилю lite.');
    if (lite && !input.calendar) fail('INVALID_INPUT', 'Для профиля lite нужен calendar.start (ГГГГ-ММ-ДДTЧЧ:ММ).');
    if (lite) parseStart(input.calendar.start);
    const constitution = lite ? (this.constitution.ref() ?? fail('CONSTITUTION_NOT_ADOPTED', 'Режим «Живой мир Lite» требует принятой автором конституции.')) : null;
    if (!lite && input.rules) fail('INVALID_INPUT', 'rules относится к профилю lite.');
    // v3.4: новые вселенные Lite живут по новым правилам; прежние — только по явному переводу владельцем.
    const rules = lite ? input.rules ?? defaultLiteRules() : null;
    const payload = {id: input.universe_id, title: input.title, mode: input.mode, owner: principal.id, created_at: nowIso(),
      ...(lite ? {profile: 'lite', calendar: {start: input.calendar.start}, genre: input.genre ?? '', constitution} : {}), ...(sandbox ? {sandbox: true} : {}),
      ...(rules && rules !== RULES_V33 ? {rules} : {})};
    let state = reduce({}, {type: 'universe_created', payload});
    const events = [{type: 'universe_created', payload}];
    // v3.5: стартовые места (их репертуар описан при создании игры).
    if (input.places?.length) {
      if (!isV35({rules})) fail('INVALID_INPUT', 'Места (places) — правила lite-3.5; в прежних версиях правил их нет.');
      const ids = new Set();
      for (const P of input.places) {
        if (ids.has(P.id)) fail('INVALID_INPUT', `Место ${P.id} указано дважды.`); ids.add(P.id);
        const problems = placeProblems(P, state.characters, Object.fromEntries(input.places.map(x => [x.id, x])), input.rules === 'lite-3.6');
        if (problems.length) fail('INVALID_INPUT', `Описание места ${P.id} отклонено: ${problems.join('; ')}.`, {details: {problems}});
        const ev = {type: 'place_registered', payload: {place: P, at_ms: absMs(state), cause: {kind: 'created', by: principal.id}}};
        state = reduce(state, ev); events.push(ev);
      }
    }
    const revision = this.store.append(input.universe_id, {expectedRevision: 0, events, state, stateHash: hashOf(state), principal, owner: principal.id});
    this.store.grantUniverse(principal.id, input.universe_id);
    return {universe_id: input.universe_id, revision, ...(rules ? {rules} : {})};
  }
  /** v3.6: виды поступков новых правил в личности, полях актов и сведениях — только в lite-3.6. */
  needsV36(state, what) { if (!isV36(state)) fail('INVALID_INPUT', `${what} — правила lite-3.6; в этой вселенной их нет.`); }
  t_upsert_character(principal, input) {
    const c = validateCharacter(input.character);
    if (v36Fields(c).length) this.needsV36(this.store.universe(input.universe_id).state, `Поля и виды поступков ${v36Fields(c).join(', ')}`);
    return this.mutate(principal, input, (state, emit) => {
      this.noPendingTurn(state);
      emit('character_upserted', {character: c});
      return {character_id: c.id};
    });
  }
  t_introduce_character(principal, input) {
    const s = this.store.universe(input.universe_id).state;
    if (!this.isLite(s)) fail('INVALID_INPUT', 'introduce_character — для вселенных «Живой мир Lite».');
    if (input.character.personality) {
      const p = input.character.personality;
      const missing = INTRO_REQUIRED.filter(k => !Object.hasOwn(p, k));
      if (missing.length) fail('INVALID_INPUT', `character.personality: нет обязательных полей: ${missing.join(', ')}.`, {details: {missing}});
      input = {...input, character: {...input.character, personality: {...Object.fromEntries(INTRO_DEFAULTS.map(k => [k, []])), ...p}}};
      check(input.character, characterSchema, 'character');
    }
    const c = input.character;
    if (c.armed) fail('INVALID_INPUT', 'Оружие (armed) задаётся при создании вселенной или владельцем: новый персонаж не появляется вооружённым по ходу сцены.');
    if (s.characters[c.id]) this.deny(principal, 'introduce_character', `персонаж ${c.id} уже есть; существующих персонажей так изменить нельзя`, input.universe_id);
    if (c.kind !== 'npc') fail('INVALID_INPUT', 'Вводится только NPC: персонаж игрока задаётся при создании вселенной.');
    const known = id => !!s.characters[id] || id === c.id;
    const problems = [
      ...Object.keys(c.relations ?? {}).filter(x => !known(x)).map(x => `отношения к неизвестному персонажу ${x}`),
      ...(c.personality?.attachments ?? []).filter(a => !known(a.to)).map(a => `привязанность к неизвестному персонажу ${a.to}`),
      ...(c.personality?.goals ?? []).flatMap(g => g.aim ? aimProblems(g.aim, new Set([...Object.keys(s.characters), c.id])).map(x => `цель ${g.id}: ${x}`) : [])];
    if (problems.length) fail('INVALID_INPUT', `Новый NPC задан не полностью: ${problems.join('; ')}.`, {details: {problems}});
    // v3.5: статист фона становится полноценным NPC (по действию игрока и решению рассказчика, не движком).
    if (input.from_extra !== undefined) {
      if (!isV35(s)) fail('INVALID_STATE', 'from_extra — правила lite-3.5.');
      const x = (s.ambience?.extras ?? []).find(e => e.id === input.from_extra) ?? fail('INVALID_INPUT', `Статиста ${input.from_extra} сейчас в сцене нет (или он уже стал персонажем).`);
      const character = validateCharacter(c);
      if (v36Fields(c).length) this.needsV36(s, `Поля и виды поступков ${v36Fields(c).join(', ')}`);
      return this.mutate(principal, input, (state, emit) => {
        this.noPendingTurn(state);
        emit('character_upserted', {character: {...character, from_extra: x.id}});
        emit('extra_promoted', {extra_id: x.id, place: s.ambience.place_id, character_id: c.id, joins: {distance: 'near'}}); // правка Р6: остаётся в сцене
        return {character_id: c.id, introduced: true, from_extra: x.id, in_scene: true};
      });
    }
    const res = this.t_upsert_character(principal, input);
    return {...res, introduced: true};
  }
  t_set_character_status(principal, input) {
    return this.mutate(principal, input, (state, emit) => {
      this.noPendingTurn(state);
      if (!state.characters[input.character_id]) fail('UNKNOWN_CHARACTER', 'Персонаж не найден.');
      emit('character_status_set', {character_id: input.character_id, status: input.status, reason: input.reason,
        // v3.6: тело остаётся там, где человек погиб, — иначе узнать об этом было бы не от кого.
        ...(input.status === 'dead' && this.isLite(state) && isV36(state) && state.scene.present.some(p => p.id === input.character_id) ? {body: {harm: 100, at_ms: absMs(state), place_id: state.scene.place_id ?? null, peril: null, slot: gameTime(state).slot, aided: false}} : {})});
      if (this.isLite(state) && isV36(state)) { const seen = seenByPresent(state, input.character_id, input.status, new Mind(state)); if (seen) emit('peril_period', {perils: seen}); }
      return {character_id: input.character_id, status: input.status};
    });
  }
  t_set_scene(principal, input) {
    return this.mutate(principal, input, (state, emit) => { this.noPendingTurn(state); return this.enterScene(state, emit, principal, input); });
  }
  /** Вход в сцену. lenient — вторая часть хода с переходом: тех, кто не мог прийти, просто нет (missing). */
  enterScene(state, emit, principal, input, lenient = false) {
    {
      for (const p of input.scene.present) if (!state.characters[p.id]) fail('UNKNOWN_CHARACTER', `Персонаж ${p.id} не найден.`);
      if (new Set(input.scene.present.map(p => p.id)).size !== input.scene.present.length) fail('INVALID_INPUT', 'Персонаж указан дважды.');
      const changed = input.scene.id !== state.scene.id;
      let scene = {title: '', tags: [], ...input.scene};
      if (this.isLite(state)) {
        if (!scene.location) fail('INVALID_INPUT', 'В «Живом мире Lite» сцена обязана называть место (location): оно входит в обязательную строку оформления.');
        // Место и время наблюдений по умолчанию берутся из сцены и игрового календаря, а не придумываются.
        scene = {...scene, place: scene.place ?? scene.location, time_slot: scene.time_slot ?? gameTime(state).slot};
      } else if (scene.location) fail('INVALID_INPUT', 'location относится к профилю lite.');
      // v3.6: место существует (или вложено в описанное), а люди в нём — те, кто мог здесь оказаться.
      const v36 = this.isLite(state) && isV36(state);
      let missing = [], also = [];
      if (!v36) { if (scene.place_parent || scene.light) this.needsV36(state, 'scene.place_parent, scene.light'); } else {
        // Лежащий без сознания и погибший никуда не переходят: сменой сцены человека не унести из опасности и не перенести в больницу.
        const stuck = lenient ? null : scene.present.find(p => state.characters[p.id].status !== 'alive' && state.bodies?.[p.id] && state.bodies[p.id].place_id !== (scene.place_id ?? null));
        if (stuck) fail('CANNOT_MOVE', `${state.characters[stuck.id].name} ${FATE[state.characters[stuck.id].status]} в другом месте (${state.bodies[stuck.id].place_id ?? 'не описано'}) и сам(а) сюда не попадёт. Переноску раненых сервер не ведёт: сцену можно задать без него(неё) или подождать.`);
        const P = state.places?.[scene.place_id], parent = scene.place_parent;
        if (parent && !state.places?.[parent]) fail('UNKNOWN_PLACE', `Место ${parent} (place_parent) не описано.`);
        if (P && parent && (P.profile.parent ?? null) !== parent) fail('INVALID_INPUT', `Место ${P.id} уже описано и вложено не в ${parent}.`);
        if (scene.place_id && !P && !parent) fail('PLACE_NOT_DESCRIBED', `Место ${scene.place_id} не описано. Комната, квартира, этаж внутри известного места — добавьте scene.place_parent (id этого места), и вход пройдёт сразу; отдельное место — describe_place.`);
        ({present: scene.present, missing} = this.placePeople(state, scene, absMs(state) + (input.travel_minutes ?? 0) * 60_000, lenient));
      }
      // v3.2: ушедший из этой же сцены персонаж не появляется снова «сам собой» — только явным возвращением.
      const away = (state.departures ?? []).filter(d => d.status === 'away');
      for (const r of input.returns ?? []) if (!away.some(d => d.npc === r.id)) fail('INVALID_INPUT', `${r.id} не уходил(а): возвращать некого.`);
      const returning = [];
      for (const d of away) {
        if (!scene.present.some(p => p.id === d.npc)) continue;
        const r = (input.returns ?? []).find(x => x.id === d.npc);
        if (!changed && !r) fail('NPC_DEPARTED', `${state.characters[d.npc]?.name ?? d.npc} ушёл(ушла) из этой сцены. Вернуть персонажа можно только явным returns с причиной.`, {details: {npc: d.npc, because_of: d.because_of}});
        returning.push({npc: d.npc, reason: r?.reason ?? 'появляется в новой сцене', via: r ? 'explicit_return' : 'scene_change'});
      }
      // v3.5, правка А9: дорога занимает время. Прежнее место оставлено в начале пути; в пути — только те, кто идёт
      // вместе (есть и в прежней, и в новой сцене); время идёт как при ожидании; новое место занято с прибытия.
      if (input.travel_minutes !== undefined) {
        if (!this.isLite(state) || !isV35(state)) fail('INVALID_STATE', 'travel_minutes — правила lite-3.5.');
        const together = state.scene.present.filter(p => scene.present.some(q => q.id === p.id)).map(p => ({id: p.id, distance: 'near'}));
        emit('scene_set', {scene: {id: `${scene.id}~travel`, title: 'В пути', tags: [], publicness: scene.publicness ?? 'public', noise: scene.noise ?? 0.3,
          location: `В пути: ${scene.location}`, place: `В пути: ${scene.location}`, time_slot: gameTime(state).slot, present: together, travel: {to: scene.id, minutes: input.travel_minutes}},
        ambience: null});
        this.settleObligations(state, emit); // расстались в начале пути
        advanceLite({state, ms: input.travel_minutes * 60_000, seed: this.store.seed(state.id), emit, wait: true});
        if (this.isLite(state)) scene = {...scene, time_slot: input.scene.time_slot ?? gameTime(state).slot};
      }
      if (v36 && scene.place_id && !state.places?.[scene.place_id]) {
        const up = state.places[scene.place_parent].profile, title = (scene.title || scene.location).slice(0, 120);
        emit('place_registered', {place: {id: scene.place_id, title, kind: 'помещение', parent: scene.place_parent, noise_base: Math.min(up.noise_base, 0.2), rhythm: [{when: '00:00-24:00', busy: 0}], figures: [], happenings: []},
          at_ms: absMs(state), cause: {kind: 'entered', by: principal.id}});
      }
      if (v36) { ({scene, also} = this.addLocals(state, scene)); delete scene.place_parent; }
      let entering;
      if (this.isLite(state) && isV35(state)) {
        if (!scene.place_id) fail('INVALID_INPUT', 'В правилах lite-3.5 сцена ссылается на описанное место: scene.place_id (list_places; новое место — describe_place).');
        // Вход в место: люди восстанавливаются той же функцией времени (без событий и без предыстории); то же место — фон продолжается.
        if (scene.place_id !== state.ambience?.place_id || !state.ambience) {
          const P = state.places?.[scene.place_id];
          const now = absMs(state);
          // Правка А5: при входе сначала разыгрываются минуты отсутствия текущего периода до входа (события — раньше
          // входа; их последствия, например отсутствие постоянного лица, учитываются уже при восстановлении людей).
          const off = P ? offscreenEntry({state, seed: this.store.seed(state.id), placeId: P.id}) : null;
          if (off) emit('offscreen_period', off);
          entering = P ? {place_id: P.id, scene_seq: state.clock.scene_seq + (input.scene.id !== state.scene.id ? 1 : 0), cursor: Math.floor(now / 60_000), seq: state.ambience?.seq ?? 0,
            extras: warmExtras({state, seed: this.store.seed(state.id), place: P, toMs: now}), happenings: [], pending: []} : null;
        }
      }
      emit('scene_set', {scene, ...(entering !== undefined ? {ambience: entering} : {})});
      // Кто ушёл из прежней сцены, а здесь оказался по своим делам, — уже не «ушедший».
      for (const x of also) if (away.some(d => d.npc === x.id)) returning.push({npc: x.id, reason: 'здесь по своим делам', via: 'scene_change'});
      for (const r of returning) emit('npc_returned', r);
      this.settleObligations(state, emit);
      // Присутствие в сцене — наблюдение: кто где был в какое время (если сцена указывает место и время).
      const sc = state.scene;
      if (sc.place && sc.time_slot) {
        const mind = new Mind(state);
        for (const obs of sc.present) {
          for (const other of sc.present) {
            if (other.id === obs.id || other.concealed) continue;
            mind.remember(obs.id, {kind: 'observation', claim: {subject: other.id, predicate: 'location', value: sc.place, slot: sc.time_slot}, source: 'self',
              reliability: obs.distance === 'far' ? 0.8 : 0.9, circumstances: `видел(а) в сцене «${sc.title || sc.id}»`});
          }
        }
        emit('cognition_updated', {consequences: mind.consequences()});
      }
      return {scene_id: input.scene.id, scene_changed: changed, ...(returning.length ? {returned: returning} : {}), ...(also.length ? {also_present: also} : {}), ...(missing.length ? {not_here: missing} : {})};
    }
  }

  /** v3.6: обязательства, которые решает само присутствие и время (вернулся, расстались, срок прошёл). */
  settleObligations(state, emit) {
    const s = this.isLite(state) && isV36(state) ? obligationStep(state) : null;
    if (s) emit('obligations_updated', s);
  }

  // ---------- Контекст и чтение ----------
  t_get_turn_context(principal, input) {
    const u = this.store.universe(input.universe_id);
    const s = u.state;
    const full = CAPS[principal.role].includes('read.full');
    const compact = this.isLite(s) && input.detail !== 'full';
    const {ruleset, rules} = this.rules.active(input.universe_id);
    const present = s.scene.present.map(p => ({...p, ...(full ? this.npcFull(s, p.id, this.sceneOnly(s, principal), compact) : this.publicView(s, p.id))}));
    const pending = s.pending_turn ? this.turnView(s.turns[s.pending_turn], full, this.sceneOnly(s, principal) && isV36(s) ? s : null) : null;
    return {
      universe_id: s.id, mode: s.mode, revision: u.revision, turn_seq: s.turn_seq, scene: s.scene, clock: s.clock,
      ruleset, rules: {
        code: rules.filter(r => r.category === 'code'), llm: rules.filter(r => r.category === 'llm'), artistic: rules.filter(r => r.category === 'artistic')
      },
      present, pending_turn: pending,
      recent_turns: s.turn_order.slice(compact ? -2 : -5).map(t => s.turns[t]).filter(t => t.status === 'committed').map(t => ({turn_id: t.turn_id, player_text: t.player_text,
        ...(compact && t.final.narration.length > RECENT_CHARS ? {narration: t.final.narration.slice(0, RECENT_CHARS) + '…', narration_truncated: true} : {narration: t.final.narration})})),
      ...(full ? {departures: this.departuresView(s), recent_actions: this.recentActions(s)} : {}),
      ...(full ? {active_intentions: s.intentions.filter(i => i.status === 'active' && i.disclosure !== 'hidden' && (i.disclosure !== 'on_encounter' || s.scene.present.some(p => p.id === i.about)))
          .map(intentionView), // основание и предмет подозрения (чувства и сведения NPC) — скрытые
        encounter_briefs: this.encounterBriefs(s)} : {}),
      ...(this.isLite(s) ? this.liteContext(s, full, compact) : {}),
      ...(compact ? {detail: 'compact'} : {}),
      // Компактно протокол не повторяется: он есть в инструкции сервера (initialize.instructions).
      ...(compact ? {} : {protocol: [
        '1. submit_action: исходный текст игрока дословно + акты с дословными цитатами.',
        '2. Сервер рассчитывает реакции NPC и запечатывает их; изменить их нельзя.',
        '3. submit_narration: повествование, где каждая запечатанная реакция изображена фрагментом из reaction_spans; речь игрока — дословно, если действует такое правило.',
        '4. При отказе исправьте повествование и повторите; если исправить не удаётся — commit_turn с fallback=true.',
        'Ограничение: MCP контролирует сохранение состояния, но не может помешать клиенту показать непроверенный текст. Строгий режим — только через внешний шлюз.'
      ]})
    };
  }
  /** Ушедшие персонажи: кто, из какой сцены, из-за кого; вернувшиеся — как отдельное событие. */
  departuresView(s) {
    return (s.departures ?? []).slice(-20).map(d => ({npc: d.npc, name: s.characters[d.npc]?.name, scene_id: d.scene_id, because_of: d.because_of,
      via: d.via, turn_seq: d.turn_seq, status: d.status, ...(d.returned ? {returned: d.returned} : {})}));
  }
  /** Исполненные действия NPC последних ходов (видимое поведение, без скрытых причин). */
  recentActions(s) {
    return s.turn_order.map(t => s.turns[t]).filter(t => t.status === 'committed').slice(-3)
      .flatMap(t => (t.consequences.actions ?? []).map(a => ({turn_id: t.turn_id, npc: a.npc, name: s.characters[a.npc]?.name, kind: a.kind, label: a.label,
        ...(a.kind === 'call_for_help' ? {to: a.to, to_label: a.to_label, outcome: 'attempted'} : {})})));
  }
  publicView(s, cid) {
    const c = s.characters[cid];
    if (!c) fail('UNKNOWN_CHARACTER', 'Персонаж не найден.');
    return {id: c.id, name: c.name, kind: c.kind, status: c.status, public_description: c.public_description,
      ...(isV36(s) ? {adulthood: adulthood(c), ...(c.age !== undefined ? {age: c.age} : {}),
        // Видно — только у того, кто перед глазами; скрытое (hidden) не показывается никому, кроме владельца.
        ...(c.appearance && (c.kind === 'player' || s.scene.present.some(p => p.id === cid)) ? {appearance: visibleOf(c).map(f => ({id: f.id, kind: f.kind, label: f.label}))} : {})} : {})};
  }
  /** v3.6, только владельцу и контролёру: полная внешность, замеченное, расписание на сейчас. */
  hiddenView(s, principal, cid) {
    if (!isV36(s) || !CAPS[principal.role].includes('read.hidden')) return {};
    const c = s.characters[cid];
    return {...(c.appearance ? {appearance_full: c.appearance} : {}), ...(isNpc(c) ? {whereabouts: pointOf(s, cid, absMs(s)), noticed: Object.fromEntries(Object.entries(s.noticed ?? {}).filter(([k]) => k.startsWith(`${cid}>`)))} : {})};
  }
  /** Lite: рассказчик видит чувства NPC только там, где их можно сейчас изобразить, — к присутствующим, если сам NPC в сцене. */
  sceneOnly(s, principal) { return this.isLite(s) && !CAPS[principal.role].includes('read.hidden'); }
  npcFull(s, cid, sceneOnly = false, compact = false) {
    const c = s.characters[cid];
    if (!c) fail('UNKNOWN_CHARACTER', 'Персонаж не найден.');
    if (!isNpc(c)) return this.publicView(s, cid);
    const here = s.scene.present.map(p => p.id);
    const observed = sceneOnly && isV36(s);
    const subjects = new Set((sceneOnly ? (here.includes(cid) ? here : []) : [...Object.keys(s.relations[cid] ?? {}), ...here]).filter(x => x !== cid));
    return {
      ...this.publicView(s, cid),
      // Компактно: портрет для изображения вместо числовой личности (реакции считает сервер, не рассказчик).
      ...(compact ? {portrait: portraitOf(c)} : observed ? {portrait: portraitFull(c)} : {personality: c.personality}),
      // v3.6: рассказчик видит, как NPC держится с присутствующими, а не числа чувств.
      ...(observed ? {stance: stanceView(s, cid, [...subjects])} : {relations: Object.fromEntries([...subjects].map(x => [x, relation(s, cid, x)]))}),
      // Решение видно (это поведение NPC), его основание (расследование, гипотеза) — нет.
      decisions: s.decisions.filter(d => d.npc === cid && d.status === 'active').map(d => sceneOnly ? (({basis, ...x}) => x)(d) : d),
      // Компактно: только то, что персонаж помнит сейчас (значимое и свежее); полный журнал — get_character.
      ...(compact ? memoryView(s, cid) : {knowledge: s.knowledge[cid] ?? []}),
      // Скрытые намерения не показываются; «при встрече» — только если адресат сейчас в сцене.
      intentions: s.intentions.filter(i => i.npc === cid && i.status === 'active' && i.disclosure !== 'hidden'
        && (i.disclosure !== 'on_encounter' || s.scene.present.some(p => p.id === i.about)))
          .map(intentionView), // основание и предмет подозрения (чувства и сведения NPC) — скрытые
      goals: observed || compact && isV34(s) ? goalsView(s, c) : s.goals[cid] ?? c.personality.goals.map(g => ({...g, status: 'active'})),
      ...(this.isLite(s) ? {manner: mannerOf(c)} : {}),
      ...(compact && isV34(s) ? npcNews(s, cid) : {}),
      boundary_history: s.history[cid] ? Object.fromEntries(Object.entries(s.history[cid]).map(([k, v]) => [k, v.boundary])) : {}
    };
  }
  turnView(t, full, observedState = null) {
    if (!t) return null;
    const base = {turn_id: t.turn_id, seq: t.seq, status: t.status, actor: t.actor, player_text: t.player_text, speech: t.speech, ruleset: t.ruleset};
    if (!full) return {...base, final: t.final && {narration: t.final.narration, source: t.final.source}};
    if (observedState && t.consequences) t = {...t, consequences: this.sealedView(t, observedState).consequences}; // v3.6: только то, что рассказчик уже получил
    const consequences = t.consequences && (full === 'hidden' ? t.consequences : {...t.consequences, hidden: undefined});
    return {...base, rules: t.rules, interpretations: t.interpretations, interpretation: {acts: t.acts ?? [], facts: t.facts ?? [], hash: interpretationHash(t)},
      reviews: t.reviews, consequences, attempts: t.attempts, final: t.final,
      checklist: t.consequences?.reactions ? this.checklistFor(t) : []};
  }
  t_get_character(principal, input) {
    const s = this.store.universe(input.universe_id).state;
    if (CAPS[principal.role].includes('read.full')) return {...this.npcFull(s, input.character_id, this.sceneOnly(s, principal)), ...this.hiddenView(s, principal, input.character_id)};
    if (principal.role === 'player' && principal.character_id === input.character_id) return {...this.publicView(s, input.character_id), own: true};
    return this.publicView(s, input.character_id);
  }
  t_get_turn(principal, input) {
    const s = this.store.universe(input.universe_id).state;
    const t = s.turns[input.turn_id];
    if (!t) fail('TURN_NOT_FOUND', 'Ход не найден.');
    return this.turnView(t, CAPS[principal.role].includes('read.hidden') ? 'hidden' : CAPS[principal.role].includes('read.full'),
      this.sceneOnly(s, principal) && isV36(s) ? s : null);
  }
  t_get_history(principal, input) {
    return {events: this.store.events(input.universe_id, {after: input.after ?? 0, limit: input.limit ?? 100})
      .map(e => ({seq: e.seq, type: e.type, principal: e.principal, role: e.role, payload: e.payload, created_at: e.created_at}))};
  }
  t_get_violations(principal, input) { return {violations: this.store.universe(input.universe_id).state.violations}; }
  t_verify_integrity(principal, input) {
    const chain = this.store.verifyChain(input.universe_id);
    const u = this.store.universe(input.universe_id);
    let replay = {};
    for (const e of this.store.events(input.universe_id, {limit: 1e9})) replay = reduce(replay, e);
    const replayHash = hashOf(replay);
    const rules = this.store.verifyRuleLog();
    // v3.6: смысловые противоречия истории — отдельно от целостности журнала: старое сохранение остаётся рабочим и не переписывается.
    const history = isV36(u.state) ? examine(u.state) : null, count = l => history.filter(x => x.level === l).length;
    return {ok: chain.ok && replayHash === u.state_hash && hashOf(u.state) === u.state_hash && rules.ok, chain, rules,
      replay_matches_snapshot: replayHash === u.state_hash, ...(isV36(u.state) && replayHash !== u.state_hash ? {replay_difference: this.replayDifferenceView(principal, u.state, replay)} : {}), snapshot_hash_valid: hashOf(u.state) === u.state_hash, revision: u.revision,
      ...(history ? {history: {contradictions: count('contradiction'), uncertain: count('uncertain'), ...(CAPS[principal.role].includes('read.hidden') && history.length ? {found: history.slice(0, 100)} : {})}} : {})};
  }

  replayDifferenceView(principal, saved, replay) {
    const {paths, only_later_fields} = replayDifference(saved, replay);
    return {only_later_fields, ...(CAPS[principal.role].includes('read.hidden') ? {paths} : {}),
      note: only_later_fields ? 'Сохранение начато сборкой 3.6, которая ещё не вела учёт занятости: расходятся только эти служебные поля. Играть можно.' : 'Состояние не совпадает с журналом: восстановите мир из резервной копии.'};
  }

  // ---------- Игровой ход ----------
  checkQuotes(text, acts) {
    const hay = normalizeText(text);
    for (const a of acts) {
      if (!hay.includes(normalizeText(a.quote))) {
        fail('QUOTE_NOT_IN_SOURCE', `Цитата акта ${a.kind} не найдена в исходном тексте: интерпретация должна опираться на слова и действия игрока, а не на догадки модели.`, {details: {quote: a.quote.slice(0, 200)}});
      }
    }
  }
  /**
   * v3.6: разбор сверяется со словами до расчёта (lite/evidence.js): отрицаемое, воображаемое и повторённое не становится событием,
   * а явный удар не пропадает. Возвращает акты с пометкой средства; ничего ещё не записано, поэтому ход просто исправляют.
   */
  verifyActs(state, actorId, text, acts, hidden, present, overrides = [], {scene = state.scene, figurative = [], facts = [], confirm = null, asks = [], reviewed = false, whole = text, said = []} = {}) {
    if (!isV36(state)) return acts;
    const twice = repeatedAct(text, acts);
    if (twice !== null) fail('ACTION_REPEATED', `Акт ${acts[twice].kind} → ${state.characters[acts[twice].target]?.name ?? acts[twice].target} уже есть с этой же цитатой: сказанное один раз записывается один раз.`, {details: {act_index: twice}});
    const profile = state.places?.[scene.place_id]?.profile, places = [...stems([scene.title, scene.location, scene.place, profile?.title, profile?.kind].filter(Boolean).join(' '))].filter(x => x.length >= 3);
    // Сказанное раньше в этой же сцене: водяной пистолет, взятый прошлым ходом, настоящим не становится.
    const past = state.turn_order.map(id => state.turns[id]).filter(t => t.actor === actorId && t.status === 'committed' && t.consequences?.scene_seq === state.clock.scene_seq).slice(-20), earlier = past.map(t => openText(stripOoc(t.player_text).ic, [...(t.speech ?? []), ...extractSpeech(t.player_text), ...(t.unspoken ?? [])]));
    for (const f of figurative) if (!normalizeText(text).includes(normalizeText(f.quote))) fail('QUOTE_NOT_IN_SOURCE', 'figurative.quote — дословный фрагмент текста игрока.');
    // Совершено ли, кем и кому — по фразе из текста игрока; цитата лишь указывает на неё (lite/happened.js). Нет — отказ, неясно — вопрос.
    const talk = scene === state.scene ? past.at(-1)?.acts.map(a => a.target).filter(id => id && id !== actorId).at(-1) ?? null : null;
    const heard = acts.map((a, act_index) => { const h = happened(whole, a, {actor: state.characters[actorId], characters: state.characters, speech: said, present, talk});
      if (h.status === 'no') fail('ACTION_NOT_STATED', `Акт ${a.kind}: ${h.why}. Ничего не рассчитано. Уберите акт или возьмите фразу, где это действие совершено.`, {details: {act_index, quote: a.quote.slice(0, 200)}});
      if (h.status === 'ask' && !reviewed) asks.push({why: [String(h.why).slice(0, 120)], line: [`${WEIGHTY[a.kind]?.what ?? a.kind} — ${state.characters[a.target]?.name ?? a.target}: «${a.quote.slice(0, 120)}»`]});
      return h; });
    // Факт о поступке держится на тех же словах: чужое, несостоявшееся и отрицаемое в память очевидцев не попадает.
    for (const f of facts) { const P = f.proposition, did = P.predicate === 'did' && !P.negated && state.characters[P.subject]; if (f.mode !== 'said' && !did) continue;
      const self = f.mode === 'said' || P.subject === actorId, h = happened(whole, {kind: f.mode === 'said' ? 'tell' : 'deed', quote: f.quote}, {actor: self ? state.characters[actorId] : state.characters[P.subject], characters: state.characters, speech: said, present, talk, speaker: self ? null : state.characters[actorId].name});
      if (h.status === 'no') fail('ACTION_NOT_STATED', `Факт «${f.quote.slice(0, 120)}»: ${h.why}. Ничего не рассчитано. Уберите факт или запишите его за тем, кто это сделал.`, {details: {quote: f.quote.slice(0, 200)}});
      if (h.status === 'ask' && !reviewed) asks.push({why: [String(h.why).slice(0, 120)], line: [`${f.mode === 'said' ? 'сказано вслух' : `${state.characters[P.subject].name} это делает`}: «${f.quote.slice(0, 120)}»`]}); }
    const m = matchViolence({text, acts, actor: state.characters[actorId], characters: state.characters, present, hidden, places, earlier, figurative, confirmed: confirm ? replyOf(confirm.reply) : null,
      prior: scene === state.scene ? past.flatMap(t => t.acts) : [], grave: (id, kind, n) => couldFell(state, id, kind, n), reviewed});
    overrides.push(...m.overrides); asks.push(...m.asks, ...(reviewed ? [] : this.doubted(state, state.characters[actorId], whole, acts, facts, whole !== text, heard)));
    return m.acts;
  }
  /** Слова и поступки, рядом с которыми сказано, что их могло и не быть: «Обещаю. Это цитата», «Согласна. Шучу». Отказ и отзыв согласия под сомнение не ставятся. */
  doubted(state, actor, text, acts, facts, parted, heard = []) {
    const name = id => state.characters[id]?.name ?? id, asks = [], except = acts.filter(a => ['withdraw_consent', 'break_up'].includes(a.kind) || a.kind === 'answer_proposal' && a.closeness?.answer !== 'accept');
    for (const [i, a] of acts.entries()) { const how = WEIGHTY[a.kind] ?? (parted && ['strike', 'shove'].includes(a.kind) ? {what: 'удар или толчок', back: true} : null); if (!how) continue;
      const told = extractSpeech(text).some(x => normalizeText(x).includes(normalizeText(a.quote))), consent = a.closeness?.answer === 'accept', closed = consent || how.closed === 'always' || how.closed === 'told' && !told;
      const others = except.filter(z => z !== a).map(z => z.quote), why = doubts(text, heard[i]?.core ?? a.quote, {back: how.back, yes: consent || a.kind === 'propose_closeness', except: others});
      if (closed) why.push(...unfamiliar(text, heard[i]?.core ?? a.quote, {actor, characters: state.characters, except: [...others, ...acts.flatMap(x => [...(WEIGHTY[x.kind] || PRESSURE.has(x.kind) ? [x.quote] : []), ...(x.circumstances?.quote ? [x.circumstances.quote] : [])])]}));
      if (why.length) asks.push({why, line: [`${how.what} — ${name(a.target)}: «${a.quote.slice(0, 120)}»`]}); }
    for (const f of facts) { const why = doubts(text, f.quote, {back: false}); if (why.length) asks.push({why, line: [`${f.mode === 'said' ? 'сказано вслух' : f.mode === 'covert' ? 'сделано незаметно' : 'сделано на виду'}: «${f.quote.slice(0, 120)}»`]}); }
    return asks;
  }
  /** Вопрос по всему ходу сразу: один на все сомнения. */
  settleAsks(state, actorId, text, asks, confirm) {
    return settle({asks, confirm, npc: state.characters[actorId]?.kind === 'npc', key: `${state.id}:${state.turn_seq}:${actorId}:${normalizeText(text)}`, sign: x => this.store.seed(`confirm:${x}`)});
  }
  t_submit_action(principal, input) {
    return this.mutate(principal, input, (state, emit) => {
      if (input.confirm) this.needsV36(state, 'submit_action.confirm');
      return input.move ? this.submitMove(state, emit, principal, input) : this.recordAction(state, emit, principal, {...input, asks: []});
    });
  }
  /**
   * v3.6: «говорю здесь — ухожу — прихожу туда» одним ходом. Сейчас рассчитывается только первая часть, в прежней сцене. Уход, дорога
   * и вторая часть происходят при сохранении повествования первой, в той же транзакции; до этого место и время не меняются.
   */
  submitMove(state, emit, principal, input) {
    this.needsV36(state, 'submit_action.move');
    if (state.mode === 'strict') fail('INVALID_STATE', 'move — в обычном режиме; в строгом делайте части отдельными ходами.');
    const m = input.move, at = input.player_text.indexOf(m.quote);
    if (at < 0) fail('QUOTE_NOT_IN_SOURCE', 'move.quote — дословный фрагмент исходного текста, где персонаж уходит.');
    if (input.player_text.indexOf(m.quote, at + 1) >= 0) fail('INVALID_INPUT', 'move.quote встречается в тексте дважды: возьмите более длинный фрагмент.');
    const first = input.player_text.slice(0, at + m.quote.length), rest = input.player_text.slice(at + m.quote.length), acts = m.acts ?? [], facts = m.facts ?? [];
    if (!m.scene.present.some(p => p.id === input.actor_id)) fail('INVALID_INPUT', 'Уходящий персонаж должен быть в новой сцене (move.scene.present).');
    if (m.scene.id === state.scene.id) fail('INVALID_INPUT', 'move ведёт в другую сцену: нужен новый scene.id.');
    if (!rest.trim() && (acts.length || facts.length)) fail('INVALID_INPUT', 'После ухода в тексте ничего нет: move.acts и move.facts пусты.');
    if (rest.trim() && m.duration_seconds === undefined) fail('INVALID_INPUT', 'Укажите move.duration_seconds — сколько длится часть после прихода.');
    this.checkQuotes(rest, [...acts, ...facts]);
    const actor = state.characters[input.actor_id], quiet = [...extractSpeech(input.player_text), ...(input.unspoken ?? []), ...(m.unspoken ?? [])];
    const stay = actor && leaves({text: stripOoc(input.player_text).ic, quote: m.quote, actor, characters: state.characters, scene: m.scene, places: state.places, hidden: quiet});
    if (stay) fail('MOVE_NOT_STATED', `Переход не подтверждён словами «${m.quote.slice(0, 160)}»: ${stay}. Место и время не изменились. Уберите move или спросите игрока.`, {details: {quote: m.quote.slice(0, 200)}});
    const went = actor && isV36(state) ? happened(input.player_text, {kind: 'deed', quote: m.quote}, {actor, characters: state.characters, speech: input.extra_speech ?? [], present: state.scene.present.map(p => p.id)}) : null;
    if (went?.status === 'no') fail('MOVE_NOT_STATED', `Переход не подтверждён словами «${m.quote.slice(0, 160)}»: ${went.why}. Место и время не изменились. Уберите move или спросите игрока.`, {details: {quote: m.quote.slice(0, 200)}});
    // Вторая часть сверяется сейчас: когда она начнётся, отклонять её будет поздно.
    const asks = [], away = actor ? [...(went?.status === 'ask' ? [String(went.why).slice(0, 120)] : []), ...doubts(input.player_text, m.quote, {move: true})] : [], laterOverrides = [], figs = z => (input.figurative ?? []).filter(f => normalizeText(z).includes(normalizeText(f.quote)));
    const later = actor ? this.verifyActs(state, input.actor_id, rest, acts, [...extractSpeech(rest), ...(m.unspoken ?? []), ...facts.filter(f => f.mode === 'covert').map(f => f.quote)], m.scene.present.map(p => p.id), laterOverrides, {scene: m.scene, figurative: figs(rest), facts, confirm: input.confirm, asks, whole: input.player_text}) : acts;
    if (away.length) asks.push({why: away, line: [`${actor.name} уходит: ${m.scene.title || m.scene.location || m.scene.id}`]});
    for (const a of acts) if (!m.scene.present.some(p => p.id === a.target)) fail('TARGET_NOT_PRESENT', `Адресата ${a.target} нет в новой сцене (move.scene.present).`);
    if (!state.places?.[m.scene.place_id] && !state.places?.[m.scene.place_parent]) fail('PLACE_NOT_DESCRIBED', 'Новое место не описано: scene.place_parent для помещения внутри известного места или describe_place до хода.');
    const arrival = absMs(state) + (input.duration_seconds ?? 0) * 1000 + m.travel_minutes * 60_000;
    const {missing} = this.placePeople(state, m.scene, arrival, true);
    if (missing.length) fail('NPC_ELSEWHERE', `${missing.map(x => `${x.name}: ${x.why}`).join('; ')}. Не обещайте встречу с тем, кого там быть не может.`, {details: {npc: missing[0].npc}});
    const res = this.recordAction(state, emit, principal, {...input, player_text: first, figurative: figs(first), whole: input.player_text, asks}, {quote: m.quote, scene: m.scene, travel_minutes: m.travel_minutes, text: rest, acts: later, facts, unspoken: m.unspoken ?? [], duration_seconds: m.duration_seconds ?? 0});
    return {...res, move: {status: 'planned', note: 'Повествование этого хода — только до ухода. Дорога, приход и остальное действие придут ответом на его сохранение.'}};
  }
  recordAction(state, emit, principal, input, move = null, verified = false) {
    {
      const existing = state.turns[input.turn_id];
      if (existing) fail('TURN_EXISTS', 'turn_id уже использован; при повторе передайте тот же operation_id.');
      const actor = state.characters[input.actor_id];
      if (principal.role === 'player' && principal.character_id !== input.actor_id) this.deny(principal, 'submit_action', 'игрок может действовать только своим персонажем', input.actor_id);
      if (!actor) fail('UNKNOWN_CHARACTER', 'Действующий персонаж не найден.');
      if (actor.kind === 'npc' && !['narrator', 'owner', 'server'].includes(principal.role)) this.deny(principal, 'submit_action', 'действия NPC задаёт только рассказчик', input.actor_id);
      this.noPendingTurn(state);
      const facts = input.facts ?? [];
      const lite = this.isLite(state);
      if (!lite && facts.some(f => f.traces)) fail('INVALID_INPUT', 'traces поддерживаются в профиле lite.');
      // Lite: внеигровые пометки ((…)), OOC: … не являются действиями персонажа и не попадают в его речь.
      const {ic, ooc} = lite ? stripOoc(input.player_text) : {ic: input.player_text, ooc: []};
      if (lite && !ic.trim()) fail('OOC_ONLY', 'Сообщение целиком внеигровое: это не ход персонажа. Ответьте вне игры, ход не записывается.');
      if (lite && input.duration_seconds === undefined) fail('INVALID_INPUT', 'Lite: укажите duration_seconds — сколько игрового времени занимает ход (0 — мгновенное действие). Время не подставляется по умолчанию.');
      if (!lite && input.duration_seconds !== undefined) fail('INVALID_INPUT', 'duration_seconds относится к профилю lite.');
      // v3.4: непроизнесённое (мысли, заметки, скрытые действия) не является речью и не слышно окружающим.
      for (const u of input.unspoken ?? []) if (!normalizeText(ic).includes(normalizeText(u))) fail('QUOTE_NOT_IN_SOURCE', 'Фрагмент unspoken не найден в исходном тексте.');
      const privateText = [...(input.unspoken ?? []), ...facts.filter(f => f.mode === 'covert').map(f => f.quote)];
      const overrides = this.validateInterpretation(state, input.actor_id, ic, input.acts, facts, privateText, input.extra_speech);
      for (const extra of input.extra_speech ?? []) {
        if (!normalizeText(ic).includes(normalizeText(extra))) fail('QUOTE_NOT_IN_SOURCE', 'Дополнительная реплика не найдена в исходном тексте.');
        if (isPrivate(privateText, extra)) fail('INVALID_INPUT', 'Дополнительная реплика взята из непроизнесённого или скрытого текста: мысли и заметки не являются речью.');
      }
      const acts = !lite || verified ? input.acts : this.verifyActs(state, input.actor_id, ic, input.acts, [...extractSpeech(ic), ...(input.extra_speech ?? []), ...privateText], state.scene.present.map(p => p.id), overrides, {figurative: input.figurative ?? [], facts, confirm: input.confirm, asks: input.asks, reviewed: state.mode === 'strict', said: input.extra_speech ?? [], ...(input.whole ? {whole: input.whole} : {})});
      if (input.asks && isV36(state) && this.settleAsks(state, input.actor_id, input.whole ?? input.player_text, input.asks, input.confirm) && input.asks.length)
        overrides.push({kind: 'confirmed', quote: input.asks.flatMap(a => a.line ?? []).join('; ').slice(0, 500), detected: [...new Set(input.asks.flatMap(a => a.why))].slice(0, 8), reason: `ответ игрока: ${input.confirm.reply}`});
      const speech = [...new Set([...extractSpeech(ic).filter(x => !isPrivate(privateText, x)), ...(input.extra_speech ?? [])])];
      const {ruleset, rules} = this.rules.active(input.universe_id); // загружается из базы для каждого хода
      const asleep = isV36(state) ? state.scene.present.filter(x => x.resting).map(x => x.id) : [];
      emit('turn_action_recorded', {turn_id: input.turn_id, ...(asleep.length ? {asleep} : {}), actor: input.actor_id, player_text: input.player_text, speech,
        submitted_by: {id: principal.id, role: principal.role}, ruleset, rules, ...(input.unspoken?.length ? {unspoken: input.unspoken} : {}),
        ...(move ? {move} : {}), ...(lite ? {ooc, constitution: this.constitution.ref(), duration_ms: input.duration_seconds * 1000} : {})});
      const strict = state.mode === 'strict';
      emit('turn_interpreted', {turn_id: input.turn_id, acts, facts, by: principal.id, needs_review: strict});
      if (overrides.length) emit('interpretation_overridden', {turn_id: input.turn_id, by: principal.id, items: overrides});
      if (!strict) this.resolve(state, emit, input.turn_id);
      return {turn_id: input.turn_id, status: state.turns[input.turn_id].status, speech_segments: speech, ruleset, interpretation_hash: interpretationHash(state.turns[input.turn_id]),
        ...(strict ? {next: 'review_interpretation (контролёр)'} : this.sealedView(state.turns[input.turn_id], state))};
    }
  }
  resolve(state, emit, turnId) {
    const t = state.turns[turnId];
    const consequences = resolveTurn({state, turnId, actorId: t.actor, acts: t.acts, seed: this.store.seed(state.id)});
    // Скрытая часть: что услышали и увидели присутствующие NPC, их сопоставления и гипотезы.
    const mind = new Mind(state);
    const worldFacts = [], traces = [];
    const actorPresence = state.scene.present.find(p => p.id === t.actor);
    const v36 = this.isLite(state) && isV36(state), records = consequences.deeds36?.records ?? [];
    const good = records.filter(d => d.good);
    // v3.6: тот же добрый поступок, повторённый в facts, второй записи не создаёт.
    const recorded = f => f.mode === 'visible' && f.proposition.predicate === 'did' && f.proposition.subject === t.actor && !f.proposition.negated
      && (f.proposition.good || (f.proposition.severity ?? 0) < 2) && good.some(d => (f.proposition.concerns ?? []).includes(d.beneficiary));
    for (const f of t.facts) {
      if (f.traces) traces.push({id: `${turnId}:trace${traces.length + 1}`, indicates: f.proposition, strength: f.traces.strength, difficulty: f.traces.difficulty,
        place: state.scene.place ?? state.scene.location, description: f.traces.description ?? '', source: 'turn:' + turnId, added_turn_seq: state.turn_seq, added_tick: state.clock.tick_seq});
      if (f.mode === 'covert') { worldFacts.push({id: `${turnId}:f${worldFacts.length + 1}`, proposition: f.proposition, source: 'turn:' + turnId}); continue; }
      const said = v36 && f.mode === 'said' ? linkClaim({state, mind, speaker: t.actor, claim: f.proposition}) : f.proposition;
      if (recorded(f)) continue;
      for (const pres of state.scene.present) {
        if (pres.id === t.actor) continue;
        if (f.mode === 'said') {
          if (f.to && f.volume && f.volume !== 'normal' ? !audible({state, presence: pres, volume: f.volume, addressee: f.to, witness: state.characters[pres.id],
            rng: seededRandom(`${this.store.seed(state.id)}:${state.turn_seq}:said:${pres.id}`)}) : !perceive({state, presence: pres, acts: [{kind: 'small_talk', ...(f.volume ? {volume: f.volume} : {})}]}).hears) continue;
          // Говорящий NPC пересказывает то, что знает сам: происхождение сведения сохраняется (служебно).
          const relay = mind.knowledgeOf(t.actor, said);
          mind.remember(pres.id, {kind: 'statement', claim: said, source: t.actor, relay, reliability: relation(state, pres.id, t.actor).trust / 100 * (relay ? relay.reliability : 1),
            circumstances: `слышал(а) в сцене «${state.scene.title || state.scene.id}»: «${f.quote.slice(0, 200)}»`});
        } else if (!actorPresence?.concealed) {
          mind.remember(pres.id, {kind: 'observation', claim: f.proposition, source: 'self', reliability: pres.distance === 'far' ? 0.75 : 0.9,
            circumstances: `видел(а) в сцене «${state.scene.title || state.scene.id}»`});
        }
      }
    }
    // v3.5, правка В1: нападение и публичное унижение становятся сведением о поступке у пострадавшего и очевидцев —
    // и без facts рассказчика. Если рассказчик сам передал did того же актора о той же цели — второе сведение не пишется.
    if (this.isLite(state) && isV35(state) && consequences.deeds && !actorPresence?.concealed) {
      // Факт рассказчика заменяет поступок, только если он о той же цели и не легче (тяжесть ≥ тяжести поступка − 1):
      // «пнул канистру» (2) не покрывает удар (5).
      const told = t.facts.filter(f => f.mode !== 'covert' && f.proposition.predicate === 'did' && f.proposition.subject === t.actor);
      for (const d of consequences.deeds) {
        if (told.some(f => (f.proposition.concerns ?? []).includes(d.target) && (f.proposition.severity ?? 0) >= d.severity - 1)) continue;
        const claim = {subject: t.actor, predicate: 'did', value: deedValue(d, state.characters[d.target]?.name ?? d.target),
          ...(state.scene.place ? {place: state.scene.place} : {}), ...(state.scene.time_slot ? {slot: state.scene.time_slot} : {}),
          severity: d.severity, concerns: [d.target], ...(v36 ? {deed_id: records.find(r => !r.good && r.level !== undefined && r.beneficiary === d.target)?.id} : {})};
        mind.remember(d.npc, {kind: 'observation', claim, source: 'self', reliability: d.far ? 0.75 : 0.9,
          circumstances: d.npc === d.target ? `испытал(а) на себе в сцене «${state.scene.title || state.scene.id}»` : `видел(а) в сцене «${state.scene.title || state.scene.id}»`});
      }
    }
    // v3.6: остальные поступки — помощь, забота, спасение, отказ, предательство — тем, кто их воспринял; порученное — тому, кто взялся.
    for (const d of records) if (d.level === undefined) for (const npc of d.observers)
      mind.remember(npc, {kind: 'observation', claim: deedClaim(d), source: 'self', reliability: state.scene.present.find(p => p.id === npc)?.distance === 'far' ? 0.75 : 0.9,
        circumstances: `${npc === d.beneficiary ? 'испытал(а) на себе' : 'видел(а)'} в сцене «${state.scene.title || state.scene.id}»`});
    // v3.6: телесный исход насилия — до повествования и без участия рассказчика (lite/peril.js).
    if (v36) {
      const observers = state.scene.present.filter(p => !p.concealed && !['unconscious', 'dead'].includes(state.characters[p.id]?.status)).map(p => p.id);
      const perils = turnPerils({state, seed: this.store.seed(state.id), turnId, actorId: t.actor, acts: t.acts, reactions: consequences.reactions, observers});
      if (perils) {
        consequences.perils = perils;
        const deltas = {};
        witnessFate({state, mind, perils, observers, deltas});
        consequences.relation_deltas.push(...Object.values(deltas));
      }
    }
    // v3.6, группа C: проявленный интерес замечают те, к кому он обращён, и очевидцы — отсюда ревность и слухи с источником.
    for (const {npcs, claim} of consequences.observed_hearts ?? []) for (const npc of npcs) if (state.characters[npc]?.kind === 'npc' && !actorPresence?.concealed)
      mind.remember(npc, {kind: 'observation', claim, source: 'self', reliability: 0.9, circumstances: `видел(а) в сцене «${state.scene.title || state.scene.id}»`});
    const {entrusted = [], delivered = []} = consequences.obligations ?? {};
    for (const o of entrusted) if (o.message) mind.remember(o.from, {kind: 'statement', claim: o.message, source: o.to, relay: mind.knowledgeOf(o.to, o.message),
      reliability: relation(state, o.from, o.to).trust / 100, circumstances: 'просил(а) передать'});
    for (const o of delivered) deliverTo({mind, state, o, messenger: o.from, circumstances: `передано в сцене «${state.scene.title || state.scene.id}»`});
    // v3.4: собственная инициатива NPC за время хода — запечатывается вместе с реакциями (обязательна к изображению).
    if (this.isLite(state) && isV34(state) && t.duration_ms !== undefined) {
      const busy = new Set([...consequences.reactions.filter(r => r.role !== 'witness').map(r => r.npc), ...(consequences.actions ?? []).map(a => a.npc)]);
      const noPlayer = new Set((consequences.decisions_created ?? []).filter(d => ['no_contact', 'relationship_ended', 'conversation_ended'].includes(d.kind)).map(d => d.npc));
      const recap = sceneLife(state).recap;
      const scene = sceneStep({state, seed: this.store.seed(state.id), toMs: absMs(state) + t.duration_ms, mode: 'turn', busy, noPlayer, mind, cap: turnCap(t.duration_ms), prefix: turnId});
      consequences.scene = {...scene, recap_consumed: recap.length};
      consequences.reactions.push(...sceneReactions(turnId, recap, scene));
    }
    // v3.5: фон места за время хода — запечатывается вместе с реакциями; заметное и критическое, воспринятое
    // персонажем игрока, обязательно к изображению (role: background); обычный фон — по усмотрению рассказчика.
    if (this.isLite(state) && isV35(state) && t.duration_ms !== undefined && state.ambience) {
      const step = ambienceStep({state, seed: this.store.seed(state.id), toMs: absMs(state) + t.duration_ms, mode: 'turn', mind});
      const reactions = ambienceReactions(turnId, state, step);
      consequences.ambience = {...step, pending_consumed: state.ambience.pending.length,
        shown_conditions: reactions.filter(r => r.condition).flatMap(r => r.conditions ?? [r.condition]), shown_happenings: reactions.filter(r => r.happening).map(r => r.happening)};
      consequences.reactions.push(...reactions);
    }
    // v3.6: кто что заметил во внешности присутствующих. Видно и рассказчику — только то, что проявилось.
    if (v36) {
      const busy = new Set(consequences.reactions.map(r => r.npc)), seen = state.scene.present.filter(p => !p.concealed), where = `s${state.clock.scene_seq}`;
      const pairs = seen.filter(p => !p.resting).flatMap(a => seen.filter(b => b.id !== a.id).map(b => ({a: a.id, b: b.id, far: a.distance === 'far' || b.distance === 'far', light: state.scene.light ?? 'normal', busy: a.role === 'staff' || (busy.has(a.id) && b.id !== t.actor)})));
      const look = notice({state, seed: this.store.seed(state.id), pairs, where, at_ms: absMs(state)});
      if (look.tried.length) consequences.noticed = {noticed: look.noticed, tried: look.tried, where};
      consequences.relation_deltas.push(...look.deltas);
      for (const q of look.knowledge) mind.remember(q.npc, {kind: 'observation', claim: injuryClaim(q), source: 'self', reliability: 0.9, circumstances: `видел(а) в сцене «${state.scene.title || state.scene.id}»`});
      if (look.shown.length) consequences.impressions = look.shown;
    }
    consequences.hidden = mind.consequences({world_facts: worldFacts});
    consequences.hash = hashOf({...consequences, hash: undefined});
    emit('turn_resolved', {turn_id: turnId, consequences});
    // Следы действия (Lite): объективная улика на месте сцены, указывающая только на сам факт действия.
    for (const item of traces) emit('world_fact_added', {kind: 'evidence', item});
  }
  sealedView(t, state) {
    const c = t.consequences;
    return {consequences: {hash: c.hash, reactions: c.reactions,
      decisions_created: c.decisions_created, decisions_revoked: c.decisions_revoked, decisions_kept: c.decisions_kept,
      intentions: isV36(state) ? c.intentions.map(intentionView) : c.intentions, ...(c.scene ? {scene: {initiatives: c.scene.initiatives.map(({id, npc, kind, label, reveal, closeness_id, step}) => ({id, npc, kind, label, ...(closeness_id ? {closeness_id, step} : {}), ...(reveal ? {reveal} : {})})),
        ...(c.scene.deferred.length ? {deferred: c.scene.deferred} : {})}} : {}),
      ...(c.impressions ? {impressions: c.impressions} : {}),
      // v3.5: фон окна хода — что началось (с отметкой, воспринял ли персонаж игрока) и что отложено; чужие наблюдения не раскрываются.
      ...(c.ambience ? {ambience: {started: c.ambience.started.map(({id, type, tier, label, zone, loud, started_ms, ends_ms, addressee, perceived}) =>
        ({id, type, tier, label, zone, loud, started_ms, ends_ms, ...(addressee ? {addressee} : {}), perceived: {player: perceived.player}})), deferred: c.ambience.deferred}} : {}), ...(c.actions ? {actions: c.actions.map(({npc, kind, label, to, to_label, outcome, via}) => ({npc, kind, label, ...(to !== undefined ? {to, to_label, outcome} : {}), ...(via ? {via} : {})}))} : {})},
    narration_requirements: {
      reaction_spans: c.reactions.map(r => ({id: r.id, npc: r.npc_name, must_depict: r.label, ...(r.optional ? {optional: true} : {}),
        ...(t.constitution && state ? {manifestations: manifestationsFor(r, state.characters[r.npc])} : {})})),
      ...(t.absent?.length ? {absent: t.absent.map(x => state?.characters[x]?.name ?? x)} : {}),
      verbatim_speech: t.speech,
      rules: t.rules.map(r => ({id: r.id, version: r.version, category: r.category, text: r.text})),
      ...(state && isV35(state) ? narrationDepth(c, state) : {}),
      ...(c.perils && state ? {outcome: outcomeView(c.perils, id => state.characters[id]?.name ?? id)} : {})
    }};
  }
  t_review_interpretation(principal, input) {
    return this.mutate(principal, input, (state, emit) => {
      const t = state.turns[input.turn_id] ?? fail('TURN_NOT_FOUND', 'Ход не найден.');
      if (t.status !== 'awaiting_review') fail('INVALID_STATE', `Ход в статусе ${t.status}.`);
      if (t.interpretations.at(-1).by === principal.id) this.deny(principal, 'review_interpretation', 'автор интерпретации не может её утверждать');
      // Утверждение относится к конкретной версии интерпретации (акты и факты вместе).
      if (input.interpretation_hash && input.interpretation_hash !== interpretationHash(t)) fail('INTERPRETATION_CHANGED', 'Интерпретация изменилась после проверки: перечитайте ход.');
      emit('interpretation_reviewed', {turn_id: input.turn_id, approved: input.approved, notes: input.notes ?? '', by: principal.id, interpretation_hash: interpretationHash(t)});
      if (input.approved) this.resolve(state, emit, input.turn_id);
      return {turn_id: input.turn_id, status: state.turns[input.turn_id].status, ...(input.approved ? this.sealedView(state.turns[input.turn_id], state) : {})};
    });
  }
  t_revise_interpretation(principal, input) {
    return this.mutate(principal, input, (state, emit) => {
      const t = state.turns[input.turn_id] ?? fail('TURN_NOT_FOUND', 'Ход не найден.');
      if (!['interpretation_rejected', 'awaiting_review'].includes(t.status)) fail('INTERPRETATION_SEALED', 'Реакции уже рассчитаны: интерпретацию изменить нельзя.');
      if (!Array.isArray(input.facts)) fail('INVALID_INPUT', 'revise_interpretation.facts обязателен: исправление заменяет и акты, и факты (передайте [] для удаления).');
      const actor = state.characters[t.actor];
      if (actor?.kind === 'npc' && !['narrator', 'owner', 'server'].includes(principal.role)) this.deny(principal, 'revise_interpretation', 'действия NPC задаёт только рассказчик', t.actor);
      // Атомарная замена: новые акты и новые факты целиком заменяют прежние; те же проверки, что при первой подаче.
      const privateText = [...(t.unspoken ?? []), ...input.facts.filter(f => f.mode === 'covert').map(f => f.quote)];
      const overrides = this.validateInterpretation(state, t.actor, t.player_text, input.acts, input.facts, privateText);
      const asks = [], acts = this.isLite(state) ? this.verifyActs(state, t.actor, stripOoc(t.player_text).ic, input.acts, [...t.speech, ...extractSpeech(t.player_text), ...privateText], state.scene.present.map(p => p.id), overrides, {asks, reviewed: true, facts: input.facts, said: t.speech}) : input.acts;
      if (asks.length) this.settleAsks(state, t.actor, t.player_text, asks, null);
      // v3.4: если исправление объявило часть текста скрытой, она перестаёт быть речью игрока.
      const speech = t.speech.filter(x => !isPrivate(privateText, x));
      emit('turn_interpreted', {turn_id: input.turn_id, acts, facts: input.facts, by: principal.id, needs_review: true,
        ...(speech.length !== t.speech.length ? {speech} : {})});
      if (overrides.length) emit('interpretation_overridden', {turn_id: input.turn_id, by: principal.id, items: overrides});
      return {turn_id: input.turn_id, status: 'awaiting_review', interpretation_hash: interpretationHash(state.turns[input.turn_id])};
    });
  }
  /** v3.6: поля и проверки новых актов. Возвращает обоснованные переопределения разбора — они пишутся в журнал. */
  validateV36(state, actorId, playerText, acts, facts, extraSpeech) {
    const FIELDS = ['outcome', 'circumstances', 'promise', 'obligation_id', 'closeness', 'interpretation_override'];
    const used = [...acts.flatMap(a => [...(ACTS_V36.has(a.kind) ? [`акт ${a.kind}`] : []), ...FIELDS.filter(k => a[k] !== undefined)]), ...facts.filter(f => f.proposition.good !== undefined).map(() => 'proposition.good')];
    if (!isV36(state)) { if (used.length) this.needsV36(state, used[0]); return []; }
    const recent = state.turn_order.map(x => state.turns[x]).filter(t => t.status === 'committed').slice(-3).map(t => `${t.player_text}\n${t.final.narration}`);
    const source = normalizeText([playerText, ...recent].join('\n'));
    for (const a of acts) {
      const good = GOOD_DEEDS.has(a.kind);
      if (a.outcome && !good && a.kind !== 'keep_promise') fail('INVALID_INPUT', `outcome не относится к акту ${a.kind}.`);
      if (!a.circumstances) continue;
      if (!good && !['refuse_help', 'explain_delay'].includes(a.kind)) fail('INVALID_INPUT', `circumstances не относятся к акту ${a.kind}.`);
      if (!source.includes(normalizeText(a.circumstances.quote))) fail('QUOTE_NOT_IN_SOURCE', 'Обстоятельство не подтверждено: цитаты нет ни в тексте хода, ни в трёх последних сохранённых ходах.', {details: {quote: a.circumstances.quote.slice(0, 200)}});
      for (const h of a.circumstances.harmed ?? []) if (!state.scene.present.some(p => p.id === h)) fail('TARGET_NOT_PRESENT', `Пострадавшего ${h} нет в сцене.`);
    }
    validateObligationActs(state, actorId, acts);
    validateCloseness(state, actorId, acts);
    const speech = [...extractSpeech(playerText), ...(extraSpeech ?? [])], overrides = [];
    acts.forEach((a, act_index) => {
      const outcome = outcomeProblem(a, speech, playerText), problems = [...(outcome ? [{detected: 'not_an_outcome', message: outcome}] : []), ...commitmentProblems(a), ...closenessProblems(a, playerText)], firm = problems.filter(p => p.firm);
      // Согласие рассказчик за игрока не обосновывает: нет явных слов согласия — нет и согласия.
      if (firm.length) fail('COMMITMENT_MISMATCH', `Акт ${a.kind}: ${firm.map(p => p.message).join('; ')}. Обоснованием это не обходится: спросите игрока.`, {details: {act_index, detected: firm.map(p => p.detected)}});
      if (!a.interpretation_override) {
        if (outcome) fail('DEED_NOT_CONFIRMED', `Акт ${a.kind}: ${outcome}. Если разбор всё же верен — interpretation_override.reason.`, {details: {act_index, quote: a.quote.slice(0, 200)}});
        if (problems.length) fail('COMMITMENT_MISMATCH', `Акт ${a.kind}: ${problems.map(p => p.message).join('; ')}. Если разбор всё же верен — interpretation_override.reason.`, {details: {act_index, detected: problems.map(p => p.detected)}});
      } else if (!problems.length && ['strike', 'shove'].includes(a.kind)) return; // неузнанную цель удара сверяет evidence.js
      else if (!problems.length) fail('INVALID_INPUT', `Акт ${a.kind}: расхождения разбора со структурой цитаты нет — interpretation_override не нужен.`);
      else overrides.push({act_index, kind: a.kind, quote: a.quote, detected: problems.map(p => p.detected), reason: a.interpretation_override.reason});
    });
    return overrides;
  }
  validateInterpretation(state, actorId, playerText, acts, facts, privateText = [], extraSpeech = []) {
    validateActs(state, actorId, acts);
    this.checkQuotes(playerText, acts);
    this.checkQuotes(playerText, facts);
    for (const f of facts) if (f.mode === 'covert' && f.proposition.subject !== actorId) fail('INVALID_INPUT', 'Скрытое действие можно записать только за действующего персонажа.');
    // v3.4: мысль, заметка или скрытое действие — не обращение к персонажу и не сказанное вслух.
    for (const a of acts) if (isPrivate(privateText, a.quote)) fail('INVALID_INPUT', `Акт ${a.kind} опирается на непроизнесённый или скрытый текст: окружающие его не воспринимают.`, {details: {quote: a.quote.slice(0, 200)}});
    for (const f of facts) if (f.mode !== 'covert' && isPrivate(privateText, f.quote)) fail('INVALID_INPUT', 'Факт said/visible опирается на непроизнесённый или скрытый текст.', {details: {quote: f.quote.slice(0, 200)}});
    for (const f of facts) {
      if (f.to && !state.characters[f.to]) fail('UNKNOWN_CHARACTER', `Адресат ${f.to} не найден.`);
      if (f.mode !== 'said' && (f.to || f.volume)) fail('INVALID_INPUT', 'Адресат и громкость указываются только для сказанного (said).');
      if (f.volume && ['whisper', 'quiet'].includes(f.volume) && !f.to) fail('INVALID_INPUT', 'Для тихой речи укажите адресата (to).');
    }
    for (const x of [...acts.map(a => ({volume: a.volume, to: a.target})), ...facts.map(f => ({volume: f.volume, to: f.to}))]) {
      if (!['whisper', 'quiet'].includes(x.volume) || !x.to) continue;
      const p = state.scene.present.find(q => q.id === x.to);
      if (!p || p.distance !== 'near') fail('INVALID_INPUT', 'Шёпотом и вполголоса можно говорить только с тем, кто рядом (distance=near).');
    }
    return this.validateV36(state, actorId, playerText, acts, facts, extraSpeech);
  }
  checklistFor(t) {
    return [...engineChecklist(t.consequences, {absent: t.absent ?? []}), ...t.rules.filter(r => r.category === 'llm' && !r.overridden_by)
      .map(r => ({id: `rule:${r.id}@${r.version}`, rule_id: r.id, kind: 'rule', question: r.llm_question})),
    ...(t.constitution ? controllerChecklist(this.constitution.at(t.constitution.version)) : [])];
  }
  evaluateNarration(state, t, narration, reactionSpans) {
    const invariants = [...checkReactionSpans({narration, consequences: t.consequences, reaction_spans: reactionSpans, characters: state.characters, nameParts: isV35(state)}),
      ...checkAbsentSpeakers({narration, absent: t.absent ?? [], characters: state.characters})];
    const rules = this.rules.evaluate({rules: t.rules}, {narration, speech: t.speech});
    const violations = [...invariants.map(v => ({...v, checked_by: 'code'})), ...rules.violations];
    let constitution = {};
    if (t.constitution) {
      const c = this.constitution.at(t.constitution.version);
      const recent = state.turn_order.map(x => state.turns[x]).filter(x => x.status === 'committed').slice(-3).map(x => x.final.narration);
      violations.push(...checkPresentation({narration, state, turn: t, constitution: c, recent, timeline: isV35(state) ? this.timeline(state, t) : null}));
      constitution = {constitution: t.constitution, constitution_unverified: this.constitutionUnverified(c)};
    }
    // v3.6: решения игрока и события движка рассказчик не сочиняет; сомнительное — замечание, а не отказ.
    const guard = this.isLite(state) && isV36(state) ? guardNarration({narration, state, turn: t}) : null;
    if (guard) violations.push(...guard.violations);
    return {...(guard?.advisories.length ? {advisories: guard.advisories} : {}), passed: violations.length === 0, violations, rules_passed: rules.passed, llm_checklist: this.checklistFor(t),
      artistic_unverified: rules.artistic_unverified, skipped: rules.skipped, ruleset: t.ruleset, ...constitution};
  }
  /**
   * v3.5 (правка А7): время для проверки заголовка и воспоминаний. Подтверждение воспоминания — журнал вселенной:
   * сохранённый ход или событие фона (в сцене или вне присутствия, в любом месте) в пределах ±30 мин.
   */
  timeline(state, t) {
    const epoch = epochMs(state);
    const turns = state.turn_order.map(x => state.turns[x]).filter(x => x.status === 'committed' && x.turn_id !== t.turn_id && x.ends_ms !== undefined);
    const prev = turns.at(-1);
    let spans = null;
    const happened = () => spans ??= this.store.eventsOfTypes(state.id, ['ambience_minutes', 'offscreen_period', 'turn_committed']).flatMap(e =>
      e.type === 'ambience_minutes' ? e.payload.ambience.started ?? [] : e.type === 'offscreen_period' ? e.payload.happenings ?? []
        : state.turns[e.payload.turn_id]?.consequences?.ambience?.started ?? []).map(h => [h.started_ms, h.ends_ms]);
    const near = (at, [a, b]) => at >= a - RETRO_BACKING_MS && at <= b + RETRO_BACKING_MS;
    return {now_ms: absMs(state), start_ms: epoch, previous_end_ms: prev ? epoch + prev.ends_ms : null,
      backed: at => turns.some(x => near(at, [epoch + x.started_ms, epoch + x.ends_ms])) || happened().some(s => near(at, s))};
  }
  t_submit_narration(principal, input) {
    return this.mutate(principal, input, (state, emit) => {
      const t = state.turns[input.turn_id] ?? fail('TURN_NOT_FOUND', 'Ход не найден.');
      if (t.status !== 'resolved') fail('INVALID_STATE', `Повествование принимается только после расчёта реакций (статус ${t.status}).`);
      const result = this.evaluateNarration(state, t, input.narration, input.reaction_spans);
      const attempt = t.attempts.length + 1;
      // v3.4: рассказанное игроку в этом ходе — только из того, что присутствующий NPC мог рассказать (may_tell).
      const told = (input.told ?? []).map(ref => {
        if (!isV34(state)) fail('INVALID_INPUT', 'told относится к правилам lite-3.4.');
        const [npc] = ref.split(':');
        if ((t.absent ?? []).includes(npc) || !state.scene.present.some(p => p.id === npc)) fail('INVALID_INPUT', `${npc}: нет в сцене — рассказать не мог(ла).`);
        const item = mayTell(state, npc).find(x => x.ref === ref) ?? fail('INVALID_INPUT', `${ref}: этого нет в may_tell — персонаж этого не знает или уже рассказал.`);
        return {from: npc, to: t.actor, key: item.key, subject: item.claim.subject, predicate: item.claim.predicate, basis: item.basis, via: 'narration', turn_id: t.turn_id};
      });
      emit('narration_checked', {turn_id: input.turn_id, attempt, narration: input.narration, reaction_spans: input.reaction_spans, result, by: principal.id, source: 'narrator',
        ...(told.length ? {told} : {})});
      let committed = false, moved = null;
      if (result.passed && input.commit) {
        if (state.mode === 'strict') {
          // В строгом режиме сохраняет только шлюз после вердикта контролёра.
        } else {
          moved = this.commit(state, emit, t, attempt, principal);
          committed = true;
        }
      }
      // Lite: по умолчанию кратко — номера пунктов и статей без текстов вопросов (они не меняются от хода к ходу).
      const brief = !!t.constitution && input.detail !== 'full';
      const fell = committed ? this.fateLines(state, t) : [];
      return {turn_id: input.turn_id, attempt, passed: result.passed, committed, ...(fell.length ? {outcome: fell, final_text: state.turns[t.turn_id].final.narration, show: 'Покажите игроку final_text дословно: последний абзац — исход, записанный сервером.'} : {}), ...(moved ? {move: moved} : {}), violations: result.violations, ...(result.advisories ? {advisories: result.advisories} : {}),
        llm_checklist: brief ? result.llm_checklist.map(c => ({id: c.id})) : result.llm_checklist, artistic_unverified: result.artistic_unverified,
        ...(result.passed ? {} : {next: 'Исправьте указанные фрагменты и отправьте новую попытку, либо commit_turn с fallback=true.'}),
        ...(result.constitution_unverified ? {constitution_unverified: brief ? result.constitution_unverified.map(({article, level}) => ({article, level})) : result.constitution_unverified} : {}),
        ...(brief ? {detail: 'compact'} : {}),
        ...(committed && state.mode !== 'strict' && result.llm_checklist.length ? {warning: 'Пункты для независимой модели не проверены: в обычном режиме MCP это не гарантирует их исполнения.'} : {})};
    });
  }
  t_submit_verdict(principal, input) {
    return this.mutate(principal, input, (state, emit) => {
      const t = state.turns[input.turn_id] ?? fail('TURN_NOT_FOUND', 'Ход не найден.');
      const a = t.attempts.find(x => x.attempt === input.attempt) ?? fail('ATTEMPT_NOT_FOUND', 'Попытка не найдена.');
      if (a.by === principal.id) this.deny(principal, 'submit_verdict', 'автор повествования не может быть его контролёром');
      if (t.status !== 'resolved') fail('INVALID_STATE', 'Ход уже завершён.');
      const known = new Map(this.checklistFor(t).map(c => [c.id, c]));
      for (const v of input.verdicts) if (!known.has(v.id)) fail('INVALID_INPUT', `Неизвестный пункт проверки ${v.id}.`);
      emit('controller_verdict', {turn_id: input.turn_id, attempt: input.attempt, by: principal.id,
        verdicts: input.verdicts.map(v => ({...v, rule_id: known.get(v.id).rule_id ?? null}))});
      return {turn_id: input.turn_id, attempt: input.attempt, accepted: input.verdicts.every(v => v.pass)};
    });
  }
  /** Необратимые исходы хода готовыми строками: их пишет сервер, а не рассказчик. */
  fateLines(state, t) { return Object.entries(t.consequences?.perils?.statuses ?? {}).filter(([, s]) => s !== 'alive').map(([x, s]) => fateLine(state.characters[x].name, s)); }
  commit(state, emit, t, attempt, principal, source = 'narrator') {
    const a = t.attempts.find(x => x.attempt === attempt);
    const unverified = {
      llm_checks: source === 'server_fallback' ? [] : this.checklistFor(t).filter(c => !a.verdicts.some(v => v.verdicts.some(x => x.id === c.id && x.pass))).map(c => c.id),
      artistic: a.result.artistic_unverified.map(r => r.rule_id)
    };
    emit('turn_committed', {turn_id: t.turn_id, attempt, source, narration: isV36(state) ? seal(a.narration, this.fateLines(state, t)) : a.narration, consequences_hash: t.consequences.hash, by: principal.id, unverified,
      ...(a.told?.length ? {told: a.told} : {})});
    // Lite: время хода прибавляется в той же транзакции, что и сохранение, ровно один раз (повтор operation_id — из журнала).
    // v3.6: сначала то, что решил сам ход, — на момент хода; потом идёт время.
    this.settleObligations(state, emit);
    if (t.duration_ms > 0) advanceLite({state, ms: t.duration_ms, seed: this.store.seed(state.id), emit});
    return t.move ? this.finishMove(state, emit, principal, t) : null;
  }
  /** Вторая часть хода: уход, дорога, приход, действие на новом месте. Удержали или стало не до того — остаётся здесь, текст не теряется. */
  finishMove(state, emit, principal, t) {
    const m = t.move, held = t.consequences.reactions.filter(r => r.reaction === 'physical_resistance' && r.subject === t.actor);
    if (held.length || state.characters[t.actor].status !== 'alive') {
      emit('move_finished', {turn_id: t.turn_id, status: 'interrupted'});
      return {status: 'interrupted', by: held.map(r => r.npc_name), not_performed: `${m.quote}${m.text}`.trim(), note: 'Персонаж остался на месте; что делать дальше, решает игрок.'};
    }
    const entered = this.enterScene(state, emit, principal, {scene: m.scene, ...(m.travel_minutes ? {travel_minutes: m.travel_minutes} : {})}, true);
    emit('move_finished', {turn_id: t.turn_id, status: 'arrived'});
    const out = {status: 'arrived', scene_id: m.scene.id, game_time: gameTime(state), ...(entered.also_present ? {also_present: entered.also_present} : {}), ...(entered.not_here ? {not_here: entered.not_here} : {})};
    if (!m.text.trim()) return out;
    const here = id => state.scene.present.some(p => p.id === id), dropped = m.acts.filter(a => !here(a.target));
    const next = this.recordAction(state, emit, principal, {universe_id: state.id, turn_id: `${t.turn_id}:2`, actor_id: t.actor, player_text: m.text, acts: m.acts.filter(a => here(a.target)), facts: m.facts,
      ...(m.unspoken.length ? {unspoken: m.unspoken} : {}), duration_seconds: m.duration_seconds}, null, true);
    return {...out, ...(dropped.length ? {not_performed: dropped.map(a => ({quote: a.quote, why: `${state.characters[a.target].name} не здесь`}))} : {}), continuation: next, next: `submit_narration для хода ${next.turn_id}: дорога, приход и вторая часть действия.`};
  }
  t_commit_turn(principal, input) {
    return this.mutate(principal, input, (state, emit) => {
      const t = state.turns[input.turn_id] ?? fail('TURN_NOT_FOUND', 'Ход не найден.');
      if (t.status === 'committed') fail('ALREADY_COMMITTED', 'Ход уже сохранён.');
      if (t.status !== 'resolved') fail('INVALID_STATE', `Ход в статусе ${t.status}: последствия ещё не рассчитаны.`);
      if (input.fallback) {
        const fb = t.constitution ? liteFallback({turn: t, state}) : fallbackNarration({turn: t, characters: state.characters});
        const result = this.evaluateNarration(state, t, fb.narration, fb.reaction_spans);
        const attempt = t.attempts.length + 1;
        emit('narration_checked', {turn_id: t.turn_id, attempt, narration: fb.narration, reaction_spans: fb.reaction_spans,
          result: {...result, passed: true, fallback_rule_findings: result.violations, violations: []}, by: principal.id, source: 'server_fallback'});
        const moved = this.commit(state, emit, state.turns[t.turn_id], attempt, principal, 'server_fallback');
        return {turn_id: t.turn_id, committed: true, ...(moved ? {move: moved} : {}), source: 'server_fallback', narration: state.turns[t.turn_id].final.narration,
          note: 'Резервное повествование сервера: последствия применены без изменений, игрок не заблокирован.'};
      }
      if (!input.attempt) fail('INVALID_INPUT', 'Укажите attempt или fallback=true.');
      const a = t.attempts.find(x => x.attempt === input.attempt) ?? fail('ATTEMPT_NOT_FOUND', 'Попытка не найдена.');
      if (!a.result.passed) fail('NARRATION_REJECTED', 'Эта попытка не прошла проверку.', {details: {violations: a.result.violations}});
      if (state.mode === 'strict') {
        if (!CAPS[principal.role].includes('turn.commit_strict')) this.deny(principal, 'commit_turn', 'в строгом режиме ход сохраняет только шлюз или владелец');
        const passedIds = new Set(a.verdicts.flatMap(v => v.verdicts.filter(x => x.pass).map(x => x.id)));
        const missing = this.checklistFor(t).filter(c => !passedIds.has(c.id)).map(c => c.id);
        if (missing.length) fail('VERIFICATION_INCOMPLETE', 'Нет положительных вердиктов контролёра по всем пунктам.', {details: {missing}});
      }
      const moved = this.commit(state, emit, t, input.attempt, principal);
      return {turn_id: t.turn_id, committed: true, ...(moved ? {move: moved} : {}), attempt: input.attempt, narration: state.turns[t.turn_id].final.narration};
    });
  }
  t_withdraw_action(principal, input) {
    return this.mutate(principal, input, (state, emit) => {
      const t = state.turns[input.turn_id] ?? fail('TURN_NOT_FOUND', 'Ход не найден.');
      if (['resolved', 'committed'].includes(t.status)) fail('INTERPRETATION_SEALED', 'Реакции уже рассчитаны: ход нельзя отозвать, его можно только завершить.');
      if (t.status === 'withdrawn') fail('INVALID_STATE', 'Ход уже отозван.');
      if (principal.role === 'player' && principal.character_id !== t.actor) this.deny(principal, 'withdraw_action', 'чужой ход');
      emit('turn_withdrawn', {turn_id: input.turn_id, by: principal.id});
      return {turn_id: input.turn_id, status: 'withdrawn'};
    });
  }
  t_advance_time(principal, input) {
    return this.mutate(principal, input, (state, emit) => {
      this.noPendingTurn(state);
      if (this.isLite(state)) return this.advanceLiteTime(principal, state, input, emit);
      const consequences = advanceTime({state, hours: input.hours, seed: this.store.seed(state.id)});
      // Lite: самостоятельная социальная жизнь NPC за прошедшее время (без маршрутов и физики).
      const life = null; // профиль Lite обрабатывается в advanceLiteTime
      emit('time_advanced', {hours: input.hours, consequences, ...(life ? {life} : {})});
      const cognition = cognitionTick({state, hours: input.hours, seed: this.store.seed(state.id), tick: state.clock.tick_seq});
      emit('cognition_updated', {consequences: cognition});
      const base = {hours: input.hours, social_hours: state.clock.social_hours, ...(this.isLite(state) ? {game_time: gameTime(state)} : {})};
      // Отчёт о прошедшем времени не раскрывает скрытую деятельность NPC тем, кто её не должен видеть.
      if (!CAPS[principal.role].includes('read.hidden')) return {...base, note: 'NPC жили своей жизнью; подробности скрыты до появления игрового основания.',
        ...(life ? {incoming_contacts: this.liteContext(state, true).incoming_contacts} : {})};
      return {...base, social_events: consequences.social_events, intentions_done: consequences.intentions_done,
        decisions_created: [...consequences.decisions_created, ...cognition.decisions_created], knowledge_added: consequences.knowledge.length,
        cognition_log: cognition.cognition.log, ...(life ? {life: {periods: life.periods, events: life.social_events, bonds: life.bonds}} : {})};
    });
  }

  /**
   * Lite: время обрабатывается по периодам игрового календаря (src/lite/time.js), а не по вызовам.
   * Рассказчику — только итог и обращения NPC; владельцу и контролёру (read.hidden) — подробности.
   */
  advanceLiteTime(principal, state, input, emit) {
    const recapBefore = state.scene_life?.recap?.length ?? 0;
    const processed = advanceLite({state, hours: input.hours, seed: this.store.seed(state.id), emit, wait: true});
    // v3.4: что видно в сцене за время ожидания (уходы, возвращения, разговоры) — изобразить в следующем ходе обязательно.
    const recap = state.scene_life?.recap ?? [];
    const base = {hours: input.hours, social_hours: state.clock.social_hours, game_time: gameTime(state),
      ...(isV34(state) && recap.length ? {scene_recap: recap.map(r => ({npc: r.npc, name: r.npc_name, what: r.label, ...(r.reveal ? {reveal: r.reveal} : {})})),
        scene_recap_new: Math.max(0, recap.length - recapBefore)} : {})};
    if (!CAPS[principal.role].includes('read.hidden')) return {...base, note: 'NPC жили своей жизнью; подробности скрыты до появления игрового основания.',
      incoming_contacts: this.liteContext(state, true).incoming_contacts};
    return {...base, social_events: processed.flatMap(p => p.tick.social_events), intentions_done: processed.flatMap(p => p.tick.intentions_done),
      decisions_created: processed.flatMap(p => [...p.tick.decisions_created, ...p.life.decisions_created, ...p.cognition.decisions_created]),
      knowledge_added: processed.reduce((n, p) => n + p.tick.knowledge.length, 0), cognition_log: processed.flatMap(p => p.cognition.cognition.log),
      life: {periods: processed.length, days_reflected: processed.filter(p => p.life.life_state.reflected).length, cursor: state.life.cursor,
        events: processed.flatMap(p => p.life.social_events), bonds: processed.flatMap(p => p.life.bonds),
        ...(isV34(state) ? {agenda: processed.flatMap(p => p.agenda?.social_events ?? []), intentions_closed: processed.flatMap(p => p.agenda?.intentions_done ?? [])} : {})}};
  }

  // ---------- Объективный слой мира и скрытое познание ----------
  t_add_world_fact(principal, input) {
    return this.mutate(principal, input, (state, emit) => {
      this.noPendingTurn(state);
      if ((state.world?.facts ?? []).some(f => f.id === input.fact_id)) fail('FACT_EXISTS', 'Факт с таким id уже есть; факты мира не переписываются.');
      emit('world_fact_added', {kind: 'fact', item: {id: input.fact_id, proposition: input.proposition, note: input.note ?? '', source: principal.id, added_turn_seq: state.turn_seq}});
      return {fact_id: input.fact_id};
    });
  }
  t_add_evidence(principal, input) {
    return this.mutate(principal, input, (state, emit) => {
      this.noPendingTurn(state);
      if ((state.world?.evidence ?? []).some(e => e.id === input.evidence_id)) fail('EVIDENCE_EXISTS', 'Улика с таким id уже есть; улики не переписываются.');
      emit('world_fact_added', {kind: 'evidence', item: {id: input.evidence_id, indicates: input.indicates, strength: input.strength, place: input.place,
        difficulty: input.difficulty, description: input.description ?? '', source: principal.id, added_turn_seq: state.turn_seq, added_tick: state.clock.tick_seq}});
      return {evidence_id: input.evidence_id};
    });
  }
  t_world_observation(principal, input) {
    return this.mutate(principal, input, (state, emit) => {
      this.noPendingTurn(state);
      if (input.proposition.good !== undefined) this.needsV36(state, 'proposition.good');
      const mind = new Mind(state);
      for (const n of input.npc_ids) {
        const c = state.characters[n];
        if (!c) fail('UNKNOWN_CHARACTER', `Персонаж ${n} не найден.`);
        if (!isNpc(c) || c.status !== 'alive') fail('TARGET_NOT_ALIVE', `${c.name} не может наблюдать.`);
        mind.remember(n, {kind: 'observation', claim: input.proposition, source: 'self', reliability: input.reliability ?? 0.9, circumstances: input.circumstances ?? 'наблюдение'});
      }
      emit('cognition_updated', {consequences: mind.consequences()});
      return {observers: input.npc_ids.length};
    });
  }
  accuracy(s, p) {
    const facts = (s.world?.facts ?? []).map(f => f.proposition);
    if (p.subject === '?') return facts.some(f => f.predicate === p.predicate && f.value === p.value && !f.negated) ? 'true' : 'unknown';
    if (facts.some(f => sameFact(p, f))) return 'true';
    if (facts.some(f => contradicts(p, f) || (p.predicate === 'did' && f.predicate === 'did' && f.value === p.value && f.subject !== p.subject && !f.negated && !p.negated))) return 'false';
    if (p.negated && facts.some(f => sameFact({...p, negated: false}, f))) return 'false';
    return 'unknown';
  }
  t_get_cognition(principal, input) {
    const s = this.store.universe(input.universe_id).state;
    const cg = normalizeCognition(s.cognition);
    const by = x => !input.character_id || x.npc === input.character_id;
    const pick = (map, ids) => Object.fromEntries(Object.entries(map).filter(([k]) => ids.has(k)));
    const memIds = new Set(cg.memories.filter(by).map(m => m.id)), hypIds = new Set(cg.hypotheses.filter(by).map(h => h.id));
    const mems = pick(cg.provenance.memories, memIds);
    const rootIds = new Set(Object.values(mems).flatMap(p => p.roots));
    return {
      // Служебный слой (только read.hidden): первоисточники и цепочки передачи. Персонажу он неизвестен.
      provenance: {memories: mems, roots: pick(cg.provenance.roots, rootIds), hypotheses: pick(cg.provenance.hypotheses, hypIds)},
      memories: cg.memories.filter(by),
      hypotheses: cg.hypotheses.filter(by).map(h => ({...h, matches_world: this.accuracy(s, h.proposition)})),
      investigations: cg.investigations.filter(by),
      log: cg.log.filter(l => !input.character_id || l.npc === input.character_id || l.asked === input.character_id || l.to === input.character_id),
      ...(input.character_id ? {} : {world: s.world})
    };
  }
  /** Что рассказчику можно знать о поведении NPC сейчас: только при совместном присутствии, без раскрытия содержания скрытых гипотез. */
  encounterBriefs(s) {
    const names = Object.fromEntries(Object.values(s.characters).map(c => [c.id, c.name]));
    const out = [];
    for (const p of s.scene.present) {
      const npc = s.characters[p.id];
      if (!isNpc(npc) || npc.status !== 'alive' || !npc.personality?.cognition) continue;
      for (const o of s.scene.present) {
        if (o.id === p.id) continue;
        const ask = s.intentions.find(i => i.npc === p.id && i.about === o.id && i.status === 'active' && i.disclosure === 'on_encounter');
        const hs = (s.cognition?.hypotheses ?? []).filter(h => h.npc === p.id && ((h.kind === 'culprit' && h.proposition.subject === o.id) || h.blames === o.id));
        const confirmed = hs.find(h => h.status === 'confirmed');
        const suspicious = hs.some(h => h.status === 'open' && h.credence >= 0.5);
        if (ask) out.push({npc: p.id, about: o.id, behavior: `намерен(а) расспросить ${names[o.id]}: ${render(ask.topic ?? {subject: o.id, predicate: 'status', value: '?'}, names)}`});
        else if (confirmed && npc.personality.cognition.discretion < 0.5) out.push({npc: p.id, about: o.id, behavior: `открыто холоден(на) с ${names[o.id]}: убеждён(а), что ${render(confirmed.proposition, names)}`});
        else if (confirmed || suspicious) out.push({npc: p.id, about: o.id, behavior: `держится с ${names[o.id]} настороженнее обычного, причин не называет`});
      }
    }
    return out;
  }

  // ---------- Правила ----------
  ruleScopeAllowed(principal, scope) {
    if (scope === 'global') return principal.role === 'owner' && principal.universes === '*';
    const u = scope.slice('universe:'.length);
    return !!this.store.universe(u) && this.owns(principal, u);
  }
  guardScope(principal, scope, action) {
    if (!this.ruleScopeAllowed(principal, scope)) this.deny(principal, action, `нет прав владельца для области ${scope}`, scope);
  }
  t_get_active_rules(principal, input) { return this.rules.active(input.universe_id); }
  t_list_rules(principal, input) {
    const all = this.rules.list({scope: input.scope, includeInactive: input.include_inactive});
    return {rules: all.filter(r => r.scope === 'global' || this.canSee(principal, r.scope.slice(9)))};
  }
  visibleRule(principal, ruleId) {
    const r = this.rules.rule(ruleId);
    if (r.scope !== 'global' && !this.canSee(principal, r.scope.slice(9))) fail('RULE_NOT_FOUND', `Правило ${ruleId} не найдено.`);
    return r;
  }
  t_get_rule(principal, input) { this.visibleRule(principal, input.rule_id); return this.rules.history(input.rule_id); }
  t_propose_rule(principal, input) {
    this.guardScope(principal, input.scope, 'propose_rule');
    return this.rules.propose({principal, scope: input.scope, text: input.text, priority: input.priority ?? 50});
  }
  t_load_rules_document(principal, input) {
    this.guardScope(principal, input.scope, 'load_rules_document');
    return {proposed: this.rules.proposeDocument({principal, scope: input.scope, content: input.content, format: input.format,
      source_name: input.source_name ?? null, priority: input.priority ?? 50})};
  }
  t_approve_rule(principal, input) {
    this.guardScope(principal, this.visibleRule(principal, input.rule_id).scope, 'approve_rule');
    return this.rules.approve({principal, ruleId: input.rule_id, version: input.version, interpretationHash: input.interpretation_hash,
      acknowledgeConflicts: input.acknowledge_conflicts, categoryOverride: input.category_override, conditions: input.conditions});
  }
  t_reject_rule(principal, input) {
    this.guardScope(principal, this.visibleRule(principal, input.rule_id).scope, 'reject_rule');
    return this.rules.reject({principal, ruleId: input.rule_id, version: input.version, reason: input.reason ?? ''});
  }
  t_edit_rule(principal, input) {
    this.guardScope(principal, this.visibleRule(principal, input.rule_id).scope, 'edit_rule');
    return this.rules.edit({principal, ruleId: input.rule_id, text: input.text, priority: input.priority});
  }
  t_set_rule_status(principal, input) {
    this.guardScope(principal, this.visibleRule(principal, input.rule_id).scope, 'set_rule_status');
    return this.rules.setStatus({principal, ruleId: input.rule_id, action: input.action, reason: input.reason});
  }
}

Object.assign(SocialEngine.prototype, liteHandlers, placeHandlers, worldHandlers, {
  /** Статьи, исполнение которых в этом ходе не проверено ни кодом, ни контролёром (честная пометка для обычного режима). */
  constitutionUnverified(c) {
    return constitutionUnverifiedList(c);
  }
});

export {EngineError, activeDecisions};
