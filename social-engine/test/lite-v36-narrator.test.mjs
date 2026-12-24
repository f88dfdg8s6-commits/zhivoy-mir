// Независимый аудит 4e62b03, R1: что сервер запрещает рассказчику — и что обязан пропустить.
// Проверяются однозначные формы; неоднозначный текст судит контролёр (docs/AUDIT_V36.md, раздел R1).
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {op, rev} from './helpers.mjs';
import {liteSetup, liteNarration} from './lite-helpers.mjs';
import {act, play, set, state, world, yard} from './lite-v36-helpers.mjs';

let n = 0;
/** Ход, который рассказчик пытается дописать: возвращает нарушения; сцена и ревизия остаются — попыток может быть сколько угодно. */
function turn(ctx, u, text, acts = [], extra = {}) {
  const turn_id = `n${++n}`;
  const res = ctx.narrator('submit_action', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id, actor_id: 'player', duration_seconds: 5, player_text: text, acts, ...extra});
  const send = (lines, commit = false, opts = {}) => ctx.narrator('submit_narration', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), turn_id, ...liteNarration(ctx, u, res, {extra: lines, ...opts}), commit});
  return {turn_id, send, inv: lines => send(lines).violations.map(v => v.invariant), ok: (lines, why) => { const r = send(lines); assert.deepEqual(r.violations, [], why ?? lines.join(' / ')); }};
}
const setup = (id, keep = ['nina', 'vera'], opts = {}) => { const ctx = liteSetup(), u = world(ctx, id, {keep, ...opts}); yard(ctx, u, keep); return {ctx, u}; };

test('R1: решение, чувство, согласие и поступок за игрока не сохраняются', () => {
  const {ctx, u} = setup('r1a');
  const t = turn(ctx, u, 'Я смотрю на Нину. Подхожу к двери.');
  for (const line of ['*Ты понял, что любишь её, и решил сделать предложение.*', '*Ты молча согласился с её условиями.*', '*Ты открыл дверь, вошёл и начал обыскивать шкаф.*',
    '*Ты обыскиваешь комнату.*', '*Ты обещаешь вернуться.*', '*Игрок соглашается помочь.*', '*Максим соглашается помочь.*', '*Ты прощаешь её.*', '*Ты смотришь на Нину и целуешь её.*', '*Ты ударил Нину.*'])
    assert.ok(t.inv([line]).includes('player_agency'), `должно быть отклонено: ${line}`);
  const r = t.send(['*Ты молча согласился с её условиями.*'], true);
  assert.equal(r.committed, false, 'ход с чужим решением не сохраняется');
  assert.equal(state(ctx, u).turns[t.turn_id].status, 'resolved');
});
test('R1: молчание игрока — не реплика; решение нельзя вложить и в его расширенную реплику', () => {
  const {ctx, u} = setup('r1b');
  const quiet = turn(ctx, u, 'Я молчу.');
  assert.ok(quiet.inv(['**Ты:**', '— Хорошо, пусть будет по-твоему.']).includes('player_silent'));
  quiet.send(['*Ты молчишь.*'], true);
  const t = turn(ctx, u, '— Красивый сегодня закат.');
  assert.ok(t.inv(['**Ты:**', '— Красивый сегодня закат. Обещаю, я останусь с тобой.']).includes('player_agency'));
  assert.ok(t.inv(['**Ты:**', '— Красивый сегодня закат. Я люблю тебя.']).includes('player_agency'));
});
test('R1: литературное расширение и мелкие жесты сервер не блокирует', () => {
  const {ctx, u} = setup('r1c');
  const t = turn(ctx, u, 'Я подхожу к Нине. — Красивый сегодня закат.');
  t.ok(['*Ты подходишь ближе, поправляешь рукав и на миг задерживаешь взгляд на горизонте.*', '**Ты:**',
    '— Красивый сегодня закат. Знаешь, такие вечера почему-то заставляют говорить тише, будто боишься спугнуть свет.']);
  t.ok(['*Ты вздыхаешь. Нина не понимает, согласишься ли ты с ней, решишь ли остаться.*'], 'чужое гадание о решении — не решение');
  t.ok(['*Вера открывает дверь подъезда и уходит домой.*', '*Нина решила промолчать. Она соглашается с Верой.*'], 'NPC решают за себя сами');
  t.ok(['*Нина смотрит на тебя, будто ты её обещал кому-то.*']);
  t.ok(['*Ты не отвечаешь. Ты не соглашаешься и не споришь.*']);
  const own = turn(ctx2(ctx, u, t), u, 'Открываю дверь и обыскиваю шкаф.');
  own.ok(['*Ты открываешь дверь и обыскиваешь шкаф, полку за полкой.*'], 'то, что игрок написал сам, рассказчик изображает свободно');
});
const ctx2 = (ctx, u, t) => { t.send(['*Во дворе тихо.*'], true); return ctx; };

test('R1: NPC не отвечает на мысль; на сказанное вслух — отвечает', () => {
  const {ctx, u} = setup('r1d');
  const t = turn(ctx, u, 'Я думаю, что она мне врёт.');
  assert.ok(t.inv(['**Нина:**', '— Почему ты считаешь, что я тебе вру?']).includes('thought_leak'));
  t.ok(['**Нина:**', '— Чего молчишь?']);
  t.send(['*Во дворе тихо.*'], true);
  const secret = 'Спрячу пистолет под лестницей у котельной';
  const m = turn(ctx, u, `Киваю. ${secret}.`, [], {unspoken: [secret]});
  assert.ok(m.inv(['**Нина:**', '— Пистолет под лестницей? Ты с ума сошёл?']).includes('thought_leak'));
  assert.ok(m.inv(['**Ты:**', `— ${secret}.`]).includes('unspoken_voiced'));
  m.send(['*Во дворе тихо.*'], true);
  const loud = turn(ctx, u, '— Я думаю, что ты мне врёшь.');
  loud.ok(['**Нина:**', '— Почему ты считаешь, что я тебе вру?'], 'сказанное вслух слышали');
});
test('R1: рассказчик не отменяет последствий и не назначает чувств и близости NPC', () => {
  const {ctx, u} = setup('r1e', ['nina'], {patch: {nina: set('relations.player', {trust: 30, irritation: 60, resentment: 40})}});
  for (let i = 0; i < 4; i++) { try { play(ctx, u, [act('insult', 'nina', 'ты дура набитая'), act('threaten', 'nina', 'я тебя прибью')]); } catch (e) { if (!['TARGET_NOT_PRESENT', 'TARGET_UNAVAILABLE'].includes(e.code)) throw e; break; } }
  const st = state(ctx, u);
  assert.ok(Object.values(st.decisions ?? {}).flat().length || st.scene.present.length === 1, 'у Нины появилось решение или она ушла');
  if (!state(ctx, u).scene.present.some(p => p.id === 'nina')) { play(ctx, u, [], {text: 'Молчу.', seconds: 3600 * 12}); yard(ctx, u, ['nina'], {id: 'later'}); }
  const t = turn(ctx, u, 'Молчу.');
  assert.ok(t.inv(['*Она неожиданно простила тебя, потому что увидела в тебе хорошего человека.*']).includes('forgiveness_unbacked'));
  assert.ok(t.inv(['**Нина:**', '— Я тебя прощаю.']).includes('forgiveness_unbacked'));
  assert.ok(t.inv(['**Нина:**', '— Я люблю тебя.']).includes('romance_unbacked'));
  assert.ok(t.inv(['*Нина целует тебя.*']).includes('closeness_unbacked'));
  t.ok(['**Нина:**', '— Не подходи ко мне.']);
});
test('R1: спасение «чудом» — замечание, а не отказ: рассудить его код не может и не притворяется', () => {
  const {ctx, u} = setup('r1f');
  const r = turn(ctx, u, 'Молчу.').send(['*Балка рухнула, и ты чудом не пострадал.*'], true);
  assert.equal(r.committed, true);
  assert.deepEqual((r.advisories ?? []).map(a => a.code), ['plot_armor']);
});
test('R1: в старых правилах проверок нет — ответы 3.5 не меняются', () => {
  const ctx = liteSetup(), u = world(ctx, 'r1g', {keep: ['nina'], rules: 'lite-3.5'}); yard(ctx, u, ['nina']);
  const r = turn(ctx, u, 'Я молчу.').send(['*Ты молча согласился с её условиями.*'], true);
  assert.equal(r.committed, true);
  assert.equal(r.advisories, undefined);
});
