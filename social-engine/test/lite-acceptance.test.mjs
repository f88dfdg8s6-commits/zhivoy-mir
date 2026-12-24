// Приёмка «Живого мира Lite»: тестовая вселенная из 10 индивидуальных NPC, всё — через MCP по HTTP,
// с перезапуском сервера. Нумерация пунктов совпадает с техническим заданием.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {SocialEngine} from '../src/engine.js';
import {createHttpServer} from '../src/mcp/server.js';
import {SECRET} from './helpers.mjs';
import {liteScenario, liteSetup} from './lite-helpers.mjs';

let seq = 0;
async function serve(engine) {
  const server = createHttpServer(engine);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const client = token => {
    const rpc = async (method, params) => {
      const res = await fetch(`${base}/mcp/t/${token}`, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({jsonrpc: '2.0', id: ++seq, method, params})});
      assert.equal(res.status, 200);
      return (await res.json()).result;
    };
    const call = async (name, args) => {
      const r = await rpc('tools/call', {name, arguments: args});
      if (r.isError) { const e = new Error(r.structuredContent.error.message); e.code = r.structuredContent.error.code; throw e; }
      return r.structuredContent;
    };
    return {rpc, call};
  };
  return {server, client, close: () => new Promise(r => { server.close(r); server.closeAllConnections(); })};
}

test('приёмка: 10 NPC через MCP по HTTP — тайный поступок, изоляция, расследования, ложные обвинения, пересмотр, жизнь в поездке, перезапуск', async () => {
  const sc = liteScenario();
  const ctx = liteSetup();
  let srv = await serve(ctx.engine);
  try { await body(); } finally { await srv.close().catch(() => {}); try { ctx.engine.close(); } catch {} }
  async function body() {
  let owner = srv.client(ctx.tokens.owner), gm = srv.client(ctx.tokens.narrator); // eslint-disable-line
  const u = sc.universe.universe_id;
  const R = async () => (await gm.call('get_turn_context', {universe_id: u})).revision;
  const id = () => `acc-${++seq}`;
  const scene = async key => gm.call('set_scene', {operation_id: id(), universe_id: u, expected_revision: await R(), scene: sc.scenes[key]});
  const advance = async (hours, who = gm) => who.call('advance_time', {operation_id: id(), universe_id: u, expected_revision: await R(), hours});
  const observe = async key => owner.call('world_observation', {operation_id: id(), universe_id: u, expected_revision: await R(), ...sc.observations[key]});
  const cognition = () => owner.call('get_cognition', {universe_id: u});
  const narrate = async (res, turnId, speakerLines) => {
    const c = await gm.call('get_turn_context', {universe_id: u});
    const spans = Object.fromEntries(res.consequences.reactions.map(r => [r.id, `${r.npc_name} ${r.label}.`]));
    const narration = [c.presentation.heading, c.presentation.stamp, ...speakerLines, ...Object.values(spans).map(x => `*${x}*`)].join('\n\n');
    return gm.call('submit_narration', {operation_id: id(), universe_id: u, expected_revision: await R(), turn_id: turnId, narration, reaction_spans: spans, commit: true});
  };
  const npcSays = async key => {
    const t = sc.npc_turns[key];
    const res = await gm.call('submit_action', {operation_id: id(), universe_id: u, expected_revision: await R(), turn_id: t.turn_id, actor_id: t.actor, duration_seconds: 0, player_text: t.player_text, acts: [], facts: t.facts});
    const name = sc.characters.find(c => c.id === t.actor).name.split(' ')[0];
    const out = await narrate(res, t.turn_id, [`**${name}:**`, `— ${t.player_text.replace(/^— /, '')}`]);
    assert.equal(out.committed, true, JSON.stringify(out.violations));
  };

  // Подготовка: владелец импортирует мир (канон, 10 NPC, накопленные отношения) и задаёт объективные факты.
  const narratorTools = (await gm.rpc('tools/list', {})).tools.map(t => t.name);
  assert.ok(!narratorTools.includes('get_cognition') && !narratorTools.includes('get_history') && !narratorTools.includes('propose_constitution'));
  const imp = await owner.call('import_universe', {operation_id: id(), universe: sc.universe, characters: sc.characters, canon: sc.canon});
  assert.equal(imp.characters, 11);
  assert.equal(sc.characters.filter(c => c.kind === 'npc').length, 10);
  for (const f of sc.world.facts) await owner.call('add_world_fact', {operation_id: id(), universe_id: u, expected_revision: await R(), ...f});
  await scene('evening');

  // 10. Все 30 статей — в игровом контексте, с честным уровнем исполнения.
  // v3.3: по умолчанию контекст компактный (уровни статей), detail=full — с пояснениями для рассказчика.
  const ctx0 = await gm.call('get_turn_context', {universe_id: u});
  const ctx0full = await gm.call('get_turn_context', {universe_id: u, detail: 'full'});
  for (const c of [ctx0, ctx0full]) {
    assert.equal(c.constitution.articles.length, 30);
    assert.ok(c.constitution.articles.every(a => ['code', 'code_partial', 'controller', 'instruction'].includes(a.level)));
    assert.equal(c.constitution.articles.find(a => a.id === 'K22').level, 'instruction');
  }
  assert.ok(ctx0full.constitution.articles.every(a => a.narrator));

  // 1. Игрок совершает тайный поступок: ночью один в холле вскрывает кассу.
  await advance(4);
  await scene('night');
  const covert = sc.covert_turn;
  const res = await gm.call('submit_action', {operation_id: id(), universe_id: u, expected_revision: await R(), turn_id: covert.turn_id, actor_id: 'player', duration_seconds: 0, player_text: covert.player_text, acts: [], facts: covert.facts});
  assert.deepEqual(res.consequences.reactions, [], 'никто не видел');
  const c1 = await narrate(res, covert.turn_id, ['*Ты дожидаешься, пока в холле погаснет свет, поддеваешь ножом крышку кассы, вытаскиваешь все деньги и тихо поднимаешься к себе.*']);
  assert.equal(c1.committed, true, JSON.stringify(c1.violations));

  // 2. Отсутствующие NPC не узнают об этом автоматически — ни сразу, ни спустя время.
  let cg = await cognition();
  assert.ok(!cg.memories.some(m => m.claim.value === 'cash-theft'));
  await advance(8);
  cg = await cognition();
  assert.ok(!cg.memories.some(m => m.claim.value === 'cash-theft'), 'никто не знает о краже, пока её не обнаружили');

  // 3. Доверенный слой мира: Вера обнаруживает пустую кассу; Глеб видел похожую фигуру (частично);
  //    Павел и Кирилл в темноте приняли кого-то за Тимура (противоречиво); Алла провела ночь с Тимуром в больнице.
  for (const k of ['cash_missing', 'gleb_saw_player', 'pavel_saw_timur', 'kirill_saw_jacket', 'alla_with_timur']) await observe(k);
  cg = await cognition();
  const mem = npc => cg.memories.filter(m => m.npc === npc);
  assert.ok(mem('gleb').some(m => m.claim.subject === 'player' && m.claim.value === 'gostinitsa' && m.reliability < 0.6), 'у Глеба — неуверенное частичное сведение');
  assert.ok(mem('pavel').some(m => m.claim.subject === 'timur' && m.claim.value === 'gostinitsa'));
  assert.ok(mem('alla').some(m => m.claim.subject === 'timur' && m.claim.value === 'bolnica'));
  for (const absent of ['nina', 'lera', 'zoya', 'stas', 'timur']) assert.equal(mem(absent).filter(m => m.claim.slot === '2026-11-28 ночь').length, 0, `${absent} ничего не знает`);

  // 4. Одни расследуют, другим всё равно.
  await scene('morning');
  for (let i = 0; i < 6; i++) await advance(6);
  cg = await cognition();
  const investigators = [...new Set(cg.investigations.map(i => i.npc))];
  assert.deepEqual(investigators, ['vera'], 'расследует хозяйка кассы');
  for (const npc of ['pavel', 'gleb', 'alla']) assert.ok(!investigators.includes(npc), `${npc} знает кое-что, но не расследует`);
  assert.ok(cg.investigations[0].steps.some(s => s.action === 'ask' && s.target === 'kirill'), 'Вера расспросила брата');

  // 5. Ложное обвинение: Вера подозревает невиновного Тимура.
  const timur = () => cg.hypotheses.find(h => h.npc === 'vera' && h.kind === 'culprit' && h.proposition.subject === 'timur');
  assert.ok(timur(), 'гипотеза против Тимура');
  assert.equal(timur().matches_world, 'false');
  assert.equal(timur().status, 'open');

  // 6. Новые сведения: Тимур и Алла сами говорят в баре при Вере, где он был. Убеждение пересматривается.
  await scene('bar_talk');
  await npcSays('timur_alibi');
  await npcSays('alla_confirms');
  for (let i = 0; i < 4; i++) await advance(6);
  cg = await cognition();
  assert.equal(timur().status, 'refuted', 'обвинение против Тимура снято');
  assert.ok(cg.log.some(l => l.type === 'hypothesis_refuted' && l.npc === 'vera'));
  const onPlayer = cg.hypotheses.find(h => h.npc === 'vera' && h.kind === 'culprit' && h.proposition.subject === 'player');
  assert.ok(onPlayer && onPlayer.status === 'open', 'Вера нашла следы на кассе: подозрение, а не доказанный вывод');
  assert.ok(cg.investigations.some(i => i.npc === 'vera' && i.found.includes('t-cash:trace1')));

  // 9. Рассказчик не получает скрытого: ни подозрений, ни улик, ни расследований.
  await scene('morning');
  const tc = await gm.call('get_turn_context', {universe_id: u});
  const brief = await gm.call('get_game_brief', {universe_id: u});
  const veraCard = await gm.call('get_character', {universe_id: u, character_id: 'vera'});
  const tcFull = await gm.call('get_turn_context', {universe_id: u, detail: 'full'});
  for (const view of [tc, tcFull, brief, veraCard]) {
    const s = JSON.stringify(view);
    for (const secret of ['cash-theft', 'hypothes', 'credence', 'investigat', 'trace1', 'bolnica', 'truth-']) assert.ok(!s.includes(secret), `рассказчику видно «${secret}»`);
  }
  await assert.rejects(gm.call('get_cognition', {universe_id: u}), e => e.code === 'FORBIDDEN');
  // Допустимо только поведение без содержания (статья 7): Вера держится настороженнее.
  // Ни в одном поле контекста (раньше проверялся пустой список encounter_briefs).
  assert.ok(!/cash-|пропажа|краж/i.test(JSON.stringify(tc)));
  assert.ok(JSON.stringify(await cognition()).includes('cash-theft'), 'контроль: владельцу тайна видна');

  // 7. Долгая поездка игрока: три недели NPC живут своей жизнью.
  await scene('road');
  const before = (await owner.call('get_turn_context', {universe_id: u})).game_time;
  const relBeforeTrip = (s => Object.fromEntries(Object.keys(s.characters).filter(n => n !== 'player').map(n => [n, s.relations[n]?.player ?? null])))(structuredClone(ctx.engine.store.universe(u).state));
  const trip = await advance(24 * 21);
  assert.equal(trip.game_time.date, '22 декабря 2026');
  assert.notEqual(trip.game_time.date, before.date);
  assert.ok(!('life' in trip), 'рассказчику — только итог, без скрытых подробностей');
  const st = ctx.engine.store.universe(u).state;
  assert.ok(st.social_log.some(e => e.kind === 'npc_couple'), 'за время отсутствия сложилась пара');
  assert.ok(st.social_log.filter(e => e.kind.startsWith('npc_')).length >= 20);
  assert.ok(trip.incoming_contacts.length >= 1, 'кто-то из знакомых пишет или зовёт игрока');
  // Отсутствие игрока не замораживает отношения к нему, но влечение к нему само не растёт.
  const toPlayer = s => Object.fromEntries(Object.keys(s.characters).filter(n => n !== 'player').map(n => [n, s.relations[n]?.player ?? null]));
  assert.notDeepEqual(toPlayer(st), relBeforeTrip, 'отношения к игроку жили во время поездки');
  for (const [n, r] of Object.entries(toPlayer(st))) assert.ok((r?.attraction ?? 0) <= (relBeforeTrip[n]?.attraction ?? 0), n);
  // Рассказчик по MCP не получает скрытых чувств, сведений и подозрений, родившихся в поездке.
  const afterTrip = [trip, await gm.call('get_turn_context', {universe_id: u}), await gm.call('get_game_brief', {universe_id: u}),
    ...await Promise.all(['vera', 'gleb', 'alla', 'kirill'].map(n => gm.call('get_character', {universe_id: u, character_id: n})))];
  for (const view of afterTrip) {
    const s = JSON.stringify(view);
    for (const secret of ['"predicate":"romance"', 'npc_jealousy', 'npc_flirt', 'npc_rumor', 'npc_reflection', 'npc_opinion', '"belief":', 'basis', 'hypothes', 'credence', 'cash-theft'])
      assert.ok(!s.includes(secret), `рассказчику после поездки видно «${secret}»`);
  }
  // Чувства NPC к другим (в том числе к игроку) рассказчик видит, только если NPC в сцене и тот, к кому чувство, тоже здесь.
  for (const card of afterTrip.slice(3)) assert.deepEqual(card.relations, {}, `${card.id}: в дороге игрока чувства NPC к отсутствующим скрыты`);

  // 8. Отношения, знания, решения и расследования переживают перезапуск сервера.
  const snapshot = async () => ({cog: await cognition(), st: (({relations, decisions, intentions, bonds, canon, clock, knowledge, social_log}) => ({relations, decisions, intentions, bonds, canon, clock, knowledge, social_log}))(ctx.engine.store.universe(u).state)});
  const was = await snapshot();
  await srv.close();
  ctx.engine.close();
  ctx.engine = SocialEngine.open(ctx.path, {secret: SECRET});
  srv = await serve(ctx.engine);
  owner = srv.client(ctx.tokens.owner); gm = srv.client(ctx.tokens.narrator);
  const now = await snapshot();
  assert.deepEqual(now, was);
  const integrity = await owner.call('verify_integrity', {universe_id: u});
  assert.equal(integrity.ok, true);
  // Новый чат продолжает ту же игру.
  const resumed = await gm.call('get_game_brief', {universe_id: u});
  assert.equal(resumed.game_time.date, '22 декабря 2026');
  assert.equal(resumed.scene.location, 'Трасса до областного центра');
  assert.equal(resumed.constitution.articles.length, 30);
  }
});
