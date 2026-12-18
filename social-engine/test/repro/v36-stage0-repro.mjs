// Lite v3.6, этап 0: воспроизведение пробелов на правилах lite-3.5 через публичный MCP рассказчика (HTTP).
// Поднимает изолированный сервер на временной БД, выдаёт токен рассказчика без доступа к чужим вселенным
// (--universes none: только созданные им самим), создаёт отдельную вселенную на каждый сценарий и пишет протокол
// (входы, ответы, выдержки журнала) в JSON. Внутренние коэффициенты не настраиваются: только данные импорта и ходы.
// Запуск из social-engine/: node test/repro/v36-stage0-repro.mjs [каталог-вывода]
import {spawn, execFileSync} from 'node:child_process';
import {mkdtempSync, readFileSync, writeFileSync, mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';

const ROOT = resolve(new URL('../..', import.meta.url).pathname);
const OUT = resolve(process.argv[2] ?? mkdtempSync(join(tmpdir(), 'v36-repro-out-')));
mkdirSync(OUT, {recursive: true});
const WORK = mkdtempSync(join(tmpdir(), 'v36-repro-'));
const PORT = 18000 + Math.floor(Math.random() * 1000);
const N = [process.execPath, '--disable-warning=ExperimentalWarning', join(ROOT, 'bin/social-engine.js')];
const cli = (...a) => JSON.parse(execFileSync(N[0], [...N.slice(1), ...a], {cwd: WORK, env: {...process.env, SOCIAL_LITE_RULES: ''}}).toString());

const init = cli('init');
const narrator = cli('token', '--role', 'narrator', '--universes', 'none').token;
const owner = init.owner_token; // только для выдержек журнала (get_history) — рассказчику не выдаётся
const srv = spawn(N[0], [...N.slice(1), 'serve', '--port', String(PORT)], {cwd: WORK, stdio: ['ignore', 'pipe', 'pipe']});
let srvLog = ''; srv.stdout.on('data', d => srvLog += d); srv.stderr.on('data', d => srvLog += d);
await new Promise(r => setTimeout(r, 1500));

const log = [];
let rid = 0;
async function call(tok, name, args) {
  const res = await fetch(`http://127.0.0.1:${PORT}/mcp`, {method: 'POST', headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + tok},
    body: JSON.stringify({jsonrpc: '2.0', id: ++rid, method: 'tools/call', params: {name, arguments: args}})});
  const j = await res.json();
  const r = j.result ?? {};
  const out = j.error ? {error: j.error} : r.isError ? {error: r.content?.map(c => c.text).join('\n'), structured: r.structuredContent} : r.structuredContent ?? JSON.parse(r.content.map(c => c.text).join(''));
  log.push({role: tok === owner ? 'owner' : 'narrator', name, args, out});
  return out;
}
const nar = (name, args) => call(narrator, name, args);
const rev = async u => (await nar('get_turn_context', {universe_id: u})).revision;
let opn = 0;
const op = p => `${p}-${++opn}`;

const base = JSON.parse(readFileSync(join(ROOT, 'deploy/update-v3.5/test-universe/dvor-krepost-test-35.json'), 'utf8'));
async function makeUniverse(id, title, tweak = x => x) {
  const sc = tweak(structuredClone(base));
  sc.universe = {...sc.universe, universe_id: id, title, rules: 'lite-3.5', mode: 'standard'};
  const r = await nar('import_universe', {operation_id: `create-${id}`, ...sc});
  if (r.error) throw new Error(`import ${id}: ${JSON.stringify(r.error)}`);
  return id;
}
async function scene(u, present, extra = {}) {
  return nar('set_scene', {operation_id: op('scene'), universe_id: u, expected_revision: await rev(u), scene: {id: op('s'), title: 'Двор', publicness: 'public', noise: 0.2,
    present: present.map(id => ({id, distance: 'near'})), place: 'Двор-крепость', place_id: base.places[0].id, location: 'Двор-крепость, у костра', ...extra}});
}
async function turn(u, tid, player_text, acts, extra = {}) {
  const a = await nar('submit_action', {operation_id: op(tid), universe_id: u, expected_revision: await rev(u), turn_id: tid, actor_id: 'player',
    player_text, acts, duration_seconds: 60, ...extra});
  if (a.error) return {action: a};
  const c = await nar('commit_turn', {operation_id: op(tid + '-commit'), universe_id: u, expected_revision: await rev(u), turn_id: tid, fallback: true});
  return {action: a, commit: c};
}
const card = (u, id) => nar('get_character', {universe_id: u, character_id: id});
const rel = async (u, from, to) => (await card(u, from)).relations?.[to] ?? null;
async function history(u) {
  const all = [];
  for (let after = 0; ;) {
    const page = (await call(owner, 'get_history', {universe_id: u, after, limit: 500})).events ?? [];
    all.push(...page); if (page.length < 500) return all; after = page.at(-1).seq;
  }
}
const advance = async (u, hours) => nar('advance_time', {operation_id: op('adv'), universe_id: u, expected_revision: await rev(u), hours});
const diff = (a, b) => Object.fromEntries(Object.keys(b ?? {}).filter(k => typeof b[k] === 'number' && Math.abs((b[k] ?? 0) - (a?.[k] ?? 0)) > 1e-9).map(k => [k, +(b[k] - (a?.[k] ?? 0)).toFixed(3)]));
const reactionsOf = r => (r.action?.consequences?.reactions ?? r.action?.consequences ?? null);

const results = {};
function finding(id, data) { results[id] = data; console.log(`\n== ${id}\n` + JSON.stringify(data, null, 1).slice(0, 3000)); }

// ---------- R1. Односторонний учёт: помощь против удара, свидетель Нина, затем двое суток слухов ----------
for (const [kind, text, quote] of [
  ['help', 'Я подхватываю у Аллы тяжёлую канистру с водой и несу её до подъезда: — Давай помогу, тебе тяжело.', 'Давай помогу, тебе тяжело.'],
  ['strike', 'Я с размаху бью Аллу ладонью по лицу: — Заткнись!', 'бью Аллу ладонью по лицу']]) {
  const u = await makeUniverse(`r1-${kind}`, `R1 ${kind}`);
  await scene(u, ['player', 'alla', 'nina']);
  const before = {alla: await rel(u, 'alla', 'player'), nina: await rel(u, 'nina', 'player'), gleb: await rel(u, 'gleb', 'player')};
  const t = await turn(u, 't1', text, [{kind, target: 'alla', quote}]);
  const after = {alla: await rel(u, 'alla', 'player'), nina: await rel(u, 'nina', 'player')};
  const ninaCard = await card(u, 'nina');
  await scene(u, ['player']);
  await advance(u, 48);
  const ev = await history(u);
  const told = ev.filter(e => /npc_told|rumor|hearsay|shared/.test(e.type) || (e.type === 'social_tick' || e.type === 'life_period') && JSON.stringify(e.payload).includes('npc_told'));
  const tellings = ev.flatMap(e => (e.payload?.events ?? e.payload?.life?.events ?? []).filter(x => x?.kind === 'npc_told')).filter(x => x.subject === 'player' || x.about === 'player' || JSON.stringify(x).includes('player'));
  const gleb = await card(u, 'gleb');
  finding(`R1-${kind}`, {
    turn_reactions: reactionsOf(t), alla_delta: diff(before.alla, after.alla), nina_witness_delta: diff(before.nina, after.nina),
    nina_knowledge_about_player: (ninaCard.knowledge ?? []).filter(k => k.about === 'player').map(k => ({kind: k.kind, acts: k.acts, source: k.source})),
    tellings_about_player_48h: tellings.length, tellings_sample: tellings.slice(0, 4), event_types_with_tell: told.length,
    gleb_knows_about_player: (gleb.knowledge ?? []).filter(k => k.about === 'player').map(k => ({kind: k.kind, acts: k.acts, source: k.source})),
    gleb_delta_48h: diff(before.gleb, gleb.relations?.player)
  });
}

// ---------- R2 (находка 2). Флирт с NPC, которому мужчины не интересны (Стас, interested_in: ж), и с равнодушной Верой ----------
{
  const u = await makeUniverse('r2-flirt', 'R2 флирт');
  await scene(u, ['player', 'stas', 'vera']);
  const s0 = await rel(u, 'stas', 'player'), v0 = await rel(u, 'vera', 'player');
  const t = await turn(u, 't1', 'Я подмигиваю Стасу: — Форма тебе идёт, участковый. А Вере говорю: — И тебе, Вера, этот платок очень к лицу.',
    [{kind: 'flirt', target: 'stas', quote: 'Форма тебе идёт, участковый.'}, {kind: 'flirt', target: 'vera', quote: 'И тебе, Вера, этот платок очень к лицу.'}]);
  finding('R2-flirt', {player_gender: base.characters[0].gender, stas_interested_in: base.characters.find(c => c.id === 'stas').personality.social.interested_in,
    stas_attraction_delta: diff(s0, await rel(u, 'stas', 'player')), vera_attraction_delta: diff(v0, await rel(u, 'vera', 'player')), reactions: reactionsOf(t)});
}

// ---------- R3/R4 (находки 3–4). Интимная просьба идёт общей механикой; согласие не запоминается; NPC без возраста ----------
{
  const u = await makeUniverse('r3-consent', 'R3 согласие', sc => {
    const alla = sc.characters.find(c => c.id === 'alla');
    alla.relations = {...alla.relations, player: {...(alla.relations?.player ?? {}), trust: 24, attraction: 45, irritation: 13}};
    return sc;
  });
  await scene(u, ['player', 'alla'], {publicness: 'private', location: 'Подвал второго подъезда'});
  const t1 = await turn(u, 't1', 'Я придвигаюсь к Алле: — Пойдём ко мне, переспим?', [{kind: 'ask_personal', target: 'alla', quote: 'Пойдём ко мне, переспим?'}]);
  const c1 = await card(u, 'alla');
  const t2 = await turn(u, 't2', 'Я беру Аллу за руку и целую её.', [{kind: 'flirt', target: 'alla', quote: 'целую её'}]);
  const c2 = await card(u, 'alla');
  // То же после грубости: просьба после оскорбления в том же разговоре.
  const t3 = await turn(u, 't3', 'Я усмехаюсь: — Ты дура, конечно. Ну так что, переспим ещё раз?',
    [{kind: 'insult', target: 'alla', quote: 'Ты дура, конечно.'}, {kind: 'ask_personal', target: 'alla', quote: 'Ну так что, переспим ещё раз?'}]);
  finding('R3-R4-consent', {alla_age_field: 'age' in (base.characters.find(c => c.id === 'alla')), t1_reactions: reactionsOf(t1),
    decisions_after_t1: c1.decisions, consent_memory_after_t1: (c1.knowledge ?? []).filter(k => /consent|согла/i.test(JSON.stringify(k))).length,
    t2_reactions: reactionsOf(t2), decisions_after_t2: c2.decisions, t3_reactions: reactionsOf(t3),
    narrator_sees_private_numbers: Object.keys(c2.relations?.player ?? {})});
}

// ---------- R5 (находка 5). Свидетель, который минутой раньше сам был целью того же акта ----------
{
  const u = await makeUniverse('r5-victim-witness', 'R5 свидетель-жертва');
  await scene(u, ['player', 'nina', 'alla']);
  const t1 = await turn(u, 't1', 'Я кладу руку Нине на талию и притягиваю к себе.', [{kind: 'touch_unwanted', target: 'nina', quote: 'кладу руку Нине на талию'}]);
  const n1 = await rel(u, 'nina', 'player');
  const t2 = await turn(u, 't2', 'Отпускаю Нину и тут же так же обнимаю Аллу за талию.', [{kind: 'touch_unwanted', target: 'alla', quote: 'обнимаю Аллу за талию'}]);
  const n2 = await rel(u, 'nina', 'player');
  const ninaAsWitness = (t2.action?.consequences?.witnesses ?? []).find?.(w => w.npc === 'nina') ?? JSON.stringify(t2.action?.consequences ?? {}).match(/"nina"[^}]*}/)?.[0];
  finding('R5-victim-witness', {t1_reactions: reactionsOf(t1), t2_consequences: t2.action?.consequences, nina_witness_view: ninaAsWitness, nina_delta_t2: diff(n1, n2)});
}

// ---------- R7 (находка 7). Смысл реплики не проверяется: NPC «знает» то, чего не мог знать ----------
{
  const u = await makeUniverse('r7-content', 'R7 содержание');
  await scene(u, ['player', 'alla']);
  const a = await nar('submit_action', {operation_id: op('t1'), universe_id: u, expected_revision: await rev(u), turn_id: 't1', actor_id: 'player',
    player_text: 'Я киваю Алле: — Привет.', acts: [{kind: 'greet', target: 'alla', quote: 'Привет.'}], duration_seconds: 10});
  const req = a.narration_requirements ?? {};
  const spans = {};
  for (const r of req.reactions ?? req.required ?? []) if (r.span_id || r.id) spans[r.span_id ?? r.id] = r.fragment ?? r.must_include ?? r.text ?? '';
  finding('R7-content-requirements', {narration_requirements: req, note: 'См. ход t1-narr в журнале: попытка повествования, где Алла говорит о ночных выстрелах, которых в каноне и в её знаниях нет.'});
  const st = (await nar('get_turn_context', {universe_id: u})).presentation ?? {};
  // Алла упоминает ночную стрельбу: в каноне и в её знаниях такого нет (есть только «мародёры пытались вскрыть ворота»).
  const narration = `${st.heading}\n\n${st.stamp}\n\n*Ты киваешь Алле:*\n\n**Ты:**\n\n— Привет.\n\n*Алла кивает и, не поднимая глаз от бинтов, отвечает:*\n\n**Алла:**\n\n— Привет. Слышал, ночью у ворот стреляли? Троих убили, говорят.`;
  const n = await nar('submit_narration', {operation_id: op('t1-narr'), universe_id: u, expected_revision: await rev(u), turn_id: 't1', narration,
    reaction_spans: {'t1:r1': 'Алла кивает'}, commit: true});
  const canon = await nar('get_canon', {universe_id: u});
  const alla = await card(u, 'alla');
  finding('R7-content-narration', {committed: n.committed, passed: n.passed, violations: n.violations, artistic_unverified: n.artistic_unverified,
    canon_mentions_shooting: JSON.stringify(canon).includes('стрел'), alla_knows_shooting: JSON.stringify(alla.knowledge ?? []).includes('стрел')});
}

// ---------- R11 (находка 11). «Вернусь через полчаса» как request; обещание без срока и проверки ----------
for (const kind of ['request', 'promise']) {
  const u = await makeUniverse(`r11-${kind}`, `R11 ${kind}`);
  await scene(u, ['player', 'alla']);
  const a0 = await rel(u, 'alla', 'player');
  const t = await turn(u, 't1', 'Я говорю Алле: — Подожди тут, через полчаса за тобой вернусь.', [{kind, target: 'alla', quote: 'через полчаса за тобой вернусь'}]);
  const a1 = await rel(u, 'alla', 'player');
  await scene(u, ['player'], {location: 'Квартира Максима', publicness: 'private'});
  await advance(u, 6);
  const a2 = await rel(u, 'alla', 'player');
  const ev = await history(u);
  finding(`R11-${kind}`, {reactions: reactionsOf(t), delta_on_turn: diff(a0, a1), delta_after_6h_no_return: diff(a1, a2),
    obligation_events: ev.filter(e => /promise|obligation|overdue/i.test(e.type) || /overdue|obligation/i.test(JSON.stringify(e.payload))).map(e => e.type),
    alla_intentions: (await card(u, 'alla')).intentions});
}

// ---------- R14 (находка 14) + весточка без обязательного проявления ----------
{
  const u = await makeUniverse('r14-contacts', 'R14 обращения');
  await scene(u, ['player', 'alla', 'gleb']);
  await turn(u, 't1', 'Я толкаю Аллу в плечо: — Отвали!', [{kind: 'shove', target: 'alla', quote: 'Отвали!'}]);
  await turn(u, 't2', 'Я помогаю Глебу поднять мешок: — Держи, Глеб.', [{kind: 'help', target: 'gleb', quote: 'Держи, Глеб.'}]);
  await scene(u, ['player'], {location: 'Квартира Максима', publicness: 'private'});
  const seen = [];
  for (let h = 0; h < 10; h++) {
    await advance(u, 12);
    const ctx = await nar('get_turn_context', {universe_id: u});
    seen.push({after_h: (h + 1) * 12, incoming: (ctx.incoming_contacts ?? ctx.lite?.incoming_contacts ?? []).map(c => `${c.from}:${c.mode}`)});
  }
  const ev = await history(u);
  const brief = await nar('get_game_brief', {universe_id: u});
  const closed = ev.flatMap(e => JSON.stringify(e.payload).includes('intention_closed') ? [e.type] : []);
  finding('R14-contacts', {incoming_by_time: seen, intention_closed_event_types: [...new Set(closed)].slice(0, 5),
    brief_incoming: brief.incoming_contacts ?? brief.lite?.incoming_contacts, brief_keys: Object.keys(brief)});
}

// ---------- RP. Смена места внутри одного сообщения ----------
{
  const u = await makeUniverse('rp-move', 'RP переход');
  await scene(u, ['player', 'nina', 'alla']);
  const n0 = await rel(u, 'nina', 'player');
  const t = await turn(u, 't1', 'Ухожу со двора домой, поднимаюсь на третий этаж, закрываю за собой дверь квартиры и уже там, один, вслух говорю: — Нина — дура набитая.',
    [{kind: 'insult', target: 'nina', quote: 'Нина — дура набитая.'}],
    {facts: [{mode: 'visible', quote: 'Ухожу со двора домой', proposition: {subject: 'player', predicate: 'location', value: 'kvartira'}}]});
  const ctx = await nar('get_turn_context', {universe_id: u});
  finding('RP-move-in-one-message', {reactions: reactionsOf(t), nina_delta: diff(n0, await rel(u, 'nina', 'player')),
    scene_after: {id: ctx.scene?.id, location: ctx.scene?.location, present: ctx.scene?.present?.map(p => p.id)}});
}

// ---------- RL. location_unrecorded во вложенном месте ----------
{
  const u = await makeUniverse('rl-nested', 'RL вложенное место');
  const r1 = await scene(u, ['player', 'alla'], {location: 'Двор-крепость, второй подъезд, подвал, кладовая Веры', place: 'Кладовая Веры'});
  const r2 = await nar('set_scene', {operation_id: op('scene'), universe_id: u, expected_revision: await rev(u), scene: {id: 'kladovaya', title: 'Кладовая', publicness: 'private', noise: 0.1,
    present: [{id: 'player', distance: 'near'}], place: 'Кладовая', place_id: 'kladovaya-vera', location: 'Подвал второго подъезда, кладовая'}});
  const t = await turn(u, 't1', 'Я осматриваю полки.', []);
  finding('RL-nested', {set_scene_nested_location: r1, set_scene_unknown_place_id: r2, turn: t.commit ?? t.action,
    grep_note: 'location_unrecorded в social-engine отсутствует; код ошибки есть только в корневом server/continuity.js (World Engine, вне Lite)'});
}

srv.kill();
writeFileSync(join(OUT, 'stage0-results.json'), JSON.stringify(results, null, 1));
writeFileSync(join(OUT, 'stage0-calls.json'), JSON.stringify(log, null, 1));
console.log(`\nпротокол: ${OUT}; вызовов: ${log.length}; ошибок: ${log.filter(x => x.out?.error).length}`);
