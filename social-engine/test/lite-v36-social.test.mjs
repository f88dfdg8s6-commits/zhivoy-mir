// v3.6, группа F и дополнительные требования к социальной жизни: внешность, доброта по своему почину, NPC друг с другом,
// инициатива прямо в сцене, неизвестный возраст, скрытое и наблюдаемое, окончательный отказ.
import assert from 'node:assert/strict';
import test from 'node:test';
import {op, rev} from './helpers.mjs';
import {liteSetup} from './lite-helpers.mjs';
import {act, all, home, play, rel, set, state, wait, world, yard} from './lite-v36-helpers.mjs';
import {go, town} from './lite-v36-town.mjs';
import {advanceLite, socialLife} from '../src/lite/time.js';
import {applyNotice, notice} from '../src/lite/appearance.js';
import {occasion, visiblyUpset, willingness} from '../src/lite/kindness.js';
import {accessOf, wouldTell} from '../src/lite/visibility.js';
import {sceneStep} from '../src/lite/scene.js';
import {absMs} from '../src/lite/rules.js';
import {relation} from '../src/social/state.js';
import {talkWeight} from '../src/lite/talk.js';
import {reduce} from '../src/reducer.js';
import {advanceTime as tick} from '../src/social/tick.js';

const MIN = 60_000, H = 60 * MIN, D = 24 * H, S = 'personality.social.';
const fails = (code, f) => assert.throws(f, e => e.code === code || assert.fail(`${e.code}: ${e.message}`));
const JACKET = {id: 'jacket', kind: 'clothes', label: 'кожаная куртка с нашивкой рок-группы', salience: 0.9, themes: ['музыка']};
const LOOKS = {visible: [JACKET], hidden: [{id: 'ring', label: 'краденое кольцо за сорок тысяч во внутреннем кармане'}]};
const dressed = set('appearance', LOOKS);
const grown = (n = 30, o = {}) => c => { c.age = n; if (c.personality) Object.assign(c.personality.social, {attracted_to: [...c.personality.social.interested_in], desire: 0.6, needs_bond: 0.4}, o); };
const pairs = (list, about, extra = {}) => list.map(a => ({a, b: about, far: false, light: 'normal', busy: false, ...extra}));
const look = (st, seed, list, extra) => notice({state: st, seed, pairs: pairs(list, 'player', extra), where: 's1', at_ms: 0});
const seeds = n => Array.from({length: n}, (_, i) => `seed-${i}`);

// ---------- Группа F ----------
test('36-F01 F-01: видимая вещь может повлиять по вкусам наблюдателя; вещь в кармане и цена не известны никому, кроме владельца', () => {
  const ctx = liteSetup(), u = world(ctx, 'look', {patch: {player: dressed}, keep: ['gleb', 'timur', 'stas']}); yard(ctx, u, ['gleb', 'timur', 'stas']);
  const st = state(ctx, u), like = id => seeds(60).map(s => look(st, s, [id])).filter(r => r.noticed.length);
  const gleb = like('gleb'), timur = like('timur'), stas = like('stas'); // Глеб любит музыку, Тимур — нет, Стасу всё равно
  assert.ok(gleb.every(r => r.deltas[0].delta.sympathy > 0) && timur.every(r => r.deltas[0].delta.sympathy < 0) && stas.every(r => !r.deltas.length && !r.shown.length));
  assert.ok(gleb.length > stas.length, 'своё замечают чаще'); assert.ok(stas.length > 5 && stas.length < 60, 'не каждый и не всегда');
  for (const r of [...gleb, ...timur]) assert.ok(r.deltas.every(d => Object.keys(d.delta).join() === 'sympathy'), 'ни влечения, ни угрозы, ни знакомства');
  for (let i = 0; i < 4; i++) play(ctx, u, [act('small_talk', 'gleb', `Привет, ${i}`)]);
  const s = state(ctx, u);
  assert.doesNotMatch(JSON.stringify([s.cognition, s.noticed ?? {}, s.social_log, s.turns]), /кольц|сорок/);
  for (const v of [ctx.narrator('get_character', {universe_id: u, character_id: 'player'}), ctx.narrator('get_turn_context', {universe_id: u, detail: 'full'}), ctx.narrator('get_character', {universe_id: u, character_id: 'gleb'})])
    assert.doesNotMatch(JSON.stringify(v), /кольц|сорок|impression":"|"noticed"/);
  assert.deepEqual(ctx.narrator('get_character', {universe_id: u, character_id: 'player'}).appearance, [{id: 'jacket', kind: 'clothes', label: JACKET.label}]);
  assert.match(JSON.stringify(ctx.owner('get_character', {universe_id: u, character_id: 'player'})), /кольцо/);
});

test('36-F02 замечают по условиям: далеко, темно и заняты — реже; темнота в сцене действительно доходит до расчёта', () => {
  const ctx = liteSetup(), u = world(ctx, 'light', {patch: {player: dressed}, keep: ['gleb', 'timur', 'stas', 'alla']}); yard(ctx, u, ['stas']);
  const st = state(ctx, u), rate = extra => seeds(400).filter(s => look(st, s, ['stas'], extra).noticed.length).length / 400;
  const near = rate({}), far = rate({far: true}), dark = rate({light: 'dark'}), busy = rate({busy: true});
  assert.ok(near > 0.6, `${near}`); assert.ok(far < near * 0.6 && dark < near * 0.4 && busy < near * 0.7, `${near} ${far} ${dark} ${busy}`);
  // Не разглядел(а) — в тех же условиях второй попытки нет, сколько ходов ни пройди; подошли ближе — есть.
  const seed = seeds(400).find(s => !look(st, s, ['stas']).noticed.length), miss = look(st, seed, ['stas']); assert.equal(miss.tried.length, 1);
  const tried = structuredClone(st); applyNotice(tried, {...miss, where: 's1'}); assert.equal(look(tried, seed, ['stas']).tried.length, 0); assert.equal(look(tried, seed, ['stas'], {far: true}).tried.length, 1);
  const count = light => { let n = 0; for (let i = 0; i < 12; i++) { const v = world(ctx, `l${light}${i}`, {patch: {player: dressed}, keep: ['gleb', 'timur', 'stas', 'alla']});
    ctx.narrator('set_scene', {operation_id: op(), universe_id: v, expected_revision: 0 + rev(ctx, v), scene: {id: 's', title: 'Двор', publicness: 'public', noise: 0.2, location: 'Двор', place_id: 'yard', light, present: ['player', 'gleb', 'timur', 'stas', 'alla'].map(id => ({id, distance: 'near'}))}});
    play(ctx, v, [], {text: 'Стою.'}); n += Object.keys(state(ctx, v).noticed ?? {}).length; } return n; };
  const bright = count('bright'), night = count('dark'); assert.ok(bright > 2 * night, `${bright} и ${night} из 48`);
});

test('36-F03 F-02: без изменений эффект не повторяется, сколько ни смотри; переодевание — заметят заново, один раз', () => {
  const ctx = liteSetup(), u = world(ctx, 'again', {patch: {player: dressed}, keep: ['gleb']}); yard(ctx, u, ['gleb']);
  for (let i = 0; i < 6; i++) { play(ctx, u, [], {text: `Жду ${i}.`}); yard(ctx, u, ['gleb'], {id: `y${i}`}); }
  const first = state(ctx, u).noticed['gleb>player'].jacket; assert.equal(first.version, 1);
  const s0 = rel(ctx, u, 'gleb').sympathy, turns = [];
  for (let i = 0; i < 6; i++) { turns.push(play(ctx, u, [], {text: `Стою ${i}.`}).turn_id); }
  assert.equal(rel(ctx, u, 'gleb').sympathy, s0); for (const t of turns) assert.ok(!state(ctx, u).turns[t].consequences.noticed && !state(ctx, u).turns[t].consequences.impressions);
  const {turn_id} = play(ctx, u, [], {text: 'Надеваю другую куртку, джинсовую.'});
  ctx.narrator('record_appearance', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), character_id: 'player', turn_id, quote: 'Надеваю другую куртку, джинсовую.', change: {kind: 'update', feature: {...JACKET, label: 'джинсовая куртка'}}});
  let seen = 0; for (let i = 0; i < 8; i++) { yard(ctx, u, ['gleb'], {id: `z${i}`}); const t = play(ctx, u, [], {text: `Смотрю ${i}.`}).turn_id; seen += (state(ctx, u).turns[t].consequences.noticed?.noticed ?? []).length; }
  assert.equal(seen, 1); assert.equal(state(ctx, u).noticed['gleb>player'].jacket.version, 2);
  const v = ctx.owner('verify_integrity', {universe_id: u}); assert.ok(v.ok && v.replay_matches_snapshot);
});

test('36-F04 F-02: рана — знание только того, кто видел; повязку сняли — видят это только те, кто рядом', () => {
  const wound = {id: 'arm', kind: 'injury', label: 'перевязанная рука', salience: 1};
  const ctx = liteSetup(), u = world(ctx, 'hurt', {keep: ['alla', 'gleb', 'vera'], patch: {alla: all(set('personality.cognition.curiosity', 1), set('personality.temperament.warmth', 1))}}); yard(ctx, u, ['alla']);
  const line = '*У Аллы на рукаве проступает кровь.*';
  const put = (who, quote, turn_id, change) => ctx.narrator('record_appearance', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), character_id: who, turn_id, quote, change});
  const a = play(ctx, u, [], {text: 'Перевязываю себе руку. Алла красивая.', lines: [line]}).turn_id;
  fails('QUOTE_NOT_IN_SOURCE', () => put('alla', 'Алла красивая', a, {kind: 'add', feature: {...wound, id: 'x', kind: 'build'}}));
  fails('INVALID_INPUT', () => put('player', 'Перевязываю себе руку', a, {kind: 'remove', feature_id: 'arm'}));
  put('player', 'Перевязываю себе руку', a, {kind: 'add', feature: wound});
  const knows = (id, neg) => state(ctx, u).cognition.memories.some(m => m.npc === id && m.claim.predicate === 'unwell' && m.claim.subject === 'player' && !!m.claim.negated === neg);
  for (let i = 0; i < 10 && !knows('alla', false); i++) { yard(ctx, u, ['alla'], {id: `h${i}`}); play(ctx, u, [], {text: `Стою ${i}.`}); }
  assert.ok(knows('alla', false) && !knows('gleb', false) && !knows('vera', false));
  const b = play(ctx, u, [], {text: 'Рука зажила, снимаю бинт.'}).turn_id; put('player', 'Рука зажила, снимаю бинт.', b, {kind: 'remove', feature_id: 'arm'});
  assert.ok(knows('alla', true) && !knows('gleb', true));
  const old = world(ctx, 'old', {rules: 'lite-3.5', keep: ['alla']}); fails('INVALID_INPUT', () => ctx.owner('upsert_character', {universe_id: old, expected_revision: rev(ctx, old), character: {id: 'n', kind: 'npc', name: 'Н', appearance: LOOKS}}));
});

// ---------- Доброта по своему почину ----------
const helped = list => list.filter(e => e.kind === 'npc_helped');
test('36-S01 добрые дела — без долга и без прежней помощи; ни обязательства, ни счёта; у холодных и обиженных их нет', () => {
  const ctx = liteSetup(), u = town(ctx, 'kind'), st = structuredClone(state(ctx, u));
  assert.equal(st.deeds?.length ?? 0, 0); assert.equal((st.obligations ?? []).length, 0);
  const runs = seeds(6).map(seed => socialLife({state: structuredClone(st), hours: 24 * 20, seed})), good = runs.flatMap(r => helped(r.social_events));
  assert.ok(good.length > 0 && good.every(e => e.why === 'own_initiative' && e.from !== 'player' && e.to !== 'player'));
  assert.ok(new Set(good.map(e => e.from)).size >= 3, 'не один дежурный добряк');
  const cold = structuredClone(st); for (const c of Object.values(cold.characters)) if (c.personality) { c.personality.temperament.warmth = 0; c.personality.values = []; }
  const less = seeds(6).flatMap(seed => helped(socialLife({state: structuredClone(cold), hours: 24 * 20, seed}).social_events)).length;
  assert.ok(less < good.length * 0.35, `холодный мир: ${less}, обычный: ${good.length}`);
  const r = relation(st, 'nina', 'vera'); assert.ok(willingness(st, 'nina', 'vera') > 0);
  const hurt = structuredClone(st); hurt.relations.nina = {...hurt.relations.nina, vera: {...r, resentment: 70}}; assert.equal(willingness(hurt, 'nina', 'vera'), 0);
  // Доброта и симпатия неприязни не перевешивают.
  hurt.characters.nina.personality.temperament.warmth = 1; hurt.relations.nina.vera = {...r, sympathy: 100, cooperation: 100, dislike: 60}; assert.equal(willingness(hurt, 'nina', 'vera'), 0);
  hurt.relations.nina.vera.dislike = 0; assert.ok(willingness(hurt, 'nina', 'vera') > 0.5);
});
test('36-S02 повод — только видимый: расстроенный, но сдержанный лица не покажет; чужие дела посторонний не знает', () => {
  const ctx = liteSetup(), u = world(ctx, 'need'), st = structuredClone(state(ctx, u)), t = 5 * D;
  st.social_log.push({kind: 'npc_rejected', from: 'timur', to: 'lera', at_ms: t - H}, {kind: 'npc_rejected', from: 'timur', to: 'nina', at_ms: t - H});
  assert.equal(visiblyUpset(st, 'lera', t).at, t - H); assert.equal(visiblyUpset(st, 'nina', t), null); assert.equal(visiblyUpset(st, 'lera', t + 3 * D), null);
  assert.equal(occasion({state: st, x: 'zoya', y: 'lera', at_ms: t, roll: 0}).need, 'upset');
  // О той же беде один человек утешает один раз; привычная ссора тех же двоих — та же беда, пока не помирились; сам виновник не утешитель.
  const w = structuredClone(st), add = (kind, from, to, at_ms, x = {}) => w.social_log.push({kind, from, to, at_ms, ...x}), need = (x, at) => occasion({state: w, x, y: 'lera', at_ms: at, roll: 0});
  w.social_log = []; add('npc_quarrel', 'timur', 'lera', t); const first = need('zoya', t + H); assert.equal(first.need, 'upset'); assert.notEqual(need('timur', t + H)?.need, 'upset');
  add('npc_helped', 'zoya', 'lera', t + H, {cause: first.cause}); add('npc_quarrel', 'lera', 'timur', t + 3 * H);
  assert.notEqual(need('zoya', t + 4 * H)?.need, 'upset'); assert.equal(need('alla', t + 4 * H)?.need, 'upset');
  add('npc_quarrel', 'gleb', 'lera', t + 5 * H); assert.equal(need('zoya', t + 6 * H)?.need, 'upset', 'ссора с другим — новая беда');
  add('npc_apologized', 'timur', 'lera', t + 7 * H); add('npc_quarrel', 'timur', 'lera', t + 8 * H); assert.equal(need('zoya', t + 9 * H)?.need, 'upset', 'помирились и снова поссорились');
  const p = structuredClone(st); p.goals.pavel = [{id: 'boat', status: 'active', priority: 5, aim: {stages: [{id: 'fix', requires: [{kind: 'effort', hours: 30, label: 'починка'}]}]}, progress: {stage: 0, done: {}, effort_h: {}}}];
  assert.equal(occasion({state: p, x: 'zoya', y: 'pavel', at_ms: t, roll: 0}), null, 'посторонняя о чужом деле не знает'); (p.relations.zoya ??= {}).pavel = {...relation(p, 'zoya', 'pavel'), sympathy: 75}; assert.equal(occasion({state: p, x: 'zoya', y: 'pavel', at_ms: t, roll: 0}).need, 'project');
  assert.equal(occasion({state: st, x: 'zoya', y: 'pavel', at_ms: t, roll: 0}), null);
  assert.equal(occasion({state: st, x: 'zoya', y: 'pavel', at_ms: t, roll: 0.99}).need, 'everyday');
});

// ---------- NPC друг с другом ----------
test('36-S03 игрок молчит — NPC разговаривают между собой сами; это видно, но отношения не накручиваются временем', () => {
  const ctx = liteSetup(), u = world(ctx, 'talk', {keep: ['gleb', 'alla', 'zoya']}); yard(ctx, u, ['gleb', 'alla', 'zoya']);
  const at = () => ['gleb', 'alla', 'zoya'].flatMap(a => ['gleb', 'alla', 'zoya'].filter(b => b !== a).map(b => rel(ctx, u, a, b).sympathy));
  const before = at(); wait(ctx, u, 3); const s = state(ctx, u), chats = s.social_log.filter(e => e.kind === 'npc_chat');
  assert.ok(chats.length >= 2, `${chats.length}`); assert.ok(chats.every(e => e.from !== 'player' && e.to !== 'player' && accessOf(s, e).access === 'observed'));
  const key = e => [e.from, e.to].sort().join('|') + Math.floor(e.at_ms / (8 * H)), effects = new Set(chats.map(key)).size;
  const periods = new Set(chats.map(e => Math.floor(e.at_ms / (8 * H)))).size;
  assert.ok(chats.length > effects, 'повторы в одном периоде были'); for (const [k, [g, b]] of Object.entries(s.life.talked)) assert.ok(g + b <= periods, `${k}: ${g + b} значимых разговоров за ${periods} период(а)`);
  const moved = at().reduce((n, x, i) => n + Math.abs(x - before[i]), 0);
  assert.ok(moved <= effects * 2 * 3.0001 + 6, `сдвиг ${moved} при ${effects} значимых разговорах из ${chats.length}`);
});
test('36-S04 жизнь не вращается вокруг игрока: событий между NPC больше, чем обращений к нему, и без игрока их не меньше', () => {
  const ctx = liteSetup(), u = town(ctx, 'own'), st = state(ctx, u); let among = 0, to = 0, bare = 0;
  for (const seed of seeds(4)) {
    const e = socialLife({state: structuredClone(st), hours: 24 * 30, seed}).social_events; among += e.filter(x => x.to && x.from !== 'player' && x.to !== 'player').length; to += e.filter(x => x.to === 'player').length;
    const no = structuredClone(st); for (const c of Object.values(no.characters)) if (c.relations) delete c.relations.player; bare += socialLife({state: no, hours: 24 * 30, seed}).social_events.filter(x => x.to && x.to !== 'player').length;
  }
  assert.ok(among > to, `между собой ${among}, к игроку ${to}`); assert.ok(bare > among * 0.6, `${bare} против ${among}`);
});

test('36-S11 обычные разговоры не накручиваются: n-й весит 1/(1+n) первого, поэтому полгода соседства не делают всех лучшими друзьями', () => {
  assert.equal(talkWeight(0), 1); assert.equal(talkWeight(9), 0.1);
  const ctx = liteSetup(), u = town(ctx, 'chatty'); let st = structuredClone(state(ctx, u));
  const names = Object.values(st.characters).filter(c => c.kind === 'npc').map(c => c.id), full = s => names.flatMap(a => names.filter(b => b !== a).map(b => relation(s, a, b).sympathy)).filter(x => x >= 99).length;
  const before = full(st), work = structuredClone(st); advanceLite({state: work, hours: 24 * 90, seed: 'long', emit: (type, payload) => reduce(work, {type, payload})});
  const counts = Object.values(work.life.talked); assert.ok(counts.some(([g]) => g >= 8), 'кто-то говорил часто');
  assert.ok(full(work) - before <= 5, `предельная симпатия: было ${before}, стало ${full(work)} из 90`);
  // Те же правила — в сцене: счёт общий.
  const v = world(ctx, 'chat-scene', {keep: ['gleb', 'alla', 'zoya']}); yard(ctx, v, ['gleb', 'alla', 'zoya']); wait(ctx, v, 3);
  assert.ok(Object.values(state(ctx, v).life.talked ?? {}).some(([g, b]) => g + b > 0));
});
test('36-S12 открытое столкновение — из-за чего-то: без новой ссоры или проступка вражда не разыгрывает одну и ту же сцену снова', () => {
  const ctx = liteSetup(), u = world(ctx, 'feud', {keep: ['timur', 'kirill']}), st = structuredClone(state(ctx, u));
  const foe = {trust: 10, sympathy: 0, resentment: 70, dislike: 60}; (st.relations.timur ??= {}).kirill = {...relation(st, 'timur', 'kirill'), ...foe};
  const clash = s => tick({state: s, hours: 8, seed: 'x'}).social_events.filter(e => e.kind === 'npc_conflict' && e.from === 'timur').length;
  st.clock = {...st.clock, social_ms: 16 * H, social_hours: 16}; assert.equal(clash(st), 1);
  st.social_log.push({id: 'a', kind: 'npc_conflict', from: 'timur', to: 'kirill', tick: st.clock.tick_seq - 1, at_ms: 12 * H}); assert.equal(clash(st), 0);
  // Ссора от старой вражды нового повода не даёт (в прежних сохранениях такая запись — без over): иначе вражда кормила бы сама себя.
  st.social_log.push({id: 'b', kind: 'npc_quarrel', from: 'kirill', to: 'timur', period: 1}, {id: 'c', kind: 'npc_quarrel', from: 'kirill', to: 'timur', period: 1, over: 'hostility', cause: 'feud:kirill|timur'}); assert.equal(clash(st), 0);
  st.social_log.push({id: 'd', kind: 'npc_quarrel', from: 'kirill', to: 'timur', period: 1, over: 'sour_talk', cause: 'talk:1'}); assert.equal(clash(st), 1);
});

// ---------- Романтика в текущей сцене ----------
const LOVE = {trust: 80, sympathy: 80, respect: 60, romance: 85, love: 80, attachment: 75, attraction: 85};
const run = (st, seed, hours, mode = 'turn') => { const s = structuredClone(st), from = absMs(s); return sceneStep({state: s, seed, toMs: from + hours * H, mode}); };
test('36-S05 инициатива в сцене: влюблённый NPC сам заигрывает или зовёт игрока и другого NPC; без чувств — никогда', () => {
  const ctx = liteSetup(), open = {romance_openness: 0.9, desire: 0.9};
  const make = (id, love) => { const u = world(ctx, id, {keep: ['alla', 'gleb', 'zoya'], patch: {player: set('age', 30), zoya: set('age', 40), gleb: grown(35, open), alla: all(grown(33, open), ...(love ? [set('relations.player', LOVE)] : []))}}); yard(ctx, u, ['alla', 'gleb', 'zoya']); return u; };
  const kinds = (u, prep, who) => seeds(30).map(seed => { const st = structuredClone(state(ctx, u)); prep?.(st); return run(st, seed, 3).recap ?? run(st, seed, 3).initiatives; }).filter(l => l.some(i => ['offer', 'court'].includes(i.kind) && i.npc === who)).length;
  const a = kinds(make('s-love', true), null, 'alla'), none = kinds(make('s-none', false), null, 'alla');
  assert.ok(a >= 10, `обратилась в ${a} из 30`); assert.equal(none, 0);
  const pair = kinds(make('s-pair', false), st => { (st.relations.gleb ??= {}).alla = {...relation(st, 'gleb', 'alla'), ...LOVE}; }, 'gleb'); assert.ok(pair >= 10, `Глеб к Алле — ${pair} из 30`);
});
test('36-S06 чужой разговор о чувствах игрок слышит не всегда: слов нет — рассказчику сказано только «негромко говорит»', () => {
  const ctx = liteSetup(), u = world(ctx, 's-hush', {keep: ['alla', 'gleb'], patch: {player: set('age', 30), gleb: grown(35, {romance_openness: 0.9}), alla: grown(33, {romance_openness: 0.9})}}); yard(ctx, u, [{id: 'alla', distance: 'far'}, {id: 'gleb', distance: 'far'}]);
  const st = structuredClone(state(ctx, u)); (st.relations.gleb ??= {}).alla = {...relation(st, 'gleb', 'alla'), ...LOVE, attraction: 0}; let hushed = 0;
  for (const seed of seeds(40)) { const r = run(st, seed, 3); for (const i of r.initiatives.filter(x => x.kind === 'court' && ['flirt', 'date', 'relationship'].includes(x.step ?? 'date'))) {
    const secret = r.effects.social_events.filter(e => e.from === 'gleb' && ['npc_flirt', 'npc_date', 'npc_confession', 'npc_rejected', 'npc_couple'].includes(e.kind) && !e.seen_by_player);
    if (/слов не слышно/.test(i.label)) { hushed++; assert.doesNotMatch(i.label, /заигрыва|зовёт|люб|встречат/); assert.ok(secret.length || !r.effects.social_events.some(e => e.seen_by_player && e.kind === 'npc_flirt')); } } }
  assert.ok(hushed > 0);
});

// ---------- Возраст ----------
test('36-S07 неизвестный возраст: дружба, симпатия, помощь и приглашения живут как у всех; закрыта только романтика', () => {
  const ctx = liteSetup(), u = world(ctx, 'age', {patch: {gleb: set('relations.player', {trust: 75, sympathy: 80, romance: 90, attraction: 90})}}); yard(ctx, u, ['gleb', 'alla']);
  const s0 = rel(ctx, u, 'alla').sympathy; for (const [i, t] of ['Как смена?', 'Помогаю Алле донести сумки'].entries()) play(ctx, u, [act(i ? 'help' : 'small_talk', 'alla', t)]);
  assert.ok(rel(ctx, u, 'alla').sympathy > s0);
  home(ctx, u); // дальше — месяц обычной жизни без игрока рядом
  const st = state(ctx, u), all_ = seeds(8).flatMap(seed => socialLife({state: structuredClone(st), hours: 24 * 30, seed}).social_events), k = new Set(all_.map(e => e.kind));
  assert.ok(k.has('npc_bonding') && k.has('npc_helped') && all_.some(e => e.to === 'player'), [...k].join());
  for (const x of ['npc_date', 'npc_flirt', 'npc_couple', 'npc_confession', 'npc_closeness']) assert.ok(!k.has(x), x);
  assert.ok(!all_.some(e => ['date', 'confess'].includes(e.mode)));
  yard(ctx, u, ['gleb', 'alla'], {id: 'y2'});
  assert.throws(() => ctx.narrator('submit_action', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 'z', actor_id: 'player', duration_seconds: 5, player_text: 'Поцелуй меня', acts: [act('propose_closeness', 'gleb', 'Поцелуй меня', {closeness: {step: 'kiss'}})]}),
    e => e.code === 'AGE_UNCONFIRMED' && /Обычное общение/.test(e.message));
  play(ctx, u, [act('small_talk', 'gleb', 'Ладно, пойдём чаю попьём')]);
});

// ---------- Скрытое и наблюдаемое ----------
test('36-S08 каждое событие — наблюдалось, узнаваемо или скрыто; из узнаваемого рассказчик получает лишь то, что расскажет присутствующий', () => {
  const ctx = liteSetup(), u = world(ctx, 'view', {keep: ['gleb', 'alla', 'vera']}), st = structuredClone(state(ctx, u)), e = (kind, from, to, x = {}) => ({id: kind, kind, from, to, period: 0, ...x});
  const trust = (a, n) => { (st.relations[a] ??= {}).player = {...relation(st, a, 'player'), trust: n}; };
  for (const a of ['gleb', 'alla', 'vera']) trust(a, 70);
  const at = x => accessOf(st, x).access;
  assert.equal(at(e('npc_reflection', 'vera')), 'hidden'); assert.equal(at(e('npc_jealousy', 'vera', 'gleb')), 'hidden');
  assert.deepEqual(accessOf(st, e('npc_quarrel', 'gleb', 'alla')), {access: 'learnable', from: ['alla', 'gleb']});
  assert.equal(at(e('npc_chat', 'gleb', 'alla', {seen_by_player: true})), 'observed'); assert.equal(at(e('npc_flirt', 'gleb', 'player')), 'observed');
  assert.deepEqual(accessOf(st, e('npc_date', 'gleb', 'alla')), {access: 'learnable', from: ['gleb']}, 'открытый расскажет, сдержанная — нет');
  st.bonds = [{kind: 'couple', a: 'alla', b: 'gleb', status: 'active', secret: true}]; assert.equal(at(e('npc_date', 'gleb', 'alla')), 'hidden'); st.bonds = [];
  trust('gleb', 30); trust('alla', 10); assert.deepEqual([at(e('npc_date', 'gleb', 'alla')), at(e('npc_quarrel', 'gleb', 'alla'))], ['hidden', 'learnable']); assert.ok(!wouldTell(st, 'alla', 'player', e('npc_quarrel', 'gleb', 'alla')));
  trust('gleb', 5); assert.equal(at(e('npc_quarrel', 'gleb', 'alla')), 'hidden');
  st.characters.gleb.status = 'dead'; trust('gleb', 90); assert.ok(!wouldTell(st, 'gleb', 'player', e('npc_quarrel', 'gleb', 'alla'))); assert.equal(at(e('npc_quarrel', 'gleb', 'alla')), 'hidden');
});
test('36-S09 инструмент журнала — только владельцу; ответ рассказчику о прошедшем времени скрытого не содержит', () => {
  const ctx = liteSetup(), u = town(ctx, 'journal'); go(ctx, u, 'room', [], {publicness: 'private'}); const r = ctx.narrator('advance_time', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), hours: 24 * 10});
  assert.throws(() => ctx.narrator('get_social_log', {universe_id: u}), e => e.code === 'FORBIDDEN');
  const j = ctx.owner('get_social_log', {universe_id: u, limit: 500}); assert.ok(j.total > 10 && j.events.every(e => ['observed', 'learnable', 'hidden'].includes(e.access)));
  assert.ok(ctx.owner('get_social_log', {universe_id: u, access: 'hidden'}).events.every(e => e.access === 'hidden'));
  assert.doesNotMatch(JSON.stringify(r), /npc_(helped|bonding|quarrel|reflection|jealousy|met|visited)|own_initiative/);
});

// ---------- Окончательный отказ ----------
test('36-S10 окончательный отказ остаётся окончательным: 90 суток жизни рядом не дают ни нового предложения, ни пары, ни взаимности «со временем»', () => {
  const ctx = liteSetup(), u = world(ctx, 'never', {keep: ['gleb', 'alla'], patch: {player: set('age', 30), gleb: grown(35, {romance_openness: 1, desire: 1}), alla: grown(33, {romance_openness: 0.8})}}); home(ctx, u);
  const st = structuredClone(state(ctx, u)); (st.relations.gleb ??= {}).alla = {...relation(st, 'gleb', 'alla'), ...LOVE}; (st.relations.alla ??= {}).gleb = {...relation(st, 'alla', 'gleb'), trust: 70, sympathy: 70};
  const step = e => ['npc_date', 'npc_couple', 'npc_confession', 'npc_rejected'].includes(e.kind) && [e.from, e.to].sort().join() === 'alla,gleb';
  const refused = structuredClone(st); refused.closeness = [{id: 'c0', turn_id: null, at_ms: 0, scene_seq: 0, from: 'gleb', to: 'alla', step: 'relationship', status: 'declined', final: true, mark: 0, mark_from: 0}];
  let before = 0; for (const seed of seeds(5)) { before += socialLife({state: structuredClone(st), hours: 24 * 90, seed}).social_events.filter(step).length;
    assert.deepEqual(socialLife({state: structuredClone(refused), hours: 24 * 90, seed}).social_events.filter(step).map(e => e.kind), [], seed); }
  assert.ok(before > 0, 'без отказа Глеб свои чувства показывает');
});
