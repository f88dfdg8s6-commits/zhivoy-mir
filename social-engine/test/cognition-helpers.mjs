// Помощники сценария расследований: загрузка мира, наблюдения, скрытые ходы, время.
import {loadScenario, op, rev, scenario, setScene} from './helpers.mjs';

export const inv = () => scenario('investigation');

export function loadWorld(ctx, {id, facts = true, evidence = [], sc = inv()} = {}) {
  if (id) sc.universe.universe_id = id;
  const u = loadScenario(ctx, sc);
  if (facts) for (const f of sc.world.facts) ctx.owner('add_world_fact', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), ...f});
  for (const e of sc.world.evidence.filter(e => evidence.includes(e.evidence_id))) ctx.owner('add_evidence', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), ...e});
  return {u, sc};
}
export const observe = (ctx, u, sc, key, who = 'owner') =>
  ctx[who]('world_observation', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), ...sc.observations[key]});
export const advance = (ctx, u, hours, who = 'owner') =>
  ctx[who]('advance_time', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), hours});
export const scene = (ctx, u, sc, key) => setScene(ctx, u, sc.scenes[key]);
/** Ход только с фактами (без социальных актов) и честное подтверждение. */
export function factTurn(ctx, u, t, who = 'narrator', actor = 'player') {
  const res = ctx[who]('submit_action', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: t.turn_id,
    actor_id: actor, player_text: t.player_text, acts: [], facts: t.facts});
  ctx.narrator('submit_narration', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: t.turn_id,
    narration: t.player_text, reaction_spans: {}, commit: true});
  return res;
}
export const cog = (ctx, u, character_id) => ctx.owner('get_cognition', {universe_id: u, ...(character_id ? {character_id} : {})});
export const hyp = (c, pred) => c.hypotheses.filter(pred);
