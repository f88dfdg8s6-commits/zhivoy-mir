// Аудит §26, этап 8: исправления lite-3.6 через настоящий MCP по HTTP, с токеном рассказчика, перезапуском сервера и повтором запросов.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHttpServer} from '../src/mcp/server.js';
import {SocialEngine} from '../src/engine.js';
import {SECRET, op, tempDb} from './helpers.mjs';
import {adopt, liteScenario} from './lite-helpers.mjs';
import {GENERATOR_YARD} from './lite-v35-escalation-helpers.mjs';
import {ROOM, act} from './lite-v36-helpers.mjs';

async function serve(engine) {
  const server = createHttpServer(engine); await new Promise(r => server.listen(0, '127.0.0.1', r));
  const rpc = async (token, method, params) => (await (await fetch(`http://127.0.0.1:${server.address().port}/mcp`, {method: 'POST', headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + token},
    body: JSON.stringify({jsonrpc: '2.0', id: 1, method, params})})).json()).result;
  const call = async (token, name, args) => { const r = await rpc(token, 'tools/call', {name, arguments: args}); if (r.isError) throw Object.assign(new Error(r.structuredContent.error.message), {code: r.structuredContent.error.code, details: r.structuredContent.error.details}); return r.structuredContent; };
  return {rpc, call, close: () => new Promise(r => { server.close(r); server.closeAllConnections(); })};
}

test('HTTP MCP: скрытая помощь, обещание, доставка, согласие, решение за игрока, перезапуск и повтор — рассказчику лишнего не видно', async () => {
  const path = tempDb(), u = 'audit-http'; let engine = SocialEngine.open(path, {secret: SECRET}), h = await serve(engine);
  try {
    const A = engine.createPrincipal({id: 'author', role: 'author', universes: '*'}); adopt({author: (t, i) => engine.call(engine.authenticate(A), t, i)});
    const N = engine.createPrincipal({id: 'story', role: 'narrator', universes: []}), O = engine.createPrincipal({id: 'owner', role: 'owner', universes: '*'}), sc = liteScenario();
    for (const c of sc.characters) { c.age = 30; if (c.id === 'alla') { c.personality.social = {...c.personality.social, romance_openness: 0.8, attracted_to: ['male'], desire: 0.9, needs_bond: 0}; c.relations = {...c.relations, player: {trust: 80, sympathy: 85, respect: 70, attraction: 85, romance: 80, attachment: 60}}; } }
    await h.call(N, 'import_universe', {operation_id: op(), universe: {...sc.universe, universe_id: u, title: 'Аудит по HTTP', rules: 'lite-3.6'}, characters: sc.characters, places: [GENERATOR_YARD(), ROOM()]});
    const st = () => engine.store.universe(u).state, rev = () => engine.store.universe(u).revision, log = []; let n = 0;
    const n1 = async (name, x = {}) => { const args = {operation_id: op(), universe_id: u, expected_revision: rev(), ...x}, r = await h.call(N, name, args); log.push(JSON.stringify(r)); return {r, args}; };
    const scene = (id, present, me = {}) => n1('set_scene', {scene: {id, title: 'Комната', publicness: 'private', noise: 0.1, location: 'Комната', place_id: 'room', present: [{id: 'player', distance: 'near', ...me}, ...present.map(p => ({id: p, distance: 'near'}))]}});
    const refused = (p, code) => assert.rejects(p, e => (assert.equal(e.code, code, e.message), true));
    const turn = async (acts, text, extra = [], commit = true) => { const turn_id = `h${++n}`;
      const {r: res} = await n1('submit_action', {turn_id, actor_id: 'player', duration_seconds: 5, player_text: text ?? acts.map(a => a.quote).join('. '), acts});
      const c = await h.call(N, 'get_turn_context', {universe_id: u}), spans = {}, lines = [c.presentation.heading, c.presentation.stamp]; log.push(JSON.stringify(c));
      if (res.narration_requirements.verbatim_speech.length) lines.push('**Ты:**', ...res.narration_requirements.verbatim_speech.map(s => `— ${s}`));
      for (const r of res.consequences.reactions) { spans[r.id] = r.role === 'background' ? `${r.label}.` : `${r.npc_name} ${r.label}.`; lines.push(`*${spans[r.id]}*`); }
      const send = async more => (await n1('submit_narration', {turn_id, narration: [...lines, ...more].join('\n\n'), reaction_spans: spans, commit})).r;
      return {turn_id, out: await send(extra), send}; };
    const mustSave = async (...x) => { const t = await turn(...x); assert.equal(t.out.committed, true, JSON.stringify(t.out.violations)); return t; };

    await scene('a', ['nina', 'vera'], {concealed: true});
    await mustSave([act('help', 'nina', 'незаметно доношу сумки Нины до двери', {outcome: 'attempted'})]);
    const d = st().deeds[0].id, t = await mustSave([], 'Молчу и жду.', ['*Сумки Нины стоят у двери. За окном дует ветер.*']);
    await refused(n1('record_outcome', {turn_id: t.turn_id, quote: 'За окном дует ветер', deed_id: d, outcome: 'succeeded'}), 'EVIDENCE_UNRELATED');
    const ok = await n1('record_outcome', {turn_id: t.turn_id, quote: 'Сумки Нины стоят у двери', deed_id: d, outcome: 'succeeded'});
    assert.ok(!st().cognition.memories.some(m => m.claim.deed_id === d), 'никто не «видел» автора');

    await scene('b', ['nina']);
    await mustSave([act('promise', 'nina', 'Обещаю, починю кран', {promise: {kind: 'do', what: 'починить кран'}})]);
    const trust = () => st().relations.nina?.player?.trust ?? null, start = trust(), keep = act('keep_promise', 'nina', 'закручиваю новый кран, вода не течёт', {obligation_id: 'o1', outcome: 'succeeded'});
    await mustSave([keep, keep, keep, keep, keep]); assert.ok(trust() === null || trust() - start < 20, 'пять копий — одна награда');
    await refused(turn([keep]), 'INVALID_STATE');
    await mustSave([act('promise', 'nina', 'Обещаю, передам Вере привет', {promise: {kind: 'deliver', recipient: 'vera', what: 'привет от Нины'}})]);
    await refused(turn([act('keep_promise', 'nina', 'передаю привет', {obligation_id: 'o2', outcome: 'succeeded'})]), 'DELIVERY_REQUIRED');

    await scene('c', ['alla']);
    await mustSave([act('propose_closeness', 'alla', 'Пойдём завтра на свидание', {closeness: {step: 'date'}})]);
    await mustSave([act('withdraw_consent', 'alla', 'Передумал, отзываю согласие')]);
    assert.ok(!st().closeness.some(c => ['accepted', 'proposed'].includes(c.status)));
    const bad = await turn([], 'Я смотрю на Аллу.', ['*Ты молча согласился с её условиями.*']);
    assert.equal(bad.out.committed, false); assert.ok(bad.out.violations.some(v => JSON.stringify(v).includes('player_agency')), JSON.stringify(bad.out.violations));
    assert.equal((await bad.send(['*Алла смотрит в окно.*'])).committed, true, 'исправленный текст принимается');

    // Перезапуск: тот же запрос не начисляет второй раз, запреты действуют.
    const at = rev(); await h.close(); engine.close(); engine = SocialEngine.open(path, {secret: SECRET}); h = await serve(engine);
    assert.equal((await h.call(N, 'record_outcome', ok.args)).replayed, true); assert.equal(rev(), at);
    await refused(turn([keep]), 'TARGET_NOT_PRESENT'); assert.ok(!st().closeness.some(c => ['accepted', 'proposed'].includes(c.status)));
    await scene('d', ['nina']); await refused(turn([keep]), 'INVALID_STATE');
    await n1('advance_time', {hours: 72});
    const c = await h.call(N, 'get_turn_context', {universe_id: u}); log.push(JSON.stringify(c));
    const all = log.join('\n'); for (const secret of ['"accurate"', '"appraisals"', '"observers"', '"creditor_knows"', '"romance":', '"attraction":']) assert.ok(!all.includes(secret), `рассказчику не видно ${secret}`);
    for (const tool of ['get_social_log', 'get_cognition', 'get_history']) await assert.rejects(h.call(N, tool, {universe_id: u}), tool);
    const v = await h.call(N, 'verify_integrity', {universe_id: u}).catch(e => e); assert.ok(!v.history?.found, 'содержание истории рассказчику не раскрывается');
    const own = await h.call(O, 'verify_integrity', {universe_id: u}); assert.equal(own.ok, true, JSON.stringify(own)); assert.equal(own.history.contradictions, 0, JSON.stringify(own.history.found));
  } finally { await h.close(); engine.close(); }
});

test('HTTP MCP: драка до беспамятства — исход считает сервер, рассказчик его не скрывает, не назначает и не отменяет; перезапуск его сохраняет', async () => {
  const path = tempDb(), u = 'peril-http'; let engine = SocialEngine.open(path, {secret: SECRET}), h = await serve(engine);
  try {
    const A = engine.createPrincipal({id: 'author', role: 'author', universes: '*'}); adopt({author: (t, i) => engine.call(engine.authenticate(A), t, i)});
    const N = engine.createPrincipal({id: 'story', role: 'narrator', universes: []}), sc = liteScenario(), log = [];
    await h.call(N, 'import_universe', {operation_id: op(), universe: {...sc.universe, universe_id: u, title: 'Драка по HTTP', rules: 'lite-3.6'}, characters: sc.characters, places: [GENERATOR_YARD(), ROOM()]});
    const st = () => engine.store.universe(u).state, n1 = async (name, x) => { const r = await h.call(N, name, {operation_id: op(), universe_id: u, expected_revision: engine.store.universe(u).revision, ...x}); log.push(JSON.stringify(r)); return r; };
    const down = () => ['player', 'nina'].find(x => st().characters[x].status !== 'alive'); let hidden = 0, asked = 0;
    for (let i = 0; i < 40 && !down(); i++) {
      if (!st().scene.present.some(p => p.id === 'nina') || !st().scene.id) await n1('set_scene', {scene: {id: `f${i}`, title: 'Комната', publicness: 'private', noise: 0.1, location: 'Комната', place_id: 'room', present: [{id: 'player', distance: 'near'}, {id: 'nina', distance: 'near'}]}});
      const text = `Бью Нину кулаком, раз ${i}`, turn_id = `d${i}`, hit = {turn_id, actor_id: 'player', duration_seconds: 5, player_text: text, acts: [act('strike', 'nina', text)]};
      // Когда очередной удар может свалить с ног, сервер спрашивает игрока и ждёт его «да».
      const res = await n1('submit_action', hit).catch(e => { assert.equal(e.code, 'ACTION_UNCLEAR'); asked++; return n1('submit_action', {...hit, confirm: {id: e.details.confirm.id, reply: 'Да.'}}); });
      const c = await h.call(N, 'get_turn_context', {universe_id: u}), spans = {}, lines = [c.presentation.heading, c.presentation.stamp];
      if (res.narration_requirements.verbatim_speech.length) lines.push('**Ты:**', ...res.narration_requirements.verbatim_speech.map(s => `— ${s}`));
      for (const r of res.consequences.reactions) { spans[r.id] = r.role === 'background' ? `${r.label}.` : `${r.npc_name} ${r.label}.`; lines.push(`*${spans[r.id]}*`); }
      const send = more => n1('submit_narration', {turn_id, narration: [...lines, ...more].join('\n\n'), reaction_spans: spans, commit: true}), list = res.narration_requirements.outcome.list;
      assert.ok(list.length && list.every(x => ['hurt', 'unconscious', 'dead'].includes(x.result) && x.must));
      const fell = list.find(x => x.result !== 'hurt');
      if (!fell) { if (i === 0) { const lie = await send(['*Нина Ершова падает замертво, она мертва.*']); assert.equal(lie.committed, false); assert.ok(lie.violations.some(v => v.invariant === 'death_unbacked')); } assert.equal((await send([])).committed, true); continue; }
      const mum = await send([]); assert.equal(mum.committed, false); assert.ok(mum.violations.some(v => v.invariant === 'outcome_hidden')); hidden++;
      assert.equal((await send([`*${fell.who} теряет сознание.*`])).committed, true);
    }
    const who = down(); assert.ok(who, 'сорок ударов — и никто не упал'); assert.equal(hidden, 1);
    assert.ok(!log.some(x => /"harm"|"dealt"|"bodies"/.test(x)), 'числа вреда рассказчику не видны');
    const before = JSON.stringify([st().bodies, st().perils, st().characters[who].status]);
    await h.close(); engine.close(); engine = SocialEngine.open(path, {secret: SECRET}); h = await serve(engine); assert.equal(JSON.stringify([st().bodies, st().perils, st().characters[who].status]), before);
    await assert.rejects(n1('set_character_status', {character_id: who, status: 'alive', reason: 'чудо'}));
    if (who === 'player') await assert.rejects(n1('submit_action', {turn_id: 'after', actor_id: 'player', duration_seconds: 5, player_text: 'Встаю', acts: []}), e => e.code === 'ACTOR_NOT_ALIVE');
    await n1('advance_time', {hours: 72}); assert.notEqual(st().characters[who].status, 'unconscious', 'за трое суток приходят в себя или погибают');
  } finally { await h.close(); engine.close(); }
});
