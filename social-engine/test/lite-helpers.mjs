// Помощники тестов «Живого мира Lite»: автор и принятая конституция, импорт сценария, оформленные ответы.
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {ROOT, op, rev, roles, scenario, setup} from './helpers.mjs';

export const CONSTITUTION_TEXT = readFileSync(join(ROOT, 'constitution', 'living-world.txt'), 'utf8');

/** Изолированная база с автором конституции; конституция принята автором (как делает `social-engine init`). */
export function liteSetup(opts = {}) {
  const ctx = setup(opts);
  const author = ctx.engine.createPrincipal({id: 'author', role: 'author', universes: '*'});
  ctx.tokens.author = author;
  ctx.author = (tool, input) => ctx.engine.call(ctx.engine.authenticate(author), tool, input);
  if (opts.adopt !== false) adopt(ctx);
  return ctx;
}
export function adopt(ctx, text = CONSTITUTION_TEXT) {
  const p = ctx.author('propose_constitution', {operation_id: op(), text});
  return ctx.author('approve_constitution', {operation_id: op(), version: p.version, hash: p.hash});
}
export function reattach(ctx) { Object.assign(ctx, roles(ctx.engine, ctx.tokens)); return ctx; }

export const liteScenario = () => scenario('lite-acceptance');

/** Импорт сценария. rules — версия правил Lite; без неё — версия движка для новых вселенных (SOCIAL_LITE_RULES). */
export function importLite(ctx, sc = liteScenario(), {id, sandbox, rules} = {}) {
  const universe = {...sc.universe, ...(id ? {universe_id: id} : {}), ...(sandbox !== undefined ? {sandbox} : {}), ...(rules ? {rules} : {})};
  ctx.owner('import_universe', {operation_id: op(), universe, characters: sc.characters, canon: sc.canon});
  return universe.universe_id;
}
export const scene = (ctx, u, s, who = 'narrator') => ctx[who]('set_scene', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), scene: s});
export const advance = (ctx, u, hours, who = 'narrator') => ctx[who]('advance_time', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), hours});

/**
 * Ответ рассказчика в оформлении статьи 25: заголовок и строка даты из контекста, действия курсивом,
 * реплики игрока под «Ты», каждая запечатанная реакция — отдельной курсивной строкой.
 */
export function liteNarration(ctx, u, res, {extra = [], playerLines} = {}) {
  const c = ctx.narrator('get_turn_context', {universe_id: u});
  const lines = [c.presentation.heading, c.presentation.stamp];
  const speech = playerLines ?? res.narration_requirements.verbatim_speech;
  if (speech.length) lines.push('**Ты:**', ...speech.map(s => `— ${s}`));
  const spans = {};
  // v3.5: фон места (role: background) не принадлежит персонажу — изображается своей строкой без имени.
  for (const r of res.consequences.reactions) { const t = r.role === 'background' ? `${r.label}.` : `${r.npc_name} ${r.label}.`; spans[r.id] = t; lines.push(`*${t}*`); }
  lines.push(...extra);
  return {narration: lines.join('\n\n'), reaction_spans: spans};
}

export function liteTurn(ctx, u, {turn_id, player_text, acts = [], facts = [], duration_seconds = 0}, opts = {}) {
  const res = ctx.narrator('submit_action', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id, actor_id: 'player', duration_seconds, player_text, acts, facts});
  const n = liteNarration(ctx, u, res, opts);
  const out = ctx.narrator('submit_narration', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id, ...n, commit: true});
  return {res, out, narration: n.narration};
}
