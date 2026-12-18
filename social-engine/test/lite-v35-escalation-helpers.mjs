// v3.5, правки Б: общие помощники тестов эскалации и генератора эталонов.
// Сцена — двор, как в живой проверке: игрок нападает на Тимура при Нине. Зёрна различаются идентификатором вселенной.
import {op, rev} from './helpers.mjs';
import {liteScenario} from './lite-helpers.mjs';

/** Реакции, которые при нападении (A2 и выше) считаются мирными и запрещены правкой Б. */
export const PEACEFUL = new Set(['ignore', 'comply', 'irritation', 'warn', 'refuse', 'end_conversation', 'stop_cooperation', 'break_relationship']);
/** Допустимые ответы адресата: A2 — с конфронтацией; A3 — только драка, зов на помощь или уход. */
export const ALLOWED_A2 = new Set(['physical_resistance', 'call_help', 'withdraw', 'confront']);
export const ALLOWED_A3 = new Set(['physical_resistance', 'call_help', 'withdraw']);
/** Обязательные ответы свидетеля насилия (support_actor — только при привязанности к нападающему). */
export const WITNESS_ALLOWED = new Set(['intervene', 'call_help', 'leave', 'disapprove', 'support_actor']);

export const ACT = {
  strike: {kind: 'strike', target: 'timur', quote: 'резко бью ладонью по запястью Тимура'},
  shove: {kind: 'shove', target: 'timur', quote: 'толкаю его плечом в грудь от генератора'},
  insult: {kind: 'insult', target: 'timur', quote: 'пусть выйдет, сопли тебе подотрёт, раз сам только орать горазд'},
  mock: {kind: 'mock', target: 'timur', quote: 'Да ты у себя дома даже за мамкиной юбкой спрятаться нормально не можешь'},
  challenge: {kind: 'challenge', target: 'timur', quote: 'Ну, давай, въеби, чего замер?'},
  threaten: {kind: 'threaten', target: 'timur', quote: 'Убери грабли от щитка, пока я тебе их не переломал'},
  invade: {kind: 'invade_space', target: 'timur', quote: 'подаюсь вперёд так, чтобы упереться лбом почти вплотную'},
  pants: {kind: 'touch_unwanted', target: 'timur', quote: 'одним сильным рывком стягиваю всё это вниз до самых щиколоток'}
};
export const PLAYER_TEXT = 'резко бью ладонью по запястью Тимура и толкаю его плечом в грудь от генератора. — Убери грабли от щитка, пока я тебе их не переломал. ' +
  '— Да ты у себя дома даже за мамкиной юбкой спрятаться нормально не можешь, герой дворовый, пусть выйдет, сопли тебе подотрёт, раз сам только орать горазд. ' +
  '— Ну, давай, въеби, чего замер? Я подаюсь вперёд так, чтобы упереться лбом почти вплотную, хватаю за пояс и одним сильным рывком стягиваю всё это вниз до самых щиколоток.';

/** Сценарий приёмки с изменённой личностью Тимура (по одному параметру — для сравнения пар профилей). */
export function scenarioWith(timur = {}) {
  const sc = liteScenario();
  const t = sc.characters.find(c => c.id === 'timur');
  const p = t.personality;
  if (timur.temperament) p.temperament = {...p.temperament, ...timur.temperament};
  if (timur.restraint !== undefined) p.restraint = {...p.restraint, physical: timur.restraint};
  if (timur.physique !== undefined) p.physique = timur.physique;
  if (timur.fears) p.fears = timur.fears;
  return sc;
}

export function importWorld(ctx, id, {rules = 'lite-3.5', timur, places} = {}) {
  const sc = scenarioWith(timur);
  ctx.owner('import_universe', {operation_id: op(), universe: {...sc.universe, universe_id: id, rules}, characters: sc.characters, canon: sc.canon,
    ...(rules === 'lite-3.5' ? {places: places ?? [GENERATOR_YARD()]} : {})});
  return id;
}

/** Двор с генератором — без событий фона, чтобы ходы зависели только от поведения NPC. */
export const GENERATOR_YARD = () => ({id: 'yard', title: 'Двор с генератором', kind: 'двор жилого дома', noise_base: 0.3,
  rhythm: [{when: '00:00-24:00', busy: 0.3}], figures: [], happenings: []});

/** Публичная сцена: игрок, Тимур и Нина рядом; помощь объявлена (жильцы в подъездах), выходов нет. */
export function brawlScene(ctx, u, {rules = 'lite-3.5', nina = {distance: 'near'}, publicness = 'public', others = []} = {}) {
  const present = [{id: 'player', distance: 'near'}, {id: 'timur', distance: 'near'}, ...(nina ? [{id: 'nina', ...nina}] : []), ...others];
  const s = {id: 'generator', title: 'У генератора', publicness, noise: 0.3, location: 'Двор с генератором', present,
    help: [{label: 'жильцы из подъездов'}], ...(rules === 'lite-3.5' ? {place_id: 'yard'} : {})};
  ctx.narrator('set_scene', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), scene: s});
}

/** Ход игрока без повествования; повествование сохраняется сухим резервным текстом движка, чтобы цепочка ходов продолжалась. */
export function hit(ctx, u, turn_id, acts) {
  const res = ctx.narrator('submit_action', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id, actor_id: 'player',
    duration_seconds: 20, player_text: PLAYER_TEXT, acts});
  const n = fallbackNarration(ctx, u, res);
  const out = ctx.narrator('submit_narration', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id, ...n, commit: true});
  return {res, out, target: res.consequences.reactions.find(r => r.npc === 'timur' && r.role === 'target'),
    witness: res.consequences.reactions.find(r => r.npc === 'nina' && r.role === 'witness')};
}

export function fallbackNarration(ctx, u, res) {
  const c = ctx.narrator('get_turn_context', {universe_id: u});
  const lines = [c.presentation.heading, c.presentation.stamp, '**Ты:**', ...res.narration_requirements.verbatim_speech.map(s => `— ${s}`)];
  const spans = {};
  for (const r of res.consequences.reactions) { const t = r.role === 'background' ? `${r.label}.` : `${r.npc_name} ${r.label}.`; spans[r.id] = t; lines.push(`*${t}*`); }
  return {narration: lines.join('\n\n'), reaction_spans: spans};
}

/** Кратко: что выбрали Тимур (адресат) и Нина (свидетель) в ходе. */
export const brief = h => ({target: h.target?.reaction ?? null, witness: h.witness?.reaction ?? null, witness_optional: h.witness?.optional ?? false});

/** Последовательности ходов, которые фиксируют эталоны и тесты. */
export const SEQUENCES = {
  verbal: [[ACT.mock], [ACT.insult, ACT.challenge], [ACT.threaten], [ACT.invade, ACT.mock]],
  escalation: [[ACT.strike, ACT.shove, ACT.threaten], [ACT.invade, ACT.mock, ACT.insult, ACT.challenge], [ACT.mock, ACT.pants]]
};

/** Прогон последовательности на N зёрнах (вселенных); возвращает краткие ответы по ходам. */
export function runSequence(ctx, {prefix, seeds, rules, sequence, timur}) {
  const out = [];
  for (let i = 0; i < seeds; i++) {
    const u = importWorld(ctx, `${prefix}-${i}`, {rules, timur});
    brawlScene(ctx, u, {rules});
    out.push(sequence.map((acts, k) => brief(hit(ctx, u, `t${k + 1}`, acts))));
  }
  return out;
}
