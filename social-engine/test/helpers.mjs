// Общие помощники тестов: изолированная база во временном каталоге, участники с разными ролями.
import {mkdtempSync, readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {SocialEngine} from '../src/engine.js';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const SECRET = 'test-secret-not-for-production-0123456789abcdef';
export const scenario = name => JSON.parse(readFileSync(join(ROOT, 'scenarios', name + '.json'), 'utf8'));
export const tempDb = () => join(mkdtempSync(join(tmpdir(), 'social-engine-')), 'engine.db');

let opCounter = 0;
export const op = () => `op-${process.pid}-${++opCounter}`;

export function setup({path = tempDb(), secret = SECRET} = {}) {
  const engine = SocialEngine.open(path, {secret});
  const tokens = {
    owner: engine.createPrincipal({id: 'owner', role: 'owner', universes: '*'}),
    narrator: engine.createPrincipal({id: 'narrator', role: 'narrator', universes: '*'}),
    controller: engine.createPrincipal({id: 'controller', role: 'controller', universes: '*'}),
    server: engine.createPrincipal({id: 'gateway', role: 'server', universes: '*'}),
    player: engine.createPrincipal({id: 'player-1', role: 'player', universes: '*', character_id: 'player'})
  };
  return {engine, path, tokens, ...roles(engine, tokens)};
}
export function roles(engine, tokens) {
  const as = role => (tool, input) => engine.call(engine.authenticate(tokens[role]), tool, input);
  return {owner: as('owner'), narrator: as('narrator'), controller: as('controller'), server: as('server'), player: as('player')};
}
export const rev = (ctx, u) => ctx.owner('get_turn_context', {universe_id: u}).revision;

export function loadScenario(ctx, sc, {mode} = {}) {
  const u = sc.universe.universe_id;
  ctx.owner('create_universe', {operation_id: op(), ...sc.universe, ...(mode ? {mode} : {})});
  for (const c of sc.characters) ctx.owner('upsert_character', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), character: c});
  return u;
}
export function setScene(ctx, u, scene, who = 'narrator') {
  return ctx[who]('set_scene', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), scene});
}
/** Честное повествование: дословная речь игрока и фрагмент для каждой запечатанной реакции. */
export function honestNarration(res, playerText) {
  const spans = {};
  const lines = [`Игрок: ${playerText}`];
  for (const r of res.consequences.reactions) {
    const line = `${r.npc_name} — ${r.label}.`;
    spans[r.id] = line; lines.push(line);
  }
  return {narration: lines.join('\n'), reaction_spans: spans};
}
export function playTurn(ctx, u, step, {actor = 'player', who = 'narrator', narrate = honestNarration} = {}) {
  const res = ctx[who]('submit_action', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: step.turn_id,
    actor_id: actor, player_text: step.player_text, acts: step.acts});
  const n = narrate(res, step.player_text);
  const out = ctx.narrator('submit_narration', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: step.turn_id, ...n, commit: true});
  return {res, out};
}
export const reactionOf = (res, npc) => res.consequences.reactions.find(r => r.npc === npc);
/** Синхронный отказ с точным кодом: другой код или успех — провал проверки. */
export function throwsCode(f, code, note = '') {
  try { f(); } catch (e) { if (e.code !== code) e.message = `ожидался ${code}, получен ${e.code ?? 'сбой'}${note ? ` (${note})` : ''}: ${e.message}`; if (e.code === code) return e; throw e; }
  throw new Error(`ожидался отказ ${code}${note ? ` — ${note}` : ''}, но вызов прошёл`);
}
