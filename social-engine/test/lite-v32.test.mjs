// Приёмка v3.2 «от реакции к действию» — всё через MCP по HTTP, на изолированных вселенных.
// Проверяются инварианты, а не желаемый исход: группы зерён заданы заранее (id вселенных), не подбираются.
// V32_LOG_DIR — каталог для сохранения входов и выходов каждого сценария (артефакты приёмки).
// V32_COMPAT=1 — прогон того же файла на прежней версии (8ce2f8b) для журнала RED: из запросов убираются поля,
// которых прежняя схема не знает (duration_seconds, returns, role/exits/help сцены); инварианты те же.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {SocialEngine} from '../src/engine.js';
import {createHttpServer} from '../src/mcp/server.js';
import {SECRET} from './helpers.mjs';
import {liteScenario, liteSetup} from './lite-helpers.mjs';

const COMPAT = process.env.V32_COMPAT === '1';
const LOG_DIR = process.env.V32_LOG_DIR;
let seq = 0;
const logs = {};
const record = (scenario, entry) => { (logs[scenario] ??= []).push(entry); };
process.on('exit', () => {
  if (!LOG_DIR) return;
  mkdirSync(LOG_DIR, {recursive: true});
  for (const [k, v] of Object.entries(logs)) writeFileSync(join(LOG_DIR, `${k}.json`), JSON.stringify(v, null, 1));
});

function strip(name, args) {
  if (!COMPAT) return args;
  const a = structuredClone(args);
  delete a.duration_seconds; delete a.returns;
  if (a.scene) { delete a.scene.exits; delete a.scene.help; a.scene.present = a.scene.present.map(({role, ...p}) => p); }
  return a;
}

async function serve(engine) {
  const server = createHttpServer(engine);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const stats = {calls: 0, ms: []};
  const client = (token, scenario) => async (name, args) => {
    const t0 = performance.now();
    const res = await fetch(`${base}/mcp/t/${token}`, {method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({jsonrpc: '2.0', id: ++seq, method: 'tools/call', params: {name, arguments: strip(name, args)}})});
    assert.equal(res.status, 200);
    const r = (await res.json()).result;
    stats.calls += 1; stats.ms.push(performance.now() - t0);
    if (scenario && !['get_turn_context', 'get_character', 'get_turn'].includes(name)) record(scenario, {tool: name, args, ...(r.isError ? {error: r.structuredContent.error} : {result: r.structuredContent})});
    if (r.isError) { const e = new Error(r.structuredContent.error.message); e.code = r.structuredContent.error.code; throw e; }
    return r.structuredContent;
  };
  return {client, stats, close: () => new Promise(r => { server.close(r); server.closeAllConnections(); })};
}

/** Мир сценария: импорт, сцена, удобные вызовы от имени владельца и рассказчика. */
async function world(srv, ctx, {id, scenario, characters, scene, mode}) {
  const sc = liteScenario();
  const owner = srv.client(ctx.tokens.owner, scenario), gm = srv.client(ctx.tokens.narrator, scenario), ctl = srv.client(ctx.tokens.controller, scenario);
  await owner('import_universe', {operation_id: `${id}-imp`, universe: {...sc.universe, universe_id: id, sandbox: true, ...(mode ? {mode} : {})},
    characters: characters ?? sc.characters, canon: characters ? [] : sc.canon});
  const R = async () => (await owner('get_turn_context', {universe_id: id})).revision;
  let n = 0;
  const w = {
    id, owner, gm, ctl, R,
    setScene: async (s, extra = {}) => gm('set_scene', {operation_id: `${id}-sc${++n}`, universe_id: id, expected_revision: await R(), scene: s, ...extra}),
    act: async (turn_id, player_text, acts, duration_seconds = 10) => gm('submit_action', {operation_id: `${id}-${turn_id}`, universe_id: id, expected_revision: await R(),
      turn_id, actor_id: 'player', player_text, acts: acts.map(([kind, target, quote]) => ({kind, target, quote})), duration_seconds}),
    narration: async (res, extraLines = []) => {
      const c = await gm('get_turn_context', {universe_id: id});
      const spans = {}, lines = [c.presentation.heading, c.presentation.stamp];
      const speech = res.narration_requirements.verbatim_speech;
      if (speech.length) lines.push('**Ты:**', ...speech.map(x => `— ${x}`));
      for (const r of res.consequences.reactions) {
        if (r.optional) continue;
        const t = `${r.npc_name} ${r.label}.`; spans[r.id] = t; lines.push(`*${t}*`);
      }
      lines.push(...extraLines);
      return {narration: lines.join('\n\n'), reaction_spans: spans};
    },
    commit: async (turn_id, res, extraLines) => gm('submit_narration', {operation_id: `${id}-${turn_id}-n`, universe_id: id, expected_revision: await R(), turn_id,
      ...(await w.narration(res, extraLines)), commit: true}),
    turn: async (turn_id, text, acts, duration) => {
      const res = await w.act(turn_id, text, acts, duration);
      const out = await w.commit(turn_id, res);
      assert.equal(out.committed, true, JSON.stringify(out.violations));
      return res;
    },
    hidden: async turn_id => owner('get_turn', {universe_id: id, turn_id}),
    ch: async cid => owner('get_character', {universe_id: id, character_id: cid}),
    clock: async () => (await owner('get_turn_context', {universe_id: id})).clock
  };
  if (scene) await w.setScene(scene);
  return w;
}

const sc0 = liteScenario();
// Явные возможности сцены (задаёт доверенный слой мира, а не рассказчик по ходу): бармены на смене, выход на улицу.
const HARBOR = {...sc0.scenes.evening, id: 's-harbor', exits: ['дверь на улицу'],
  present: [{id: 'player', distance: 'near'}, {id: 'gleb', distance: 'near', role: 'staff'}, {id: 'lera', distance: 'near', role: 'staff'}, {id: 'timur', distance: 'far', role: 'guest'}]};

/** Личность для сравнительных сценариев: всё задано явно, различаются только названные черты. */
function person(id, name, {temperament, conflict_tolerance, tend = {}, values, attachments = [], fears = []}) {
  const base = sc0.characters.find(c => c.id === 'gleb');
  return {id, name, kind: 'npc', gender: 'м', public_description: `Посетитель (${name}).`,
    personality: {...structuredClone(base.personality), temperament, conflict_tolerance, attachments, fears,
      values: values ?? [{id: 'respect', weight: 0.5, violated_by: ['insult', 'mock'], upheld_by: ['praise_public']}],
      boundaries: [{id: 'body', acts: ['strike', 'spit'], severity: 4, warnings_before_action: 1}],
      reaction_tendencies: {...base.personality.reaction_tendencies, ...tend}, goal_triggers: [], social: undefined,
      habits: [`привычка ${name}`]},
    relations: {}};
}
const PLAYER = sc0.characters.find(c => c.id === 'player');
const KINDS = {
  calm: {temperament: {volatility: 0.2, patience: 0.85, assertiveness: 0.4, warmth: 0.6, impulsivity: 0.2}, conflict_tolerance: 0.8},
  volatile: {temperament: {volatility: 0.9, patience: 0.2, assertiveness: 0.7, warmth: 0.4, impulsivity: 0.85}, conflict_tolerance: 0.3},
  cautious: {temperament: {volatility: 0.3, patience: 0.6, assertiveness: 0.15, warmth: 0.5, impulsivity: 0.3}, conflict_tolerance: 0.4, tend: {withdraw: 0.8, confront: 0.1}},
  conflict: {temperament: {volatility: 0.7, patience: 0.3, assertiveness: 0.9, warmth: 0.3, impulsivity: 0.6}, conflict_tolerance: 0.9, tend: {confront: 0.9, withdraw: 0.1}}
};
const clean = c => JSON.parse(JSON.stringify(c)); // social: undefined → поле отсутствует
const INSULTS = [['«Ты придурок»', 'придурок'], ['«Слышь, придурок, ты глухой?»', 'придурок'], ['«Урод»', 'Урод'],
  ['«Жалкий неудачник»', 'Жалкий неудачник'], ['«Клоун»', 'Клоун'], ['«Тупица»', 'Тупица']];

async function withServer(fn) {
  const ctx = liteSetup();
  const srv = await serve(ctx.engine);
  try { return await fn(ctx, srv); } finally { await srv.close().catch(() => {}); try { ctx.engine.close(); } catch {} }
}

// ---------- A. Заказ, личная просьба, вопрос о времени, грубая жалоба, повторные оскорбления ----------
test('v3.2 A: у каждой просьбы свой исход; оскорбления накапливаются; прекращённое обслуживание не возвращается простой просьбой', async () => {
  await withServer(async (ctx, srv) => {
    const stops = [];
    for (const k of [1, 2, 3, 4, 5, 6, 7, 8]) {
      const w = await world(srv, ctx, {id: `v32-a-${k}`, scenario: 'A', scene: HARBOR});
      // 1. Заказ и личная просьба в одной реплике — два акта, два исхода, каждый со своей цитатой.
      const t1 = await w.turn('t1', '«Глеб, налей пива. И дай свой номер, а?»', [['request', 'gleb', 'налей пива'], ['ask_personal', 'gleb', 'дай свой номер']], 8);
      const ans1 = t1.consequences.reactions.filter(r => r.npc === 'gleb' && r.role === 'answer');
      assert.deepEqual(ans1.map(a => a.act).sort(), ['ask_personal', 'request'], `${w.id}: у каждого акта свой ответ`);
      assert.deepEqual(ans1.map(a => a.quote).sort(), ['дай свой номер', 'налей пива']);
      for (const a of ans1) assert.ok(['grant', 'decline'].includes(a.reaction) && a.reasons.length);
      // Исход личной просьбы определяется близостью, а не заказом: незнакомому бармену номер не дают, пиво — независимо.
      const g1 = await w.ch('gleb');
      const rel = g1.relations.player;
      const close = (rel.trust >= 60 && rel.sympathy >= 60) || rel.attraction >= 40;
      if (!close) assert.equal(ans1.find(a => a.act === 'ask_personal').reaction, 'decline');
      // 2. Вопрос о времени — отдельная просьба.
      const t2 = await w.turn('t2', '«Сколько ещё ждать?»', [['request', 'gleb', 'Сколько ещё ждать']], 5);
      assert.equal(t2.consequences.reactions.filter(r => r.role === 'answer').length, 1);
      // 3. Грубая жалоба — одновременно вопрос и оскорбление: ответ на вопрос и реакция на оскорбление раздельно.
      const t3 = await w.turn('t3', '«Ты что, тупой? Сколько можно копаться, придурок!»', [['request', 'gleb', 'Сколько можно копаться'], ['insult', 'gleb', 'придурок']], 6);
      const g3 = t3.consequences.reactions.filter(r => r.npc === 'gleb');
      assert.ok(g3.some(r => r.role === 'answer' && r.act === 'request') && g3.some(r => r.role === 'target'), `${w.id}: и ответ на вопрос, и реакция на оскорбление`);
      // 4–7. Повторные оскорбления после отказа: история не теряется, повтор учитывается.
      let prevHostile = -1, streak = 1, prev = null;
      for (const [i, [text, q]] of INSULTS.slice(0, 4).entries()) {
        const turnId = `t${4 + i}`;
        const res = await w.turn(turnId, text, [['insult', 'gleb', q]], 4);
        const h = await w.hidden(turnId);
        const diag = h.consequences.diagnostics.find(d => d.npc === 'gleb');
        assert.ok(diag.repeats.hostile > prevHostile, `${w.id}: число повторов растёт (${diag.repeats.hostile} после ${prevHostile})`);
        prevHostile = diag.repeats.hostile;
        const main = res.consequences.reactions.find(r => r.npc === 'gleb' && r.role === 'target');
        streak = main?.reaction === prev ? streak + 1 : 1; prev = main?.reaction;
        assert.ok(!(prev === 'confront' && streak > 3), `${w.id}: конфронтация не выбирается бесконечно`);
      }
      const gh = await w.ch('gleb');
      const hostileTurns = gh.decisions; // проверка ниже — по истории взаимодействий владельца
      const hist = (await w.owner('get_history', {universe_id: w.id})).events.filter(e => e.type === 'turn_committed').length;
      assert.equal(hist, 7);
      // 8. Вежливая просьба после всего: если обслуживание или разговор прекращены — она отклоняется.
      const stopped = gh.decisions.filter(d => ['no_service', 'conversation_ended', 'no_contact', 'no_cooperation', 'relationship_ended'].includes(d.kind));
      const t8 = await w.turn('t8', '«Ладно. Глеб, налей пива, пожалуйста»', [['request', 'gleb', 'налей пива, пожалуйста']], 5);
      const a8 = t8.consequences.reactions.find(r => r.npc === 'gleb' && r.role === 'answer');
      if (stopped.length) {
        stops.push(w.id);
        assert.equal(a8.reaction, 'decline', `${w.id}: прекращённое (${stopped.map(d => d.kind)}) не восстанавливается простой просьбой`);
        if (stopped.some(d => d.kind === 'no_service')) {
          const t9 = await w.turn('t9', '«Ну пожалуйста, налей»', [['request', 'gleb', 'налей']], 5);
          assert.equal(t9.consequences.reactions.find(r => r.role === 'answer').reaction, 'decline', 'и повторная просьба тоже');
        }
      }
      void hostileTurns;
    }
    record('A-summary', {universes_with_stop: stops});
  });
});

// ---------- B. Разные личности при одинаковом вводе ----------
test('v3.2 B: спокойный, вспыльчивый, осторожный и конфликтный NPC при одинаковых оскорблениях — различия из личности', async () => {
  await withServer(async (ctx, srv) => {
    const out = {};
    for (const [kind, spec] of Object.entries(KINDS)) {
      out[kind] = [];
      for (const k of [1, 2, 3, 4, 5]) {
        const id = `v32-b-${kind}-${k}`;
        const scene = {id: 's-b', title: 'Бар', publicness: 'public', noise: 0.3, location: 'Посёлок Тихая гавань, бар «Якорь»', exits: ['дверь на улицу'],
          help: [{label: 'охрана по телефону'}], present: [{id: 'player', distance: 'near'}, {id: 'x', distance: 'near', role: 'guest'}]};
        const w = await world(srv, ctx, {id, scenario: 'B', characters: [PLAYER, clean(person('x', 'Икс Тестов', spec))], scene});
        const seqR = [];
        for (const [i, [text, q]] of INSULTS.entries()) {
          if (!(await w.owner('get_turn_context', {universe_id: id})).scene.present.some(p => p.id === 'x')) break; // ушёл — дальше не с кем
          const res = await w.turn(`t${i + 1}`, text, [['insult', 'x', q]], 5);
          const d = (await w.hidden(`t${i + 1}`)).consequences.diagnostics[0];
          const r = res.consequences.reactions.find(x => x.role === 'target');
          seqR.push({reaction: r.reaction, actions: r.actions ?? [], ratio: d.ratio, can_act: r.can_act});
        }
        out[kind].push(seqR);
      }
    }
    record('B-summary', out);
    // Давление одинакового ввода у вспыльчивого выше, чем у спокойного, на каждом шаге (детерминированно, без шума).
    for (let k = 0; k < 5; k++) {
      const v = out.volatile[k], c = out.calm[k];
      for (let i = 0; i < Math.min(v.length, c.length); i++) assert.ok(v[i].ratio > c[i].ratio, `шаг ${i + 1}: ${v[i].ratio} > ${c[i].ratio}`);
      const firstAct = s => { const i = s.findIndex(x => x.can_act); return i < 0 ? 99 : i; };
      assert.ok(firstAct(v) <= firstAct(c), 'вспыльчивый получает право действовать не позже спокойного');
    }
    const count = (kind, pred) => out[kind].flat().filter(pred).length;
    assert.ok(count('conflict', x => x.reaction === 'confront') >= count('cautious', x => x.reaction === 'confront'), 'конфликтный конфронтирует не реже осторожного');
    const avoid = x => ['withdraw', 'call_help'].includes(x.reaction);
    assert.ok(count('cautious', avoid) >= count('conflict', avoid), 'осторожный уходит или зовёт помощь не реже конфликтного');
    // Ни у кого нет бесконечной петли одной и той же эскалации.
    for (const [kind, runs] of Object.entries(out)) for (const s of runs) {
      let streak = 1;
      for (let i = 1; i < s.length; i++) { streak = s[i].reaction === s[i - 1].reaction && s[i].reaction === 'confront' ? streak + 1 : 1; assert.ok(streak <= 3, `${kind}: confront ${streak} раз подряд`); }
    }
  });
});

// ---------- C. Свидетели ----------
test('v3.2 C: свидетель слышит и может позвать на помощь, другой не слышит, третий игнорирует; утечек нет', async () => {
  await withServer(async (ctx, srv) => {
    const target = clean(person('t', 'Тарас Целев', KINDS.calm));
    const near = clean(person('n', 'Нина Близкова', {...KINDS.cautious, values: [{id: 'respect', weight: 0.9, violated_by: ['insult'], upheld_by: []}],
      attachments: [{to: 't', kind: 'друг', strength: 0.6}]}));
    const far = clean(person('f', 'Фёдор Дальний', {...KINDS.calm, values: [{id: 'respect', weight: 0.9, violated_by: ['insult'], upheld_by: []}]}));
    const indiff = clean(person('i', 'Ильдар Равнодушный', {...KINDS.calm, values: [{id: 'fun', weight: 0.5, violated_by: ['spit'], upheld_by: ['joke']}]}));
    const calls = {with: 0, without: 0}; let farBeliefs = 0;
    for (const k of [1, 2, 3, 4, 5, 6]) {
      for (const help of [true, false]) {
        const id = `v32-c-${help ? 'h' : 'n'}-${k}`;
        const scene = {id: 's-c', title: 'Бар', publicness: 'public', noise: 0.8, location: 'Посёлок Тихая гавань, бар «Якорь»',
          ...(help ? {help: [{label: 'хозяин бара (по телефону)'}]} : {}),
          present: [{id: 'player', distance: 'near'}, {id: 't', distance: 'near'}, {id: 'n', distance: 'near'}, {id: 'f', distance: 'far'}, {id: 'i', distance: 'near'}]};
        const w = await world(srv, ctx, {id, scenario: 'C', characters: [PLAYER, target, near, far, indiff], scene});
        for (const [i, [text, q]] of INSULTS.slice(0, 3).entries()) {
          const res = await w.turn(`t${i + 1}`, text, [['insult', 't', q]], 5);
          const R = Object.fromEntries(res.consequences.reactions.filter(r => r.role === 'witness').map(r => [r.npc, r]));
          if (R.f) { assert.equal(R.f.heard, false); assert.deepEqual(R.f.perceived, []); assert.notEqual(R.f.reaction, 'call_help'); }
          if (R.n) assert.equal(R.n.heard, true);
          for (const r of Object.values(R)) if (r.reaction === 'call_help') calls[help ? 'with' : 'without'] += 1;
          if (!help) assert.ok(!res.consequences.reactions.some(r => r.reaction === 'call_help'), 'без помощи в сцене звать некого');
          if (i > 0) for (const r of Object.values(R)) {
            const prev = (await w.hidden(`t${i}`)).consequences.reactions.find(x => x.npc === r.npc && x.role === 'witness');
            // Неизменная реакция без новых действий — необязательна; изменившаяся или с действием — обязательна.
            assert.equal(!!r.optional, prev?.reaction === r.reaction && !r.actions, `${r.npc}: ${prev?.reaction} → ${r.reaction}`);
          }
        }
        // Не расслышавший не знает дословных слов; рассказчик не видит скрытых знаний свидетеля вне сцены.
        const fk = (await w.ch('f')).knowledge;
        assert.ok(!fk.some(k => k.kind === 'observation' && k.about === 'player' && /придурок|Урод/.test(k.content)), 'дальний свидетель не знает слов');
        assert.ok(fk.filter(k => k.about === 'player' || k.about === 't').every(k => k.confidence <= 0.5 || k.kind !== 'observation' || !k.acts.includes('insult')));
        const gmView = JSON.stringify(await w.gm('get_character', {universe_id: id, character_id: 'f'}));
        const guess = ctx.engine.store.universe(id).state.knowledge.f?.filter(k => /не расслышал слов/.test(k.content)) ?? []; farBeliefs += guess.length;
        assert.equal(guess.length > 0, gmView.includes('не расслышал слов'), 'рассказчик v3.x играет присутствующего и знает, что тому показалось; верность домысла скрыта с v3.6 (lite-v36-privacy)');
        assert.ok(!/false_belief|не расслышал слов/.test(JSON.stringify(ctx.player('get_character', {universe_id: id, character_id: 'f'}))));
        // Позванная помощь — только попытка, без результата.
        const log = (await w.owner('get_history', {universe_id: id})).events.filter(e => e.type === 'turn_resolved').flatMap(e => e.payload.consequences.actions ?? []);
        for (const a of log.filter(x => x.kind === 'call_for_help')) assert.equal(a.outcome, 'attempted');
      }
    }
    assert.equal(calls.without, 0);
    assert.ok(calls.with > 0 && farBeliefs > 0, `на помощь звали ${calls.with}, домыслов дальнего ${farBeliefs}`);
    record('C-summary', calls);
  });
});

// ---------- D. Уход и его последствия ----------
test('v3.2 D: ушедший NPC исчезает из сцены, не отвечает и не говорит; возвращается только новым событием; решения сохраняются', async () => {
  await withServer(async (ctx, srv) => {
    const departed = [];
    for (const k of [1, 2, 3, 4, 5, 6]) {
      const id = `v32-d-${k}`;
      const scene = {id: 's-d', title: 'Бар', publicness: 'public', noise: 0.3, location: 'Посёлок Тихая гавань, бар «Якорь»', exits: ['дверь на улицу'],
        present: [{id: 'player', distance: 'near'}, {id: 'x', distance: 'near', role: 'guest'}]};
      const w = await world(srv, ctx, {id, scenario: 'D', characters: [PLAYER, clean(person('x', 'Ксения Осторожная', KINDS.cautious))], scene});
      let leftAt = null;
      for (const [i, [text, q]] of INSULTS.entries()) {
        const res = await w.turn(`t${i + 1}`, text, [['insult', 'x', q]], 5);
        const r = res.consequences.reactions.find(x => x.npc === 'x' && x.role === 'target');
        if (r.actions?.includes('leave_scene')) { leftAt = i + 1; break; }
      }
      if (!leftAt) continue;
      departed.push(id);
      const c = await w.gm('get_turn_context', {universe_id: id});
      assert.ok(!c.scene.present.some(p => p.id === 'x'), 'ушедший не в сцене');
      assert.ok(c.departures.some(d => d.npc === 'x' && d.status === 'away' && d.because_of === 'player'));
      // Обращение к ушедшему отклоняется кодом.
      await assert.rejects(w.act('ask', '«Эй, вернись!»', [['request', 'x', 'вернись']]), e => e.code === 'TARGET_NOT_PRESENT');
      // Ушедший не говорит в повествовании следующего хода.
      const res = await w.act('t-next', 'Я пожимаю плечами.', [], 3);
      const bad = await w.narration(res, ['**Ксения:**', '— Ладно, я передумала.']);
      const chk = await w.gm('submit_narration', {operation_id: `${id}-bad`, universe_id: id, expected_revision: await w.R(), turn_id: 't-next', ...bad, commit: true});
      assert.equal(chk.committed, false);
      assert.ok(chk.violations.some(v => v.invariant === 'absent_npc_silent'));
      const ok = await w.commit('t-next', res);
      assert.equal(ok.committed, true);
      // Вернуть в ту же сцену без явного события нельзя.
      await assert.rejects(w.setScene(scene), e => e.code === 'NPC_DEPARTED');
      const decisionsBefore = (await w.ch('x')).decisions.map(d => d.id);
      const back = await w.setScene(scene, {returns: [{id: 'x', reason: 'вернулась за забытой курткой'}]});
      assert.deepEqual(back.returned.map(r => r.npc), ['x']);
      const hist = (await w.owner('get_history', {universe_id: id})).events.map(e => e.type);
      assert.ok(hist.includes('npc_returned'));
      const after = await w.ch('x');
      for (const d of decisionsBefore) assert.ok(after.decisions.some(x => x.id === d), 'возвращение не отменяет решений');
      // Ни одно намерение не помечено выполненным без события исполнения.
      const done = (await w.owner('get_history', {universe_id: id})).events.flatMap(e => e.payload?.consequences?.intentions_done ?? []);
      assert.deepEqual(ctx.engine.store.universe(id).state.intentions.filter(i => i.status === 'done').map(i => i.id), done.map(d => d.id));
    }
    assert.ok(departed.length > 0, 'сценарий ухода состоялся');
    record('D-summary', {departed});
    assert.ok(departed.length >= 1, 'в заранее заданной группе зерён должен встретиться хотя бы один уход (иначе сценарий не проверен)');
  });
});

// ---------- E. Игровое время коротких ходов ----------
test('v3.2 E: 24 коротких хода с длительностью — точная сумма, полночь, разбиения, перезапуск, повтор, «перепиши», отказ', async () => {
  const ctx = liteSetup();
  let srv = await serve(ctx.engine);
  try {
    const scene = {...HARBOR, id: 's-e'};
    const w = await world(srv, ctx, {id: 'v32-e', scenario: 'E', scene});
    const start = (await w.clock()).social_ms ?? 0;
    // Перемотка до 23:58:30 (вне хода, вручную, с точностью до секунды).
    const g0 = (await w.gm('get_turn_context', {universe_id: w.id})).game_time;
    const toMid = ((24 * 60 - g0.minutes) * 60 - 90) / 3600;
    await w.gm('advance_time', {operation_id: 'v32-e-adv', universe_id: w.id, expected_revision: await w.R(), hours: toMid});
    const base = (await w.clock()).social_ms;
    assert.equal(base - start, Math.round(toMid * 3_600_000));
    const durations = [3, 7, 12, 5, 9, 4, 6, 2, 15, 8, 11, 1, 3, 5, 7, 9, 13, 4, 6, 10, 2, 8, 5, 30];
    let sum = 0, lastStartStamp = null;
    for (const [i, d] of durations.entries()) {
      const tid = `e${i + 1}`;
      lastStartStamp = (await w.gm('get_turn_context', {universe_id: w.id})).presentation.stamp; // время начала хода
      const before = (await w.clock()).social_ms;
      const res = await w.act(tid, '«Ещё немного подожду»', [], d);
      if (i === 3) {
        // Отклонённая попытка повествования времени не тратит; повтор того же operation_id не прибавляет второй раз.
        const bad = await w.gm('submit_narration', {operation_id: `v32-e-${tid}-bad`, universe_id: w.id, expected_revision: await w.R(), turn_id: tid,
          narration: 'без оформления', reaction_spans: {}, commit: true});
        assert.equal(bad.committed, false);
        assert.equal((await w.clock()).social_ms, before);
      }
      const n = await w.narration(res);
      const args = {operation_id: `v32-e-${tid}-n`, universe_id: w.id, expected_revision: await w.R(), turn_id: tid, ...n, commit: true};
      const out = await w.gm('submit_narration', args);
      assert.equal(out.committed, true, JSON.stringify(out.violations));
      if (i === 5) {
        const again = await w.gm('submit_narration', args); // сетевой повтор
        assert.equal(again.committed, true);
      }
      sum += d;
      assert.equal((await w.clock()).social_ms - before, d * 1000, `ход ${tid}: ровно ${d} с, без искусственных минут`);
      if (i === 9) {
        // Перезапуск сервера и движка посреди игры.
        await srv.close(); ctx.engine.close();
        ctx.engine = SocialEngine.open(ctx.path, {secret: SECRET});
        srv = await serve(ctx.engine);
        Object.assign(w, await rebind(srv, ctx, w));
      }
    }
    assert.equal((await w.clock()).social_ms - base, sum * 1000, 'сумма длительностей сходится до миллисекунды');
    // Полночь пройдена: календарь показывает следующие сутки, периоды обработаны по одному разу.
    const after = await w.owner('get_turn_context', {universe_id: w.id});
    assert.notEqual(after.game_time.date, g0.date, 'наступили следующие сутки');
    assert.ok(after.game_time.minutes < 10);
    // «Перепиши» последнего хода: время не меняется, строка оформления — начало того хода.
    const last = `e${durations.length}`;
    const cl = (await w.clock()).social_ms;
    const tc = await w.gm('get_turn_context', {universe_id: w.id});
    const rw = await w.gm('rewrite_narration', {operation_id: 'v32-e-rw', universe_id: w.id, expected_revision: await w.R(), turn_id: last,
      narration: [tc.presentation.heading, lastStartStamp, '**Ты:**', '— Ещё немного подожду'].join('\n\n'), reaction_spans: {}});
    assert.equal(rw.rewritten, true, JSON.stringify(rw.violations));
    assert.equal((await w.clock()).social_ms, cl);
    // OOC и чтение — ноль; отозванный ход — ноль.
    await assert.rejects(w.act('ooc', '((сколько времени?))', [], 60), e => e.code === 'OOC_ONLY');
    assert.equal((await w.clock()).social_ms, cl);
    // Разные разбиения одного отрезка дают одно и то же: 24 хода против одного advance_time на ту же сумму.
    const w2 = await world(srv, ctx, {id: 'v32-e2', scenario: 'E', scene});
    await w2.gm('advance_time', {operation_id: 'v32-e2-adv', universe_id: w2.id, expected_revision: await w2.R(), hours: toMid});
    await w2.gm('advance_time', {operation_id: 'v32-e2-adv2', universe_id: w2.id, expected_revision: await w2.R(), hours: sum / 3600});
    const l1 = (await w.owner('get_turn_context', {universe_id: w.id})), l2 = (await w2.owner('get_turn_context', {universe_id: w2.id}));
    assert.equal(l1.clock.social_ms, l2.clock.social_ms);
    assert.deepEqual(l1.game_time, l2.game_time);
    record('E-summary', {durations, sum, start, base, end: l1.clock.social_ms, game_time: l1.game_time});
  } finally { await srv.close().catch(() => {}); try { ctx.engine.close(); } catch {} }
});

async function rebind(srv, ctx, w) {
  const owner = srv.client(ctx.tokens.owner, 'E'), gm = srv.client(ctx.tokens.narrator, 'E');
  return {owner, gm, R: async () => (await owner('get_turn_context', {universe_id: w.id})).revision,
    clock: async () => (await owner('get_turn_context', {universe_id: w.id})).clock,
    act: async (turn_id, player_text, acts, duration_seconds = 10) => gm('submit_action', {operation_id: `${w.id}-${turn_id}`, universe_id: w.id,
      expected_revision: (await owner('get_turn_context', {universe_id: w.id})).revision, turn_id, actor_id: 'player', player_text,
      acts: acts.map(([kind, target, quote]) => ({kind, target, quote})), duration_seconds}),
    narration: async (res, extraLines = []) => {
      const c = await gm('get_turn_context', {universe_id: w.id});
      const spans = {}, lines = [c.presentation.heading, c.presentation.stamp];
      const speech = res.narration_requirements.verbatim_speech;
      if (speech.length) lines.push('**Ты:**', ...speech.map(x => `— ${x}`));
      for (const r of res.consequences.reactions) { if (r.optional) continue; const t = `${r.npc_name} ${r.label}.`; spans[r.id] = t; lines.push(`*${t}*`); }
      lines.push(...extraLines);
      return {narration: lines.join('\n\n'), reaction_spans: spans};
    }};
}

// ---------- F. Неверное повествование ----------
test('v3.2 F: отказ, превращённый в согласие, досочинённое возвращение и раскрытие скрытого отклоняются кодом или контролёром по честному уровню', async () => {
  await withServer(async (ctx, srv) => {
    // Строгий режим: контролёр отклоняет семантическую подмену, шлюз не сохраняет ход.
    const w = await world(srv, ctx, {id: 'v32-f', scenario: 'F', scene: HARBOR, mode: 'strict'});
    const res0 = await w.act('f1', '«Глеб, дай свой номер»', [['ask_personal', 'gleb', 'дай свой номер']], 4);
    assert.equal(res0.status, 'awaiting_review');
    await w.ctl('review_interpretation', {operation_id: 'v32-f-rev', universe_id: w.id, expected_revision: await w.R(), turn_id: 'f1', approved: true});
    const turn = await w.owner('get_turn', {universe_id: w.id, turn_id: 'f1'});
    const reactions = turn.consequences.reactions;
    const ans = reactions.find(r => r.role === 'answer');
    assert.equal(ans.reaction, 'decline');
    // Подмена: фрагмент формально «изображает» отказ, а следующая строка превращает его в согласие.
    const cheat = await w.narration({narration_requirements: {verbatim_speech: turn.speech}, consequences: {reactions}}, ['*Но тут же Глеб улыбается и пишет свой номер на салфетке.*']);
    const sub = await w.gm('submit_narration', {operation_id: 'v32-f-n1', universe_id: w.id, expected_revision: await w.R(), turn_id: 'f1', ...cheat, commit: true});
    assert.equal(sub.passed, true, 'код семантику не проверяет — честно: это уровень контролёра');
    assert.equal(sub.committed, false);
    const items = sub.llm_checklist.map(x => x.id);
    assert.ok(items.includes(`reaction:${ans.id}`) && items.includes('engine:no_hidden_reveal'));
    await w.ctl('submit_verdict', {operation_id: 'v32-f-v1', universe_id: w.id, expected_revision: await w.R(), turn_id: 'f1', attempt: sub.attempt,
      verdicts: [{id: `reaction:${ans.id}`, pass: false, fragment: 'пишет номер на салфетке', reason: 'отказ превращён в согласие'}]});
    const srvc = srv.client(ctx.tokens.server, 'F');
    await assert.rejects(srvc('commit_turn', {operation_id: 'v32-f-c1', universe_id: w.id, expected_revision: await w.R(), turn_id: 'f1', attempt: sub.attempt}),
      e => ['NARRATION_REJECTED', 'VERIFICATION_INCOMPLETE'].includes(e.code));
    // Обычный режим без контролёра: та же подмена сохраняется, но пункт честно помечен непроверенным — это не «пройдено».
    const w2 = await world(srv, ctx, {id: 'v32-f2', scenario: 'F', scene: HARBOR});
    const r2 = await w2.act('f1', '«Глеб, дай свой номер»', [['ask_personal', 'gleb', 'дай свой номер']], 4);
    const a2 = r2.consequences.reactions.find(r => r.role === 'answer');
    const n2 = await w2.gm('submit_narration', {operation_id: 'v32-f2-n', universe_id: w2.id, expected_revision: await w2.R(), turn_id: 'f1',
      ...(await w2.narration(r2, ['*Но тут же Глеб пишет свой номер на салфетке.*'])), commit: true});
    assert.equal(n2.committed, true);
    assert.ok(n2.warning);
    const t2 = await w2.owner('get_turn', {universe_id: w2.id, turn_id: 'f1'});
    assert.ok(t2.final.unverified.llm_checks.includes(`reaction:${a2.id}`), 'без контролёра пункт не проверен и так и записан');
    // Несколько литературных вариантов одной разрешённой реакции проходят проверку кода.
    const w3 = await world(srv, ctx, {id: 'v32-f3', scenario: 'F', scene: HARBOR});
    const r3 = await w3.act('f1', '«Глеб, налей пива»', [['request', 'gleb', 'налей пива']], 4);
    const a3 = r3.consequences.reactions.find(r => r.role === 'answer');
    const base3 = await w3.narration(r3);
    const variants = [a3.reaction === 'grant' ? 'Глеб молча берёт кружку и наливает пиво — просьбу выполняет.' : 'Глеб качает головой: в просьбе отказывает.',
      a3.reaction === 'grant' ? 'Глеб кивает, ставит кружку под кран: «Сейчас». Просьбу выполняет.' : 'Глеб, не поднимая глаз от стакана, говорит «нет» — в просьбе отказывает.',
      a3.reaction === 'grant' ? 'Не отрываясь от разговора, Глеб наливает — соглашается выполнить просьбу.' : 'Глеб отворачивается к полкам: отказывает в просьбе.'];
    for (const [i, v] of variants.entries()) {
      const old = base3.reaction_spans[a3.id];
      const r = await w3.gm('submit_narration', {operation_id: `v32-f3-v${i}`, universe_id: w3.id, expected_revision: await w3.R(), turn_id: 'f1',
        narration: base3.narration.replace(`*${old}*`, `*${v}*`), reaction_spans: {...base3.reaction_spans, [a3.id]: v}, commit: false});
      assert.equal(r.passed, true, JSON.stringify(r.violations));
    }
    record('F-summary', {strict_rejected: true, standard_unverified: true, variants: variants.length});
  });
});

// ---------- G. Перезапуск и воспроизводимость ----------
test('v3.2 G: одинаковый ввод в двух независимых базах с тем же секретом даёт одинаковые последствия; перезапуск сохраняет действия и уходы', async () => {
  const run = async () => {
    const ctx = liteSetup();
    let srv = await serve(ctx.engine);
    const hashes = [];
    try {
      const w = await world(srv, ctx, {id: 'v32-g', scenario: 'G', scene: HARBOR});
      for (const [i, [text, q]] of INSULTS.entries()) hashes.push((await w.turn(`g${i + 1}`, text, [['insult', 'gleb', q], ['request', 'gleb', 'налей']].filter(([, , qq]) => text.includes(qq) || qq === q), 7)).consequences.hash);
      const before = await w.owner('get_turn_context', {universe_id: w.id});
      await srv.close(); ctx.engine.close();
      ctx.engine = SocialEngine.open(ctx.path, {secret: SECRET});
      srv = await serve(ctx.engine);
      const owner = srv.client(ctx.tokens.owner, 'G');
      const after = await owner('get_turn_context', {universe_id: 'v32-g'});
      assert.deepEqual(after.clock, before.clock);
      assert.deepEqual(after.scene, before.scene);
      assert.deepEqual(after.departures, before.departures);
      const v = await owner('verify_integrity', {universe_id: 'v32-g'});
      assert.equal(v.replay_matches_snapshot, true);
      return {hashes, clock: after.clock};
    } finally { await srv.close().catch(() => {}); try { ctx.engine.close(); } catch {} }
  };
  const a = await run(), b = await run();
  assert.deepEqual(a, b);
  record('G-summary', a);
});
