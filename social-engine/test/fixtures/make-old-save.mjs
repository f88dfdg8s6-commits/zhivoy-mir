// Сохранение старой сборки lite-3.6 для проверки совместимости (аудит §24). Синтетический мир приёмки, без данных пользователя.
//   node test/fixtures/make-old-save.mjs <каталог social-engine старой сборки> <файл.db>
// Внутри — и настоящая история (спасение, обещание, десять суток жизни), и дефекты, которыми старая сборка её портила:
// очевидцы чужого флирта (C1), раскрытый автор скрытой помощи (A1), пять наград за одно обещание (D1).
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
const [root, path] = process.argv.slice(2), at = p => import(pathToFileURL(resolve(root, p)).href);
const L = await at('test/lite-helpers.mjs'), H = await at('test/helpers.mjs'), V = await at('test/lite-v36-helpers.mjs');
const love = o => c => { c.age = 30; c.personality.social.romance_openness = 0.9; c.personality.cognition.discretion = 0; c.relations = {...c.relations, [o]: {...(c.relations?.[o] ?? {}), sympathy: 70, trust: 60, attraction: 80, romance: 75}}; };
const ctx = L.liteSetup({path}), u = V.world(ctx, 'old-save', {patch: {gleb: love('lera'), lera: love('gleb'), nina: c => { c.age = 41; c.personality.cognition.suspicion = 1; c.personality.social.sociability = 1; }}});
const {act, play} = V, call = (t, x) => ctx.narrator(t, {operation_id: H.op(), universe_id: u, expected_revision: H.rev(ctx, u), ...x});
const scene = (id, present, me = {}) => call('set_scene', {scene: {id, title: 'Комната', publicness: 'private', noise: 0.1, location: 'Комната', place_id: 'room', present: [{id: 'player', distance: 'near', ...me}, ...present.map(x => ({id: x, distance: 'near'}))]}});
scene('a', ['nina', 'vera'], {concealed: true});
play(ctx, u, [act('help', 'nina', 'незаметно доношу сумки Нины до двери', {outcome: 'attempted'})]);
const hidden = V.state(ctx, u).deeds[0].id, seen = play(ctx, u, [], {text: 'Молчу и жду.', lines: ['*Сумки Нины стоят у двери.*']});
call('record_outcome', {turn_id: seen.turn_id, quote: 'Сумки Нины стоят у двери', deed_id: hidden, outcome: 'succeeded'});
scene('b', ['nina', 'vera', 'zoya', 'alla', 'timur', 'stas']);
play(ctx, u, [act('rescue', 'vera', 'вытаскиваю Веру из-под рухнувшей полки', {outcome: 'succeeded'})]);
play(ctx, u, [act('promise', 'nina', 'Обещаю, починю кран', {promise: {kind: 'do', what: 'починить кран'}})]);
play(ctx, u, Array.from({length: 5}, () => act('keep_promise', 'nina', 'закручиваю новый кран, вода не течёт', {obligation_id: 'o1', outcome: 'succeeded'})));
play(ctx, u, [act('promise', 'vera', 'Обещаю, починю калитку', {promise: {kind: 'do', what: 'починить калитку'}})]);
for (let i = 0; i < 5; i++) V.wait(ctx, u, 48);
scene('c', []); V.wait(ctx, u, 12);
const s = V.state(ctx, u), trust = V.rel(ctx, u, 'nina').trust; ctx.engine.close();
console.log(JSON.stringify({deeds: s.deeds.length, obligations: s.obligations.map(o => [o.status, o.history?.length]), trust, memories: s.cognition.memories.length, log: s.social_log.length}));
