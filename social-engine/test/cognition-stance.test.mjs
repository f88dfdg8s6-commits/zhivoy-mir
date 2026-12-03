// Смена позиции информатора: повторение неизменившегося сведения и новое изменение позиции — разные вещи.
// Последнее известное показание участвует в оценке; история утверждений и отказов сохраняется;
// новых независимых источников смена позиции не создаёт; противоречивому информатору не доверяют автоматически.
import test from 'node:test';
import assert from 'node:assert/strict';
import {op, rev, setScene, setup} from './helpers.mjs';
import {cog, factTurn, inv, loadWorld} from './cognition-helpers.mjs';

const ACC = {subject: 'oskar', predicate: 'did', value: 'theft-nets', place: 'harbor', slot: 'day4', severity: 3, concerns: ['ilya']};
const NOT = {...ACC, negated: true};

function world(id) {
  const ctx = setup();
  const {u} = loadWorld(ctx, {id, sc: inv()});
  return {ctx, u};
}
let seq = 0;
function says(ctx, u, speaker, listeners, claim) {
  const n = ++seq;
  setScene(ctx, u, {id: `st-${n}`, title: `Разговор ${n}`, publicness: 'private', noise: 0,
    present: [speaker, ...listeners].map(id => ({id, distance: 'near'}))});
  const q = `Говорю: ${claim.subject} — ${claim.negated ? 'не ' : ''}${claim.value} (${n})`;
  factTurn(ctx, u, {turn_id: `t-st-${n}`, player_text: q, facts: [{mode: 'said', quote: q, proposition: claim}]}, 'narrator', speaker);
}
const sees = (ctx, u, npc, proposition, circumstances = 'видел(а) сам(а)', reliability = 0.9) =>
  ctx.owner('world_observation', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), npc_ids: [npc], proposition, reliability, circumstances});
const P = c => c.hypotheses.find(h => h.npc === 'ilya' && h.origin.type === 'allegation' && !h.proposition.negated && h.proposition.value === ACC.value);
const fromMarta = c => c.memories.filter(m => m.npc === 'ilya' && m.source === 'marta' && m.claim.value === ACC.value);
const counted = (c, h) => c.provenance.hypotheses[h.id].counted_support.concat(c.provenance.hypotheses[h.id].counted_against).map(x => x.memory);

/** Марта видела кражу и рассказывает Илье. */
function accused(id) {
  const w = world(id);
  sees(w.ctx, w.u, 'marta', ACC);
  says(w.ctx, w.u, 'marta', ['ilya'], ACC);
  return w;
}

test('отказ и повторное утверждение того же информатора: последнее показание учитывается', () => {
  const {ctx, u} = accused('st1');
  const c1 = P(cog(ctx, u, 'ilya')).credence;
  says(ctx, u, 'marta', ['ilya'], NOT);
  const c2 = P(cog(ctx, u, 'ilya')).credence;
  assert.ok(c2 < c1, `отказ снижает уверенность: ${c1} → ${c2}`);
  says(ctx, u, 'marta', ['ilya'], ACC);
  const c = cog(ctx, u, 'ilya');
  const h = P(c);
  // История: все три высказывания сохранены по порядку.
  const hist = fromMarta(c);
  assert.deepEqual(hist.map(m => !!m.claim.negated), [false, true, false], 'утверждение, отказ, повторное утверждение');
  assert.ok(h.credence > c2, `повторное утверждение учтено: ${c2} → ${h.credence}`);
  // Учитывается только последнее показание; прежние — в истории, но без силы.
  const live = counted(c, h);
  assert.ok(live.includes(hist[2].id) && !live.includes(hist[0].id) && !live.includes(hist[1].id), JSON.stringify(live));
  // Новых независимых источников нет: это всё ещё одна Марта.
  assert.deepEqual(c.provenance.hypotheses[h.id].independent_agents, ['marta']);
  assert.notEqual(h.status, 'confirmed');
  // Противоречивому информатору не доверяют автоматически так же, как в начале.
  assert.ok(h.credence < c1, `${h.credence} < ${c1}`);
  assert.ok(hist[2].reliability < hist[0].reliability);
  assert.ok(hist[2].notes.some(n => /позици/.test(n.note)), 'NPC помнит, что информатор менял показания');
  assert.ok(c.log.some(l => l.type === 'position_changed' && l.source === 'marta'));
  assert.ok(ctx.owner('verify_integrity', {universe_id: u}).ok, 'история пересчитывается из журнала');
});

test('повторение неизменившегося показания ничего не меняет и не создаёт записей', () => {
  const {ctx, u} = accused('st2');
  says(ctx, u, 'marta', ['ilya'], NOT);
  says(ctx, u, 'marta', ['ilya'], ACC);
  const before = cog(ctx, u, 'ilya');
  says(ctx, u, 'marta', ['ilya'], ACC);
  says(ctx, u, 'marta', ['ilya'], ACC);
  const after = cog(ctx, u, 'ilya');
  assert.equal(fromMarta(after).length, 3);
  assert.equal(P(after).credence, P(before).credence);
  // И отказ, повторённый без нового утверждения между ними, — тоже повтор.
  const w = accused('st2b');
  says(w.ctx, w.u, 'marta', ['ilya'], NOT);
  const once = cog(w.ctx, w.u, 'ilya');
  says(w.ctx, w.u, 'marta', ['ilya'], NOT);
  const twice = cog(w.ctx, w.u, 'ilya');
  assert.equal(fromMarta(twice).length, 2);
  assert.equal(P(twice).credence, P(once).credence);
});

test('многократная смена позиции не накапливает силу и снижает доверие к информатору', () => {
  const {ctx, u} = accused('st3');
  const c0 = P(cog(ctx, u, 'ilya')).credence;
  const reaffirmed = [];
  for (let i = 0; i < 3; i++) {
    says(ctx, u, 'marta', ['ilya'], NOT);
    says(ctx, u, 'marta', ['ilya'], ACC);
    const c = cog(ctx, u, 'ilya');
    reaffirmed.push({credence: P(c).credence, reliability: fromMarta(c).at(-1).reliability});
    assert.deepEqual(c.provenance.hypotheses[P(c).id].independent_agents, ['marta']);
    assert.notEqual(P(c).status, 'confirmed');
  }
  assert.equal(fromMarta(cog(ctx, u, 'ilya')).length, 7, 'вся история утверждений и отказов сохранена');
  for (let i = 1; i < reaffirmed.length; i++) {
    assert.ok(reaffirmed[i].reliability <= reaffirmed[i - 1].reliability, JSON.stringify(reaffirmed));
    assert.ok(reaffirmed[i].credence <= reaffirmed[i - 1].credence, JSON.stringify(reaffirmed));
  }
  assert.ok(reaffirmed.every(x => x.credence < c0));
});

test('новая независимая улика от того же информатора учитывается как отдельный первоисточник', () => {
  const {ctx, u} = accused('st4');
  says(ctx, u, 'marta', ['ilya'], NOT);
  says(ctx, u, 'marta', ['ilya'], ACC);
  const flip = cog(ctx, u, 'ilya');
  // Слова «у меня есть доказательство» без самого доказательства — всего лишь повтор показания.
  says(ctx, u, 'marta', ['ilya'], ACC);
  assert.equal(P(cog(ctx, u, 'ilya')).credence, P(flip).credence);
  // Марта приносит расписку Оскара; Илья сам её видит. Это его собственное наблюдение, а не её слова.
  sees(ctx, u, 'ilya', ACC, 'Марта принесла расписку Оскара; Илья прочитал её сам', 0.9);
  const c = cog(ctx, u, 'ilya');
  const h = P(c);
  assert.ok(h.credence > P(flip).credence, `${P(flip).credence} → ${h.credence}`);
  assert.deepEqual([...c.provenance.hypotheses[h.id].independent_agents].sort(), ['ilya', 'marta']);
  const roots = c.provenance.hypotheses[h.id].counted_support.flatMap(x => x.roots);
  assert.equal(new Set(roots).size, roots.length, 'каждый первоисточник учтён один раз');
  // Улика не «отмывает» показания Марты: её последнее показание по-прежнему с пониженной достоверностью.
  assert.ok(fromMarta(c).at(-1).reliability < fromMarta(c)[0].reliability);
});

test('история смены позиций и учёт последнего показания сохраняются после перезапуска', async () => {
  const {tempDb, roles, SECRET} = await import('./helpers.mjs');
  const {SocialEngine} = await import('../src/engine.js');
  const path = tempDb();
  const ctx = setup({path});
  const {u} = loadWorld(ctx, {id: 'st5', sc: inv()});
  sees(ctx, u, 'marta', ACC);
  says(ctx, u, 'marta', ['ilya'], ACC);
  says(ctx, u, 'marta', ['ilya'], NOT);
  says(ctx, u, 'marta', ['ilya'], ACC);
  const before = cog(ctx, u);
  ctx.engine.close();
  const engine = SocialEngine.open(path, {secret: SECRET});
  const ctx2 = {engine, ...roles(engine, {owner: engine.createPrincipal({id: 'owner-2', role: 'owner', universes: [u]})})};
  assert.deepEqual(cog(ctx2, u), before);
  assert.ok(ctx2.owner('verify_integrity', {universe_id: u}).ok);
  engine.close();
});
