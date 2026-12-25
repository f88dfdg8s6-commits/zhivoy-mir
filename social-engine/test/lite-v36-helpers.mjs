// v3.6: общий мир тестов — сценарий приёмки, правила lite-3.6, двор без событий фона и комната игрока.
import {op, rev} from './helpers.mjs';
import {liteScenario, liteNarration} from './lite-helpers.mjs';
import {GENERATOR_YARD} from './lite-v35-escalation-helpers.mjs';
import {relation} from '../src/social/state.js';

export const V36 = 'lite-3.6';
export const ROOM = () => ({id: 'room', title: 'Комната игрока', kind: 'съёмная комната', noise_base: 0.1, rhythm: [{when: '00:00-24:00', busy: 0}], figures: [], happenings: []});
export const state = (ctx, u) => ctx.engine.store.universe(u).state;
export const rel = (ctx, u, a, b = 'player') => relation(state(ctx, u), a, b);

/** Мир: patch — правка карточек по id; keep — кого оставить (меньше NPC — проще рассуждать о том, кто мог узнать). */
export function world(ctx, id, {patch = {}, rules = V36, keep = null, start} = {}) {
  const sc = liteScenario();
  let chars = sc.characters;
  if (keep) {
    chars = chars.filter(c => c.id === 'player' || keep.includes(c.id));
    const ids = new Set(chars.map(c => c.id));
    for (const c of chars) {
      if (c.personality) c.personality.attachments = c.personality.attachments.filter(a => ids.has(a.to));
      if (c.relations) c.relations = Object.fromEntries(Object.entries(c.relations).filter(([k]) => ids.has(k)));
      for (const g of c.personality?.goals ?? []) delete g.aim;
    }
  }
  for (const [cid, f] of Object.entries(patch)) f(chars.find(c => c.id === cid));
  ctx.owner('import_universe', {operation_id: op(), universe: {...sc.universe, universe_id: id, title: `Мир ${id}`, rules, ...(start ? {calendar: {start}} : {})}, characters: chars,
    ...(rules === V36 || rules === 'lite-3.5' ? {places: [GENERATOR_YARD(), ROOM()]} : {})});
  return id;
}
export function yard(ctx, u, present, {id = 'yard-scene', travel, noise = 0.2, publicness = 'public'} = {}) {
  return ctx.narrator('set_scene', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), ...(travel ? {travel_minutes: travel} : {}),
    scene: {id, title: 'Двор', publicness, noise, location: 'Двор', place_id: 'yard',
      present: [{id: 'player', distance: 'near'}, ...present.map(p => typeof p === 'string' ? {id: p, distance: 'near'} : p)]}});
}
export function home(ctx, u, {travel} = {}) {
  return ctx.narrator('set_scene', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), ...(travel ? {travel_minutes: travel} : {}),
    scene: {id: `room-${op()}`, title: 'У себя', publicness: 'private', noise: 0.1, location: 'Комната игрока', place_id: 'room', present: [{id: 'player', distance: 'near'}]}});
}
export const wait = (ctx, u, hours) => ctx.narrator('advance_time', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), hours});
export const act = (kind, target, quote, extra = {}) => ({kind, target, quote, ...extra});
/** Имя адресата в падеже: если в сцене несколько человек, фраза игрока обязана сказать, о ком речь. */
export const WHOM = {nina: ['Нину', 'Нины'], vera: ['Веру', 'Веры'], gleb: ['Глеба', 'Глеба'], timur: ['Тимура', 'Тимура'], alla: ['Аллу', 'Аллы'], zoya: ['Зою', 'Зои']};
let n = 0;
/** Ход целиком через рассказчика; текст — цитаты актов подряд. */
/** Ход, о котором сервер переспросил: игрок отвечает «да». Вопрос должен быть только о тяжести исхода, если не сказано иначе (odd). */
export function sure(ctx, input, {odd = false, reply = 'Да'} = {}) {
  try { return ctx.narrator('submit_action', input); } catch (e) {
    if (e.code !== 'ACTION_UNCLEAR' || !e.details.confirm || e.details.unclear.length && !odd) throw e;
    return ctx.narrator('submit_action', {...input, confirm: {id: e.details.confirm.id, reply}});
  }
}
export function play(ctx, u, acts, {text, seconds = 5, facts = [], actor = 'player', extraText = '', lines = []} = {}) {
  const turn_id = `t${++n}`;
  const player_text = text ?? [...acts.map(a => a.quote), ...acts.map(a => a.circumstances?.quote).filter(Boolean), ...facts.map(f => f.quote), extraText].filter(Boolean).join('. ');
  const res = sure(ctx, {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id, actor_id: actor, duration_seconds: seconds, player_text, acts, ...(facts.length ? {facts} : {})});
  // Исход, установленный сервером, рассказчик обязан изобразить.
  const fate = (res.narration_requirements.outcome?.list ?? []).filter(x => x.result !== 'hurt').map(x => `*${x.who} ${x.result === 'dead' ? 'погибает' : 'теряет сознание'}.*`);
  const nar = liteNarration(ctx, u, res, {extra: [...lines, ...fate]});
  const out = ctx.narrator('submit_narration', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id, ...nar, commit: true});
  if (!out.committed) throw new Error('ход не сохранён: ' + JSON.stringify(out.violations));
  return {turn_id, res, out};
}
/** Память NPC о поступке (did) действующего в отношении лица. */
export const deedMemories = (st, npc, actor, about) => st.cognition.memories.filter(m => m.npc === npc && m.claim.predicate === 'did' && m.claim.subject === actor
  && !m.claim.negated && (m.claim.concerns ?? []).includes(about));
export const set = (path, v) => c => { const k = path.split('.'); let o = c; for (const x of k.slice(0, -1)) o = (o[x] ??= {}); o[k.at(-1)] = v; };
export const all = (...fs) => c => { for (const f of fs) f(c); };
export const diff = (a, b) => Object.fromEntries(Object.keys(b).map(k => [k, Math.round((b[k] - a[k]) * 100) / 100]));
