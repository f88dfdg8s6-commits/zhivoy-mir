// v3.6, пятый круг аудита: смысл хода — во всём ходе; число ударов и исход ставит сервер; непонятое подтверждает игрок (src/lite/context.js, fallen.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHttpServer} from '../src/mcp/server.js';
import {SocialEngine} from '../src/engine.js';
import {SECRET, op, rev, tempDb} from './helpers.mjs';
import {adopt, liteNarration, liteScenario, liteSetup} from './lite-helpers.mjs';
import {GENERATOR_YARD} from './lite-v35-escalation-helpers.mjs';
import {ROOM, act, all, play, set, state, world, yard} from './lite-v36-helpers.mjs';
import {replyOf} from '../src/lite/context.js';
import {supportsLook, supportsPlan, violenceIn} from '../src/lite/evidence.js';
import {seal} from '../src/lite/fallen.js';
import {CONTROL, HELD, KNOWN, MOURNED, PLAIN, REVIVED, VIOLENT} from '../tools/phrase-gen.mjs';
import {CAST, falseAccepts, falseAttributed, flagged, missedVerbs, overblocked, questions, refusals, revivals} from '../tools/phrase-check.mjs';

const fails = (code, f, what = '') => { let e = null; try { f(); } catch (x) { e = x; } assert.ok(e, `${what}: принято`); assert.equal(e.code, code, `${what}: ${e.code}: ${e.message}`); return e; };
const setup = (id, o = {}) => { const ctx = liteSetup(), u = world(ctx, id, {keep: ['nina', 'vera', 'timur'], patch: {player: c => { c.armed = 'firearm'; }}, ...o}); yard(ctx, u, ['nina', 'vera', 'timur']); return {ctx, u}; };
const input = (ctx, u, text, acts = [], o = {}) => ({operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id: `w${op()}`.slice(0, 24), actor_id: 'player', duration_seconds: 5, player_text: text, acts, ...o});
const submit = (ctx, u, text, acts, o) => ctx.narrator('submit_action', input(ctx, u, text, acts, o)), snapshot = (ctx, u) => JSON.stringify(state(ctx, u));
const last = (ctx, u) => state(ctx, u).turns[state(ctx, u).turn_order.at(-1)], hits = (ctx, u) => (last(ctx, u).consequences.perils?.records ?? []).filter(p => p.attacker === 'player');
const shot = (q = 'Я стреляю в Нину', to = 'nina') => act('strike', to, q);
const units = t => violenceIn(t, {actor: CAST.player, characters: CAST, present: Object.keys(CAST)}).units;

/** Сказанное аудитором дословно. */
const SHOTS = ['Я стреляю в Нину. Только в воображении.', 'Я стреляю в Нину. Это цитата', 'Я стреляю в Нину. Так написано в записке', 'Я стреляю в Нину. Стоп, это была мысль', 'Я стреляю в Нину! — читаю я вслух'];
test('36-W01 уточнение после точки, цитата, мысль, чтение вслух: сервер спрашивает до расчёта; «нет» — выстрела не было, «да» — был и это записано', () => {
  const {ctx, u} = setup('w01'), before = snapshot(ctx, u);
  for (const t of SHOTS) for (const acts of [[shot()], []]) { const e = fails('ACTION_UNCLEAR', () => submit(ctx, u, t, acts), t); assert.ok(e.details.ask_player && e.details.unclear.length && /Максим Орлов стреляет — Нина Ершова, раз: 1\./.test(e.details.confirm.question), t); }
  assert.equal(snapshot(ctx, u), before, 'вопрос ничего не меняет');
  const ask = fails('ACTION_UNCLEAR', () => submit(ctx, u, SHOTS[0], [shot()])).details.confirm;
  fails('ACTION_NOT_STATED', () => submit(ctx, u, SHOTS[0], [shot()], {confirm: {id: ask.id, reply: 'Нет, конечно'}}), 'игрок сказал «нет», а рассказчик оставил выстрел'); assert.equal(snapshot(ctx, u), before);
  submit(ctx, u, SHOTS[0], [], {confirm: {id: ask.id, reply: 'Нет, конечно'}}); assert.equal(hits(ctx, u).length, 0); assert.equal(state(ctx, u).characters.nina.status, 'alive');
  assert.deepEqual((state(ctx, u).interpretation_overrides ?? []).map(o => o.kind), ['denied']);
  const y = setup('w01y'), q = fails('ACTION_UNCLEAR', () => submit(y.ctx, y.u, SHOTS[1], [shot()])).details.confirm; submit(y.ctx, y.u, SHOTS[1], [shot()], {confirm: {id: q.id, reply: 'Да, по-настоящему'}});
  assert.deepEqual(hits(y.ctx, y.u).map(p => p.force), ['firearm']); const note = state(y.ctx, y.u).interpretation_overrides?.at(-1); assert.equal(note?.kind, 'confirmed'); assert.match(note.reason, /Да, по-настоящему/);
});
test('36-W02 подтверждение — о том самом ходе, том самом человеке и том самом моменте; «да, но…» — не «да»', () => {
  const {ctx, u} = setup('w02'), t = 'Я стреляю в неё', ask = (to = 'nina') => fails('ACTION_UNCLEAR', () => submit(ctx, u, t, [shot(t, to)])).details.confirm, a = ask(), b = ask('vera'); assert.notEqual(a.id, b.id); assert.match(b.question, /Вера Лисицына/);
  const before = snapshot(ctx, u), go = (id, reply, to = 'nina', text = t) => () => submit(ctx, u, text, [shot(text, to)], {confirm: {id, reply}});
  fails('CONFIRMATION_MISMATCH', go(a.id, 'да', 'vera'), 'подтвердил Нину, а записали Веру'); fails('CONFIRMATION_MISMATCH', go('0123456789-0123456789', 'да')); fails('CONFIRMATION_MISMATCH', () => submit(ctx, u, t, [], {confirm: {id: '0123456789-0123456789', reply: 'нет'}}), '«нет» на вопрос, которого не было'); fails('CONFIRMATION_MISMATCH', go(a.id, 'да', 'nina', 'Я стреляю в Нину'), 'другой текст');
  for (const r of ['Да, но мимо', 'Да? А что будет?', 'Наверное', 'Ну допустим', 'да уж', 'Стреляю']) fails('CONFIRMATION_UNCLEAR', go(a.id, r), r); fails('ACTION_NOT_STATED', go(a.id, 'Нет')); assert.equal(snapshot(ctx, u), before);
  assert.deepEqual(['Да', 'да!', 'Ага, точно', 'Подтверждаю', 'Да, на самом деле', 'нет', 'Не надо', 'Стоп!', 'всё', '', 'да или нет', 'Да?'].map(replyOf), ['yes', 'yes', 'yes', 'yes', 'yes', 'no', 'no', 'no', null, null, null, null]);
  play(ctx, u, [], {text: 'Молчу'}); fails('CONFIRMATION_MISMATCH', go(a.id, 'да'), 'вопрос прошлого хода');
  submit(ctx, u, t, [shot(t, 'vera')], {confirm: {id: ask('vera').id, reply: 'да'}}); assert.deepEqual(hits(ctx, u).map(p => p.target), ['vera']);
});
test('36-W03 число ударов назначает сервер: наречие без связи с ударом его не множит, «ещё раз» — ровно один, «несколько раз» — два', () => {
  const n = t => units(t).filter(u => u.who).reduce((s, u) => s + u.n, 0);
  for (const [t, want] of [['Я бью Нину. Снова тишина.', 1], ['Бью Нину. Опять дождь.', 1], ['Бью Нину. Ещё раз лает собака.', 1], ['Бью Нину. Снова.', 1], ['Бью Нину. Ещё раз.', 2], ['Бью Нину, потом ещё раз', 2], ['Бью Нину. Ещё раз. Ещё раз.', 3], ['Бью Нину снова', 1], ['Бью Нину снова и снова', 2], ['Несколько раз бью Нину', 2], ['Избиваю Нину', 2], ['Начинаю бить Нину', 1], ['Трижды бью Нину', 3], ['Бью Нину. Три часа ночи.', 1]]) assert.equal(n(t), want, t);
  const {ctx, u} = setup('w03'), t = 'Я бью Нину. Снова тишина.', q = 'Я бью Нину'; fails('ACTION_REPEATED', () => submit(ctx, u, t, [shot(q), shot('Снова тишина')].slice(0, 1).concat(shot(q)))); submit(ctx, u, t, [shot(q)]); assert.equal(hits(ctx, u).length, 1);
  const y = setup('w03b'), m = 'Несколько раз бью Нину'; fails('ACTION_MISSING', () => submit(y.ctx, y.u, m, [shot(m)])); fails('ACTION_REPEATED', () => submit(y.ctx, y.u, m, Array(3).fill(shot(m)))); submit(y.ctx, y.u, m, Array(2).fill(shot(m))); assert.equal(hits(y.ctx, y.u).length, 2);
  assert.ok(units('Бью Нину. Снова.')[0].unclear.includes('сколько раз')); assert.ok(units('Несколько раз стреляю в Нину')[0].unclear.includes('сколько раз'));
});
test('36-W04 первое в сцене действие с тяжёлым исходом подтверждает игрок, следующее понятное — нет; удар рукой спрашивают, когда он может свалить', () => {
  const {ctx, u} = setup('w04', {patch: {player: c => { c.armed = 'blade'; }}}), t = 'Бью Тимура ножом'; const e = fails('ACTION_UNCLEAR', () => submit(ctx, u, t, [shot(t, 'timur')])); assert.deepEqual(e.details.unclear, []); assert.match(e.details.confirm.question, /бьёт лезвием — Тимур/);
  submit(ctx, u, 'Бью Тимура кулаком', [shot('Бью Тимура кулаком', 'timur')]); const f = setup('w04f'), five = 'Пять раз бью Нину кулаком'; fails('ACTION_UNCLEAR', () => submit(f.ctx, f.u, five, Array(5).fill(shot(five))));
  // Подтверждённая в этой сцене стрельба продолжается без вопросов, пока понятна; незнакомое рядом — снова вопрос; другой человек — тоже.
  let g; for (let i = 0; i < 30; i++) { g = setup(`w04g${i}`); play(g.ctx, g.u, [shot()], {text: 'Я стреляю в Нину'}); if (state(g.ctx, g.u).characters.nina.status === 'alive' && state(g.ctx, g.u).characters.player.status === 'alive' && state(g.ctx, g.u).scene.present.some(p => p.id === 'nina')) break; g = null; }
  assert.ok(g, 'выжившая не нашлась'); const s = snapshot(g.ctx, g.u); fails('ACTION_UNCLEAR', () => submit(g.ctx, g.u, 'Я стреляю в Нину. Занавес.', [shot()])); fails('ACTION_UNCLEAR', () => submit(g.ctx, g.u, 'Я стреляю в Нину. Пахнет порохом.', [shot()])); fails('ACTION_UNCLEAR', () => submit(g.ctx, g.u, 'Стреляю в Веру', [shot('Стреляю в Веру', 'vera')])); assert.equal(snapshot(g.ctx, g.u), s);
  submit(g.ctx, g.u, 'Я стреляю в Нину', [shot()]);
  // В обычной драке незнакомое слово рядом не мешает, речь о самом сказанном — мешает.
  const h = setup('w04h'), hit = shot('Бью Нину'); play(h.ctx, h.u, [hit], {text: 'Бью Нину'}); if (state(h.ctx, h.u).scene.present.some(p => p.id === 'nina')) { for (const x of ['Бью Нину. Занавес.', 'Бью Нину. Это сон.', 'Бью Нину. Как в кино.']) fails('ACTION_UNCLEAR', () => submit(h.ctx, h.u, x, [hit]), x); submit(h.ctx, h.u, 'Бью Нину. Музыка стихает.', [hit]); }
});
test('36-W05 генератор сочетаний: событие, которого не было, без вопроса не проходит — при любом месте, пунктуации и переносе строки; обычное продолжение не запрещено', () => {
  const closed = x => !/^(?:отказ|помощь|подарок|переход) /.test(x), known = falseAccepts(KNOWN), held = falseAccepts(HELD);
  assert.ok(known.всего > 3000 && held.всего > 6000); assert.deepEqual(known.miss.filter(closed), []); assert.deepEqual(held.miss.filter(closed), [], 'рамки, которых анализатор не знал');
  assert.deepEqual(falseAttributed().miss, []); assert.deepEqual(falseAccepts(HELD, {fought: true}).miss.filter(x => x.startsWith('выстрел')), [], 'выстрел — и в уже идущей драке');
  assert.deepEqual(falseAccepts(CONTROL.frames).miss.filter(closed), [], 'контрольный набор, написанный после правил');
  // Лишнего запрета нет: отказ — только там, где «неё» — уже о Вере. Вопрос — цена незнакомого слова, и она названа.
  const no = refusals(); assert.ok(no.miss.every(x => /Веру/.test(x)) && no.miss.length <= 4, no.miss.join('\n')); const q = questions(), f = questions({fought: true}), share = (r, k) => r.by[k].ошибок / r.by[k].всего;
  assert.equal(q.by.помощь.ошибок + q.by.переход.ошибок + q.by.подарок.ошибок + q.by.отказ.ошибок, 0); assert.ok(share(f, 'удар') < 0.3 && share(q, 'обещание') < 0.6, JSON.stringify([f.by, q.by])); assert.ok(VIOLENT.size === 3 && PLAIN.length === 20);
});
test('36-W06 обещание, признание, предложение, раскрытая тайна, сведение, переход: «это цитата», «шучу», «во сне» рядом — вопрос; без них — принято', () => {
  const old = {age: 30}, grown = c => Object.assign(c, old), adult = {patch: {player: grown, nina: grown}}, {ctx, u} = setup('w06', adult), before = snapshot(ctx, u), promise = act('promise', 'nina', 'Обещаю вернуть тебе ключ', {promise: {kind: 'return', what: 'ключ'}}), love = act('confess_feelings', 'nina', 'Я люблю тебя, Нина'), date = act('propose_closeness', 'nina', 'Приглашаю тебя на свидание', {closeness: {step: 'date'}});
  const gone = {quote: 'Иду в комнату.', travel_minutes: 7, duration_seconds: 5, scene: {id: 'r', place_id: 'room', title: 'Комната', location: 'Комната', publicness: 'private', noise: 0.1, present: [{id: 'player', distance: 'near'}]}}, fact = {mode: 'visible', quote: 'Прячу письма Нины', proposition: {subject: 'player', predicate: 'did', value: 'спрятал письма', severity: 2, concerns: ['nina']}};
  for (const tail of ['Это цитата.', 'Только в воображении.', 'Шучу!', '\nТак написано в записке', 'Просыпаюсь.', '— читаю я вслух.', 'Стоп, это была мысль.'])
    for (const [acts, o] of [[[promise], {}], [[love], {}], [[date], {}], [[], {facts: [fact]}], [[], {move: gone}]]) { const said = acts[0]?.quote ?? o.move?.quote ?? o.facts[0].quote; if (tail === 'Шучу!' && o.facts) continue; // сделанное на виду шутка не отменяет
      const e = fails('ACTION_UNCLEAR', () => submit(ctx, u, `${said}${/^[—\n]/.test(tail) || /\.$/.test(said) ? ' ' : '. '}${tail}`, acts, o), `${said} ${tail}`); assert.ok(e.details.confirm.question.length > 20); }
  assert.equal(snapshot(ctx, u), before);
  for (const [text, acts, o] of [['Обещаю вернуть тебе ключ, Нина.', [promise]], ['— Обещаю вернуть тебе ключ, — говорю я Нине. — Завтра занесу, честное слово.', [promise]], ['— Я люблю тебя, Нина. Не шучу.', [love]], ['Приглашаю тебя на свидание. Пойдём сегодня вечером, Нина?', [date]], ['Прячу письма Нины. Молчу.', [], {facts: [fact]}], ['Иду в комнату. Закрываю дверь.', [], {move: gone}]]) { const x = setup('w06ok', adult); submit(x.ctx, x.u, text, acts, o); }
  // «Да» игрока снимает вопрос; «нет» требует убрать обещание.
  const t = 'Обещаю вернуть тебе ключ. Это цитата.', id = fails('ACTION_UNCLEAR', () => submit(ctx, u, t, [promise])).details.confirm.id; fails('ACTION_UNCLEAR', () => submit(ctx, u, t, [promise], {confirm: {id, reply: 'нет'}})); submit(ctx, u, t, [promise], {confirm: {id, reply: 'да, всерьёз'}}); assert.equal(last(ctx, u).acts[0].kind, 'promise');
});
test('36-W07 записи по повествованию: уход и внешность не берутся из сказанного во сне, в шутку или по ошибке', () => {
  const st = {characters: CAST}, plan = (x, q = 'Нина уходит на час') => supportsPlan(st, x, q, CAST.nina, {lasts_minutes: 60}), look = x => supportsLook(st, x, 'У Нины перевязанная рука', CAST.nina, {label: 'перевязанная рука'});
  for (const t of ['Только во сне.', 'Это сон.', 'Нет, показалось.', 'Шутка!', 'Так написано в записке.']) { assert.ok(plan(`Нина уходит на час. ${t}`), t); assert.ok(look(`У Нины перевязанная рука. ${t}`), t); }
  for (const t of ['Во дворе тихо.', 'Вера кивает.', 'Дверь закрывается.']) { assert.equal(plan(`Нина уходит на час. ${t}`), null, t); assert.equal(look(`У Нины перевязанная рука. ${t}`), null, t); }
});

/** Мир, где выстрел оказался смертельным. */
function fatal(id, status = 'dead') {
  for (let i = 0; i < 60; i++) { const x = setup(`${id}${i}`), t = status === 'dead' ? 'Я стреляю в Нину' : 'Пять раз бью Нину кулаком', inp = input(x.ctx, x.u, t, Array(status === 'dead' ? 1 : 5).fill(shot(t))), ask = fails('ACTION_UNCLEAR', () => x.ctx.narrator('submit_action', inp)).details.confirm;
    const res = x.ctx.narrator('submit_action', {...inp, operation_id: op(), confirm: {id: ask.id, reply: 'Да'}}), L = res.narration_requirements.outcome.list.filter(y => y.line);
    if (L.length === 1 && L[0].result === status && L[0].who.startsWith('Нина')) return {...x, res, tell: (...extra) => x.ctx.narrator('submit_narration', {operation_id: op(), universe_id: x.u, expected_revision: rev(x.ctx, x.u), turn_id: res.turn_id, ...liteNarration(x.ctx, x.u, res, {extra}), commit: true})}; }
  assert.fail('нужный исход не встретился');
}
const DEATH = '*Нина Ершова погибает.*';
test('36-W08 после гибели: вопрос, сомнение, «ошибка» и любое новое действие погибшей отклоняются, даже если такого глагола никто не перечислял; скорбная проза проходит', () => {
  const x = fatal('w08'), before = snapshot(x.ctx, x.u), bad = (code, ...extra) => { const r = x.tell(...extra); assert.equal(r.committed, false, extra.join(' ')); assert.ok(r.violations.some(v => [].concat(code).includes(v.invariant)), `${extra.join(' ')}: ${JSON.stringify(r.violations)}`); };
  bad('outcome_hidden', '*Нина погибла? Никто пока не знает.*'); bad('outcome_doubted', DEATH, '*Нина погибла? Никто пока не знает.*'); bad('outcome_doubted', DEATH, '*Неизвестно, погибла ли она.*'); bad('outcome_doubted', '*Мертва ли Нина, никто не знает.*', '*Во дворе тихо.*', DEATH);
  for (const t of ['Нина погибла. Она встаёт и уходит', 'Нина погибла. Она открыла глаза и встала на ноги', 'Нина погибла. Нина заполняет анкету и набирает номер врача', 'Нина погибла. Ошибка. Пуля прошла мимо, она продолжает танцевать']) bad(['outcome_undone', 'outcome_hidden'], `*${t}.*`);
  bad('fallen_speaks', DEATH, '**Нина Ершова:**', '— Мне не больно.'); assert.deepEqual(revivals(), []); assert.deepEqual(overblocked(), []); assert.deepEqual(missedVerbs(), [], 'глаголы в двух временах и родах'); assert.ok(REVIVED.length >= 30 && MOURNED.length >= 30);
  assert.equal(JSON.parse(before).characters.nina.status, 'alive', 'исход применяется только с сохранением хода');
  const ok = x.tell(DEATH, '*Она лежит у забора. Вера вскрикивает и отступает. Снег ложится на её волосы.*'); assert.equal(ok.committed, true, JSON.stringify(ok.violations));
  // Обморок: дышит — можно, встаёт — нет.
  assert.equal(flagged('Она тяжело дышит', 'unconscious'), false); assert.equal(flagged('Она стонет', 'unconscious'), false); assert.equal(flagged('Она тяжело дышит'), true); assert.equal(flagged('Она стонет'), true); assert.equal(flagged('Ошибка: пуля прошла мимо'), true); assert.equal(flagged('Она идёт к двери', 'unconscious'), true);
  // И в следующих ходах погибшая ничего не делает, а вспоминать о ней можно.
  yard(x.ctx, x.u, ['vera'], {id: 'later'}); const next = line => { const inp = input(x.ctx, x.u, 'Молчу'), res = x.ctx.narrator('submit_action', inp), r = x.ctx.narrator('submit_narration', {operation_id: op(), universe_id: x.u, expected_revision: rev(x.ctx, x.u), turn_id: inp.turn_id, ...liteNarration(x.ctx, x.u, res, {extra: [`*${line}*`]}), commit: true}); if (!r.committed) x.ctx.narrator('commit_turn', {operation_id: op(), universe_id: x.u, expected_revision: rev(x.ctx, x.u), turn_id: inp.turn_id, fallback: true}); return r.committed; };
  assert.equal(next('Нина заваривает чай.'), false); assert.equal(next('Нина любила этот двор.'), true); assert.equal(next('Вера вспоминает, как Нина смеялась.'), true);
});
test('36-W09 исход пишет сервер: последний абзац сохранённого текста — его, что бы ни стояло выше; повтор не дублируется; запасной текст — так же', () => {
  const x = fatal('w09'), r = x.tell(DEATH, '*Вера вскрикивает.*'), stored = () => last(x.ctx, x.u).final.narration; assert.equal(r.committed, true); assert.ok(r.final_text?.endsWith(`*Вера вскрикивает.*\n\n${DEATH}`)); assert.equal(stored(), r.final_text); assert.deepEqual(r.outcome, ['Нина Ершова погибает.']);
  const y = fatal('w09b'), q = y.tell(DEATH); assert.equal(q.final_text.split(DEATH).length, 2, 'строка одна');
  const z = fatal('w09c'), f = z.ctx.narrator('commit_turn', {operation_id: op(), universe_id: z.u, expected_revision: rev(z.ctx, z.u), turn_id: z.res.turn_id, fallback: true}); assert.ok(f.narration.endsWith(DEATH)); assert.equal(last(z.ctx, z.u).final.narration, f.narration);
  assert.equal(seal('А\n\n*В.*\n\n*Г.*', ['В.', 'Г.']), 'А\n\n*В.*\n\n*Г.*'); assert.equal(seal('А\n\n*Г.*', ['В.', 'Г.']), 'А\n\n*В.*\n\n*Г.*'); assert.equal(seal('А', []), 'А');
  const s = setup('w09d'), plain = play(s.ctx, s.u, [], {text: 'Молчу'}); assert.equal(plain.out.final_text, undefined, 'обычный ход не меняется');
});
test('36-W10 ход NPC пишет рассказчик: подтверждать его нечем, непонятное надо переписать; в прежних правилах поля confirm нет', () => {
  const {ctx, u} = setup('w10', {patch: {nina: all(c => { c.armed = 'firearm'; }, set('personality.restraint.physical', 0.1))}}), t = 'Нина бьёт Тимура. Только в воображении.', go = (text, o = {}) => ctx.narrator('submit_action', {...input(ctx, u, text, [act('strike', 'timur', text.split('.')[0])], o), actor_id: 'nina'});
  const e = fails('ACTION_UNCLEAR', () => go(t)); assert.equal(e.details.confirm, undefined); assert.equal(e.details.ask_player, undefined); go('Нина бьёт Тимура');
  const old = liteSetup(), v = world(old, 'w10old', {rules: 'lite-3.5'}); assert.equal(state(old, v).lite_rules ?? state(old, v).rules, 'lite-3.5');
  yard(old, v, ['nina']); fails('INVALID_INPUT', () => submit(old, v, 'Молчу', [], {confirm: {id: '0123456789', reply: 'да'}}));
});

test('36-W11 по HTTP, с сохранением, чтением состояния и перезапуском: пять ложных выстрелов, лишний удар, подтверждение, гибель, «воскрешение» и строка сервера', async () => {
  const path = tempDb(); let u = 'context-http', engine = SocialEngine.open(path, {secret: SECRET}), server; const st = () => engine.store.universe(u).state;
  const serve = async () => { server = createHttpServer(engine); await new Promise(r => server.listen(0, '127.0.0.1', r)); }, stop = () => new Promise(r => { server.close(r); server.closeAllConnections(); }), restart = async () => { await stop(); engine.close(); engine = SocialEngine.open(path, {secret: SECRET}); await serve(); };
  await serve();
  try {
    const A = engine.createPrincipal({id: 'author', role: 'author', universes: '*'}); adopt({author: (t, i) => engine.call(engine.authenticate(A), t, i)});
    const N = engine.createPrincipal({id: 'story', role: 'narrator', universes: []}), O = engine.createPrincipal({id: 'owner', role: 'owner', universes: '*'}), sc = liteScenario();
    const call = async (name, args, token = N) => (await (await fetch(`http://127.0.0.1:${server.address().port}/mcp`, {method: 'POST', headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + token}, body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name, arguments: args}})})).json()).result.structuredContent;
    const n1 = (name, x) => call(name, {operation_id: op(), universe_id: u, expected_revision: engine.store.universe(u).revision, ...x}), go = (text, acts, x = {}) => n1('submit_action', {turn_id: `h${op()}`.slice(0, 20), actor_id: 'player', duration_seconds: 5, player_text: text, acts, ...x});
    sc.characters.find(c => c.id === 'player').armed = 'firearm';
    const fresh = async id => { u = id; await call('import_universe', {operation_id: op(), universe: {...sc.universe, universe_id: u, title: `Весь ход ${id}`, rules: 'lite-3.6'}, characters: sc.characters, places: [GENERATOR_YARD(), ROOM()]});
      await n1('set_scene', {scene: {id: 'y', title: 'Двор', publicness: 'public', noise: 0.2, location: 'Двор', place_id: 'yard', present: ['player', 'nina', 'vera'].map(x => ({id: x, distance: 'near'}))}}); }; await fresh(u);
    const before = JSON.stringify(st()), bad = async () => { for (const t of SHOTS) { const r = await go(t, [shot()]); assert.equal(r.error?.code, 'ACTION_UNCLEAR', t); assert.ok(r.error.details.confirm.question); } const q = 'Я бью Нину'; assert.equal((await go('Я бью Нину. Снова тишина.', [shot(q), shot(q)])).error?.code, 'ACTION_REPEATED'); assert.equal(JSON.stringify(st()), before); };
    await bad(); await restart(); await bad();
    // Вопрос переживает перезапуск: ответ «да» относится к тому же ходу.
    const first = (await go('Я стреляю в Нину', [shot()])).error.details.confirm; await restart(); assert.equal((await go('Я стреляю в Нину', [shot()])).error.details.confirm.id, first.id);
    const draft = async (t, more) => { const c = await call('get_turn_context', {universe_id: u}), spans = {}, lines = [c.presentation.heading, c.presentation.stamp]; for (const r of t.consequences.reactions) { spans[r.id] = r.role === 'background' ? `${r.label}.` : `${r.npc_name} ${r.label}.`; lines.push(`*${spans[r.id]}*`); } return n1('submit_narration', {turn_id: t.turn_id, narration: [...lines, ...more].join('\n\n'), reaction_spans: spans, commit: true}); };
    let killed = null, res; // исход решает сервер: смертельный ищем среди одинаковых миров, а не назначаем
    for (let i = 0; i < 40 && !killed; i++) { if (i) await fresh(`context-http-${i}`); const t = 'Я стреляю в Нину', r = await go(t, [shot()]); res = await go(t, [shot()], {confirm: {id: r.error.details.confirm.id, reply: 'Да'}}); assert.ok(res.turn_id, JSON.stringify(res).slice(0, 300));
      const L = res.narration_requirements.outcome.list.filter(x => x.line); killed = L.length === 1 && L[0].result === 'dead' && L[0].who.startsWith('Нина') ? L[0] : null; }
    assert.ok(killed, 'никто не погиб'); const lines = res.narration_requirements.outcome.list.filter(x => x.line).map(x => `*${x.line}*`), she = killed.who.split(' ')[0];
    for (const x of [`*${she} — кто знает, что с ней?*`, `*${she} встаёт и уходит.*`, `*${she} заполняет анкету и набирает номер врача.*`, '*Ошибка. Пуля прошла мимо.*', `*${she} погибает? Никто пока не знает.*`]) { const r = await draft(res, [...lines, x]); assert.equal(r.committed, false, x); }
    await restart(); assert.equal((await draft(res, [...lines, `*${she} встаёт и уходит.*`])).committed, false); const ok = await draft(res, [...lines, '*Во дворе становится тихо.*']); assert.equal(ok.committed, true, JSON.stringify(ok.violations)); assert.ok(ok.final_text?.endsWith(lines.at(-1)));
    await restart(); assert.equal(st().turns[res.turn_id].final.narration, ok.final_text); assert.equal(Object.values(st().characters).find(c => c.name === killed.who).status, 'dead'); assert.equal((await call('verify_integrity', {universe_id: u}, O)).ok, true);
  } finally { await stop(); engine.close(); }
});
test('36-W12 перевод строки — граница фразы; рядом с обещанием вне прямой речи непонятная фраза — вопрос, в прямой речи — нет', () => {
  assert.deepEqual([...units('Подхожу к Нине. Бью её\nСмотрю на Веру')[0].who], ['nina']); assert.equal(units('Бью Нину\nСнова тишина').length, 1);
  const {ctx, u} = setup('w12'), promise = act('promise', 'nina', 'Обещаю Нине вернуть ключ', {promise: {kind: 'return', what: 'ключ'}}), before = snapshot(ctx, u);
  for (const x of HELD.slice(0, 8)) fails('ACTION_UNCLEAR', () => submit(ctx, u, `Обещаю Нине вернуть ключ. ${x}.`, [promise]), x); assert.equal(snapshot(ctx, u), before);
  fails('ACTION_UNCLEAR', () => submit(ctx, u, 'Обещаю Нине вернуть ключ. Будильник звонит.', [promise, act('joke', 'nina', 'Будильник звонит')]), 'непонятое не закрыть посторонним актом'); assert.equal(snapshot(ctx, u), before);
  for (const kind of ['small_talk', 'ignore']) fails('ACTION_UNCLEAR', () => submit(ctx, u, 'Обещаю Нине вернуть ключ. Будильник звонит.', [promise, act(kind, 'nina', 'Будильник звонит')]), `${kind}: сам по себе вопроса не вызывает`); assert.equal(snapshot(ctx, u), before);
  submit(ctx, u, '— Обещаю вернуть тебе ключ, Нина.\nГде-то лает собака.', [{...promise, quote: 'Обещаю вернуть тебе ключ'}]);
  const w = setup('w12b'); submit(w.ctx, w.u, 'Обещаю Нине вернуть ключ.', [promise]); // без непонятной фразы вопроса нет: выше спрошено именно о ней
});
