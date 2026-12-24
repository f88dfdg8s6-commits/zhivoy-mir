// Ревность и слухи о романах — только из собственных сведений NPC (статьи 3, 6, 7, 9, 11, 28, 29).
// Объективное событие (флирт), сведение о нём (воспоминание с источником) и толкование (убеждение) разделены.
// Каждый сценарий — изолированный мир: живут только названные NPC, у остальных нет социального склада.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {advance, importLite, liteScenario, liteSetup, scene} from './lite-helpers.mjs';
import {socialLife} from '../src/lite/life.js';
import {advanceTime} from '../src/social/tick.js';
import {Mind, applyCognition} from '../src/cognition/mind.js';
import {advanceLite, summarize} from '../src/lite/time.js';
import {reduce} from '../src/reducer.js';
import {relation} from '../src/social/state.js';

const ROMANCE = (subject, value, negated) => ({subject, predicate: 'romance', value, ...(negated ? {negated: true} : {})});

function world({keep = ['alla', 'gleb', 'lera'], couple = ['alla', 'gleb']} = {}) {
  const ctx = liteSetup();
  const u = importLite(ctx);
  const st = structuredClone(ctx.engine.store.universe(u).state);
  for (const c of Object.values(st.characters)) if (c.personality && !keep.includes(c.id)) c.personality = {...c.personality, social: null};
  st.bonds = couple ? [{kind: 'couple', a: couple[0], b: couple[1], status: 'active', since_tick: 0, since_hours: 0}] : [];
  return {st, seed: ctx.engine.store.seed(u)};
}
const rel = (st, a, b, over) => { st.relations[a] = {...st.relations[a], [b]: {...relation(st, a, b), ...over}}; };
const tune = (st, id, path, over) => {
  const p = st.characters[id].personality;
  st.characters[id] = {...st.characters[id], personality: {...p, [path]: {...p[path], ...over}}};
};
/** NPC слышит что-то от информатора: достоверность — по его собственному доверию к информатору (как в ходе). */
function hear(st, npc, source, claim) {
  const m = new Mind(st);
  const mem = m.remember(npc, {kind: 'statement', claim, source, reliability: relation(st, npc, source).trust / 100, circumstances: 'сказал(а) при встрече'});
  applyCognition(st, m.patch());
  return mem;
}
/** Прожить hours на самом состоянии st — теми же событиями и тем же reducer, что в движке (курсор планировщика сохраняется). */
function live(st, seed, hours) {
  const before = structuredClone(st);
  const processed = advanceLite({state: st, hours, seed, emit: (type, payload) => reduce(st, {type, payload})});
  return summarize(before, st, processed);
}
const jealous = (life, from = 'alla') => life.social_events.filter(e => e.kind === 'npc_jealousy' && e.from === from);
// Сведения о романе: об интересе (romance) и о поступке — флирте (flirted).
const romanceMemories = (st, npc) => st.cognition.memories.filter(m => m.npc === npc && ['romance', 'flirted'].includes(m.claim.predicate));

test('скрытое влечение партнёра, которого никто не наблюдал, не вызывает ревности', () => {
  const {st, seed} = world();
  // Глеб тайно и сильно увлечён Лерой, но никак этого не проявляет. Алла ему не слишком доверяет —
  // «телепатическая» ревность сработала бы именно здесь.
  rel(st, 'gleb', 'lera', {attraction: 95, sympathy: 85});
  rel(st, 'alla', 'gleb', {trust: 35, attraction: 70, sympathy: 70});
  tune(st, 'gleb', 'social', {romance_openness: 0});
  const factsBefore = structuredClone(st.world.facts);
  const life = live(st, seed, 24 * 30);
  assert.equal(life.social_events.filter(e => e.kind === 'npc_flirt' && e.from === 'gleb').length, 0, 'чувство не проявлено');
  assert.deepEqual(jealous(life), [], 'Алла ничего не знает — ревности нет');
  assert.deepEqual(romanceMemories(st, 'alla').filter(m => m.claim.subject === 'gleb'), [], 'у Аллы нет сведений о чувствах Глеба');
  assert.ok(!life.relation_deltas.some(d => d.npc === 'alla' && d.subject === 'lera' && (d.delta.dislike ?? 0) > 0), 'к Лере у Аллы неприязни не возникло');
  assert.deepEqual(st.world.facts, factsBefore);
});

test('настоящий, но незамеченный роман не вызывает ревности у неосведомлённого партнёра', () => {
  const {st, seed} = world();
  rel(st, 'gleb', 'lera', {attraction: 90, sympathy: 85});
  rel(st, 'gleb', 'alla', {attraction: 20});
  rel(st, 'alla', 'gleb', {trust: 40, attraction: 70, sympathy: 70});
  tune(st, 'gleb', 'social', {romance_openness: 0.9});
  tune(st, 'gleb', 'cognition', {discretion: 1});           // скрывает умело: свидетели ничего не замечают
  tune(st, 'lera', 'cognition', {gossip: 0, discretion: 1}); // Лера никому не рассказывает
  const life = live(st, seed, 24 * 30);
  assert.ok(life.social_events.some(e => e.kind === 'npc_flirt' && e.from === 'gleb' && e.to === 'lera' && e.while_in_couple), 'объективно флирт был');
  assert.ok(romanceMemories(st, 'lera').length > 0, 'Лера знает: с ней заигрывали');
  assert.deepEqual(romanceMemories(st, 'alla').filter(m => m.claim.subject === 'gleb'), [], 'до Аллы сведения не дошли');
  assert.deepEqual(jealous(life), []);
});

test('ложный правдоподобный слух вызывает ошибочную ревность; достоверное опровержение её снимает', () => {
  const {st, seed} = world();
  // Между Глебом и Лерой ничего нет и не будет.
  rel(st, 'gleb', 'lera', {attraction: 0});
  tune(st, 'gleb', 'social', {romance_openness: 0});
  rel(st, 'alla', 'gleb', {trust: 60, attraction: 70, sympathy: 70});
  rel(st, 'alla', 'zoya', {trust: 75});
  rel(st, 'alla', 'nina', {trust: 90});
  tune(st, 'alla', 'temperament', {assertiveness: 0.2}); // не выясняет отношения сама: исход решает только новое сведение
  const rumor = hear(st, 'alla', 'zoya', ROMANCE('gleb', 'lera'));
  const before = relation(st, 'alla', 'gleb');
  const l1 = live(st, seed, 24);
  const j = jealous(l1);
  assert.equal(j.length, 1, 'ошибочная ревность возникла');
  assert.equal(j[0].to, 'gleb'); assert.equal(j[0].about, 'lera');
  assert.deepEqual(j[0].basis, [rumor.id], 'основание — сам слух, а не скрытое состояние Глеба');
  assert.ok(j[0].belief >= 0.5 && j[0].belief < 1, 'это убеждение, а не установленный факт');
  assert.ok(relation(st, 'alla', 'gleb').irritation > before.irritation);
  assert.equal(l1.social_events.filter(e => e.kind === 'npc_flirt').length, 0);
  // Подозрение не становится фактом мира, каноном или «знанием» других.
  assert.ok(!st.world.facts.some(f => f.proposition?.predicate === 'romance'));
  assert.ok(!JSON.stringify(st.canon ?? []).includes('romance'));
  assert.deepEqual(romanceMemories(st, 'gleb'), []);
  // Повтор того же слуха не порождает новую ревность.
  const l2 = live(st, seed, 24);
  assert.deepEqual(jealous(l2), []);
  // Достоверное опровержение: Нина, которой Алла доверяет, была с Лерой и говорит, что ничего нет.
  hear(st, 'alla', 'nina', ROMANCE('gleb', 'lera', true));
  const trustBefore = relation(st, 'alla', 'gleb').trust;
  const l3 = live(st, seed, 24);
  const eased = l3.social_events.find(e => e.kind === 'npc_jealousy_eased' && e.from === 'alla');
  assert.ok(eased && eased.belief <= 0.35, 'ревность стихла');
  assert.ok(relation(st, 'alla', 'gleb').trust > trustBefore);
  // История сохраняется: слух остаётся в памяти, противоречие рассмотрено Cognition Engine.
  assert.ok(st.cognition.memories.some(m => m.id === rumor.id));
  assert.ok(st.cognition.hypotheses.some(h => h.npc === 'alla' && h.proposition?.predicate === 'romance'));
});

test('слову партнёра NPC может поверить больше, чем слуху, — без свидетелей и улик, по накопленному доверию', () => {
  const setup = trustInGleb => {
    const {st, seed} = world();
    rel(st, 'gleb', 'lera', {attraction: 0});
    tune(st, 'gleb', 'social', {romance_openness: 0});
    tune(st, 'alla', 'temperament', {assertiveness: 0.2});
    rel(st, 'alla', 'gleb', {trust: trustInGleb, attraction: 70, sympathy: 70});
    rel(st, 'alla', 'zoya', {trust: 80});
    hear(st, 'alla', 'zoya', ROMANCE('gleb', 'lera'));
    const l1 = live(st, seed, 8);
    hear(st, 'alla', 'gleb', ROMANCE('gleb', 'lera', true)); // «ничего нет» — только слова партнёра
    const l2 = live(st, seed, 8);
    return {st, l1, l2};
  };
  // Доверие к Глебу накоплено: слух Зои вызвал ревность, но слова Глеба её снимают — хотя Зоя для Аллы надёжный источник.
  const trusted = setup(60);
  assert.equal(jealous(trusted.l1).length, 1);
  const eased = trusted.l2.social_events.find(e => e.kind === 'npc_jealousy_eased' && e.from === 'alla');
  assert.ok(eased, 'поверила партнёру');
  assert.ok(!trusted.st.cognition.memories.some(m => m.npc === 'alla' && (m.kind === 'observation' || m.kind === 'evidence')), 'ни свидетелей, ни улик');
  // Доверие подорвано: те же слова партнёра не перевешивают слух.
  const distrusted = setup(25);
  assert.equal(jealous(distrusted.l1).length, 1);
  assert.ok(!distrusted.l2.social_events.some(e => e.kind === 'npc_jealousy_eased'), 'отрицанию не верит');
});

test('одно и то же сведение: ревность зависит от личности, доверия к партнёру, источника и прежнего опыта', () => {
  const variant = (adjust) => {
    const {st, seed} = world();
    rel(st, 'gleb', 'lera', {attraction: 0});
    tune(st, 'gleb', 'social', {romance_openness: 0});
    tune(st, 'alla', 'temperament', {assertiveness: 0.2});
    tune(st, 'alla', 'cognition', {suspicion: 0.5});
    rel(st, 'alla', 'gleb', {trust: 60, attraction: 70, sympathy: 70});
    rel(st, 'alla', 'zoya', {trust: 75});
    adjust(st);
    hear(st, 'alla', 'zoya', ROMANCE('gleb', 'lera'));
    return jealous(live(st, seed, 24)).length > 0;
  };
  assert.equal(variant(() => {}), true, 'надёжный источник, умеренное доверие');
  assert.equal(variant(st => rel(st, 'alla', 'zoya', {trust: 20})), false, 'ненадёжный источник');
  assert.equal(variant(st => { rel(st, 'alla', 'gleb', {trust: 90}); tune(st, 'alla', 'cognition', {suspicion: 0.1}); }), false, 'доверчивая, глубоко доверяет партнёру');
  // Прежний опыт: при сомнительном источнике ревнует та, кого уже предавали.
  const middling = st => { rel(st, 'alla', 'gleb', {trust: 70}); rel(st, 'alla', 'zoya', {trust: 45}); };
  assert.equal(variant(middling), false);
  assert.equal(variant(st => { middling(st); st.social_log.push(...[1, 2, 3].map(i => ({id: 'old' + i, tick: 0, kind: 'npc_breakup', from: 'alla', to: 'x' + i}))); }), true, 'прежние расставания');
});

test('пересказанный слух — не наблюдение слушателя: его вес определяется доверием слушателя к рассказчику', () => {
  const heard = trustInZoya => {
    const {st, seed} = world({keep: ['alla', 'zoya']});
    rel(st, 'alla', 'zoya', {trust: trustInZoya, sympathy: 60});
    rel(st, 'zoya', 'alla', {trust: 60, sympathy: 60});
    const m = new Mind(st);
    m.remember('zoya', {kind: 'observation', claim: ROMANCE('gleb', 'lera'), source: 'self', reliability: 0.55, circumstances: 'видела в баре'});
    applyCognition(st, m.patch());
    const zoyaSaw = st.cognition.memories.find(x => x.npc === 'zoya').reliability;
    const life = live(st, seed, 24 * 7);
    assert.ok(life.social_events.some(e => e.kind === 'npc_rumor' && e.from === 'zoya' && e.to === 'alla'), 'Зоя рассказала Алле');
    const got = st.cognition.memories.find(x => x.npc === 'alla' && x.claim.predicate === 'romance');
    assert.equal(got.kind, 'statement'); assert.equal(got.source, 'zoya'); assert.equal(got.informant_basis, 'saw');
    // Поправка на доверчивость слушателя — не больше ±0.1 (Cognition Engine).
    assert.ok(got.reliability <= trustInZoya / 100 * zoyaSaw + 0.1 + 1e-9, `${got.reliability}`);
    return got.reliability;
  };
  assert.ok(heard(15) < heard(90));
});

test('замеченный флирт вызывает ревность; основание — собственные сведения ревнующего', () => {
  const {st, seed} = world();
  rel(st, 'gleb', 'lera', {attraction: 90, sympathy: 85});
  rel(st, 'alla', 'gleb', {trust: 50, attraction: 70, sympathy: 70});
  tune(st, 'alla', 'temperament', {assertiveness: 0.2});
  // Доверенный слой мира (как world_observation): Алла сама видела, как Глеб заигрывал с Лерой.
  // Наблюдение двусмысленно, поэтому достоверность та же, что у свидетеля флирта в жизни NPC.
  const m = new Mind(st);
  const seen = m.remember('alla', {kind: 'observation', claim: ROMANCE('gleb', 'lera'), source: 'self', reliability: 0.55, circumstances: 'видела в баре'});
  applyCognition(st, m.patch());
  const life = live(st, seed, 24);
  const j = jealous(life);
  assert.equal(j.length, 1, 'ревность возникла');
  assert.deepEqual(j[0].basis, [seen.id]);
  assert.ok(!st.world.facts.some(f => f.proposition?.predicate === 'romance'), 'ревность не превращается в факт');
});

test('свидетели замечают флирт только по обстоятельствам: осторожность флиртующего скрывает его', () => {
  const thirdParty = discretion => {
    let seen = 0, flirts = 0;
    for (let i = 0; i < 10; i++) {
      const {st} = world();
      rel(st, 'gleb', 'lera', {attraction: 90, sympathy: 85});
      rel(st, 'gleb', 'alla', {attraction: 20});
      tune(st, 'gleb', 'social', {romance_openness: 0.9});
      tune(st, 'gleb', 'cognition', {discretion});
      const life = socialLife({state: st, hours: 24 * 30, seed: 'witness-' + i});
      flirts += life.social_events.filter(e => e.kind === 'npc_flirt' && e.from === 'gleb').length;
      seen += life.cognition.memories.filter(x => x.npc === 'alla' && x.kind === 'observation' && x.claim.subject === 'gleb').length;
    }
    return {seen, flirts};
  };
  const careless = thirdParty(0), careful = thirdParty(1);
  assert.ok(careless.flirts > 0 && careful.flirts > 0);
  assert.ok(careless.seen > 0, 'неосторожный флирт иногда замечают');
  assert.equal(careful.seen, 0, 'осторожный — нет');
});

test('без телепатии во всей жизни: каждая ревность опирается на память ревнующего, рассказчик ничего не узнаёт', () => {
  const ctx = liteSetup();
  const sc = liteScenario(), G = sc.characters.find(c => c.id === 'gleb'), A = sc.characters.find(c => c.id === 'alla');
  // Неосторожный роман при живой привязанности Аллы: без этого за 45 суток ревновать не к чему и проверять нечего.
  G.relations.lera = {attraction: 90, sympathy: 85}; Object.assign(G.personality.social, {romance_openness: 0.9}); G.personality.cognition.discretion = 0;
  Object.assign(A.relations.gleb, {attraction: 70, trust: 45});
  const u = importLite(ctx, sc);
  scene(ctx, u, sc.scenes.road);
  let r = advance(ctx, u, 24 * 45);
  const now = () => ctx.engine.store.universe(u).state;
  for (let i = 0; i < 7 && !now().social_log.some(e => e.kind === 'npc_jealous_scene'); i++) r = advance(ctx, u, 24 * 45); // в v3.4 встречи реже
  const st = now();
  for (const e of st.social_log.filter(x => x.kind === 'npc_jealousy')) {
    assert.ok(e.basis.length > 0);
    for (const id of e.basis) {
      const m = st.cognition.memories.find(x => x.id === id);
      assert.ok(m && m.npc === e.from && m.claim.subject === e.to && m.claim.value === e.about, JSON.stringify(e));
    }
  }
  // Сцена выяснения отношений: ответ партнёра записан как его слова в памяти ревнующего, а не как истина.
  for (const e of st.social_log.filter(x => x.kind === 'npc_jealous_scene')) {
    // Отказ отвечать слов не оставляет; иначе — слова отвечающего (об интересе и/или поступке) в памяти спросившего.
    if (e.answer !== 'refused') assert.ok(st.cognition.memories.some(m => m.npc === e.from && m.source === e.to && ['romance', 'flirted'].includes(m.claim.predicate)));
  }
  const n = k => st.social_log.filter(x => x.kind === k).length;
  assert.ok(n('npc_jealousy') > 0 && n('npc_jealous_scene') > 0, `ревность ${n('npc_jealousy')}, выяснения ${n('npc_jealous_scene')}`);
  const views = [r, ctx.narrator('get_turn_context', {universe_id: u}), ctx.narrator('get_turn_context', {universe_id: u, detail: 'full'}), ctx.narrator('get_game_brief', {universe_id: u})];
  for (const v of views) {
    const s = JSON.stringify(v);
    for (const secret of ['romance', 'npc_jealousy', 'npc_flirt', 'npc_rumor', 'npc_reflection', 'belief', 'basis', 'resentment', 'attraction']) assert.ok(!s.includes(secret), `рассказчику видно «${secret}»`);
  }
});

test('союз NPC против общего недруга — только если позиция одного известна другому', () => {
  const ctx = liteSetup();
  const u = importLite(ctx);
  const base = structuredClone(ctx.engine.store.universe(u).state);
  base.characters.vera = {...base.characters.vera, personality: {...base.characters.vera.personality,
    attachments: [...(base.characters.vera.personality.attachments ?? []), {to: 'stas', strength: 0.6}]}};
  const run = kinds => {
    const st = structuredClone(base);
    st.intentions = kinds.map(([npc, kind], i) => ({id: 'i' + (i + 1), npc, kind, about: 'timur', priority: 2, status: 'active'}));
    return advanceTime({state: st, hours: 8, seed: ctx.engine.store.seed(u)}).social_events.filter(e => e.kind === 'alliance');
  };
  assert.deepEqual(run([['vera', 'avoid'], ['stas', 'avoid']]), [], 'оба молча избегают — друг о друге не знают');
  assert.equal(run([['vera', 'warn_others'], ['stas', 'avoid']]).length, 1, 'Вера предупреждает окружающих — Стас узнаёт');
});

test('рассказчик видит чувства NPC только к присутствующим в сцене; владелец — все', () => {
  const ctx = liteSetup();
  const sc = liteScenario();
  const u = importLite(ctx, sc);
  scene(ctx, u, sc.scenes.road);
  advance(ctx, u, 24 * 7); // неделя жизни: у NPC накопились отношения ко многим
  scene(ctx, u, sc.scenes.evening); // игрок, Глеб, Лера, Тимур; Аллы нет
  const card = ctx.narrator('get_character', {universe_id: u, character_id: 'gleb'});
  assert.deepEqual(Object.keys(card.relations).sort(), ['lera', 'player', 'timur']);
  assert.ok(!('alla' in card.relations), 'чувство Глеба к отсутствующей Алле скрыто');
  const absent = ctx.narrator('get_character', {universe_id: u, character_id: 'alla'});
  assert.deepEqual(absent.relations, {}, 'отсутствующий NPC: чувства ни к кому не выдаются');
  const owner = ctx.owner('get_character', {universe_id: u, character_id: 'gleb'});
  assert.ok(Object.keys(owner.relations).some(k => !sc.scenes.evening.present.some(q => q.id === k)), 'владелец видит и отношения к отсутствующим');
  const tc = ctx.narrator('get_turn_context', {universe_id: u});
  for (const p of tc.present.filter(x => x.relations)) for (const k of Object.keys(p.relations)) assert.ok(sc.scenes.evening.present.some(q => q.id === k), `${p.id}→${k}`);
});
