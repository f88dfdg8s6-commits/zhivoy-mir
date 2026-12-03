// Фасад Social Engine. Единственная точка входа для MCP, шлюза, CLI и тестов.
// Каждый вызов: проверка схемы → проверка прав по токену (не по заявлению) → транзакция с
// проверкой ревизии и идемпотентностью → события в подписанный журнал → отдельная копия результата.
import {Store} from './store.js';
import {reduce} from './reducer.js';
import {RuleRegistry} from './rules/registry.js';
import {checkReactionSpans, engineChecklist} from './rules/check.js';
import {extractSpeech} from './turn/speech.js';
import {fallbackNarration} from './turn/fallback.js';
import {resolveTurn, validateActs} from './social/resolve.js';
import {advanceTime} from './social/tick.js';
import {activeDecisions, isNpc, relation} from './social/state.js';
import {validateCharacter} from './model/character.js';
import {ACT_KINDS} from './model/acts.js';
import {arr, bool, check, id, int, num, obj, oneOf, str} from './schema.js';
import {EngineError, deepFreeze, detached, fail, hashOf, normalizeText, nowIso} from './util.js';
import {characterSchema} from './model/character.js';
import {CODE_CONDITIONS} from './rules/compile.js';

export const ROLES = ['owner', 'narrator', 'controller', 'player', 'server'];
export const CAPS = deepFreeze({
  owner: ['universe.create', 'universe.manage', 'character.manage', 'rules.manage', 'rules.read', 'turn.submit', 'turn.interpret',
    'turn.narrate', 'turn.commit', 'turn.commit_strict', 'turn.review', 'turn.withdraw', 'scene.set', 'time.advance', 'read.full', 'read.public', 'integrity.verify'],
  narrator: ['rules.read', 'turn.submit', 'turn.interpret', 'turn.narrate', 'turn.commit', 'scene.set', 'time.advance', 'read.full', 'read.public'],
  controller: ['rules.read', 'turn.review', 'read.full', 'read.public', 'integrity.verify'],
  player: ['rules.read', 'turn.submit', 'turn.withdraw', 'read.public'],
  server: ['rules.read', 'turn.submit', 'turn.interpret', 'turn.narrate', 'turn.commit', 'turn.commit_strict', 'turn.withdraw', 'scene.set', 'time.advance', 'read.full', 'read.public', 'integrity.verify']
});

const op = {operation_id: id};
const uni = {universe_id: id};
const rev = {expected_revision: int(0, 1e9)};
const actSchema = obj({kind: oneOf(ACT_KINDS), target: id, quote: str(5000, 1), check_success: bool}, ['kind', 'target', 'quote']);
const sceneSchema = obj({id, title: str(300), publicness: oneOf(['public', 'private']), noise: num(0, 1),
  present: arr(obj({id, distance: oneOf(['near', 'far'])}, ['id', 'distance']), 100), tags: arr(str(60), 20)}, ['id', 'publicness', 'noise', 'present']);
const conditionSchema = obj({kind: oneOf(CODE_CONDITIONS), phrase: str(200, 1), n: int(1, 1e6)}, ['kind']);
const scopeSchema = {type: 'string', maxLength: 120, pattern: '^(global|universe:[A-Za-z0-9_.:-]+)$'};

/** Описание инструментов: имя, право, схема, запись или чтение. MCP строится из этого же списка. */
export const TOOLS = [
  ['list_universes', 'read.public', obj({}), false, 'Список доступных вселенных.'],
  ['create_universe', 'universe.create', obj({...op, ...uni, title: str(200, 1), mode: oneOf(['standard', 'strict'])}, ['operation_id', 'universe_id', 'title', 'mode']), true,
    'Создать вселенную. strict — повествование публикуется только после проверки независимым контролёром через шлюз.'],
  ['upsert_character', 'character.manage', obj({...op, ...uni, ...rev, character: characterSchema}, ['operation_id', 'universe_id', 'expected_revision', 'character']), true,
    'Создать или изменить персонажа. Для NPC обязательна полная индивидуальная личность.'],
  ['set_character_status', 'character.manage', obj({...op, ...uni, ...rev, character_id: id, status: oneOf(['alive', 'unconscious', 'dead']), reason: str(1000, 1)},
    ['operation_id', 'universe_id', 'expected_revision', 'character_id', 'status', 'reason']), true, 'Изменить статус персонажа (только владелец или доверенный сервер мира).'],
  ['set_scene', 'scene.set', obj({...op, ...uni, ...rev, scene: sceneSchema}, ['operation_id', 'universe_id', 'expected_revision', 'scene']), true,
    'Задать социальный контекст сцены: кто присутствует, публичность, шум. Новая id сцены — смена сцены; устойчивые последствия сохраняются.'],
  ['get_turn_context', 'read.public', obj({...uni}, ['universe_id']), false,
    'Первый вызов на ход: сцена, ревизия, действующие правила (обязательны), состояние присутствующих NPC.'],
  ['submit_action', 'turn.submit', obj({...op, ...uni, ...rev, turn_id: id, actor_id: id, player_text: str(100000, 1), acts: arr(actSchema, 30, 1), extra_speech: arr(str(20000, 1), 50)},
    ['operation_id', 'universe_id', 'expected_revision', 'turn_id', 'actor_id', 'player_text', 'acts']), true,
    'Записать исходный текст действия дословно и его интерпретацию. Каждый акт ссылается на дословный фрагмент текста. В обычном режиме сервер сразу рассчитывает и запечатывает реакции NPC.'],
  ['review_interpretation', 'turn.review', obj({...op, ...uni, ...rev, turn_id: id, approved: bool, notes: str(2000)}, ['operation_id', 'universe_id', 'expected_revision', 'turn_id', 'approved']), true,
    'Строгий режим: контролёр утверждает или отклоняет интерпретацию до расчёта реакций.'],
  ['revise_interpretation', 'turn.interpret', obj({...op, ...uni, ...rev, turn_id: id, acts: arr(actSchema, 30, 1)}, ['operation_id', 'universe_id', 'expected_revision', 'turn_id', 'acts']), true,
    'Исправить отклонённую контролёром интерпретацию (до расчёта реакций).'],
  ['submit_narration', 'turn.narrate', obj({...op, ...uni, ...rev, turn_id: id, narration: str(200000, 1), reaction_spans: {type: 'object', properties: {}, required: [], additionalProperties: str(5000), maxProperties: 200}, commit: bool},
    ['operation_id', 'universe_id', 'expected_revision', 'turn_id', 'narration', 'reaction_spans']), true,
    'Передать повествование на проверку. reaction_spans: для каждой запечатанной реакции — точный фрагмент повествования. commit=true сохраняет ход, если проверка пройдена (обычный режим).'],
  ['submit_verdict', 'turn.review', obj({...op, ...uni, ...rev, turn_id: id, attempt: int(1, 1000), verdicts: arr(obj({id: str(200, 1), pass: bool, fragment: str(2000), reason: str(2000)}, ['id', 'pass']), 300, 1)},
    ['operation_id', 'universe_id', 'expected_revision', 'turn_id', 'attempt', 'verdicts']), true,
    'Независимый контролёр: вердикты по пунктам проверки, которые код проверить не может.'],
  ['commit_turn', 'turn.commit', obj({...op, ...uni, ...rev, turn_id: id, attempt: int(1, 1000), fallback: bool}, ['operation_id', 'universe_id', 'expected_revision', 'turn_id']), true,
    'Сохранить ход: принятая попытка повествования или серверное резервное повествование (fallback=true). Последствия берутся только из запечатанного расчёта.'],
  ['withdraw_action', 'turn.withdraw', obj({...op, ...uni, ...rev, turn_id: id}, ['operation_id', 'universe_id', 'expected_revision', 'turn_id']), true,
    'Отозвать ещё не рассчитанное действие. После расчёта реакций отзыв невозможен.'],
  ['advance_time', 'time.advance', obj({...op, ...uni, ...rev, hours: num(0.1, 24 * 365)}, ['operation_id', 'universe_id', 'expected_revision', 'hours']), true,
    'Прошло время: NPC исполняют собственные намерения (слухи, жалобы, союзы, конфликты). Обиды сами не исчезают.'],
  ['get_character', 'read.public', obj({...uni, character_id: id}, ['universe_id', 'character_id']), false, 'Карточка персонажа в объёме, разрешённом роли.'],
  ['get_turn', 'read.public', obj({...uni, turn_id: id}, ['universe_id', 'turn_id']), false, 'Запись хода: стадии, проверки, итог.'],
  ['get_history', 'read.full', obj({...uni, after: int(0, 1e9), limit: int(1, 500)}, ['universe_id']), false, 'Журнал событий вселенной.'],
  ['get_violations', 'read.full', obj({...uni}, ['universe_id']), false, 'Журнал нарушений правил повествованием.'],
  ['verify_integrity', 'integrity.verify', obj({...uni}, ['universe_id']), false, 'Проверить подписи журнала и пересчитать состояние из событий.'],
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
    'Отключить, включить, архивировать или восстановить правило. Только владелец.']
].map(([name, cap, schema, write, description]) => deepFreeze({name, cap, schema, write, description}));
Object.freeze(TOOLS);
const TOOL_MAP = new Map(TOOLS.map(t => [t.name, t]));

export class SocialEngine {
  constructor({store}) {
    this.store = store;
    this.rules = new RuleRegistry(store);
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
    if (!tool.write) return detached(handler(principal, input));
    return detached(this.idempotent(principal, name, input, () => handler(principal, input)));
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
    if (principal.universes !== '*' && !principal.universes.includes(universeId)) this.deny(principal, action, 'нет доступа к вселенной', universeId);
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
    return principal.role === 'owner' && (principal.universes === '*' || principal.universes.includes(universeId));
  }
  noPendingTurn(state) {
    if (state.pending_turn) fail('TURN_PENDING', `Сначала завершите ход ${state.pending_turn}.`, {technical: true, details: {pending_turn: state.pending_turn}});
  }

  // ---------- Вселенные и персонажи ----------
  t_list_universes(principal) {
    return {universes: this.store.universeIds().filter(u => principal.universes === '*' || principal.universes.includes(u))
      .map(id => { const u = this.store.universe(id); return {id, title: u.state.title, mode: u.state.mode, revision: u.revision}; })};
  }
  t_create_universe(principal, input) {
    if (this.store.universe(input.universe_id)) fail('UNIVERSE_EXISTS', 'Вселенная с таким id уже существует.');
    const state = reduce({}, {type: 'universe_created', payload: {id: input.universe_id, title: input.title, mode: input.mode, owner: principal.id, created_at: nowIso()}});
    const payload = {id: state.id, title: state.title, mode: state.mode, owner: state.owner, created_at: state.created_at};
    const revision = this.store.append(input.universe_id, {expectedRevision: 0, events: [{type: 'universe_created', payload}], state, stateHash: hashOf(state), principal, owner: principal.id});
    this.store.grantUniverse(principal.id, input.universe_id);
    return {universe_id: input.universe_id, revision};
  }
  t_upsert_character(principal, input) {
    const c = validateCharacter(input.character);
    return this.mutate(principal, input, (state, emit) => {
      this.noPendingTurn(state);
      emit('character_upserted', {character: c});
      return {character_id: c.id};
    });
  }
  t_set_character_status(principal, input) {
    return this.mutate(principal, input, (state, emit) => {
      this.noPendingTurn(state);
      if (!state.characters[input.character_id]) fail('UNKNOWN_CHARACTER', 'Персонаж не найден.');
      emit('character_status_set', {character_id: input.character_id, status: input.status, reason: input.reason});
      return {character_id: input.character_id, status: input.status};
    });
  }
  t_set_scene(principal, input) {
    return this.mutate(principal, input, (state, emit) => {
      this.noPendingTurn(state);
      for (const p of input.scene.present) if (!state.characters[p.id]) fail('UNKNOWN_CHARACTER', `Персонаж ${p.id} не найден.`);
      if (new Set(input.scene.present.map(p => p.id)).size !== input.scene.present.length) fail('INVALID_INPUT', 'Персонаж указан дважды.');
      const changed = input.scene.id !== state.scene.id;
      emit('scene_set', {scene: {title: '', tags: [], ...input.scene}});
      return {scene_id: input.scene.id, scene_changed: changed};
    });
  }

  // ---------- Контекст и чтение ----------
  t_get_turn_context(principal, input) {
    const u = this.store.universe(input.universe_id);
    const s = u.state;
    const full = CAPS[principal.role].includes('read.full');
    const {ruleset, rules} = this.rules.active(input.universe_id);
    const present = s.scene.present.map(p => ({...p, ...(full ? this.npcFull(s, p.id) : this.publicView(s, p.id))}));
    const pending = s.pending_turn ? this.turnView(s.turns[s.pending_turn], full) : null;
    return {
      universe_id: s.id, mode: s.mode, revision: u.revision, turn_seq: s.turn_seq, scene: s.scene, clock: s.clock,
      ruleset, rules: {
        code: rules.filter(r => r.category === 'code'), llm: rules.filter(r => r.category === 'llm'), artistic: rules.filter(r => r.category === 'artistic')
      },
      present, pending_turn: pending,
      recent_turns: s.turn_order.slice(-5).map(t => s.turns[t]).filter(t => t.status === 'committed').map(t => ({turn_id: t.turn_id, player_text: t.player_text, narration: t.final.narration})),
      ...(full ? {active_intentions: s.intentions.filter(i => i.status === 'active')} : {}),
      protocol: [
        '1. submit_action: исходный текст игрока дословно + акты с дословными цитатами.',
        '2. Сервер рассчитывает реакции NPC и запечатывает их; изменить их нельзя.',
        '3. submit_narration: повествование, где каждая запечатанная реакция изображена фрагментом из reaction_spans; речь игрока — дословно, если действует такое правило.',
        '4. При отказе исправьте повествование и повторите; если исправить не удаётся — commit_turn с fallback=true.',
        'Ограничение: MCP контролирует сохранение состояния, но не может помешать клиенту показать непроверенный текст. Строгий режим — только через внешний шлюз.'
      ]
    };
  }
  publicView(s, cid) {
    const c = s.characters[cid];
    if (!c) fail('UNKNOWN_CHARACTER', 'Персонаж не найден.');
    return {id: c.id, name: c.name, kind: c.kind, status: c.status, public_description: c.public_description};
  }
  npcFull(s, cid) {
    const c = s.characters[cid];
    if (!c) fail('UNKNOWN_CHARACTER', 'Персонаж не найден.');
    if (!isNpc(c)) return this.publicView(s, cid);
    const subjects = new Set([...Object.keys(s.relations[cid] ?? {}), ...s.scene.present.map(p => p.id)].filter(x => x !== cid));
    return {
      id: c.id, name: c.name, kind: c.kind, status: c.status, public_description: c.public_description, personality: c.personality,
      relations: Object.fromEntries([...subjects].map(x => [x, relation(s, cid, x)])),
      decisions: s.decisions.filter(d => d.npc === cid && d.status === 'active'),
      knowledge: s.knowledge[cid] ?? [],
      intentions: s.intentions.filter(i => i.npc === cid && i.status === 'active'),
      goals: s.goals[cid] ?? c.personality.goals.map(g => ({...g, status: 'active'})),
      boundary_history: s.history[cid] ? Object.fromEntries(Object.entries(s.history[cid]).map(([k, v]) => [k, v.boundary])) : {}
    };
  }
  turnView(t, full) {
    if (!t) return null;
    const base = {turn_id: t.turn_id, seq: t.seq, status: t.status, actor: t.actor, player_text: t.player_text, speech: t.speech, ruleset: t.ruleset};
    if (!full) return {...base, final: t.final && {narration: t.final.narration, source: t.final.source}};
    return {...base, rules: t.rules, interpretations: t.interpretations, reviews: t.reviews, consequences: t.consequences, attempts: t.attempts, final: t.final,
      checklist: t.consequences ? this.checklistFor(t) : []};
  }
  t_get_character(principal, input) {
    const s = this.store.universe(input.universe_id).state;
    if (CAPS[principal.role].includes('read.full')) return this.npcFull(s, input.character_id);
    if (principal.role === 'player' && principal.character_id === input.character_id) return {...this.publicView(s, input.character_id), own: true};
    return this.publicView(s, input.character_id);
  }
  t_get_turn(principal, input) {
    const s = this.store.universe(input.universe_id).state;
    const t = s.turns[input.turn_id];
    if (!t) fail('TURN_NOT_FOUND', 'Ход не найден.');
    return this.turnView(t, CAPS[principal.role].includes('read.full'));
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
    return {ok: chain.ok && replayHash === u.state_hash && hashOf(u.state) === u.state_hash && rules.ok, chain, rules,
      replay_matches_snapshot: replayHash === u.state_hash, snapshot_hash_valid: hashOf(u.state) === u.state_hash, revision: u.revision};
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
  t_submit_action(principal, input) {
    return this.mutate(principal, input, (state, emit) => {
      const existing = state.turns[input.turn_id];
      if (existing) fail('TURN_EXISTS', 'turn_id уже использован; при повторе передайте тот же operation_id.');
      const actor = state.characters[input.actor_id];
      if (principal.role === 'player' && principal.character_id !== input.actor_id) this.deny(principal, 'submit_action', 'игрок может действовать только своим персонажем', input.actor_id);
      if (!actor) fail('UNKNOWN_CHARACTER', 'Действующий персонаж не найден.');
      if (actor.kind === 'npc' && !['narrator', 'owner', 'server'].includes(principal.role)) this.deny(principal, 'submit_action', 'действия NPC задаёт только рассказчик', input.actor_id);
      this.noPendingTurn(state);
      validateActs(state, input.actor_id, input.acts);
      this.checkQuotes(input.player_text, input.acts);
      for (const extra of input.extra_speech ?? []) if (!normalizeText(input.player_text).includes(normalizeText(extra))) fail('QUOTE_NOT_IN_SOURCE', 'Дополнительная реплика не найдена в исходном тексте.');
      const speech = [...new Set([...extractSpeech(input.player_text), ...(input.extra_speech ?? [])])];
      const {ruleset, rules} = this.rules.active(input.universe_id); // загружается из базы для каждого хода
      emit('turn_action_recorded', {turn_id: input.turn_id, actor: input.actor_id, player_text: input.player_text, speech,
        submitted_by: {id: principal.id, role: principal.role}, ruleset, rules});
      const strict = state.mode === 'strict';
      emit('turn_interpreted', {turn_id: input.turn_id, acts: input.acts, by: principal.id, needs_review: strict});
      if (!strict) this.resolve(state, emit, input.turn_id);
      return {turn_id: input.turn_id, status: state.turns[input.turn_id].status, speech_segments: speech, ruleset,
        ...(strict ? {next: 'review_interpretation (контролёр)'} : this.sealedView(state.turns[input.turn_id]))};
    });
  }
  resolve(state, emit, turnId) {
    const t = state.turns[turnId];
    const consequences = resolveTurn({state, turnId, actorId: t.actor, acts: t.acts, seed: this.store.seed(state.id)});
    emit('turn_resolved', {turn_id: turnId, consequences});
  }
  sealedView(t) {
    return {consequences: {hash: t.consequences.hash, reactions: t.consequences.reactions,
      decisions_created: t.consequences.decisions_created, decisions_revoked: t.consequences.decisions_revoked, decisions_kept: t.consequences.decisions_kept,
      intentions: t.consequences.intentions},
    narration_requirements: {
      reaction_spans: t.consequences.reactions.map(r => ({id: r.id, npc: r.npc_name, must_depict: r.label})),
      verbatim_speech: t.speech,
      rules: t.rules.map(r => ({id: r.id, version: r.version, category: r.category, text: r.text}))
    }};
  }
  t_review_interpretation(principal, input) {
    return this.mutate(principal, input, (state, emit) => {
      const t = state.turns[input.turn_id] ?? fail('TURN_NOT_FOUND', 'Ход не найден.');
      if (t.status !== 'awaiting_review') fail('INVALID_STATE', `Ход в статусе ${t.status}.`);
      if (t.interpretations.at(-1).by === principal.id) this.deny(principal, 'review_interpretation', 'автор интерпретации не может её утверждать');
      emit('interpretation_reviewed', {turn_id: input.turn_id, approved: input.approved, notes: input.notes ?? '', by: principal.id});
      if (input.approved) this.resolve(state, emit, input.turn_id);
      return {turn_id: input.turn_id, status: state.turns[input.turn_id].status, ...(input.approved ? this.sealedView(state.turns[input.turn_id]) : {})};
    });
  }
  t_revise_interpretation(principal, input) {
    return this.mutate(principal, input, (state, emit) => {
      const t = state.turns[input.turn_id] ?? fail('TURN_NOT_FOUND', 'Ход не найден.');
      if (!['interpretation_rejected', 'awaiting_review'].includes(t.status)) fail('INTERPRETATION_SEALED', 'Реакции уже рассчитаны: интерпретацию изменить нельзя.');
      validateActs(state, t.actor, input.acts);
      this.checkQuotes(t.player_text, input.acts);
      emit('turn_interpreted', {turn_id: input.turn_id, acts: input.acts, by: principal.id, needs_review: true});
      return {turn_id: input.turn_id, status: 'awaiting_review'};
    });
  }
  checklistFor(t) {
    return [...engineChecklist(t.consequences), ...t.rules.filter(r => r.category === 'llm' && !r.overridden_by)
      .map(r => ({id: `rule:${r.id}@${r.version}`, rule_id: r.id, kind: 'rule', question: r.llm_question}))];
  }
  evaluateNarration(state, t, narration, reactionSpans) {
    const invariants = checkReactionSpans({narration, consequences: t.consequences, reaction_spans: reactionSpans, characters: state.characters});
    const rules = this.rules.evaluate({rules: t.rules}, {narration, speech: t.speech});
    const violations = [...invariants.map(v => ({...v, checked_by: 'code'})), ...rules.violations];
    return {passed: violations.length === 0, violations, rules_passed: rules.passed, llm_checklist: this.checklistFor(t),
      artistic_unverified: rules.artistic_unverified, skipped: rules.skipped, ruleset: t.ruleset};
  }
  t_submit_narration(principal, input) {
    return this.mutate(principal, input, (state, emit) => {
      const t = state.turns[input.turn_id] ?? fail('TURN_NOT_FOUND', 'Ход не найден.');
      if (t.status !== 'resolved') fail('INVALID_STATE', `Повествование принимается только после расчёта реакций (статус ${t.status}).`);
      const result = this.evaluateNarration(state, t, input.narration, input.reaction_spans);
      const attempt = t.attempts.length + 1;
      emit('narration_checked', {turn_id: input.turn_id, attempt, narration: input.narration, reaction_spans: input.reaction_spans, result, by: principal.id, source: 'narrator'});
      let committed = false;
      if (result.passed && input.commit) {
        if (state.mode === 'strict') {
          // В строгом режиме сохраняет только шлюз после вердикта контролёра.
        } else {
          this.commit(state, emit, t, attempt, principal);
          committed = true;
        }
      }
      return {turn_id: input.turn_id, attempt, passed: result.passed, committed, violations: result.violations,
        llm_checklist: result.llm_checklist, artistic_unverified: result.artistic_unverified,
        ...(result.passed ? {} : {next: 'Исправьте указанные фрагменты и отправьте новую попытку, либо commit_turn с fallback=true.'}),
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
  commit(state, emit, t, attempt, principal, source = 'narrator') {
    const a = t.attempts.find(x => x.attempt === attempt);
    const unverified = {
      llm_checks: source === 'server_fallback' ? [] : this.checklistFor(t).filter(c => !a.verdicts.some(v => v.verdicts.some(x => x.id === c.id && x.pass))).map(c => c.id),
      artistic: a.result.artistic_unverified.map(r => r.rule_id)
    };
    emit('turn_committed', {turn_id: t.turn_id, attempt, source, narration: a.narration, consequences_hash: t.consequences.hash, by: principal.id, unverified});
  }
  t_commit_turn(principal, input) {
    return this.mutate(principal, input, (state, emit) => {
      const t = state.turns[input.turn_id] ?? fail('TURN_NOT_FOUND', 'Ход не найден.');
      if (t.status === 'committed') fail('ALREADY_COMMITTED', 'Ход уже сохранён.');
      if (t.status !== 'resolved') fail('INVALID_STATE', `Ход в статусе ${t.status}: последствия ещё не рассчитаны.`);
      if (input.fallback) {
        const fb = fallbackNarration({turn: t, characters: state.characters});
        const result = this.evaluateNarration(state, t, fb.narration, fb.reaction_spans);
        const attempt = t.attempts.length + 1;
        emit('narration_checked', {turn_id: t.turn_id, attempt, narration: fb.narration, reaction_spans: fb.reaction_spans,
          result: {...result, passed: true, fallback_rule_findings: result.violations, violations: []}, by: principal.id, source: 'server_fallback'});
        this.commit(state, emit, state.turns[t.turn_id], attempt, principal, 'server_fallback');
        return {turn_id: t.turn_id, committed: true, source: 'server_fallback', narration: fb.narration,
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
      this.commit(state, emit, t, input.attempt, principal);
      return {turn_id: t.turn_id, committed: true, attempt: input.attempt, narration: a.narration};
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
      const consequences = advanceTime({state, hours: input.hours, seed: this.store.seed(state.id)});
      emit('time_advanced', {hours: input.hours, consequences});
      return {social_events: consequences.social_events, intentions_done: consequences.intentions_done,
        decisions_created: consequences.decisions_created, knowledge_added: consequences.knowledge.length};
    });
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
    return {rules: all.filter(r => r.scope === 'global' || principal.universes === '*' || principal.universes.includes(r.scope.slice(9)))};
  }
  visibleRule(principal, ruleId) {
    const r = this.rules.rule(ruleId);
    if (r.scope !== 'global' && principal.universes !== '*' && !principal.universes.includes(r.scope.slice(9))) fail('RULE_NOT_FOUND', `Правило ${ruleId} не найдено.`);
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

export {EngineError, activeDecisions};
