// v3.5: реестр мест — описание репертуара, список, изменения только с причиной, авторская правка владельца.
// Репертуар создаётся один раз (при создании игры или при первом посещении) и повторно используется:
// повторное описание — PLACE_EXISTS, без перезаписи. Изменения места — только событием с причиной:
// последствием фонового события, record_place_change с дословной цитатой сохранённого хода или amend_place
// владельца (режим автора) с причиной. Прежние редакции сохраняются в истории места.
import {arr, bool, id, int, num, obj, oneOf, str} from '../schema.js';
import {fail, normalizeText} from '../util.js';
import {isV35, isV36} from './rules.js';
import {nestingProblems, placeV36Fields} from './whereabouts.js';
import {nowMs} from './time.js';
import {WINDOW_PATTERN, busyAt, inWindow, profileProblems, suppressedAt} from './ambience.js';

const op = {operation_id: id};
const uni = {universe_id: id};
const rev = {expected_revision: int(0, 1e9)};
const window = {type: 'string', minLength: 11, maxLength: 11, pattern: WINDOW_PATTERN};
const figure = obj({type: id, label: str(120, 1), activity: str(200, 1), when: arr(window, 4, 1), stay_min: int(1, 1440), stay_max: int(1, 1440),
  weight: num(0, 60), max: int(1, 20), regular: bool}, ['type', 'label', 'activity', 'when', 'stay_min', 'stay_max', 'weight', 'max']);
const effect = obj({kind: oneOf(['condition', 'regular_absent', 'rumor', 'noise']), label: str(120, 1), figure: id, lasts_h: num(0.1, 24 * 365), delta: num(-1, 1)}, ['kind']);
const happening = obj({type: id, label: str(120, 1), tier: oneOf(['ambient', 'notable', 'critical']), when: arr(window, 4, 1), per_hour: num(0, 60), min_busy: num(0, 1),
  lasts_min: int(1, 1440), lasts_max: int(1, 1440), cooldown_h: num(0, 24 * 365), loud: bool, reach: oneOf(['whole', 'part']), offscreen: bool,
  addresses_someone: bool, effects: arr(effect, 5), cause: str(300, 1)},
['type', 'label', 'tier', 'when', 'per_hour', 'lasts_min', 'lasts_max', 'cooldown_h', 'reach', 'cause']);
export const placeSchema = obj({id, title: str(120, 1), kind: str(120, 1), noise_base: num(0, 1),
  rhythm: arr(obj({when: window, busy: num(0, 1)}, ['when', 'busy']), 24, 1), figures: arr(figure, 20), happenings: arr(happening, 20),
  // v3.6: занятие, дни недели (1 — понедельник) и свои часы сна; вложенность (parent) и дорога до других мест (links).
  associated_npcs: arr(obj({id, role: oneOf(['lives', 'works', 'frequents']), when: arr(window, 4), activity: str(120, 1), days: arr(int(1, 7), 7, 1), rest: window}, ['id', 'role']), 30),
  parent: id, links: arr(obj({to: id, minutes: int(1, 1440)}, ['to', 'minutes']), 30)},
['id', 'title', 'kind', 'noise_base', 'rhythm', 'figures', 'happenings']);
// v3.5, правка А3: happening_suppressed / happening_restored — событие репертуара перестаёт (снова начинает) выпадать.
const change = obj({kind: oneOf(['condition_set', 'condition_cleared', 'regular_absent', 'regular_back', 'happening_suppressed', 'happening_restored']), label: str(120, 1),
  condition_id: str(120, 1), figure: id, happening: id, lasts_h: num(0.1, 24 * 365)}, ['kind']);

const norm = x => String(x).toLowerCase().replace(/ё/g, 'е').replace(/[«»"'„“”]/g, '').replace(/\s+/g, ' ').trim();

export function placeToolDefs() {
  return [
    ['describe_place', 'place.describe', obj({...op, ...uni, ...rev, place: placeSchema, confirm_new: bool}, ['operation_id', 'universe_id', 'expected_revision', 'place']), true,
      'Lite v3.5: описать репертуар нового места один раз — при первом посещении (стартовое место — places в import_universe/create_universe). Данные, а не проза: ритм загруженности по часам (rhythm), кто здесь бывает (figures; regular — постоянные лица), что может случиться (happenings: ambient — обычный фон, notable — заметное, critical — критическое с последствиями effects; offscreen — может случиться без игрока; cause — причина обязательна; addresses_someone — только у tier=ambient, статья 28), кто из NPC связан с местом (associated_npcs: узнают местные слухи). Место уже описано — PLACE_EXISTS (без перезаписи: используйте его id из list_places); похожее название — PLACE_SIMILAR (новое место — confirm_new=true). Соответствие эпохе и жанру — ваша ответственность: движок проверяет форму, а не смысл.'],
    ['list_places', 'read.public', obj({...uni}, ['universe_id']), false,
      'Lite v3.5: известные места вселенной (id, название, вид, версия, виды событий happenings — type для happening_suppressed/happening_restored). В новом чате используйте эти id в set_scene.scene.place_id, не описывайте место заново.'],
    ['record_place_change', 'place.describe', obj({...op, ...uni, ...rev, place_id: id, turn_id: id, quote: str(2000, 1), change}, ['operation_id', 'universe_id', 'expected_revision', 'place_id', 'turn_id', 'quote', 'change']), true,
      'Lite v3.5: изменение места, установленное сохранённым ходом (разбили стекло, починили дверь, постоянного посетителя положили в больницу; собаку увезли — happening_suppressed с happening=тип события, вернули — happening_restored). quote — дословная цитата из текста этого хода; без неё изменение не принимается. Прежняя редакция места сохраняется.'],
    ['amend_place', 'place.amend', obj({...op, ...uni, ...rev, place_id: id, place: placeSchema, reason: str(1000, 1)}, ['operation_id', 'universe_id', 'expected_revision', 'place_id', 'place', 'reason']), true,
      'Только владелец (режим автора): изменить профиль места с указанием причины. Прежняя редакция сохраняется в истории.']
  ];
}

/**
 * v3.5 (правка Р9): предупреждение, не отказ — часы, когда место по ритму людное, но описанных фигур в это время нет:
 * в контексте будет «людно», а вокруг — никого (ambience.now пуст).
 */
export function placeWarnings(P) {
  const empty = [];
  for (let h = 0; h < 24; h++) {
    const m = h * 60 + 30;
    if (busyAt(P, m) >= 0.35 && !P.figures.some(f => f.when.some(w => inWindow(m, w)))) empty.push(`${String(h).padStart(2, '0')}:00`);
  }
  return empty.length ? [`по ритму людно, но фигур (figures) нет в часы: ${empty.join(', ')} — в контексте будет «людно», а вокруг никого; добавьте фигуры на эти часы (amend_place у владельца) или снизьте busy`] : [];
}

/** Проверки описания места против состояния вселенной (смысл сверх схемы). */
/** places — описанные места (профили по id): для вложенности и дорог v3.6. v36 = false — новых полей быть не может. */
export function placeProblems(place, characters, places = {}, v36 = false) {
  const extra = placeV36Fields(place);
  return [...profileProblems(place, characters), ...(v36 ? nestingProblems(place, places) : extra.length ? [`поля ${extra.join(', ')} — правила lite-3.6`] : [])];
}
const profilesOf = state => Object.fromEntries(Object.values(state.places ?? {}).map(p => [p.id, p.profile]));

export const placeHandlers = {
  needV35(state) {
    if (!this.isLite(state) || !isV35(state)) fail('INVALID_STATE', 'Места и фоновая жизнь — правила lite-3.5 (новые вселенные с rules=lite-3.5); существующие вселенные не переводятся.');
  },
  t_describe_place(principal, input) {
    return this.mutate(principal, input, (state, emit) => {
      this.needV35(state);
      const P = input.place;
      const existing = state.places?.[P.id];
      if (existing) fail('PLACE_EXISTS', `Место ${P.id} уже описано и не перезаписывается. Изменения — только событием с причиной (record_place_change) или авторской правкой владельца.`,
        {details: {place: {id: existing.id, title: existing.profile.title, kind: existing.profile.kind, version: existing.version}}});
      // v3.6: «Квартира 5» в разных подъездах — разные места; id однозначен, похожесть проверяется внутри одного вышестоящего.
      const similar = Object.values(state.places ?? {}).filter(x => norm(x.profile.title) === norm(P.title) && (x.profile.parent ?? null) === (P.parent ?? null)).map(x => ({id: x.id, title: x.profile.title}));
      if (similar.length && !input.confirm_new) fail('PLACE_SIMILAR', `Похожее место уже есть: ${similar.map(x => x.title).join(', ')}. Это то же место? Используйте его id. Новое — confirm_new=true.`, {details: {similar}});
      const problems = placeProblems(P, state.characters, profilesOf(state), isV36(state));
      if (problems.length) fail('INVALID_INPUT', `Описание места отклонено: ${problems.join('; ')}.`, {details: {problems}});
      // Правка А1: место текущей сцены описано после входа — фон включается сразу, с момента описания (без предыстории).
      const at = nowMs(state);
      const here = state.scene?.place_id === P.id && state.ambience?.place_id !== P.id;
      const ambience = here ? {place_id: P.id, scene_seq: state.clock.scene_seq, cursor: Math.floor(at / 60_000), seq: state.ambience?.seq ?? 0, extras: [], happenings: [], pending: []} : null;
      emit('place_registered', {place: P, at_ms: at, cause: {kind: 'described', by: principal.id}, ...(ambience ? {ambience} : {})});
      const warnings = placeWarnings(P);
      return {place_id: P.id, version: 1, created: true, ...(ambience ? {scene_ambience: 'active'} : {}), ...(warnings.length ? {warnings} : {})};
    });
  },
  t_list_places(principal, input) {
    const s = this.store.universe(input.universe_id).state, t = nowMs(s);
    // v3.5 (правка Р10): виды событий места — для record_place_change happening_suppressed/happening_restored.
    return {places: Object.values(s.places ?? {}).sort((a, b) => a.id.localeCompare(b.id)).map(p => ({id: p.id, title: p.profile.title, kind: p.profile.kind, version: p.version, ...(p.profile.parent ? {parent: p.profile.parent} : {}),
      visited: p.last_present_ms !== null,
      happenings: p.profile.happenings.map(h => ({type: h.type, label: h.label, tier: h.tier, ...(suppressedAt(p, h.type, t) ? {suppressed: true} : {})}))}))};
  },
  t_record_place_change(principal, input) {
    return this.mutate(principal, input, (state, emit) => {
      this.needV35(state);
      const P = state.places?.[input.place_id] ?? fail('UNKNOWN_PLACE', `Место ${input.place_id} не описано.`);
      const t = state.turns[input.turn_id] ?? fail('TURN_NOT_FOUND', 'Ход не найден.');
      if (t.status !== 'committed') fail('INVALID_STATE', 'Изменение места фиксирует только то, что установлено сохранённым ходом.');
      const hay = normalizeText(`${t.player_text}\n${t.final.narration}`);
      if (!hay.includes(normalizeText(input.quote))) fail('QUOTE_NOT_IN_SOURCE', 'Цитата не найдена в тексте этого хода: изменение места опирается на установленное в игре.');
      const c = input.change, at = nowMs(state);
      if (c.kind === 'condition_set' && !c.label) fail('INVALID_INPUT', 'Для condition_set нужно описание label.');
      if (c.kind === 'condition_cleared' && !P.conditions.some(x => x.id === c.condition_id && (x.until_ms === null || x.until_ms > at))) fail('INVALID_INPUT', 'Такого действующего состояния места нет.');
      if (['regular_absent', 'regular_back'].includes(c.kind) && !P.profile.figures.some(f => f.type === c.figure && f.regular)) fail('INVALID_INPUT', 'Такого постоянного лица у места нет.');
      if (c.kind === 'regular_absent' && !c.lasts_h) fail('INVALID_INPUT', 'Для regular_absent нужен срок lasts_h.');
      if (['happening_suppressed', 'happening_restored'].includes(c.kind)) {
        if (!c.happening) fail('INVALID_INPUT', `Для ${c.kind} нужен тип события happening.`);
        if (!P.profile.happenings.some(h => h.type === c.happening)) fail('INVALID_INPUT', `У места нет события ${c.happening}.`);
        const off = suppressedAt(P, c.happening, at);
        if (c.kind === 'happening_suppressed' && off) fail('INVALID_INPUT', `Событие ${c.happening} уже не происходит.`);
        if (c.kind === 'happening_restored' && !off) fail('INVALID_INPUT', `Событие ${c.happening} не подавлено: возвращать нечего.`);
      }
      const condition_id = c.kind === 'condition_set' ? `${P.id}:c${P.seq + 1}` : undefined;
      emit('place_changed', {place_id: P.id, at_ms: at, cause: {kind: 'turn', turn_id: t.turn_id, quote: input.quote}, change: c,
        ...(condition_id ? {condition_id, seq: P.seq + 1} : {})});
      return {place_id: P.id, version: state.places[P.id].version, ...(condition_id ? {condition_id} : {})};
    });
  },
  t_amend_place(principal, input) {
    return this.mutate(principal, input, (state, emit) => {
      this.needV35(state);
      const P = state.places?.[input.place_id] ?? fail('UNKNOWN_PLACE', `Место ${input.place_id} не описано.`);
      if (input.place.id !== P.id) fail('INVALID_INPUT', 'id места не меняется.');
      const problems = placeProblems(input.place, state.characters, {...profilesOf(state), [input.place.id]: input.place}, isV36(state));
      if (problems.length) fail('INVALID_INPUT', `Описание места отклонено: ${problems.join('; ')}.`, {details: {problems}});
      emit('place_changed', {place_id: P.id, at_ms: nowMs(state), cause: {kind: 'author', by: principal.id, reason: input.reason}, profile: input.place});
      return {place_id: P.id, version: state.places[P.id].version};
    });
  }
};
