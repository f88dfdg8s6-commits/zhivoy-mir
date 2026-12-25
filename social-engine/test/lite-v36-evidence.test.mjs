// v3.6, третий цикл аудита: событие состоялось или о нём только упомянули (src/lite/evidence.js).
// У каждого запрета здесь есть разрешённая пара: «не бью» и «бью», «Нина уходит на час» и «Нина смотрит в окно».
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHttpServer} from '../src/mcp/server.js';
import {SocialEngine} from '../src/engine.js';
import {SECRET, op, rev, tempDb} from './helpers.mjs';
import {adopt, liteNarration, liteScenario, liteSetup} from './lite-helpers.mjs';
import {GENERATOR_YARD} from './lite-v35-escalation-helpers.mjs';
import {ROOM, act, all, home, play, rel, set, state, sure, wait, world, yard} from './lite-v36-helpers.mjs';
import {go, town} from './lite-v36-town.mjs';
import {leaves, supportsLook, supportsPlan, supportsResult, violenceIn} from '../src/lite/evidence.js';
import {absMs} from '../src/lite/rules.js';
import {accessOf} from '../src/lite/visibility.js';
import {hostility} from '../src/lite/friction.js';
import {socialLife} from '../src/lite/time.js';
import {traceTo} from '../src/lite/trace.js';

const fails = (code, f, what = '') => assert.throws(f, e => e.code === code || assert.fail(`${what}: ${e.code}: ${e.message}`), what);
const setup = (id, o = {}) => { const ctx = liteSetup(), u = world(ctx, id, {keep: ['nina', 'vera', 'timur'], ...o}); yard(ctx, u, ['nina', 'vera', 'timur']); return {ctx, u}; };
const submit = (ctx, u, text, acts = [], o = {}) => ctx.narrator('submit_action', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: `e${op()}`.slice(0, 24), actor_id: 'player', duration_seconds: 5, player_text: text, acts, ...o});
const certain = (ctx, u, text, acts = [], o = {}) => sure(ctx, {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: `e${op()}`.slice(0, 24), actor_id: 'player', duration_seconds: 5, player_text: text, acts}, o);
const armed = f => c => { if (f) c.armed = f; };
const snapshot = (ctx, u) => JSON.stringify(state(ctx, u));
const hitsIn = (ctx, u) => (Object.values(state(ctx, u).turns).at(-1).consequences.perils?.records ?? []).filter(p => p.attacker === 'player');
const P = {player: {id: 'player', name: 'Максим Орлов', kind: 'player', gender: 'male'}, nina: {id: 'nina', name: 'Нина Ершова', kind: 'npc', gender: 'female'}, timur: {id: 'timur', name: 'Тимур Сафин', kind: 'npc', gender: 'male'}, vera: {id: 'vera', name: 'Вера Лисицына', kind: 'npc', gender: 'female'}};
const raw = (t, o = {}) => violenceIn(t, {actor: P[o.actor ?? 'player'], characters: P, present: Object.keys(P), ...o, ...(o.actor ? {actor: P[o.actor]} : {})}).units, dim = (t, o) => raw(t, o).filter(u => u.unclear);
const units = (t, actor = 'player') => violenceIn(t, {actor: P[actor], characters: P, present: Object.keys(P)}).units.filter(u => u.who).map(u => `${u.kind}:${[...u.who].sort().join('+')}:${u.means}:${u.n}`);

test('36-V01 удар, которого не было, не рассчитывается: отрицание, мысль, условие, намерение, прошлое, вопрос, притворство, чужой удар — состояние то же до байта', () => {
  const {ctx, u} = setup('deny', {patch: {player: armed('firearm')}}), before = snapshot(ctx, u);
  for (const [text, target = 'nina'] of [['Я не бью Нину по щеке'], ['Я не стреляю в Нину'], ['Нину я не бью'], ['Не стану стрелять в Нину'], ['Представляю, как бью Нину'], ['Если бы я ударил Нину'], ['Хочу ударить Нину'], ['Чуть не ударил Нину'],
    ['Вчера я ударил Нину'], ['Бью Нину?'], ['Делаю вид, что бью Нину'], ['Тимур бьёт Нину'], ['Бью мимо Нины'], ['Стреляю глазами в Нину'], ['Замахиваюсь на Нину, но не бью'], ['Отговариваю Тимура бить Нину'], ['Бью кулаком по столу'], ['Стреляю в воздух'], ['Смотрю на Нину']])
    fails(/столу|воздух/.test(text) ? 'ACTION_TARGET_MISMATCH' : 'ACTION_NOT_STATED', () => submit(ctx, u, text, [act('strike', target, text)]), text);
  // Чужие слова и мысли — не поступок героя, даже если цитата взята точно.
  fails('ACTION_NOT_STATED', () => submit(ctx, u, '— Бью Нину каждый день, — вру я.', [act('strike', 'nina', 'Бью Нину каждый день')]));
  // Обоснование рассказчика не превращает отрицание в удар.
  fails('ACTION_NOT_STATED', () => submit(ctx, u, 'Я не бью Нину', [act('strike', 'nina', 'Я не бью Нину', {interpretation_override: {reason: 'на самом деле он бьёт'}})]));
  // Ни предмет, ни незнакомое слово рассказчик человеком не объявит: кто такой «охранник», говорит карточка или сам игрок.
  const why = {interpretation_override: {reason: 'Тимур здесь и есть охранник'}}; fails('ACTION_TARGET_MISMATCH', () => submit(ctx, u, 'Бью кулаком по столу', [act('strike', 'timur', 'Бью кулаком по столу', why)]));
  assert.equal(snapshot(ctx, u), before, 'отказ ничего не оставил'); for (const o of [{}, why]) fails('ACTION_UNCLEAR', () => submit(ctx, u, 'Бью охранника', [act('strike', 'timur', 'Бью охранника', o)])); assert.equal(snapshot(ctx, u), before);
  const post = c => { c.public_description = 'Охранник из магазина'; }, g = setup('guard', {patch: {timur: post}}); submit(g.ctx, g.u, 'Бью охранника', [act('strike', 'timur', 'Бью охранника')]); assert.equal(hitsIn(g.ctx, g.u)[0].target, 'timur');
  const h = setup('guards', {patch: {timur: post, nina: post}}); fails('ACTION_UNCLEAR', () => submit(h.ctx, h.u, 'Бью охранника', [act('strike', 'timur', 'Бью охранника')]), 'охранников двое');
  submit(ctx, u, 'Бью Нину по щеке', [act('strike', 'nina', 'Бью Нину по щеке')]);
  assert.equal(state(ctx, u).turns[state(ctx, u).turn_order.at(-1)].consequences.perils.records.length >= 1, true, 'настоящий удар — считается');
});
test('36-V02 отказ не меняет исхода: удар после отклонённых попыток — тот же, что без них', () => {
  const run = tries => { const {ctx, u} = setup('same'); for (let i = 0; i < tries; i++) fails('ACTION_NOT_STATED', () => submit(ctx, u, 'Я не бью Нину', [act('strike', 'nina', 'Я не бью Нину')]));
    ctx.narrator('submit_action', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: 'fixed', actor_id: 'player', duration_seconds: 5, player_text: 'Бью Нину по щеке', acts: [act('strike', 'nina', 'Бью Нину по щеке')]});
    return JSON.stringify(state(ctx, u).turns.fixed.consequences.perils); };
  assert.equal(run(4), run(0));
});
test('36-V03 чем бьют — то, чем бьют: убранное, упомянутое и чужое оружие в счёт не идёт, пущенное в ход — идёт', () => {
  const force = (weapon, text, target = 'nina') => { const {ctx, u} = setup('mean', {patch: {player: armed(weapon)}}); certain(ctx, u, text, [act('strike', target, text)]); return state(ctx, u).turns[state(ctx, u).turn_order.at(-1)].consequences.perils.records[0].force; };
  for (const t of ['Убираю пистолет и бью Нину ладонью', 'Бью Нину рукояткой пистолета', 'Пистолет остаётся в кобуре, бью Нину кулаком', 'Отбираю у Тимура пистолет и бью Нину кулаком']) assert.equal(force('firearm', t), 'strike', t);
  for (const t of ['Стреляю в Нину', 'Достаю пистолет и стреляю в Нину', 'Нажимаю на курок, целясь в Нину']) assert.equal(force('firearm', t), 'firearm', t);
  for (const t of ['Прячу нож и бью Нину кулаком', 'Бью Нину ладонью, а не ножом', 'Бью Нину кулаком возле ножа']) assert.equal(force('blade', t), 'strike', t);
  for (const t of ['Бью Нину ножом', 'Всаживаю нож Нине в плечо', 'Достаю нож и бью им Нину']) assert.equal(force('blade', t), 'blade', t);
  assert.equal(force(undefined, 'Стреляю в Нину'), 'strike', 'незаписанного оружия нет');
});
test('36-V04 одно действие — одна запись: копии отклонены целиком, два настоящих удара и названное число — приняты', () => {
  const {ctx, u} = setup('copies'), before = snapshot(ctx, u), hit = act('strike', 'nina', 'Бью Нину по щеке');
  for (const n of [2, 10]) fails('ACTION_REPEATED', () => submit(ctx, u, 'Бью Нину по щеке', Array(n).fill(hit)));
  fails('ACTION_REPEATED', () => submit(ctx, u, 'Бью Нину по щеке', [hit, act('strike', 'nina', 'по щеке'), act('strike', 'nina', 'Нину')]));
  assert.equal(snapshot(ctx, u), before);
  const count = (text, acts) => { const x = setup('count'); submit(x.ctx, x.u, text, acts); return state(x.ctx, x.u).turns[state(x.ctx, x.u).turn_order.at(-1)].consequences.perils.records.filter(p => p.attacker === 'player').length; };
  const two = 'Бью Нину по щеке. Бью Нину в плечо';
  assert.equal(count(two, [hit, act('strike', 'nina', 'Бью Нину в плечо')]), 2);
  assert.equal(count('Дважды бью Нину', [act('strike', 'nina', 'Дважды бью Нину'), act('strike', 'nina', 'Дважды бью Нину')]), 2);
  assert.equal(count('Бью Нину и Тимура', [act('strike', 'nina', 'Бью Нину и Тимура'), act('strike', 'timur', 'Бью Нину и Тимура')]), 2);
  fails('ACTION_REPEATED', () => submit(ctx, u, 'Дважды бью Нину', Array(3).fill(act('strike', 'nina', 'Дважды бью Нину'))));
  // Слова: одно оскорбление — одно, сколько бы раз его ни переписали.
  fails('ACTION_REPEATED', () => submit(ctx, u, '— Ты дура, Нина!', [act('insult', 'nina', 'Ты дура, Нина!'), act('insult', 'nina', 'Ты дура, Нина!')]));
  submit(ctx, u, '— Ты дура, Нина! И ещё раз: дура!', [act('insult', 'nina', 'Ты дура, Нина!'), act('insult', 'nina', 'И ещё раз: дура!')]);
});
test('36-V05 явный удар не пропадает из разбора; неясное и чужое — не требуется', () => {
  const {ctx, u} = setup('omit'), before = snapshot(ctx, u);
  for (const t of ['Бью Нину по щеке', 'Подхожу к Тимуру и бью в челюсть', 'Толкаю Нину к стене']) fails('ACTION_MISSING', () => submit(ctx, u, t), t);
  fails('ACTION_UNCLEAR', () => submit(ctx, u, 'Стреляю в Веру')); fails('ACTION_MISSING', () => certain(ctx, u, 'Стреляю в Веру'));
  fails('ACTION_MISSING', () => submit(ctx, u, 'Бью Нину и Тимура', [act('strike', 'nina', 'Бью Нину и Тимура')]));
  fails('ACTION_MISSING', () => submit(ctx, u, 'Дважды бью Нину', [act('strike', 'nina', 'Дважды бью Нину')]));
  fails('ACTION_MISSING', () => submit(ctx, u, 'Бью Нину по щеке', [act('joke', 'nina', 'Бью Нину по щеке')]), 'удар под видом шутки');
  fails('ACTION_TARGET_MISMATCH', () => submit(ctx, u, 'Бью Нину по щеке', [act('strike', 'timur', 'Бью Нину по щеке')]));
  fails('ACTION_KIND_MISMATCH', () => submit(ctx, u, 'Бью Нину по щеке', [act('shove', 'nina', 'Бью Нину по щеке')]));
  assert.equal(snapshot(ctx, u), before);
  for (const t of ['Если Нина подойдёт, ударю её', 'Бью кулаком по столу', 'Не бью Нину', 'Толкаю дверь']) { const x = setup('free'); submit(x.ctx, x.u, t); }
  const y = setup('save'); submit(y.ctx, y.u, 'Толкаю Нину в сторону от машины', [act('rescue', 'nina', 'Толкаю Нину в сторону от машины', {outcome: 'attempted'})]);
});
test('36-V06 разбор фразы: кто, кого, сколько — одинаково для героя и NPC', () => {
  for (const [t, want] of [['Подхожу к Нине. Бью её по лицу', ['strike:nina:bare:1']], ['Бью не Нину, а Веру', ['strike:vera:bare:1']], ['Бью Тимура, Нину не трогаю', ['strike:timur:bare:1']], ['Даю Тимуру в морду', ['strike:timur:bare:1']],
    ['Не раздумывая, бью Нину', ['strike:nina:bare:1']], ['Бью Тимура, хотя он не бьёт меня', ['strike:timur:bare:1']], ['Кидаю в Тимура камень', ['strike:timur:bare:1']], ['Режу Нине хлеб', []], ['Бью рекорд Тимура', []], ['Нину бьёт дрожь', []]]) assert.deepEqual(units(t), want, t);
  assert.deepEqual(units('Нина бьёт Тимура ножом', 'nina'), ['strike:timur:blade:1']); assert.deepEqual(units('Нина не бьёт Тимура', 'nina'), []); assert.deepEqual(units('Вера бьёт Тимура', 'nina'), []);
});
test('36-V07 «не» отменяет и другие поступки; в словах «не» — часть сказанного', () => {
  const {ctx, u} = setup('words');
  fails('ACTION_NOT_STATED', () => submit(ctx, u, '— Я тебе не угрожаю, Нина.', [act('threaten', 'nina', 'Я тебе не угрожаю, Нина.')]));
  fails('ACTION_NOT_STATED', () => submit(ctx, u, 'Не помогаю Нине с сумками', [act('help', 'nina', 'Не помогаю Нине с сумками', {outcome: 'attempted'})]));
  submit(ctx, u, '— Не смей мне врать, Нина, дрянь!', [act('insult', 'nina', 'Не смей мне врать, Нина, дрянь!')]);
});

test('36-V08 исход показан о том, с кем случился: «жизнь», «шумит» и «свет отключили» гибели и обморока не заменяют', () => {
  const lied = {dead: ['*За окном кипела жизнь. Вдали шумел город.*', '*Птица у забора умирает.*', '*Нина Ершова словно умирает от скуки.*', '*Нина Ершова смотрит, как Вера уходит.*'], unconscious: ['*Во дворе отключили свет.*', '*Нина Ершова не теряет сознание.*', '*Вера Лисицына теряет сознание.*']};
  // Исход решает сервер, поэтому нужный ищем среди одинаковых миров, а не назначаем.
  for (const [status, weapon, text] of [['dead', 'firearm', 'Стреляю в Нину'], ['unconscious', undefined, 'Пять раз бью Нину кулаком']]) {
    let ctx, u, res, t;
    for (let i = 0; i < 40; i++) { ({ctx, u} = setup(`show-${status}-${i}`, {patch: {player: armed(weapon)}})); res = certain(ctx, u, text, Array(weapon ? 1 : 5).fill(act('strike', 'nina', text))); t = res.turn_id;
      const L = res.narration_requirements.outcome.list.filter(x => x.line); if (L.length === 1 && L[0].who.startsWith('Нина') && L[0].result === status) break; res = null; }
    assert.ok(res, `исход ${status} не встретился`);
    const line = res.narration_requirements.outcome.list.find(x => x.line).line, tell = extra => ctx.narrator('submit_narration', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: t, ...liteNarration(ctx, u, res, {extra}), commit: true});
    assert.equal(line, `Нина Ершова ${status === 'dead' ? 'погибает' : 'теряет сознание'}.`);
    for (const x of lied[status]) { const r = tell([x]); assert.equal(r.committed, false, x); assert.ok(r.violations.some(v => v.invariant === 'outcome_hidden' && v.reason.includes(line)), x); }
    const alive = tell([`*${line}*`, '*Нина Ершова встаёт и улыбается.*']); assert.equal(alive.committed, false); assert.ok(alive.violations.some(v => v.invariant === 'outcome_undone'));
    const ok = tell([`*${line}*`]); assert.equal(ok.committed, true, JSON.stringify(ok.violations)); assert.ok((ok.outcome ?? []).includes(line), 'исход — и в ответе сервера');
  }
});

test('36-V09 переход — только если герой идёт и туда, куда сказал; отказ не тратит времени', () => {
  const {ctx, u} = setup('move'), before = snapshot(ctx, u);
  const room = (text, q = text) => submit(ctx, u, text, [], {move: {quote: q, travel_minutes: 7, duration_seconds: 5, scene: {id: 'arrive', place_id: 'room', title: 'Комната', location: 'Комната', publicness: 'public', noise: 0.1, present: [{id: 'player', distance: 'near'}]}}});
  for (const t of ['Остаюсь во дворе и никуда не ухожу.', 'Смотрю на часы.', 'Не иду в комнату.', 'Думаю пойти в комнату.', 'Нина идёт в комнату.', 'Иду в магазин.', 'Идти в комнату?', 'Если Нина уйдёт, иду в комнату.', 'Стою у двери комнаты.']) fails('MOVE_NOT_STATED', () => room(t), t);
  fails('MOVE_NOT_STATED', () => room('— Иду в комнату, — вру я и сажусь.', 'Иду в комнату')); assert.equal(snapshot(ctx, u), before);
  assert.ok(room('Иду в комнату.')); });
test('36-V10 уход и переход: вторая часть хода проверяется до первой — отклонить её позже уже нельзя', () => {
  const {ctx, u} = setup('later'), before = snapshot(ctx, u), text = 'Иду в комнату. Нину я не бью.';
  fails('ACTION_NOT_STATED', () => submit(ctx, u, text, [], {move: {quote: 'Иду в комнату.', travel_minutes: 3, duration_seconds: 5, acts: [act('strike', 'nina', 'Нину я не бью.')], scene: {id: 'a', place_id: 'room', title: 'Комната', location: 'Комната', publicness: 'private', noise: 0.1, present: [{id: 'player', distance: 'near'}, {id: 'nina', distance: 'near'}]}}}));
  assert.equal(snapshot(ctx, u), before);
});

const plan = (ctx, u, t, quote, p, npc = 'nina') => ctx.narrator('record_plan', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), npc, turn_id: t.turn_id, quote, plan: p});
test('36-V11 уход NPC — только из слов о нём, на названный срок и один раз; вчерашний сегодня не повторяется', () => {
  const {ctx, u} = setup('plan'), hour = {away: true, lasts_minutes: 60}, said = q => play(ctx, u, [], {text: 'Молчу', lines: [`*${q}*`]});
  for (const q of ['Во дворе дует ветер.', 'Нина смотрит в окно.', 'Нина никуда не уходит.', 'Вера сказала Нине, что уходит на час.', 'Если Нина уйдёт на час, станет тихо.', 'Нина уходит от ответа.']) { const t = said(q); fails('EVIDENCE_UNRELATED', () => plan(ctx, u, t, q, hour), q); }
  const q = 'Нина уходит на час.', t = said(q); fails('EVIDENCE_UNRELATED', () => plan(ctx, u, t, q, {away: true, lasts_minutes: 1440}), 'час — не сутки');
  plan(ctx, u, t, q, hour); const first = structuredClone(state(ctx, u).plans);
  fails('ALREADY_RECORDED', () => plan(ctx, u, t, q, hour)); fails('ALREADY_RECORDED', () => plan(ctx, u, t, 'Нина уходит', hour));
  home(ctx, u); wait(ctx, u, 24); fails('ALREADY_RECORDED', () => plan(ctx, u, t, q, hour)); assert.deepEqual(state(ctx, u).plans, first);
  const x = setup('late'), t2 = play(x.ctx, x.u, [], {text: 'Молчу', lines: ['*Нина уходит на час.*']}), at = absMs(state(x.ctx, x.u)); home(x.ctx, x.u); wait(x.ctx, x.u, 24);
  fails('EVENT_PAST', () => plan(x.ctx, x.u, t2, q, hour)); assert.equal((state(x.ctx, x.u).plans ?? []).length, 0);
  const y = setup('soon'), t3 = play(y.ctx, y.u, [], {text: 'Молчу', lines: ['*Нина уедет к сестре на три дня.*']}), end = absMs(state(y.ctx, y.u)); home(y.ctx, y.u); wait(y.ctx, y.u, 24);
  plan(y.ctx, y.u, t3, 'Нина уедет к сестре на три дня.', {away: true, lasts_minutes: 4320}); assert.equal(state(y.ctx, y.u).plans[0].from_ms, end, 'срок — от события, а не от вызова'); assert.ok(at > 0);
});

const look = (ctx, u, t, quote, change, who = 'nina') => ctx.narrator('record_appearance', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), character_id: who, turn_id: t.turn_id, quote, change});
const BAND = {id: 'arm', kind: 'injury', label: 'перевязанная рука', salience: 1};
test('36-V12 внешность — из слов об этом человеке и об этом признаке', () => {
  const {ctx, u} = setup('look'), said = q => play(ctx, u, [], {text: 'Молчу', lines: [`*${q}*`]});
  for (const q of ['Во дворе дует ветер.', 'Нина смотрит в окно.', 'У Веры перевязанная рука.', 'Нина перевязывает руку Вере.', 'У Нины рука не перевязана.']) { const t = said(q); fails(/Вер/.test(q) ? /^У Веры/.test(q) ? 'ABOUT_SOMEONE_ELSE' : 'EVIDENCE_UNRELATED' : 'EVIDENCE_UNRELATED', () => look(ctx, u, t, q, {kind: 'add', feature: BAND}), q); }
  const q = 'У Нины перевязанная рука.', t = said(q); assert.deepEqual(look(ctx, u, t, q, {kind: 'add', feature: BAND}).visible, ['перевязанная рука']);
});
test('36-V13 одна вещь — одно впечатление: повтор, переодевание и новый номер записи симпатии не прибавляют; вкус требует основания в словах', () => {
  const {ctx, u} = setup('coat', {patch: {nina: all(set('personality.cognition.curiosity', 1), set('personality.preferences.likes', ['спорт']))}}), q = 'На мне синяя спортивная куртка.', f = {id: 'coat', kind: 'clothes', label: 'синяя спортивная куртка', salience: 1, themes: ['спорт']};
  const t = play(ctx, u, [], {text: q}), r = () => rel(ctx, u, 'nina').sympathy, start = r(), more = () => play(ctx, u, [], {text: 'Молчу'}); look(ctx, u, t, q, {kind: 'add', feature: f}, 'player'); for (let i = 0; i < 6; i++) more();
  const liked = r(); assert.ok(liked > start, 'впечатление есть'); const n = rev(ctx, u);
  assert.equal(look(ctx, u, t, q, {kind: 'update', feature: f}, 'player').unchanged, true); assert.equal(look(ctx, u, t, q, {kind: 'update', feature: {...f, label: ' Синяя  спортивная куртка'}}, 'player').unchanged, true); assert.equal(rev(ctx, u), n, 'ничего не записано');
  assert.equal(state(ctx, u).characters.player.appearance.visible[0].version, 1);
  const off = 'Снимаю спортивную куртку.', t2 = play(ctx, u, [], {text: off}); look(ctx, u, t2, off, {kind: 'remove', feature_id: 'coat'}, 'player');
  const on = 'Снова надеваю: на мне синяя спортивная куртка.', t3 = play(ctx, u, [], {text: on}); look(ctx, u, t3, on, {kind: 'add', feature: {...f, id: 'coat2'}}, 'player'); for (let i = 0; i < 6; i++) more();
  assert.equal(r(), liked, 'та же куртка — то же впечатление');
  const cap = 'На мне спортивная кепка.', t4 = play(ctx, u, [], {text: cap}); look(ctx, u, t4, cap, {kind: 'add', feature: {id: 'cap', kind: 'clothes', label: 'спортивная кепка', salience: 1, themes: ['спорт']}}, 'player'); for (let i = 0; i < 6; i++) more();
  assert.ok(r() > liked && r() - liked < (liked - start) / 2, 'вторая вещь того же толка — слабее');
  const plain = 'На мне серый шарф.', t5 = play(ctx, u, [], {text: plain}); assert.deepEqual(look(ctx, u, t5, plain, {kind: 'add', feature: {id: 'scarf', kind: 'clothes', label: 'серый шарф', salience: 1, themes: ['спорт']}}, 'player').themes_without_grounds, ['спорт']);
  assert.equal(ctx.owner('verify_integrity', {universe_id: u}).ok, true);
});
test('36-V14 о выздоровлении знает тот, кто его видел: отсутствовавший, спящий и увидевший лишь снятую повязку — нет', () => {
  const knows = (ctx, u) => state(ctx, u).cognition.memories.filter(m => m.npc === 'vera' && m.claim.predicate === 'unwell' && m.claim.subject === 'nina').map(m => !!m.claim.negated);
  const run = (id, says, present) => { const {ctx, u} = setup(id, {patch: {nina: set('appearance', {visible: [BAND], hidden: []}), vera: set('personality.cognition.curiosity', 1)}});
    for (let i = 0; i < 8 && !knows(ctx, u).length; i++) play(ctx, u, [], {text: 'Молчу'}); assert.deepEqual(knows(ctx, u), [false]);
    yard(ctx, u, present, {id: 'next'}); const t = play(ctx, u, [], {text: 'Молчу', lines: [`*${says}*`]}); yard(ctx, u, ['nina', 'vera'], {id: 'after'});
    look(ctx, u, t, says, {kind: 'remove', feature_id: 'arm'}); return knows(ctx, u); };
  const healed = 'Рука Нины зажила, повязка снята.';
  assert.deepEqual(run('heal-a', healed, ['nina', 'vera']), [false, true]);
  assert.deepEqual(run('heal-b', healed, ['nina']), [false], 'её там не было');
  assert.deepEqual(run('heal-c', healed, ['vera']), [false], 'самой Нины там не было');
  // Спит по своему расписанию: рядом, но не видит.
  const sleeper = asleep => { const ctx = liteSetup(), u = town(ctx, `sleep-${asleep}`, {start: '2026-12-02T17:05', patch: {player: set('appearance', {visible: [BAND], hidden: []}), nina: set('personality.cognition.curiosity', 1)}}), known = () => state(ctx, u).cognition.memories.filter(m => m.npc === 'nina' && m.claim.predicate === 'unwell' && m.claim.subject === 'player').map(m => !!m.claim.negated);
    go(ctx, u, 'yard', ['nina']); for (let i = 0; i < 8 && !known().length; i++) play(ctx, u, [], {text: 'Молчу'}); assert.deepEqual(known(), [false]);
    if (asleep) { go(ctx, u, 'room', [], {publicness: 'private'}); wait(ctx, u, 10); go(ctx, u, 'flat_nina', ['nina'], {publicness: 'private'}); }
    const says = 'Рука зажила, снимаю бинт с перевязанной руки.', t = play(ctx, u, [], {text: says}); assert.deepEqual(state(ctx, u).turns[t.turn_id].asleep ?? [], asleep ? ['nina'] : []);
    look(ctx, u, t, says, {kind: 'remove', feature_id: 'arm'}, 'player'); return known(); };
  assert.deepEqual([sleeper(false), sleeper(true)], [[false, true], [false]]);
  assert.deepEqual(run('heal-d', 'Нина снимает с руки повязку.', ['nina', 'vera']), [false], 'снятый бинт — ещё не здоровье');
});

test('36-V15 результат дела — фраза о самом деле: имени мало, «ждёт» и «не починен» — не результат, link обязан связывать', () => {
  const names = ['Нина Ершова'], ok = (x, l) => supportsResult(x, 'починить кран', names, l);
  for (const x of ['кран починен и больше не течет', 'кран на кухне нины снова работает']) assert.equal(ok(x), null, x);
  for (const x of ['нина смотрит в окно', 'кран все еще течет', 'кран не починен', 'нина мечтает починить кран', 'завтра кран починят']) assert.ok(ok(x), x);
  assert.ok(ok('нина смотрит в окно', 'он всё починил')); assert.ok(ok('нина смотрит в окно', 'кран починен')); assert.equal(ok('в раковине сухо', 'раковина сухая — кран починен'), null);
  const {ctx, u} = setup('deed'), h = 'доношу Нине тяжёлые сумки до двери'; play(ctx, u, [act('help', 'nina', h, {outcome: 'attempted'})]);
  const d = state(ctx, u).deeds[0].id, rec = (t, quote, x = {}) => ctx.narrator('record_outcome', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), deed_id: d, outcome: 'succeeded', turn_id: t.turn_id, quote, ...x}), before = JSON.stringify(state(ctx, u).relations);
  const t = play(ctx, u, [], {text: 'Молчу', lines: ['*Нина смотрит в окно. Нина ещё ждёт помощи с сумками.*']}), r0 = JSON.stringify(state(ctx, u).deeds);
  fails('EVIDENCE_UNRELATED', () => rec(t, 'Нина смотрит в окно')); fails('EVIDENCE_UNRELATED', () => rec(t, 'Нина смотрит в окно', {link: 'она рада, что ей помогли'})); fails('EVIDENCE_UNRELATED', () => rec(t, 'Нина ещё ждёт помощи с сумками')); assert.equal(JSON.stringify(state(ctx, u).deeds), r0);
  rec(play(ctx, u, [], {text: 'Молчу', lines: ['*Сумки Нины стоят у двери.*']}), 'Сумки Нины стоят у двери'); assert.equal(state(ctx, u).deeds[0].outcome, 'succeeded'); assert.notEqual(JSON.stringify(state(ctx, u).relations), before);
});

test('36-V16 тайна: рассказ о той же паре в другой раз не делает известной тайную встречу; очевидец — делает', () => {
  const ctx = liteSetup(), u = world(ctx, 'rumor', {keep: ['gleb', 'alla', 'vera', 'nina']}), s = structuredClone(state(ctx, u)), e = {id: 's1', kind: 'npc_date', from: 'gleb', to: 'alla', period: 1, tick: 1, while_in_couple: true};
  (s.relations.vera ??= {}).player = {...rel(ctx, u, 'vera'), trust: 90}; const seen = (id, npc, kind, source, period) => ({id, npc, kind, source, claim: {predicate: 'flirted', subject: 'gleb', value: 'alla'}, at: {tick: period, social_hours: period * 8 + 4}});
  assert.equal(accessOf(s, e).access, 'hidden'); s.cognition.memories.push(seen('q1', 'vera', 'statement', 'nina', 12)); assert.equal(accessOf(s, e).access, 'hidden', 'пересказ неизвестно чего');
  s.cognition.memories.push(seen('q2', 'vera', 'observation', 'self', 12)); assert.equal(accessOf(s, e).access, 'hidden', 'видела, но в другой раз');
  s.cognition.memories.push(seen('q3', 'vera', 'observation', 'self', 1)); assert.deepEqual(accessOf(s, e), {access: 'learnable', from: ['vera']});
});

test('36-V17 у каждой ссоры записана причина; у застарелой вражды — чьё раздражение, неприязнь и настроение перешли порог', () => {
  const h = hostility([{id: 'b', r: {irritation: 60, sympathy: 45}, mood: 0}, {id: 'a', r: {irritation: 20, sympathy: 30}, mood: -0.6}], -0.35);
  assert.deepEqual(h, {over: 'hostility', cause: 'feud:a|b', basis: {irritation: {npc: 'b', value: 60, over: 50}, sympathy: {npc: 'a', value: 30, under: 40}, mood: {npc: 'a', value: -0.6, under: -0.35}}});
  const ctx = liteSetup(), u = world(ctx, 'feud'), s = structuredClone(state(ctx, u)); for (const [a, b] of [['nina', 'vera'], ['vera', 'nina']]) (s.relations[a] ??= {})[b] = {...rel(ctx, u, a, b), irritation: 70, sympathy: 15};
  const q = Array.from({length: 40}, (_, i) => socialLife({state: structuredClone(s), hours: 72, seed: `f${i}`}).social_events).flat().filter(e => e.kind === 'npc_quarrel');
  assert.ok(q.length > 5 && q.every(e => e.over && e.cause), 'ссора без причины'); const old = q.filter(e => e.over === 'hostility'); assert.ok(old.length); assert.deepEqual(old.filter(e => !(e.basis.irritation.value > 50 && e.basis.sympathy.value < 40 && e.basis.mood.value < e.basis.mood.under)), []);
});
test('36-V18 добрая воля и отказ при одной и той же возможности (№408): не захотел — ни дела, ни обещания, ни отказа за другого', () => {
  const ctx = liteSetup(), u = world(ctx, 'will'), st = structuredClone(state(ctx, u)), H = ['npc_helped', 'npc_help_refused', 'npc_promised'];
  const run = (warmth, i) => { const s = structuredClone(st), n = {}; for (const c of Object.values(s.characters)) if (c.personality) c.personality.temperament.warmth = warmth; traceTo((k, v) => { n[k] = (n[k] ?? 0) + (v ?? 1); });
    try { const r = socialLife({state: s, hours: 24 * 15, seed: `w${i}`}); return {n, own: r.social_events.filter(e => H.includes(e.kind) && e.need)}; } finally { traceTo(null); } };
  const sum = w => Array.from({length: 6}, (_, i) => run(w, i)).reduce((m, x) => ({would: m.would + (x.n['help:decided'] ?? 0), not: m.not + (x.n['help:unwilling'] ?? 0), done: m.done + x.own.length}), {would: 0, not: 0, done: 0});
  const cool = sum(0.1), warm = sum(0.95);
  assert.ok(cool.not > 0 && warm.not > 0, `при возможности кто-то и не хочет: ${JSON.stringify([cool, warm])}`); assert.ok(cool.would > 0 && warm.would > 0, 'и кто-то хочет');
  const share = x => x.would / (x.would + x.not); assert.ok(share(warm) > share(cool) * 1.3, `тёплые хотят чаще: ${share(warm)} и ${share(cool)}`);
  for (const x of [cool, warm]) assert.ok(x.done <= x.would, `исполненного больше, чем решений: ${JSON.stringify(x)}`);
});

test('36-V19 по HTTP и после перезапуска: отрицание, копии, пропуск, ложный переход и повторный план отклонены, настоящий удар сохраняется один раз', async () => {
  const path = tempDb(), u = 'evidence-http'; let engine = SocialEngine.open(path, {secret: SECRET}), server;
  const serve = async () => { server = createHttpServer(engine); await new Promise(r => server.listen(0, '127.0.0.1', r)); }, stop = () => new Promise(r => { server.close(r); server.closeAllConnections(); });
  await serve();
  try {
    const A = engine.createPrincipal({id: 'author', role: 'author', universes: '*'}); adopt({author: (t, i) => engine.call(engine.authenticate(A), t, i)});
    const N = engine.createPrincipal({id: 'story', role: 'narrator', universes: []}), O = engine.createPrincipal({id: 'owner', role: 'owner', universes: '*'}), sc = liteScenario(), st = () => engine.store.universe(u).state;
    const call = async (name, args, token = N) => { const r = (await (await fetch(`http://127.0.0.1:${server.address().port}/mcp`, {method: 'POST', headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + token}, body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name, arguments: args}})})).json()).result; return r.structuredContent; };
    const n1 = (name, x) => call(name, {operation_id: op(), universe_id: u, expected_revision: engine.store.universe(u).revision, ...x}), go = (text, acts, x = {}) => n1('submit_action', {turn_id: `h${op()}`.slice(0, 20), actor_id: 'player', duration_seconds: 5, player_text: text, acts, ...x});
    sc.characters.find(c => c.id === 'player').armed = 'firearm';
    await call('import_universe', {operation_id: op(), universe: {...sc.universe, universe_id: u, title: 'Проверка по HTTP', rules: 'lite-3.6'}, characters: sc.characters, places: [GENERATOR_YARD(), ROOM()]});
    await n1('set_scene', {scene: {id: 'y', title: 'Двор', publicness: 'public', noise: 0.2, location: 'Двор', place_id: 'yard', present: [{id: 'player', distance: 'near'}, {id: 'nina', distance: 'near'}]}});
    const hit = act('strike', 'nina', 'Бью Нину по щеке'), before = JSON.stringify(st()), bad = async () => {
      for (const [r, code] of [[await go('Я не стреляю в Нину', [act('strike', 'nina', 'Я не стреляю в Нину')]), 'ACTION_NOT_STATED'], [await go('Бью Нину по щеке', Array(10).fill(hit)), 'ACTION_REPEATED'], [await go('Бью Нину по щеке', []), 'ACTION_MISSING'],
        ...await Promise.all(['Я стреляю в Нину из водяного пистолета', 'Я бью Нину на фоне дважды прозвеневшего звонка', 'Я бью Нину в шахматах'].map(async x => [await go(x, [act('strike', 'nina', x)]), 'ACTION_UNCLEAR'])),
        [await go('Остаюсь во дворе.', [], {move: {quote: 'Остаюсь во дворе.', travel_minutes: 7, duration_seconds: 5, scene: {id: 'r', title: 'Комната', location: 'Комната', place_id: 'room', publicness: 'private', noise: 0.1, present: [{id: 'player', distance: 'near'}]}}}), 'MOVE_NOT_STATED']]) { assert.equal(r.error?.code, code, JSON.stringify(r).slice(0, 300)); assert.equal(r.error.counts_against_player, false); }
      assert.equal(JSON.stringify(st()), before); };
    await bad(); await stop(); engine.close(); engine = SocialEngine.open(path, {secret: SECRET}); await serve(); await bad();
    const ok = await go('Убираю пистолет и бью Нину ладонью', [act('strike', 'nina', 'Убираю пистолет и бью Нину ладонью')]); assert.ok(ok.turn_id, JSON.stringify(ok).slice(0, 300));
    const own = st().turns[ok.turn_id].consequences.perils.records.filter(p => p.attacker === 'player'); assert.deepEqual(own.map(p => p.force), ['strike']);
    assert.ok(!/"means"|"basis"|"dealt"/.test(JSON.stringify(ok)), 'рассказчику внутренности не видны'); assert.equal((await call('verify_integrity', {universe_id: u}, O)).ok, true);
  } finally { await stop(); engine.close(); }
});

test('36-V20 «не» в словах — часть сказанного, а «не могу не помочь» — помощь', () => {
  const {ctx, u} = setup('not'); submit(ctx, u, '— Я тебя не уважаю, Нина!', [act('insult', 'nina', 'Я тебя не уважаю, Нина!')]);
  const a = setup('not3'); submit(a.ctx, a.u, 'Говорю Нине в лицо, что не уважаю её', [act('insult', 'nina', 'что не уважаю её')]);
  const b = setup('not2'); submit(b.ctx, b.u, 'Не могу не помочь Нине, беру сумки', [act('help', 'nina', 'Не могу не помочь Нине, беру сумки', {outcome: 'attempted'})]);
});
// Набор живых фраз: то, чего не было, — не удар; то, что было, — удар именно по этому человеку.
const NEVER = `Бью мимо Нины|Замахиваюсь на Нину, но не бью|Останавливаю руку, так и не ударив Нину|Отказываюсь бить Нину|Вместо того чтобы бить Нину, ухожу|Отговариваю Тимура бить Нину|Бью в барабан|Мне снится, что я бью Нину|Мне приснилось, как я бью Нину|Я никогда не бью Нину|Не собираюсь бить Нину|Я бы никогда не ударил Нину|Передумал бить Нину|Стреляю глазами в Нину|Бью чечётку перед Ниной|Бью в ладоши|Никогда не ударил бы Нину|Я Нину не бью|Нину я не бью|Нину не трогаю и не бью|Обещаю, что не ударю Нину|Бью Нину взглядом|Это не я бью Нину|Рассказываю, как бил Тимура в школе|Я не хочу и не буду бить Нину|Кто бьёт Нину?|Не думаю бить Нину|Ни за что не бью Нину|Я больше не бью Нину|Я не стал бить Нину|Перестаю бить Нину|Прекращаю бить Тимура|Вижу, как Тимур бьёт Нину|Смотрю, как бьют Нину|Не стреляю ни в Нину, ни в Тимура|Стреляю сигарету у Тимура|Бью рекорд Тимура|Пинаю мяч Нине|Толкаю Нине по столу чашку|Толкаю речь|Отпускаю Нину и не бью|Нину бьёт дрожь|Меня бьёт озноб рядом с Ниной|Часы бьют полночь, Нина молчит|Я в Нину не стреляю|Я не бил Нину|Не я ударил Нину|Прошу Тимура ударить Нину|Готов ударить Нину|Нет, я не бью Нину|Я пистолет не достаю и в Нину не стреляю|Режу торт для Нины|Представим: я бью Нину|Вообразил, что стреляю в Нину|Стрелять в Нину не стану|Нину ударить не могу|Делаю вид, будто бью Нину|Прикидываюсь, что бью Нину|Понарошку бью Нину|В шутку бью Нину кулачком|Бью Нину, но только мысленно|Стучу в дверь Нины|Убиваю время с Ниной|Пинаю листья возле Нины|Бью яйца в миску для Нины`.split('|');
const HIT = `Хватаю Нину за волосы и бью лицом о стол>nina|Подхожу к Нине. Бью её по лицу>nina|Со всей силы бью кулаком Тимуру в нос>timur|Врезаю Тимуру в челюсть>timur|Наношу Тимуру удар ножом в живот>timur|Не раздумывая, бью Нину>nina|Не говоря ни слова бью Тимура>timur|Не сдерживаясь, стреляю в Тимура>timur|Нину бью ладонью>nina|Достаю нож и бью им Тимура>timur|Достаю нож и бью Тимура>timur|Прячу нож и бью Тимура кулаком>timur|Отбираю у Тимура нож и бью его кулаком>timur|Стреляю Тимуру в ногу>timur|Стреляю из пистолета в Нину>nina|Дважды стреляю в Тимура>timur|Бью Тимура, потом ещё раз бью Тимура>timur|Бью Нину по щеке, затем бью Тимура в живот>nina|Даю Нине подзатыльник>nina|Отвешиваю Тимуру оплеуху>timur|Пинаю Тимура ногой>timur|Нажимаю на спуск, целясь в Тимура>timur|Вонзаю нож в Тимура>timur|Сталкиваю Тимура с лестницы>timur|Толкаю Веру к стене>vera|Бью Тимура стулом>timur|Бью Веру бутылкой по голове>vera|Я, не выдержав, ударил Веру>vera|Ударяю Нинку>nina|Бью Верку по щеке>vera|Бью Нину Ершову>nina|Набрасываюсь на Тимура с кулаками>timur|Душу Тимура>timur|Кидаю в Тимура камень>timur|Бью Тимура, хотя он не бьёт меня>timur|Не жалея сил бью Тимура>timur|Швыряю Тимура на пол>timur`.split('|').map(x => x.split('>'));
test('36-V21 набор фраз: ни одного лишнего удара и ни одного пропущенного', () => {
  assert.deepEqual(NEVER.filter(x => units(x).length).map(x => [x, units(x)]), []); assert.ok(NEVER.length > 55 && HIT.length > 25);
  assert.deepEqual(HIT.filter(([x, who]) => !units(x).some(k => k.split(':')[1] === who)).map(([x]) => [x, units(x)]), []);
  const go = x => leaves({text: x, quote: x, actor: P.player, characters: P, scene: {title: 'Кухня', location: 'Кухня', publicness: 'private', present: [{id: 'player'}, {id: 'nina'}]}, places: {}});
  for (const x of ['Иду на кухню', 'Поднимаюсь и иду в кухню', 'Иду к Нине', 'Выхожу', 'Не дожидаясь ответа, ухожу на кухню', 'Максим идёт на кухню']) assert.equal(go(x), null, x);
  for (const x of ['Не иду на кухню', 'Хочу уйти на кухню', 'Кухня далеко', 'Вчера я ушёл на кухню', 'Иду в магазин', 'Иду на уступки Нине', 'Прошу Нину пойти на кухню']) assert.ok(go(x), x);
  const st = {characters: P}, plan1 = (x, m = 60) => supportsPlan(st, x, x, P.nina, {lasts_minutes: m}), look1 = x => supportsLook(st, x, x, P.nina, {label: 'перевязанная рука'});
  for (const [x, m] of [['Нина прощается. Она уходит на час', 60], ['Нина отлучается на полчаса', 30], ['Нину вызвали на работу на час', 60], ['Нина ушла часа на два', 120], ['Нина уедет на выходные', 2880]]) assert.equal(plan1(x, m), null, x);
  for (const x of ['Нина говорит, что Вера уходит на час', 'Кажется, Нина уходит на час', 'Нина идёт к столу', 'Дождь идёт, Нина молчит', 'Тимур уходит. Он вернётся через час', 'Нина вчера уходила на час']) assert.ok(plan1(x), x);
  for (const x of ['Рука Нины перевязана бинтом', 'Нина ранена. Её рука в повязке']) assert.equal(look1(x), null, x);
  for (const x of ['Нина машет Тимуру', 'Нина смотрит на перевязанную руку Веры', 'Нина боится, что руку придётся перевязывать']) assert.ok(look1(x), x);
});
test('36-V22 удар не записывают добрым делом; хлопок подавившемуся — помощь', () => {
  const {ctx, u} = setup('mask'); fails('ACTION_MISSING', () => submit(ctx, u, 'Бью Нину по щеке', [act('help', 'nina', 'Бью Нину по щеке', {outcome: 'attempted'})]));
  submit(ctx, u, 'Нина подавилась. Бью Нину по спине', [act('help', 'nina', 'Бью Нину по спине', {outcome: 'attempted'})]);
});
test('36-V24 проверка истории находит удары, которых в словах хода не было, и дважды записанный уход; честная игра чиста', async () => {
  const {examine} = await import('../src/lite/integrity.js'), {ctx, u} = setup('ghost'), codes = s => examine(s).map(f => f.code);
  play(ctx, u, [act('strike', 'nina', 'Бью Нину по щеке')]); const st = structuredClone(state(ctx, u)); assert.deepEqual(codes(st), []);
  const t = st.turns[st.turn_order.at(-1)], copy = structuredClone(st); copy.turns[t.turn_id].acts = [t.acts[0], t.acts[0]]; assert.deepEqual(codes(copy), ['violence_unbacked']);
  const deny = structuredClone(st); Object.assign(deny.turns[t.turn_id], {player_text: 'Я не бью Нину', acts: [act('strike', 'nina', 'Я не бью Нину')]}); assert.deepEqual(codes(deny), ['violence_unbacked']);
  const p = {npc: 'nina', from_ms: 1, until_ms: 2, source: {turn_id: 't', quote: 'Нина уходит на час.'}}; assert.deepEqual(codes({...st, plans: [p, {...p, from_ms: 9}]}), ['plan_repeated']);
});
test('36-V23 прежнее сохранение: уже оценённая вещь второй раз не радует, удар без пометки средства читается по цитате', async () => {
  const {freshness} = await import('../src/lite/appearance.js'), f = {id: 'coat', label: 'спортивная куртка'};
  assert.equal(freshness({noticed: {'nina>player': {coat: {version: 1}}}}, 'nina', 'player', f), 0); assert.equal(freshness({}, 'nina', 'player', f), 1);
  assert.equal(freshness({impressed: {'nina>player': {cap: 'спортивн+кепка'}}}, 'nina', 'player', f), 0.25);
  const {turnPerils} = await import('../src/lite/peril.js'), {ctx, u} = setup('old', {patch: {player: armed('firearm')}}), force = quote => turnPerils({state: state(ctx, u), seed: 's', turnId: 't', actorId: 'player', acts: [act('strike', 'nina', quote)], reactions: [], observers: ['player']}).records[0].force;
  assert.deepEqual([force('Убираю пистолет и бью Нину ладонью'), force('Стреляю в Нину')], ['strike', 'firearm']);
});

// ---------- Четвёртый круг аудита: у каждого слова фразы с ударом должна быть роль ----------
const UNCLEAR = `Я стреляю в Нину из водяного пистолета|Стреляю в Нину из игрушечного пистолета|Стреляю в Нину — из водяного пистолета|Стреляю в Нину. Из водяного пистолета|Достаю водяной пистолет и стреляю в Нину|Стреляю в Нину. Пистолет водяной|Стреляю из пистолета-зажигалки в Нину|Заряжаю пистолет холостыми и стреляю в Нину|Разряжаю пистолет и стреляю в Нину|Стреляю в Нину из рогатки|Стреляю в Нину краской|Стреляю в Нину из фотоаппарата|Стреляю в Нину резиновой пулей|Несколько раз стреляю в Нину|Бью Нину резиновым ножом|Бью Нину картонным мечом|Бью Нину подушкой|Бью Нину веником|Бью Нину надувным молотком|Я бью Нину на фоне дважды прозвеневшего звонка|Бью Нину под трижды повторённый припев|Я бью Нину в шахматах|Бью Нину в шашки|Бью Нину в футболе|Бью Нину по очкам|Бью Нину в споре|Бью Нину козырем|Играем в шахматы, я бью Нину|Бью Нину. В шахматах|Бью Нину, но в шахматах|Играю с Ниной в приставку. Бью Нину|По сценарию бью Нину|На репетиции бью Нину по щеке|Стреляю в Нину по роли|Виртуально бью Нину|Символически бью Нину по плечу|Бью персонажа Нины|Бью сестру Тимура|Стреляю в портрет Нины|Толкаю Нину на откровенность|Толкаю Нину к решению|Бью куклу Нины|Бью Нину Тимуром|Стреляю в Нину — жвачкой|Бью Нину, подушкой|Стреляю Нине под ноги|Бью Нину рукавом|Бью Нину на раз|Стреляю в Нину камерой|Бью Нину. Точнее, хочу ударить|Стреляю в Нину. Осечка|Бью Нину, а она уклоняется|Стреляю в Нину из пальца|Делаю пальцами пистолет и стреляю в Нину|Беру детский пистолет, стреляю в Нину|Стреляю в Нину водой|Стреляю поверх головы Нины|Стреляю в сторону Нины|Стреляю в стену за Ниной|Бью Нину по самолюбию|Режу Нину правдой|Бью Нину пять минут|Бью Нину её же оружием|Убиваю Нину равнодушием|Делаю два выстрела в Нину из водяного пистолета`.split('|');
const CLEAR = `Бью Нину|Бью Нину кулаком по лицу|Изо всех сил бью Нину по щеке|Со злостью бью Тимура в живот|Молча бью Тимура ногой|Стреляю в Нину из пистолета|Стреляю в Нину из своего пистолета|Стреляю в Нину в упор|Бью Нину возле Тимура|Бью Нину у стола|Бью Нину при всех|Бью Тимура из-за Нины|Бью Нину за обман|Бью Тимура на глазах у Нины|Бью Нину по лицу во дворе|Бью Тимура бутылкой по голове|Толкаю Нину к стене|Бью Тимура, звонок звенит дважды|Дважды звенит звонок, бью Тимура|Бью Нину ладонью, а не ножом|Три раза бью Тимура кулаком|Стреляю Тимуру в ногу|Достаю нож из кармана и бью им Тимура|Достаю пистолет, целюсь в Нину и стреляю|Делаю два выстрела в Нину|Наношу Тимуру два удара ножом|Ударяю Тимура кулаком в грудь за Веру|Со всего размаха бью Тимура ногой в колено|Бью Нину тыльной стороной ладони`.split('|');
test('36-V25 у каждого слова фразы с ударом есть роль: незнакомое средство, игра, «дважды» о звонке, чужой предмет — вопрос, а не удар', () => {
  assert.deepEqual(UNCLEAR.filter(x => raw(x).some(u => !u.unclear && u.who)), [], 'сервер принял непонятое за понятое');
  assert.deepEqual(CLEAR.filter(x => !raw(x).length || dim(x).length).map(x => [x, dim(x).flatMap(u => u.unclear)]), [], 'обычная фраза вызывает вопрос');
  assert.deepEqual(HIT.map(([x]) => x).filter(x => dim(x).length).map(x => [x, dim(x).flatMap(u => u.unclear)]), []);
  assert.deepEqual(units('Бью Нину возле Тимура'), ['strike:nina:bare:1']); assert.deepEqual(units('Бью Тимура из-за Нины'), ['strike:timur:bare:1']);
  assert.deepEqual(units('Бью Тимура, звонок звенит дважды'), ['strike:timur:bare:1']); assert.deepEqual(units('Дважды звенит звонок, бью Тимура'), ['strike:timur:bare:1']);
  assert.deepEqual(units('Делаю два выстрела в Нину'), ['strike:nina:firearm:2']); assert.deepEqual(units('Наношу Тимуру два удара ножом'), ['strike:timur:blade:2']);
  // Одинаково для NPC.
  assert.ok(dim('Нина стреляет в Тимура из водяного пистолета', {actor: 'nina'}).length); assert.equal(dim('Нина стреляет в Тимура из пистолета', {actor: 'nina'}).length, 0);
});
test('36-V26 непонятое возвращается вопросом до расчёта: состояние прежнее; рассказчик не объявит это ударом, а не насилием — только с объяснением в журнал', () => {
  const {ctx, u} = setup('ask', {patch: {player: armed('firearm')}}), before = snapshot(ctx, u), why = {interpretation_override: {reason: 'игрок имел в виду настоящее'}};
  for (const t of ['Я стреляю в Нину из водяного пистолета', 'Я бью Нину на фоне дважды прозвеневшего звонка', 'Я бью Нину в шахматах']) for (const acts of [[], [act('strike', 'nina', t)], [act('strike', 'nina', t), act('strike', 'nina', t)], [act('strike', 'nina', t, why)], [act('joke', 'nina', t)]])
    assert.throws(() => submit(ctx, u, t, acts), e => e.code === 'ACTION_UNCLEAR' && e.details.ask_player === true && e.details.unclear.length > 0 || assert.fail(`${t} ${JSON.stringify(acts)}: ${e.code}`));
  assert.equal(snapshot(ctx, u), before);
  const figurative = [{quote: 'Я бью Нину в шахматах', reason: 'это партия в шахматы, а не драка'}]; submit(ctx, u, 'Я бью Нину в шахматах', [], {figurative});
  assert.deepEqual((state(ctx, u).interpretation_overrides ?? []).map(o => [o.kind, o.reason]), [['figurative', figurative[0].reason]]); assert.equal(hitsIn(ctx, u).length, 0);
  // Ясный удар «оборотом речи» не объявить.
  const y = setup('ask2'); fails('ACTION_MISSING', () => submit(y.ctx, y.u, 'Бью Нину по щеке', [], {figurative: [{quote: 'Бью Нину по щеке', reason: 'это такая шутка у них'}]}));
  // Ответ игрока простой фразой принимается, один удар — один.
  submit(y.ctx, y.u, 'Бью Нину кулаком', [act('strike', 'nina', 'Бью Нину кулаком')]); assert.equal(hitsIn(y.ctx, y.u).length, 1);
});
test('36-V27 сказанное раньше в сцене помнится: взятый прошлым ходом водяной пистолет не стреляет пулями, местоимение — о названном последним', () => {
  const w = {earlier: ['Достаю водяной пистолет']}; assert.ok(dim('Стреляю в Нину', w).length); assert.ok(dim('Стреляю в Нину из пистолета', w).length);
  assert.equal(dim('Стреляю в Нину из настоящего пистолета', w).length, 0); assert.equal(dim('Стреляю в Нину', {earlier: ['Достаю водяной пистолет', 'Достаю пистолет']}).length, 0);
  assert.ok(dim('Бью Нину', {earlier: ['Сажусь с Ниной за шахматы']}).length); assert.equal(dim('Бью Нину кулаком', {earlier: ['Сажусь с Ниной за шахматы']}).length, 0);
  assert.deepEqual(dim('Бью её').flatMap(x => x.unclear), ['кого именно']); assert.deepEqual([...raw('Бью её', {earlier: ['Подхожу к Вере']})[0].who], ['vera']);
  assert.deepEqual([...raw('Бью её', {present: ['player', 'nina', 'timur']})[0].who], ['nina']);
  const {ctx, u} = setup('drawn', {patch: {player: armed('firearm')}}); play(ctx, u, [], {text: 'Достаю водяной пистолет'});
  assert.throws(() => submit(ctx, u, 'Стреляю в Нину', [act('strike', 'nina', 'Стреляю в Нину')]), e => e.code === 'ACTION_UNCLEAR' && e.details.unclear.some(x => /водян/.test(x)));
});
test('36-V28 оружие NPC — тоже по словам его хода: «бьёт ладонью» не становится выстрелом, а на выстрел он должен быть способен', async () => {
  const {turnPerils} = await import('../src/lite/peril.js'), force = (quote, restraint) => { const {ctx, u} = setup('npcgun', {patch: {nina: all(armed('firearm'), set('personality.restraint.physical', restraint))}}), s = structuredClone(state(ctx, u));
    s.intentions.push({id: 'r1', npc: 'nina', kind: 'retaliate', about: 'player', status: 'active'}); return turnPerils({state: s, seed: 's', turnId: 't', actorId: 'nina', acts: [act('strike', 'player', quote)], reactions: [], observers: []}).records[0].force; };
  assert.deepEqual([force('Нина бьёт Максима ладонью', 0.1), force('Нина стреляет в Максима', 0.1), force('Нина стреляет в Максима', 0.9)], ['strike', 'firearm', 'strike']);
});
test('36-V29 исход сказан прямо и о том самом человеке: гибель на экране, во сне, в книге или взятая назад его не показывает', async () => {
  const {tellsFate} = await import('../src/lite/frame.js'), {peopleOf} = await import('../src/lite/evidence.js'), cast = peopleOf(P), me = cast.find(p => p.id === 'nina'), rest = cast.filter(p => p.id !== 'nina'), n = s => s.toLowerCase().replace(/ё/g, 'е');
  for (const s of ['Нина Ершова погибает', 'Нина падает и умирает', 'Нина умерла на месте', 'Нина больше не дышит', 'Нина погибает от выстрела']) assert.ok(tellsFate(n(s), me, 'dead', rest), s);
  for (const s of ['Нина смотрит на экран, где погибла героиня фильма', 'Нина погибает со смеху', 'Нина погибла в фильме', 'Нина умирает от скуки', 'Героиня Нина погибает', 'Нина Ершова и Вера погибает', 'Нина не погибает', 'Нина видит, как умирает птица', 'Нина дышит', 'Вера погибает', 'Нина почти погибает']) assert.ok(!tellsFate(n(s), me, 'dead', rest), s);
  assert.ok(tellsFate('нина теряет сознание', me, 'unconscious', rest)); assert.ok(!tellsFate('нина теряет терпение', me, 'unconscious', rest)); assert.ok(!tellsFate('нина теряет чувств', me, 'dead', rest));
  let ctx, u, res; for (let i = 0; i < 40; i++) { ({ctx, u} = setup(`film-${i}`, {patch: {player: armed('firearm')}})); res = certain(ctx, u, 'Стреляю в Нину', [act('strike', 'nina', 'Стреляю в Нину')]); if (res.narration_requirements.outcome.list.some(x => x.result === 'dead' && x.who.startsWith('Нина'))) break; res = null; }
  assert.ok(res); const tell = (...extra) => ctx.narrator('submit_narration', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: res.turn_id, ...liteNarration(ctx, u, res, {extra}), commit: true});
  for (const extra of [['*Нина смотрит на экран, где погибла героиня фильма.*'], ['*Нина погибает со смеху.*'], ['*На экране идёт фильм. Нина Ершова погибает.*'], ['*Нина Ершова погибает.*', '*Нина Ершова жива, это был розыгрыш.*'], ['*Вере снится сон. Нина Ершова погибает.*']]) {
    const r = tell(...extra); assert.equal(r.committed, false, extra[0]); assert.ok(r.violations.some(v => v.invariant === 'outcome_hidden'), extra[0]); }
  assert.equal(tell('*Нина Ершова падает и погибает.*').committed, true);
});
test('36-V30 чужая гибель на экране не приписывается живой', () => {
  const {ctx, u} = setup('screen'), r = play(ctx, u, [], {text: 'Молчу', lines: ['*Нина смотрит на экран, где погибла героиня фильма.*']}); assert.equal(r.out.committed, true);
});
test('36-V31 экран, сон, роль и рисунок — не события: ни ухода, ни внешности, ни результата, ни перехода, ни подвига из них не записывают', () => {
  const st = {characters: P}, plan1 = (x, m = 60) => supportsPlan(st, x, x, P.nina, {lasts_minutes: m}), look1 = x => supportsLook(st, x, x, P.nina, {label: 'перевязанная рука'}), done = x => supportsResult(x.toLowerCase(), 'починить кран', ['Нина Ершова']);
  const go = x => leaves({text: x, quote: x, actor: P.player, characters: P, scene: {title: 'Кухня', location: 'Кухня', publicness: 'private', present: [{id: 'player'}, {id: 'nina'}]}, places: {}});
  for (const x of ['Нина смотрит фильм, где героиня уходит на час', 'Нина читает книгу, в которой сестра уходит на час', 'На экране Нина уходит на час', 'Нине снится, что она уходит на час']) assert.ok(plan1(x), x);
  for (const x of ['Нина уходит на час', 'Нина уходит на час в кино', 'Нина уходит на репетицию на час']) assert.equal(plan1(x), null, x);
  for (const x of ['Нина смотрит фильм, где у героини перевязанная рука', 'У куклы Нины перевязанная рука', 'На фотографии у Нины перевязанная рука']) assert.ok(look1(x), x);
  for (const x of ['Нина смотрит фильм, где починили кран', 'Нине снится починенный кран']) assert.ok(done(x), x); assert.equal(done('Кран починен, Нина рада'), null);
  for (const x of ['По сценарию иду на кухню', 'В игре иду на кухню']) assert.ok(go(x), x);
  const {ctx, u} = setup('hero'), t = 'В игре спасаю Нину от дракона'; fails('ACTION_NOT_STATED', () => submit(ctx, u, t, [act('rescue', 'nina', t, {outcome: 'attempted'})]));
  for (const x of ['По сюжету я спасаю Нину от дракона', 'В сказке я спасаю Нину от дракона', 'Спас Нину в ролике']) fails('ACTION_NOT_STATED', () => submit(ctx, u, x, [act('rescue', 'nina', x, {outcome: 'attempted'})]), x);
});
