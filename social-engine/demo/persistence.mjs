// Демонстрация сохранения состояния между сессиями: две независимые ОС-процесса работают
// с одной базой. Первая «сессия чата» играет три хода, вторая — новый процесс с новым токеном
// рассказчика — видит те же последствия и продолжает игру. Запуск: npm run demo:persistence [-- --json]
import {spawnSync} from 'node:child_process';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';

const here = fileURLToPath(import.meta.url);
const root = join(dirname(here), '..');
const phase = process.argv[2];

if (phase === 'session-1' || phase === 'session-2') {
  const db = process.argv[3];
  const {SocialEngine} = await import('../src/engine.js');
  const {readFileSync, writeFileSync, existsSync} = await import('node:fs');
  const sc = JSON.parse(readFileSync(join(root, 'scenarios/fighter.json'), 'utf8'));
  const engine = SocialEngine.open(db);
  const tokFile = db + '.owner-token';
  let ownerToken;
  if (!existsSync(tokFile)) { ownerToken = engine.createPrincipal({id: 'owner', role: 'owner', universes: '*'}); writeFileSync(tokFile, ownerToken, {mode: 0o600}); }
  else ownerToken = readFileSync(tokFile, 'utf8');
  const owner = engine.authenticate(ownerToken);
  // Каждая сессия чата получает собственный новый токен рассказчика.
  const narrator = engine.authenticate(engine.createPrincipal({id: 'narrator-' + phase, role: 'narrator', universes: [sc.universe.universe_id]}));
  const u = sc.universe.universe_id;
  let n = 0;
  const op = () => `${phase}-${++n}`;
  const rev = () => engine.call(owner, 'get_turn_context', {universe_id: u}).revision;
  const play = step => {
    const res = engine.call(narrator, 'submit_action', {operation_id: op(), universe_id: u, expected_revision: rev(), turn_id: step.turn_id, actor_id: 'player', player_text: step.player_text, acts: step.acts});
    const spans = {}; const lines = [`Игрок: ${step.player_text}`];
    for (const r of res.consequences.reactions) { const l = `${r.npc_name} — ${r.label}.`; spans[r.id] = l; lines.push(l); }
    engine.call(narrator, 'submit_narration', {operation_id: op(), universe_id: u, expected_revision: rev(), turn_id: step.turn_id, narration: lines.join('\n'), reaction_spans: spans, commit: true});
    return res.consequences.reactions.find(r => r.npc === 'arseniy');
  };
  const out = {phase, pid: process.pid};
  if (phase === 'session-1') {
    engine.call(owner, 'create_universe', {operation_id: op(), ...sc.universe});
    for (const c of sc.characters) engine.call(owner, 'upsert_character', {operation_id: op(), universe_id: u, expected_revision: rev(), character: c});
    engine.call(narrator, 'set_scene', {operation_id: op(), universe_id: u, expected_revision: rev(), scene: sc.scenes.gym});
    out.arseniy_reactions = sc.steps.slice(0, 3).map(s => play(s).reaction);
  } else {
    engine.call(narrator, 'set_scene', {operation_id: op(), universe_id: u, expected_revision: rev(), scene: sc.scenes.next_day});
    out.reconciliation = play(sc.steps[3]).reaction;
    out.integrity = engine.call(owner, 'verify_integrity', {universe_id: u}).ok;
  }
  const a = engine.call(narrator, 'get_character', {universe_id: u, character_id: 'arseniy'});
  out.relations_to_player = a.relations.player;
  out.decisions = a.decisions.map(d => `${d.kind}${d.reopen.permanent ? ' (окончательно)' : ''}`);
  out.boundary_history = a.boundary_history.player;
  out.revision = rev();
  engine.close();
  process.stdout.write(JSON.stringify(out));
} else {
  const db = join(mkdtempSync(join(tmpdir(), 'social-demo-')), 'demo.db');
  const run = p => {
    const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', here, p, db], {encoding: 'utf8'});
    if (r.status !== 0) { console.error(r.stderr); process.exit(1); }
    return JSON.parse(r.stdout);
  };
  const s1 = run('session-1');
  const s2 = run('session-2');
  const result = {db, session_1: s1, session_2: s2,
    same_decisions_after_restart: s2.decisions.includes('no_contact (окончательно)'),
    different_processes: s1.pid !== s2.pid};
  if (process.argv.includes('--json')) console.log(JSON.stringify(result));
  else {
    console.log('Сессия 1 (процесс', s1.pid + '): реакции Арсения на три хода —', s1.arseniy_reactions.join(' → '));
    console.log('  решения:', s1.decisions.join(', '), '| обида', s1.relations_to_player.resentment, '| доверие', s1.relations_to_player.trust);
    console.log('Сессия 2 (новый процесс', s2.pid + ', новый токен рассказчика, новая сцена):');
    console.log('  решения сохранились:', s2.decisions.join(', '), '| обида', s2.relations_to_player.resentment, '| доверие', s2.relations_to_player.trust);
    console.log('  попытка примирения (извинение + подарок + успешное убеждение):', s2.reconciliation);
    console.log('  целостность журнала:', s2.integrity ? 'подтверждена' : 'НАРУШЕНА');
    console.log('База:', db);
  }
}
